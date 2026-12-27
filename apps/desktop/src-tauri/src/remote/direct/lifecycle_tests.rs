//! Exercise the same approval and removal paths as the shell without a WebView
//! or a platform credential store. The approval may arrive after cancellation.

use super::*;
use crate::config_dir::test_support::Scratch;
use crate::remote::{clear_direct, credentials::Store, saved::Saved, Outcome};
use futures_util::future::BoxFuture;
use octoboard_direct::{ClientStore, ClientStream, Grant};
use tokio::sync::oneshot;

struct ApprovedSession;

impl Session for ApprovedSession {
    fn open(&self) -> BoxFuture<'_, Result<Box<dyn ClientStream>, Error>> {
        unreachable!()
    }
    fn close(&self) {}
}

struct Approval {
    vault: Arc<Vault>,
    grant: Grant,
    ready: oneshot::Sender<()>,
    release: oneshot::Receiver<()>,
}

impl Provisional for Approval {
    fn code(&self) -> [u8; 6] {
        *b"012345"
    }
    fn wait_for_approval(
        self: Box<Self>,
        _: CancellationToken,
    ) -> BoxFuture<'static, Result<(Grant, Box<dyn Session>), Error>> {
        Box::pin(async move {
            self.vault.commit(None, &self.grant, b"temporary").await?;
            self.ready.send(()).unwrap();
            self.release.await.unwrap();
            Ok((self.grant, Box::new(ApprovedSession) as Box<dyn Session>))
        })
    }
}

fn devices<'a>(state: &'a RemoteState, dir: &Scratch, store: &'a dyn Store) -> Saved<'a> {
    Saved {
        path: dir.0.join("devices.json"),
        lock: &state.entries,
        connecting: &state.connecting,
        store,
        service: "test".into(),
        home: None,
    }
}

#[tokio::test]
async fn only_current_approvals_publish_keys_and_the_device_can_change_while_waiting() {
    for action in ["cancel", "edit", "remove", "approve", "replace", "new"] {
        let dir = Scratch::new("direct-approval", action);
        let state = RemoteState::default();
        let (mut vault, grant) = store::fixture();
        let saved = devices(&state, &dir, vault.store);
        vault.spent = dir.0.join("spent.json");
        if action == "replace" {
            vault.write(None, &grant, b"previous").unwrap();
            vault.replacing = true;
        }
        vault.staging = true;
        let vault = Arc::new(vault);
        let mut entry = new_entry();
        entry.id.clone_from(&vault.id);
        entry.name = "Studio".into();
        if action == "replace" {
            entry.direct = true;
            entry.direct_block = Some(DirectBlock::Mismatch);
        }
        let existing = action != "new";
        if existing {
            entry.host = "example.org".into();
            entries::save(&saved.path, std::slice::from_ref(&entry)).unwrap();
        }
        let (ready, staged) = oneshot::channel();
        let (resume, release) = oneshot::channel();
        state.direct.pending.lock().unwrap().replace(Pending {
            token: "test".into(),
            cancel: vault.cancel.clone(),
            vault: vault.clone(),
            entry: entry.clone(),
            existing,
            stage: Stage::Waiting(Box::new(Approval {
                vault: vault.clone(),
                grant,
                ready,
                release,
            })),
        });
        let during = async {
            staged.await.unwrap();
            if existing {
                let (_now, _held) = saved.hold(&entry.id).await.unwrap();
                match action {
                    "cancel" => state.direct.cancel(Some("test")),
                    "edit" => saved
                        .change(|all| {
                            all[0].host = "changed.example.org".into();
                            Ok(())
                        })
                        .unwrap(),
                    "remove" => saved
                        .change(|all| {
                            all.clear();
                            Ok(())
                        })
                        .unwrap(),
                    _ => {}
                }
            }
            resume.send(()).unwrap();
        };
        let (approved, ()) = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(run_approval(&state.direct, "test", &saved), during)
        })
        .await
        .expect("approval must not hold the entry while waiting");
        let success = matches!(action, "approve" | "replace" | "new");
        assert_eq!(approved.is_ok(), success);
        assert_eq!(vault.grant().is_ok(), success);
        assert!(saved
            .store
            .get(&vault.service, "pending")
            .unwrap()
            .is_none());
        assert_eq!(saved.read().unwrap().iter().any(|e| e.direct), success);
        if action == "replace" {
            assert_eq!(approved.as_ref().unwrap().entry.direct_block, None);
            assert_eq!(saved.read().unwrap()[0].direct_block, None);
            entry.direct = false;
            entry.direct_block = None;
        }
        drop(approved);
        if success {
            if existing {
                remove_route(&saved, &entry.id, || {}).await.unwrap();
                assert_eq!(saved.read().unwrap(), vec![entry]);
            } else {
                saved.remove(&entry.id).await.unwrap();
                assert!(saved.read().unwrap().is_empty());
            }
            assert!(vault.grant().is_err());
        }
    }
}

#[derive(Default)]
struct LockedFirst(credentials::Memory);

impl Store for LockedFirst {
    fn get(&self, service: &str, id: &str) -> Result<Option<Vec<u8>>, String> {
        self.0.get(service, id)
    }
    fn set(&self, service: &str, id: &str, data: &[u8]) -> Result<(), String> {
        self.0.set(service, id, data)
    }
    fn delete(&self, service: &str, id: &str) -> Result<(), String> {
        if id == "locked" {
            return Err("locked".into());
        }
        self.0.delete(service, id)
    }
}

#[tokio::test]
async fn clearing_reports_every_pairing_even_after_one_key_cannot_be_removed() {
    let dir = Scratch::new("direct", "clear");
    let state = RemoteState::default();
    let store = LockedFirst::default();
    let saved = devices(&state, &dir, &store);
    let mut list = Vec::new();
    for id in ["locked", "direct", "both", "ssh"] {
        let mut entry = new_entry();
        entry.id = id.into();
        entry.direct = id != "ssh";
        if entry.direct {
            store.set("test.direct", id, b"sample").unwrap();
        }
        if matches!(id, "both" | "ssh") {
            entry.host = "example.org".into();
        }
        list.push(entry);
    }
    entries::save(&saved.path, &list).unwrap();
    let result = clear_direct(&saved, |_| {}).await.unwrap();
    assert_eq!(result.len(), 3);
    assert!(matches!(result[0].outcome, Outcome::DeviceKeyLeft { .. }));
    assert!(result[1..]
        .iter()
        .all(|one| matches!(one.outcome, Outcome::Cleared)));
    assert_eq!(store.0.accounts(), vec!["locked"]);
    list.remove(1);
    list[1].direct = false;
    assert_eq!(saved.read().unwrap(), list);
}

#[test]
fn a_restart_and_later_network_or_key_failures_cannot_bypass_the_pairing_block() {
    let dir = Scratch::new("direct", "trust");
    let store = credentials::Memory::default();
    for reason in [Failure::Mismatch, Failure::Revoked] {
        let initial = RemoteState::default();
        let saved = devices(&initial, &dir, &store);
        let mut entry = new_entry();
        entry.direct = true;
        entry.host = "example.org".into();
        entries::save(&saved.path, std::slice::from_ref(&entry)).unwrap();
        persist_trust(Some(&saved), &entry, Some(reason));

        for later in [Failure::Offline, Failure::Key] {
            let restarted = RemoteState::default();
            let saved = devices(&restarted, &dir, &store);
            let entry = saved.read().unwrap().remove(0);
            restarted.direct.restore_block(&entry);
            assert!(restarted.direct.needs_pairing(&entry.id));
            assert_eq!(
                restarted.direct.denied(&entry.id),
                super::super::ConnectOutcome::DirectFailed {
                    reason,
                    ssh_fallback: false,
                }
            );
            restarted.direct.dialing(&entry.id);
            persist_trust(Some(&saved), &entry, Some(later));
            assert_eq!(
                restarted.direct.failed(&entry, later),
                super::super::ConnectOutcome::DirectFailed {
                    reason: later,
                    ssh_fallback: false,
                }
            );
            assert!(!restarted.direct.allow_ssh(&entry.id));
        }

        let blocked = saved.read().unwrap().remove(0);
        persist_trust(Some(&saved), &blocked, None);
        let restarted = RemoteState::default();
        let verified = devices(&restarted, &dir, &store).read().unwrap().remove(0);
        restarted.direct.restore_block(&verified);
        assert!(!restarted.direct.needs_pairing(&verified.id));
        assert!(matches!(
            restarted.direct.failed(&verified, Failure::Offline),
            super::super::ConnectOutcome::DirectFailed {
                ssh_fallback: true,
                ..
            }
        ));
    }
}
