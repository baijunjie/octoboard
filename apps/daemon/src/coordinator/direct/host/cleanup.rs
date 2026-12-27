//! Cleanup is local to this installation. The normal service can be absent
//! when the daemon was started solely for an uninstall.
use super::*;
use crate::coordinator::system_changes::{
    ClearAll, Exception, SystemChange, SystemChangeFailure, SystemChangeResult,
};
use crate::protocol::error_parts;
use crate::store::Store;

pub(crate) const EXCEPTION: Exception = Exception {
    kind: "direct_keys",
    in_effect,
    clear_all,
};

fn in_effect(store: &Store) -> anyhow::Result<Vec<SystemChange>> {
    Ok(if store.direct_key_references(false)?.is_empty() {
        Vec::new()
    } else {
        vec![SystemChange::DirectKeys]
    })
}

fn clear_all(state: &Arc<AppState>) -> ClearAll<'_> {
    Box::pin(async move {
        let state = state.daemon_state();
        let references = write_roster(&state, |db, state| {
            let mut claim = state
                .direct
                .get()
                .map(|service| service.live.lock().unwrap());
            if let Some(live) = claim.as_deref() {
                if live.stopped || live.unreadable.is_some() || live.unsaved > 0 {
                    return Err(Refusal::Storage("other"));
                }
            }
            let revision = random()?;
            let references = db.clear_direct_grants().map_err(Refusal::storage)?;
            if let Some(live) = claim.as_deref_mut().filter(|_| !references.is_empty()) {
                live.enabled.cancel();
                live.rooms.clear();
                live.pending = None;
                live.spent.clear();
                live.host = Host::default();
                live.revision = revision;
                live.notify(state);
            }
            Ok(references)
        })
        .await
        .map_err(Refusal::error)?;
        if references.is_empty() {
            return Ok(Vec::new());
        }
        tokio::task::spawn_blocking(move || {
            let keys = Keys::new(state.direct_data.clone(), &state.store);
            let mut failure = None;
            for reference in references {
                if let Err(err) = keys.remove(&reference) {
                    let (code, params, message) = error_parts(&Refusal::from_storage(err).error());
                    failure = Some(SystemChangeFailure {
                        code,
                        params,
                        message,
                    });
                }
            }
            Ok(vec![SystemChangeResult {
                change: SystemChange::DirectKeys,
                failure,
                kept: None,
            }])
        })
        .await?
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::app_state_for_sockets;

    #[tokio::test]
    async fn cleanup_without_a_registration_removes_the_identity_and_grant_keys() {
        let (state, dir) = app_state_for_sockets("direct-cleanup");
        state.set_clean_up_run();
        let keys = Keys::new(dir.to_path_buf(), &state.store);
        let row = super::super::tests::pair_row(&state, &keys);
        let identity = state.store.direct_host().unwrap().identity.unwrap();
        assert!(state.direct.get().is_none());
        assert_eq!(
            in_effect(&state.store).unwrap(),
            vec![SystemChange::DirectKeys]
        );
        let results = clear_all(&state).await.unwrap();
        assert!(results[0].failure.is_none());
        assert!(keys.get(&row.reference).is_err());
        assert!(keys.get(&identity.1).is_err());
        let host = state.store.direct_host().unwrap();
        assert!(!host.enabled && host.devices.is_empty() && host.identity.is_none());
        assert!(in_effect(&state.store).unwrap().is_empty());
    }

    #[tokio::test]
    async fn cleanup_keeps_the_running_daemon_available_after_a_failed_or_successful_clear() {
        let (state, dir) = app_state_for_sockets("direct-clear-running");
        let keys = Keys::new(dir.to_path_buf(), &state.store);
        let row = super::super::tests::pair_row(&state, &keys);
        install(
            &state,
            dir.to_path_buf(),
            Arc::new(super::super::tests::Local::default()),
        )
        .unwrap();
        let service = state.direct.get().unwrap();
        let grant = service.live.lock().unwrap().rooms[&row.grant.device]
            .live
            .clone();
        let db = rusqlite::Connection::open(dir.join("octoboard.db")).unwrap();
        db.execute_batch("CREATE TRIGGER refuse_clear BEFORE DELETE ON direct_devices BEGIN SELECT RAISE(ABORT, 'blocked'); END;").unwrap();
        assert!(clear_all(&state).await.is_err());
        assert!(!grant.is_cancelled());
        assert!(service.live.lock().unwrap().host.enabled);
        assert!(keys.load_room(&row).is_ok());
        db.execute_batch("DROP TRIGGER refuse_clear").unwrap();
        let mut events = state.subscribe();
        assert!(clear_all(&state).await.unwrap()[0].failure.is_none());
        assert!(grant.is_cancelled());
        let revision = {
            let claim = service.live.lock().unwrap();
            assert!(!claim.stopped && !claim.host.enabled);
            assert!(claim.host.devices.is_empty() && claim.host.identity.is_none());
            assert!(claim.rooms.is_empty() && claim.pending.is_none());
            claim.revision.clone()
        };
        assert!(std::iter::from_fn(|| events.try_recv().ok()).any(
            |e| matches!(e, Event::DirectAccessChanged { revision: sent } if sent == revision)
        ));
        let owner = control_caller(Admission::local(), CancellationToken::new());
        let origin = row.grant.origin;
        let answer = service
            .handle(&state, &owner, DirectOperation::Enable { revision, origin })
            .await;
        assert!(matches!(answer, Ok(DirectResult::Applied { .. })));
        assert!(state.store.direct_host().unwrap().enabled);
        stop(&state).await;
    }

    #[tokio::test]
    async fn refused_cleanup_keeps_only_outstanding_references_for_the_next_attempt() {
        let (state, dir) = app_state_for_sockets("direct-cleanup-retry");
        let keys = Keys::new(dir.to_path_buf(), &state.store);
        let row = super::super::tests::pair_row(&state, &keys);
        let path = dir
            .join("direct-keys")
            .join(row.reference.split_once('-').unwrap().1);
        let blocked = dir.join("held");
        std::fs::rename(&path, &blocked).unwrap();
        std::fs::create_dir(&path).unwrap();
        let results = clear_all(&state).await.unwrap();
        assert!(results[0].failure.is_some());
        assert_eq!(
            state.store.direct_key_references(false).unwrap(),
            vec![row.reference.clone()]
        );
        assert!(state.store.direct_host().unwrap().devices.is_empty());
        std::fs::remove_dir(&path).unwrap();
        std::fs::rename(&blocked, &path).unwrap();
        let results = clear_all(&state).await.unwrap();
        assert!(results[0].failure.is_none());
        assert!(!path.exists());
        assert!(in_effect(&state.store).unwrap().is_empty());
    }
}
