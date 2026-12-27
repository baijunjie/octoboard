use super::*;
use crate::coordinator::accounts::set_account_disabled;
use crate::coordinator::launch::stop_process;
use crate::coordinator::launch::LaunchEdit;
use crate::coordinator::restart::keep_what_a_failed_restart_carried;
use crate::coordinator::test_support::{
    archive_during_relaunch, bound_session, shell_env, status_of, temp_dir,
};
use crate::protocol::{
    error_code, Account, AgentId, Event, Role, Session, SessionKind, SessionStatus,
};
use crate::session::term;
use crate::test_support::code_of;
use crate::test_support::{
    bare_session, fake_live_session, hub_session, idle_stand_in, project_session,
    workspace_with_project_and_accounts,
};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// A switch onto a disabled account is refused before anything is recorded or stopped.
#[tokio::test]
async fn a_switch_onto_a_disabled_account_is_refused() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-disabled");
    state
        .store
        .insert_session(&project_session(
            "s",
            AgentId::CLAUDE,
            SessionStatus::Interrupted,
        ))
        .unwrap();
    set_account_disabled(&state, AgentId::CLAUDE, Some("claude-a"), true).unwrap();

    let err = switch_session_account(
        &state,
        "s",
        Some(Some("claude-a".to_string())),
        None,
        shell_env(&dir),
    )
    .await
    .expect_err("refused");
    assert_eq!(code_of(&err), error_code::ACCOUNT_DISABLED);
    let after = state.store.get_session("s").unwrap().unwrap();
    assert_eq!(after.account_id, None);
    assert_eq!(after.status, SessionStatus::Interrupted);
}

/// An explicit switch relaunches the session on the chosen account even at its usage limit.
#[tokio::test]
async fn an_explicit_switch_can_use_an_account_whose_quota_is_used_up() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-used-up");
    let mut project = state.store.require_project("project-1").unwrap();
    project.path = dir.to_string_lossy().into_owned();
    state.store.update_project(&project).unwrap();
    state
        .store
        .insert_session(&project_session(
            "s",
            AgentId::CLAUDE,
            SessionStatus::Interrupted,
        ))
        .unwrap();
    let account_dir = state
        .store
        .account_dir(&Some("claude-a".to_string()))
        .unwrap()
        .unwrap();
    state.account_quotas.hold_in_dir_for_test(
        &crate::protocol::AccountQuota {
            reset_credits: None,
            agent: AgentId::CLAUDE,
            account: Some("claude-a".to_string()),
            fetched_at: 1,
            plan: None,
            email: None,
            windows: vec![crate::protocol::QuotaWindow {
                kind: crate::protocol::QuotaWindowKind::Weekly,
                label: None,
                used_percent: 100.0,
                resets_at: None,
                window_minutes: None,
            }],
            unavailable: None,
        },
        &account_dir,
    );

    std::fs::create_dir_all(&account_dir).unwrap();
    let (started, launches) = (Default::default(), Default::default());
    switch_session_account_with(
        &state,
        "s",
        Some(Some("claude-a".to_string())),
        None,
        None,
        LaunchEdit::default(),
        shell_env(&dir),
        crate::test_support::stand_in_launch(&started, &launches, || {}),
    )
    .await
    .expect("switched onto the chosen account");

    let after = state.session_record("s").unwrap();
    assert_eq!(after.account_id.as_deref(), Some("claude-a"));
    assert_eq!(after.config_dir.as_deref(), Some(account_dir.as_str()));
    assert_eq!(launches.lock().unwrap().len(), 1);
    stop_process(&state, state.live_session("s").expect("relaunched"))
        .await
        .unwrap();
}

/// Every refusal that can be told before the process is ended names its reason and records
/// nothing: the session keeps its account, its directory and its status, and a Grok home that
/// was never initialized is not given a `sessions/` directory by the refused attempt.
#[tokio::test]
async fn a_refused_switch_records_nothing() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-refused");
    std::fs::create_dir_all(dir.join("grok-a")).unwrap();

    // (what is refused, the session, the request's account, the code it is refused with)
    let archived = project_session("s", AgentId::CLAUDE, SessionStatus::Archived);
    let mut with_conversation = project_session("s", AgentId::CLAUDE, SessionStatus::Interrupted);
    with_conversation.has_conversation = true;
    with_conversation.agent_session_id = Some("a0000000-0000-4000-8000-000000000001".to_string());
    let cases = [
        (
            "an account that does not exist",
            project_session("s", AgentId::CLAUDE, SessionStatus::Interrupted),
            Some(Some("nope".to_string())),
            error_code::UNKNOWN_ACCOUNT,
        ),
        (
            "another agent's account",
            project_session("s", AgentId::CLAUDE, SessionStatus::Interrupted),
            Some(Some("codex-a".to_string())),
            error_code::UNKNOWN_ACCOUNT,
        ),
        (
            "the account it is on",
            project_session("s", AgentId::CLAUDE, SessionStatus::Interrupted),
            Some(None),
            error_code::SESSION_ALREADY_ON_ACCOUNT,
        ),
        (
            "no account named at all",
            project_session("s", AgentId::CLAUDE, SessionStatus::Interrupted),
            None,
            error_code::FIELD_REQUIRED,
        ),
        (
            "an archived session",
            archived,
            Some(Some("claude-a".to_string())),
            error_code::SESSION_ARCHIVED,
        ),
        (
            "a conversation that is not in its account",
            with_conversation,
            Some(Some("claude-a".to_string())),
            error_code::CONVERSATION_NOT_FOUND,
        ),
        (
            "a Grok home that was never initialized",
            project_session("s", AgentId::GROK, SessionStatus::Interrupted),
            Some(Some("grok-a".to_string())),
            crate::protocol::Code::of_provider(crate::providers::grok::HOME_NOT_INITIALIZED),
        ),
    ];
    for (why, session, account, code) in cases {
        state.store.delete_session("s").unwrap();
        state.store.insert_session(&session).unwrap();

        let err = switch_session_account(&state, "s", account, None, shell_env(&dir))
            .await
            .expect_err(why);
        assert_eq!(code_of(&err), code, "{why}");

        let after = state.store.get_session("s").unwrap().unwrap();
        assert_eq!(after.account_id, session.account_id, "{why}");
        assert_eq!(after.config_dir, session.config_dir, "{why}");
        assert_eq!(after.status, session.status, "{why}");
    }
    assert!(!dir.join("grok-a/sessions").exists());
    assert!(!dir.join("claude-a").exists());

    // A launch, resume or switch of the session under way refuses another switch of it.
    state.store.delete_session("s").unwrap();
    state
        .store
        .insert_session(&project_session(
            "s",
            AgentId::CLAUDE,
            SessionStatus::Interrupted,
        ))
        .unwrap();
    let claim = state.begin_launch("s").unwrap();
    let err = switch_session_account(
        &state,
        "s",
        Some(Some("claude-a".to_string())),
        None,
        shell_env(&dir),
    )
    .await
    .expect_err("launching");
    assert_eq!(code_of(&err), error_code::SESSION_ALREADY_STARTING);
    drop(claim);
}

/// The ownership an owner's tool checked before the switch claimed the session is checked again
/// under the claim: a session handed to another owner meanwhile is refused and left alone.
#[tokio::test]
async fn a_session_handed_to_another_owner_meanwhile_is_not_switched() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-handed-over");
    let mut worker = bound_session("worker", SessionStatus::Idle, "hub");
    worker.has_conversation = true;
    state.store.insert_session(&worker).unwrap();
    let live = idle_stand_in("worker");
    state.register_live(live.clone());
    crate::coordinator::exit_watch::watch_exit(&state, live.clone());

    let err = switch_session_account_with(
        &state,
        "worker",
        Some(Some("claude-a".to_string())),
        Some("other-hub"),
        None,
        LaunchEdit::default(),
        shell_env(&dir),
        |_| panic!("a refused switch launches nothing"),
    )
    .await
    .expect_err("no longer the asker's");

    assert!(err.to_string().contains("no longer yours"), "{err}");
    assert!(!live.poll_exit(), "the process was left running");
    let after = state.store.get_session("worker").unwrap().unwrap();
    assert_eq!(after.status, SessionStatus::Idle);
    assert_eq!((after.account_id, after.config_dir), (None, None));
}

/// A clean-up run refuses an account switch before anything is done for it: the session is not
/// shown as switching, nothing is published, and its process runs on.
#[tokio::test]
async fn a_clean_up_run_refuses_a_switch_before_the_session_is_shown_as_switching() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-clean-up-run");
    let mut worker = bound_session("worker", SessionStatus::Idle, "hub");
    worker.has_conversation = true;
    state.store.insert_session(&worker).unwrap();
    let live = idle_stand_in("worker");
    state.register_live(live.clone());
    crate::coordinator::exit_watch::watch_exit(&state, live.clone());
    state.set_clean_up_run();
    let mut events = state.subscribe();

    let err = switch_session_account_with(
        &state,
        "worker",
        Some(Some("claude-a".to_string())),
        Some("hub"),
        None,
        LaunchEdit::default(),
        shell_env(&dir),
        |_| panic!("a refused switch launches nothing"),
    )
    .await
    .expect_err("a clean-up run");

    assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN);
    assert!(
        format!("{err:#}").contains("so it starts no agent"),
        "{err:#}"
    );
    assert!(events.try_recv().is_err(), "something was published");
    assert!(!live.poll_exit(), "the process was left running");
    let after = state.store.get_session("worker").unwrap().unwrap();
    assert_eq!(after.status, SessionStatus::Idle);
    assert_eq!((after.account_id, after.config_dir), (None, None));
}

/// The default account resolves from one shell snapshot, taken once, and that same snapshot is
/// what the relaunch is handed; an account with a directory of its own needs none. A session
/// with no conversation has nothing to relocate whichever side is the default.
#[test]
fn the_default_account_is_resolved_once_for_the_copy_and_the_relaunch() {
    let dir = temp_dir("switch-prepare");
    let default_dir = dir.join("default-claude");
    let record = default_dir.join("projects/slug/a0000000-0000-4000-8000-000000000001.jsonl");
    std::fs::create_dir_all(record.parent().unwrap()).unwrap();
    std::fs::write(&record, "conversation").unwrap();
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let snapshot = || {
        calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(HashMap::from([(
            "CLAUDE_CONFIG_DIR".to_string(),
            default_dir.to_string_lossy().into_owned(),
        )]))
    };
    let target = dir.join("claude-a").to_string_lossy().into_owned();

    let plan = prepare_switch(
        AgentId::CLAUDE,
        Some("a0000000-0000-4000-8000-000000000001"),
        None,
        Some(&target),
        snapshot,
    )
    .unwrap();
    let relocation = plan.relocation.expect("a conversation to relocate");
    assert_eq!(
        relocation,
        Relocation {
            from: default_dir.clone(),
            to: PathBuf::from(&target),
            record: PathBuf::from("projects/slug/a0000000-0000-4000-8000-000000000001.jsonl"),
            agent_session_id: "a0000000-0000-4000-8000-000000000001".to_owned(),
        }
    );
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert_eq!(
        plan.shell_env.expect("kept for the relaunch").vars["CLAUDE_CONFIG_DIR"],
        default_dir.to_string_lossy()
    );

    // Both sides pinned: no default to resolve, so no snapshot.
    let plan = prepare_switch(AgentId::CLAUDE, None, Some(&target), Some(&target), || {
        panic!("no snapshot needed")
    })
    .unwrap();
    assert!(plan.shell_env.is_none() && plan.relocation.is_none());

    // The default account as the target, for a session with no conversation: still one
    // snapshot, for the launch, and nothing to copy.
    let plan = prepare_switch(AgentId::CLAUDE, None, Some(&target), None, snapshot).unwrap();
    assert!(plan.shell_env.is_some() && plan.relocation.is_none());
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
}

/// A snapshot that cannot be taken never refuses a switch: it is planned on a fallback
/// environment, which the relaunch then tells (`shell_environment_unavailable`), with the
/// snapshot's failure kept as it was.
#[test]
fn a_switch_whose_snapshot_fails_is_planned_on_a_fallback_environment() {
    let dir = temp_dir("switch-prepare-fallback");
    let target = dir.join("claude-a").to_string_lossy().into_owned();

    let plan = prepare_switch(AgentId::CLAUDE, None, Some(&target), None, || {
        Err(crate::protocol::CodedError::raised(
            error_code::SHELL_ENVIRONMENT_TIMEOUT,
            "the shell took too long",
            &[("timeout", "10s")],
        ))
    })
    .expect("planned");

    let launch_env = plan.shell_env.expect("kept for the relaunch");
    let fallback = launch_env
        .fallback
        .expect("the fallback is kept to be told");
    assert_eq!(fallback.failure.code, error_code::SHELL_ENVIRONMENT_TIMEOUT);
    assert!(fallback.detail().contains("the shell took too long"));
    assert!(plan.relocation.is_none());
}

/// A Codex session whose rollout Codex has compressed is planned for the copy under its
/// `.jsonl.zst` name.
#[test]
fn a_compressed_codex_rollout_is_planned_for_a_switch() {
    const THREAD: &str = "019a0000-0000-7000-8000-000000000001";
    let dir = temp_dir("switch-prepare-compressed");
    let (source, target) = (dir.join("codex-a"), dir.join("codex-b"));
    let record = format!("sessions/2026/10/01/rollout-2026-10-01T01-02-03-{THREAD}.jsonl.zst");
    std::fs::create_dir_all(source.join(&record).parent().unwrap()).unwrap();
    std::fs::write(source.join(&record), "bytes").unwrap();
    let (source_dir, target_dir) = (source.to_string_lossy(), target.to_string_lossy());
    let plan = |id| {
        prepare_switch(
            AgentId::CODEX,
            Some(id),
            Some(&source_dir),
            Some(&target_dir),
            // Both accounts are pinned, yet a Codex switch snapshots the environment: it says
            // where the target keeps its database.
            || {
                Ok(HashMap::from([(
                    "CODEX_SQLITE_HOME".to_owned(),
                    "db".to_owned(),
                )]))
            },
        )
    };

    let planned = plan(THREAD).unwrap();
    assert_eq!(
        planned.relocation,
        Some(Relocation {
            from: source,
            to: target,
            record: PathBuf::from(&record),
            agent_session_id: THREAD.to_owned(),
        })
    );
    assert_eq!(planned.shell_env.unwrap().vars["CODEX_SQLITE_HOME"], "db");
}

/// A Codex session switched onto a non-default account is relaunched keeping its MCP OAuth tokens
/// in that account's own home; one switched onto the default account is not, as its home is the
/// one Codex itself uses.
#[tokio::test(flavor = "multi_thread")]
async fn a_codex_switch_keeps_mcp_tokens_in_a_non_default_accounts_home_only() {
    use crate::test_support::{stand_in_launch, Launched, StandIn};
    for (case, account) in [("account", Some("codex-a")), ("default", None)] {
        let (state, dir) =
            workspace_with_project_and_accounts(&format!("coordinator-switch-codex-store-{case}"));
        std::fs::create_dir_all(dir.join("no-such-project")).unwrap();
        let home = dir.join("default-codex");
        // The session comes from the other side of the switch: the default account's home for a
        // switch onto an account, the account's for one onto the default account.
        let source = if account.is_some() {
            home.clone()
        } else {
            dir.join("codex-a")
        };
        let id = "019a0000-0000-7000-8000-000000000001";
        crate::test_support::codex_chain(&source, id, false);
        std::fs::create_dir_all(dir.join("codex-a")).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let mut codex = project_session("codex", AgentId::CODEX, SessionStatus::Interrupted);
        codex.has_conversation = true;
        codex.agent_session_id = Some(id.to_string());
        if account.is_none() {
            codex.account_id = Some("codex-a".to_string());
            codex.config_dir = Some(source.to_string_lossy().into_owned());
        }
        state.store.insert_session(&codex).unwrap();
        let env = HashMap::from([(
            "CODEX_HOME".to_string(),
            home.to_string_lossy().into_owned(),
        )]);
        let started = Arc::new(std::sync::Mutex::new(Vec::<StandIn>::new()));
        let launches = Arc::new(std::sync::Mutex::new(Vec::<Launched>::new()));
        let requested = Arc::new(std::sync::Mutex::new(Vec::new()));
        let launch = stand_in_launch(&started, &launches, || {});
        let seen = requested.clone();

        switch_session_account_with(
            &state,
            "codex",
            Some(account.map(str::to_string)),
            None,
            None,
            LaunchEdit::default(),
            move || Ok(env),
            move |request: term::LaunchRequest| {
                seen.lock().unwrap().push((
                    request.agent,
                    request.config_dir.clone(),
                    crate::adapter::tests::codex_file_credential_overrides(
                        request.config_dir.as_deref(),
                        request.resume_agent_session_id.as_deref(),
                    ),
                ));
                launch(request)
            },
        )
        .await
        .unwrap();

        let expected = account.map(|_| dir.join("codex-a"));
        let requested = requested.lock().unwrap().clone();
        assert_eq!(
            requested,
            [(AgentId::CODEX, expected, usize::from(account.is_some()))],
            "{case}"
        );
        stop_process(&state, state.live_session("codex").expect("relaunched"))
            .await
            .unwrap();
    }
}

/// A relaunch that is refused after the conversation was copied and the account recorded puts
/// the account back, leaves the session interrupted rather than archived, and leaves the
/// conversation in the account it came from as well as the one it was copied to. The
/// switched session here is a live hub session, whose process is ended on the way: the
/// session bound to it is not touched, which is what keeps a switch from ever being an
/// archive.
#[tokio::test]
async fn a_switch_whose_relaunch_fails_is_back_on_its_account_and_archives_nothing() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-relaunch-refused");
    let source = dir.join("default-claude");
    let record = "projects/slug/a0000000-0000-4000-8000-000000000001.jsonl";
    std::fs::create_dir_all(source.join(record).parent().unwrap()).unwrap();
    std::fs::write(source.join(record), "conversation").unwrap();

    let mut hub = bare_session("hub", SessionKind::Hub);
    hub.has_conversation = true;
    hub.agent_session_id = Some("a0000000-0000-4000-8000-000000000001".to_string());
    hub.status = SessionStatus::Working;
    state.store.insert_session(&hub).unwrap();
    let mut bound = project_session("bound", AgentId::CLAUDE, SessionStatus::Interrupted);
    bound.bound_to = Some("hub".to_string());
    bound.role = Role::Worker;
    state.store.insert_session(&bound).unwrap();
    let live = idle_stand_in("hub");
    state.register_live(live.clone());
    crate::coordinator::exit_watch::watch_exit(&state, live.clone());

    let err = switch_session_account(
        &state,
        "hub",
        Some(Some("claude-a".into())),
        None,
        shell_env(&dir),
    )
    .await
    .expect_err("the workspace's working directory does not exist");
    assert_eq!(code_of(&err), error_code::DIRECTORY_UNREACHABLE);

    assert!(live.poll_exit(), "its process was ended");
    let after = state.store.get_session("hub").unwrap().unwrap();
    assert_eq!(after.status, SessionStatus::Interrupted);
    assert_eq!((after.account_id, after.config_dir), (None, None));
    assert_eq!(
        state.store.get_session("bound").unwrap().unwrap().status,
        SessionStatus::Interrupted
    );
    assert!(source.join(record).exists(), "copied, not moved");
    assert_eq!(
        std::fs::read_to_string(dir.join("claude-a").join(record)).unwrap(),
        "conversation"
    );
}

/// A switch of a reverted Codex thread carries the whole chain into the target and points the
/// target's database row of the thread, which would otherwise name an older head, at the head;
/// a target whose database cannot be updated fails the switch before any relaunch and leaves
/// the session on its account.
#[tokio::test]
async fn a_codex_switch_carries_the_chain_and_repoints_the_targets_stale_row() {
    use rusqlite::Connection;
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-codex-chain");
    let (source, target) = (dir.join("codex-old"), dir.join("codex-a"));
    let broken = dir.join("codex-b");
    state
        .store
        .insert_account(&Account {
            id: "codex-b".to_string(),
            agent: AgentId::CODEX,
            name: "codex-b".to_string(),
            config_dir: broken.to_string_lossy().into_owned(),
            share_default_config: false,
            share_default_config_incomplete: false,
            disabled: false,
            versions: Default::default(),
        })
        .unwrap();
    let id = "019a0000-0000-7000-8000-000000000001";
    let chain = crate::test_support::codex_chain(&source, id, false);
    std::fs::create_dir_all(&target).unwrap();
    std::fs::create_dir_all(&broken).unwrap();
    std::fs::write(
        broken.join("state_5.sqlite"),
        "not a database at all, but long",
    )
    .unwrap();
    let database = target.join("state_5.sqlite");
    Connection::open(&database)
        .unwrap()
        .execute_batch(&format!(
            "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT);
                 INSERT INTO threads VALUES ('{id}', 'older head');"
        ))
        .unwrap();
    let mut codex = project_session("codex", AgentId::CODEX, SessionStatus::Idle);
    codex.has_conversation = true;
    codex.agent_session_id = Some(id.to_string());
    codex.config_dir = Some(source.to_string_lossy().into_owned());
    state.store.insert_session(&codex).unwrap();
    let live = idle_stand_in("codex");
    state.register_live(live.clone());
    crate::coordinator::exit_watch::watch_exit(&state, live.clone());
    let switch = |account: &str| {
        switch_session_account(
            &state,
            "codex",
            Some(Some(account.into())),
            None,
            shell_env(&dir),
        )
    };

    let err = switch("codex-b")
        .await
        .expect_err("the target's database is no database");
    assert_eq!(code_of(&err), error_code::RELOCATION_FAILED);
    assert!(live.poll_exit(), "its process was ended");
    assert!(
        state.live_session("codex").is_none(),
        "nothing was relaunched"
    );
    let after = state.store.get_session("codex").unwrap().unwrap();
    assert_eq!(after.status, SessionStatus::Interrupted);
    assert_eq!(after.config_dir, codex.config_dir, "left on its account");
    assert!(after.account_id.is_none());

    // The relaunch is refused here for the missing project directory, after the copy.
    let err = switch("codex-a")
        .await
        .expect_err("the project directory does not exist");
    assert_eq!(code_of(&err), error_code::DIRECTORY_UNREACHABLE);
    let named: String = Connection::open(&database)
        .unwrap()
        .query_row("SELECT rollout_path FROM threads", [], |row| row.get(0))
        .unwrap();
    assert_eq!(
        Path::new(&named),
        target.join(chain.head.strip_prefix(&source).unwrap())
    );
    for file in chain.all() {
        let relative = file.strip_prefix(&source).unwrap();
        assert!(
            target.join(relative).is_file(),
            "{relative:?} was not carried"
        );
    }
}

/// The other half of the seam: ending a hub session's process for a switch is not refused
/// because sessions bound to it are running. That refusal belongs to archiving alone, so a
/// switch of a hub session with a working bound session goes on to the relaunch, which
/// fails here only on the missing working directory, and leaves the bound session running.
#[tokio::test]
async fn a_switch_is_not_refused_for_a_running_bound_session() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-running-bound");
    state
        .store
        .insert_session(&hub_session("hub", SessionStatus::Working))
        .unwrap();
    state
        .store
        .insert_session(&bound_session("worker", SessionStatus::Working, "hub"))
        .unwrap();
    let hub = idle_stand_in("hub");
    let worker = idle_stand_in("worker");
    state.register_live(hub.clone());
    crate::coordinator::exit_watch::watch_exit(&state, hub.clone());
    state.register_live(worker.clone());

    let err = switch_session_account(
        &state,
        "hub",
        Some(Some("claude-a".into())),
        None,
        shell_env(&dir),
    )
    .await
    .expect_err("the workspace's working directory does not exist");

    assert_eq!(code_of(&err), error_code::DIRECTORY_UNREACHABLE);
    assert!(hub.poll_exit(), "its process was ended");
    assert!(!worker.poll_exit(), "the bound session was left running");
    assert_eq!(status_of(&state, "worker"), Some(SessionStatus::Working));
}

/// A switched session whose relaunched process ended at once is broadcast interrupted on its
/// old account before the switch returns its error, and nothing the exit watcher publishes
/// afterwards puts the new account back in a client's copy.
#[tokio::test]
async fn a_switch_that_did_not_come_up_is_restored_before_it_returns() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-switch-restored-first");
    let before = project_session("s", AgentId::CLAUDE, SessionStatus::Interrupted);
    state.store.insert_session(&before).unwrap();
    state
        .set_session_account("s", Some("claude-a"), Some("/elsewhere"))
        .unwrap();
    state
        .store
        .update_session(&Session {
            status: SessionStatus::Idle,
            ..before.clone()
        })
        .unwrap();
    let mut events = state.subscribe();
    let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "exit 1");
    state.register_live(live.clone());
    crate::coordinator::exit_watch::watch_exit(&state, live.clone());

    put_back_once_down(&state, &before).await;

    let mut last = None;
    while let Ok(event) = events.try_recv() {
        if let Event::SessionUpserted { session } = event {
            last = Some(session);
        }
    }
    let last = last.expect("the session was published");
    assert_eq!(last.status, SessionStatus::Interrupted);
    assert_eq!((last.account_id, last.config_dir), (None, None));
}

/// The claim a switch holds outlives the relaunched process being registered as live, and it
/// outlives that process's exit: while the come-up verdict is pending and the account is put
/// back, a resume (what the terminal's Resume button asks for) and a second switch are both
/// refused.
#[tokio::test]
async fn a_switch_claim_is_held_after_the_relaunched_process_is_live_and_after_it_exits() {
    let (state, _dir) = crate::test_support::app_state("coordinator-switch-claim");
    let claim = state.begin_switch("s").unwrap();
    let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "exit 1");
    state.register_live(live.clone());
    crate::coordinator::exit_watch::watch_exit(&state, live.clone());
    let deadline = Instant::now() + crate::test_support::PATIENCE;
    while state.live_session("s").is_some() {
        assert!(Instant::now() < deadline, "the exit was never seen");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    for refused in [state.begin_launch("s"), state.begin_switch("s")] {
        let err = refused.err().expect("still claimed");
        assert_eq!(code_of(&err), error_code::SESSION_ALREADY_STARTING);
    }
    drop(claim);
    assert!(state.begin_launch("s").is_ok());
}

/// Clients are shown a session as switching its account for as long as the switch's claim
/// lasts, and the other claims on a session do not show as one.
#[tokio::test]
async fn a_session_shows_as_switching_its_account_while_the_switch_holds_it() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-switch-shown");
    state
        .store
        .insert_session(&project_session("s", AgentId::CLAUDE, SessionStatus::Idle))
        .unwrap();
    let mut events = state.subscribe();
    let shown = |events: &mut tokio::sync::broadcast::Receiver<Event>| {
        let mut last = None;
        while let Ok(event) = events.try_recv() {
            if let Event::SessionUpserted { session } = event {
                last = Some(session.switching_account);
            }
        }
        last
    };

    let claim = state.begin_account_switch("s", false).unwrap();
    assert!(state.is_switching_account("s"));
    assert!(
        state
            .wire_session(state.session_record("s").unwrap())
            .switching_account
    );
    assert_eq!(shown(&mut events), Some(true));
    drop(claim);
    assert!(!state.is_switching_account("s"));
    assert_eq!(shown(&mut events), Some(false));

    let claim = state.begin_switch("s").unwrap();
    assert!(
        !state
            .wire_session(state.session_record("s").unwrap())
            .switching_account
    );
    drop(claim);
}

#[tokio::test]
async fn an_archive_during_account_switch_ends_a_late_process_and_survives_a_late_failure() {
    archive_during_relaunch(true, true).await;
    archive_during_relaunch(true, false).await;
}

/// What the switched session's process started is carried over to its relaunch on the new
/// account and keeps running, listed under the session; the relaunched process stops it
/// when it ends.
#[tokio::test(flavor = "multi_thread")]
async fn a_switch_carries_what_the_process_started_over_to_the_relaunch() {
    use crate::test_support::{stand_in_launch, Launched, StandIn};
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-carry-over");
    std::fs::create_dir_all(dir.join("claude-a")).unwrap();
    state
        .store
        .insert_session(&project_session("s", AgentId::CLAUDE, SessionStatus::Idle))
        .unwrap();
    let (first, child) = crate::test_support::running_leaving_one(&state, &dir, "s");
    let _guard = crate::test_support::KillOnDrop(vec![child]);
    let started = Arc::new(std::sync::Mutex::new(Vec::<StandIn>::new()));
    let launches = Arc::new(std::sync::Mutex::new(Vec::<Launched>::new()));

    switch_session_account_with(
        &state,
        "s",
        Some(Some("claude-a".to_string())),
        None,
        None,
        LaunchEdit::default(),
        || Ok(HashMap::new()),
        stand_in_launch(&started, &launches, || {}),
    )
    .await
    .unwrap();

    let relaunched = state.live_session("s").expect("relaunched");
    assert_ne!(relaunched.launch_id, first.launch_id);
    state.process_ledger.tick_now();
    assert!(
        crate::test_support::is_running(child),
        "stopped with the process switched away from"
    );
    let trees = state
        .process_ledger
        .trees_of_sessions(&["s".to_string()], Duration::ZERO);
    assert_eq!(trees.len(), 1, "{trees:?}");
    assert!(trees[0].id.starts_with(&format!("{child}:")));

    stop_process(&state, relaunched).await.unwrap();
    assert!(
        crate::test_support::stops_running(&state, child).await,
        "kept running past the relaunch"
    );
}

/// What a hold for the usage limit kept back is not lost with the process a switch ends: it is
/// written into the relaunched one, which no such hold holds.
#[tokio::test(flavor = "multi_thread")]
async fn a_switch_writes_what_a_usage_limit_held_into_the_relaunched_process() {
    use crate::test_support::{stand_in_launch, Launched, StandIn};
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-usage-limit-queue");
    std::fs::create_dir_all(dir.join("claude-a")).unwrap();
    state
        .store
        .insert_session(&project_session("s", AgentId::CLAUDE, SessionStatus::Idle))
        .unwrap();
    let first = crate::test_support::running(&state, "s");
    crate::coordinator::exit_watch::watch_exit(&state, first.clone());
    let judgement = first.usage_limit.begin_judging(1);
    first.usage_limit.judged(judgement, true);
    state.queue_message("s", "held-for-the-limit");
    assert_eq!(
        state.flush_outbox("s", SessionStatus::Idle),
        crate::messaging::outbox::Drain::HeldForUsageLimit
    );
    let started = Arc::new(std::sync::Mutex::new(Vec::<StandIn>::new()));
    let launches = Arc::new(std::sync::Mutex::new(Vec::<Launched>::new()));

    let grant = octoboard_direct::CancellationToken::new();
    let paired = state.for_grant(grant.clone());
    switch_session_account_with(
        &paired,
        "s",
        Some(Some("claude-a".to_string())),
        None,
        None,
        LaunchEdit::default(),
        || Ok(HashMap::new()),
        stand_in_launch(&started, &launches, move || grant.cancel()),
    )
    .await
    .unwrap();

    assert!(paired.store.check_grant().is_err());
    let record = state.session_record("s").unwrap();
    assert_eq!(record.account_id.as_deref(), Some("claude-a"));
    assert_ne!(record.status, SessionStatus::Interrupted);
    let relaunched = state.live_session("s").expect("relaunched");
    assert!(!relaunched.usage_limit.holds());
    let heard = crate::test_support::output_containing(&relaunched, "held-for-the-limit");
    assert!(heard.contains("held-for-the-limit"), "{heard}");
    assert!(!String::from_utf8_lossy(&first.recent_output(8 * 1024)).contains("held-for-the-limit"));
    stop_process(&state, relaunched).await.unwrap();
}

/// A session whose switch ended some of the trees it had running is told which, as a notice, when
/// the switch does not continue its turn; one that kept all of them is told nothing.
#[tokio::test(flavor = "multi_thread")]
async fn a_switch_tells_the_session_which_trees_it_ended() {
    use crate::test_support::{stand_in_launch, Launched, StandIn};
    for (case, some_end) in [("ended", true), ("kept", false)] {
        let (state, dir) =
            workspace_with_project_and_accounts(&format!("coordinator-switch-told-{case}"));
        std::fs::create_dir_all(dir.join("claude-a")).unwrap();
        state
            .store
            .insert_session(&project_session("s", AgentId::CLAUDE, SessionStatus::Idle))
            .unwrap();
        let (_first, survivor, doomed) = if some_end {
            crate::test_support::running_leaving_two(&state, &dir, "s")
        } else {
            let (first, child) = crate::test_support::running_leaving_one(&state, &dir, "s");
            (first, child, child)
        };
        let _guard = crate::test_support::KillOnDrop(vec![survivor, doomed]);
        let started = Arc::new(std::sync::Mutex::new(Vec::<StandIn>::new()));
        let launches = Arc::new(std::sync::Mutex::new(Vec::<Launched>::new()));

        switch_session_account_with(
            &state,
            "s",
            Some(Some("claude-a".to_string())),
            None,
            None,
            LaunchEdit::default(),
            || Ok(HashMap::new()),
            stand_in_launch(&started, &launches, || {}),
        )
        .await
        .unwrap();

        let relaunched = state.live_session("s").expect("relaunched");
        let heard = crate::test_support::heard_after_marker(&state, &relaunched);
        if !some_end {
            assert!(!heard.contains("The restart ended"), "{case}: {heard}");
        } else {
            assert!(
                heard.contains(&format!(
                    "The restart ended these processes you had started: `{}",
                    crate::test_support::doomed_command_starts()
                )),
                "{case}: {heard}"
            );
            assert!(
                !heard.contains(&crate::test_support::survivor_command_starts()),
                "{case}: {heard}"
            );
        }
        assert!(crate::test_support::is_running(survivor), "{case}");
        stop_process(&state, relaunched).await.unwrap();
    }
}

/// A switch that continues the turn the usage limit cut off puts what it ended in the prompt, and
/// writes no notice of its own; one that fails after ending the process says nothing of it.
#[tokio::test(flavor = "multi_thread")]
async fn a_continuing_switch_lists_what_it_ended_in_the_prompt_and_a_failing_one_says_nothing() {
    use crate::test_support::{stand_in_launch, Launched, StandIn};
    for fails in [false, true] {
        let (state, dir) =
            workspace_with_project_and_accounts(&format!("coordinator-switch-prompt-{fails}"));
        std::fs::create_dir_all(dir.join("claude-a")).unwrap();
        let record = dir
            .join("default-claude")
            .join("projects/slug/a0000000-0000-4000-8000-000000000001.jsonl");
        std::fs::create_dir_all(record.parent().unwrap()).unwrap();
        std::fs::write(
            &record,
            concat!(
                r#"{"type":"user","message":{"role":"user","content":"hello"}}"#,
                "\n",
                r#"{"type":"assistant","isApiErrorMessage":true,"error":"rate_limit","#,
                r#""apiError":"usage_limit_reached","message":{"role":"assistant","#,
                r#""stop_reason":"stop_sequence","content":[{"type":"text","text":"limit"}]}}"#,
                "\n"
            ),
        )
        .unwrap();
        state
            .store
            .insert_session(&Session {
                has_conversation: true,
                agent_session_id: Some("a0000000-0000-4000-8000-000000000001".to_string()),
                ..project_session("s", AgentId::CLAUDE, SessionStatus::Idle)
            })
            .unwrap();
        let (_first, survivor, doomed) =
            crate::test_support::running_leaving_two(&state, &dir, "s");
        let _guard = crate::test_support::KillOnDrop(vec![survivor, doomed]);
        let started = Arc::new(std::sync::Mutex::new(Vec::<StandIn>::new()));
        let launches = Arc::new(std::sync::Mutex::new(Vec::<Launched>::new()));
        let launched = launches.clone();
        let launch = stand_in_launch(&started, &launches, || {});
        let launch = move |request: term::LaunchRequest| {
            if fails {
                anyhow::bail!("the agent could not be started");
            }
            launch(request)
        };

        let switched = switch_session_account_with(
            &state,
            "s",
            Some(Some("claude-a".to_string())),
            None,
            None,
            LaunchEdit::default(),
            crate::coordinator::test_support::shell_env(&dir),
            launch,
        )
        .await;

        if fails {
            switched.expect_err("the relaunch failed");
            assert!(launched.lock().unwrap().is_empty());
            assert!(state.store.kept_messages("s").unwrap().is_empty());
            continue;
        }
        assert!(switched.unwrap(), "continued");
        let prompt = launched.lock().unwrap()[0].2.clone().expect("a prompt");
        assert!(
            prompt.starts_with(&format!(
                "Message from Octoboard: your session was restarted. The restart ended these \
                 processes you had started: `{}",
                crate::test_support::doomed_command_starts()
            )),
            "{prompt}"
        );
        assert!(
            prompt.ends_with(crate::messaging::texts::CONTINUE_AFTER_NOTICE),
            "{prompt}"
        );
        let relaunched = state.live_session("s").expect("relaunched");
        let heard = crate::test_support::heard_after_marker(&state, &relaunched);
        assert_eq!(heard.matches("The restart ended").count(), 0, "{heard}");
        stop_process(&state, relaunched).await.unwrap();
    }
}

/// A switch that fails once it has ended the session's process — its relaunch does not start,
/// or starts and ends at once — leaves the session interrupted, and what its process had
/// started running and kept for the user among its project's processes.
#[tokio::test(flavor = "multi_thread")]
async fn a_switch_that_fails_keeps_what_the_process_started_under_its_project() {
    for comes_up_and_dies in [false, true] {
        let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-carry-failed");
        std::fs::create_dir_all(dir.join("claude-a")).unwrap();
        state
            .store
            .insert_session(&project_session("s", AgentId::CLAUDE, SessionStatus::Idle))
            .unwrap();
        let (_first, child) = crate::test_support::running_leaving_one(&state, &dir, "s");
        let _guard = crate::test_support::KillOnDrop(vec![child]);
        let started = Arc::new(std::sync::Mutex::new(
            Vec::<crate::test_support::StandIn>::new(),
        ));
        let kept_alive = started.clone();
        let launch = move |request: term::LaunchRequest| {
            if !comes_up_and_dies {
                anyhow::bail!("the agent could not be started");
            }
            let live = crate::test_support::tagged_live_session(
                &request.session_id,
                request.agent,
                "exit 1",
                &request.process_tag,
            );
            let process = (*live).clone();
            kept_alive.lock().unwrap().push(live);
            Ok(term::Launch {
                session: process,
                agent_session_id: None,
                notices: Vec::new(),
                notices_at: 0,
                first_message: None,
                record_root: None,
                server_override_check: None,
                captured_environment: None,
            })
        };

        switch_session_account_with(
            &state,
            "s",
            Some(Some("claude-a".to_string())),
            None,
            None,
            LaunchEdit::default(),
            || Ok(HashMap::new()),
            launch,
        )
        .await
        .expect_err("the relaunch failed");

        assert_eq!(status_of(&state, "s"), Some(SessionStatus::Interrupted));
        state.process_ledger.tick_now();
        assert!(
            crate::test_support::is_running(child),
            "stopped with a failed switch ({comes_up_and_dies})"
        );
        let listed = state.process_ledger.trees_of_project(&[], "project-1", &[]);
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert!(listed[0].id.starts_with(&format!("{child}:")));
        assert!(listed[0].kept && listed[0].session_id.is_none());
    }
}

/// A process that had exited by itself before the switch is not the switch's doing, so when
/// the switch fails, what it had started is stopped as for any agent that exits on its own,
/// not kept under the project.
#[tokio::test(flavor = "multi_thread")]
async fn a_switch_that_fails_stops_what_a_process_that_had_exited_by_itself_started() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-exited-failed");
    std::fs::create_dir_all(dir.join("claude-a")).unwrap();
    state
        .store
        .insert_session(&project_session("s", AgentId::CLAUDE, SessionStatus::Idle))
        .unwrap();
    let (pid_file, go_file) = (dir.join("s-child"), dir.join("go"));
    #[cfg(unix)]
    let live = fake_live_session(
        "s",
        AgentId::CLAUDE,
        80,
        24,
        &format!(
            "/usr/bin/perl -MPOSIX -e 'POSIX::setsid(); {} exec \"/bin/sleep\", \"300\";' &\n\
             while [ ! -e {go} ]; do sleep 0.05; done\n\
             exit 0",
            crate::test_support::perl_write(&pid_file, "$$"),
            go = go_file.display()
        ),
    );
    #[cfg(windows)]
    let live = crate::test_support::stand_in_running_steps(
        "s",
        crate::test_support::fixture::Steps::new()
            .spawn(
                "sleep",
                crate::test_support::fixture::Steps::new()
                    .write_pid(&pid_file)
                    .sleep(300),
            )
            .wait_for(&go_file)
            .exit(),
    );
    state.register_live(live.clone());
    let child = crate::test_support::wait_for_pid(&pid_file);
    let _guard = crate::test_support::KillOnDrop(vec![child]);
    // The agent's shell is still there for this read, which attributes what it started.
    state.process_ledger.scan_before_ending();
    std::fs::write(&go_file, "").unwrap();
    let exited = live.clone();
    assert!(
        crate::test_support::within(crate::test_support::PATIENCE, move || exited.poll_exit())
            .await,
        "the process exits by itself"
    );
    // Still registered, as in the moment before the exit watcher deregisters it: the watcher
    // starts only once the switch holds the session's claim.
    let watched = live.clone();
    let watching = state.clone();
    let watcher = tokio::spawn(async move {
        let claimed = watching.clone();
        let switching = crate::test_support::within(crate::test_support::PATIENCE, move || {
            claimed.is_launching("s")
        })
        .await;
        assert!(switching, "the switch never took the session's claim");
        crate::coordinator::exit_watch::watch_exit(&watching, watched);
    });

    switch_session_account_with(
        &state,
        "s",
        Some(Some("claude-a".to_string())),
        None,
        None,
        LaunchEdit::default(),
        || Ok(HashMap::new()),
        |_| Err(anyhow::anyhow!("the agent could not be started")),
    )
    .await
    .expect_err("the relaunch failed");
    watcher.await.unwrap();

    assert!(
        crate::test_support::stops_running(&state, child).await,
        "kept past a switch that did not end the process"
    );
    assert!(state
        .process_ledger
        .trees_of_project(&[], "project-1", &[])
        .is_empty());
}

/// A session archived while its switch was under way keeps nothing either: what its process
/// had started is stopped, as an archive stops it.
#[tokio::test(flavor = "multi_thread")]
async fn what_a_switch_held_for_a_session_archived_meanwhile_is_stopped() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-archived");
    state
        .store
        .insert_session(&project_session(
            "s",
            AgentId::CLAUDE,
            SessionStatus::Archived,
        ))
        .unwrap();
    let (first, child) = crate::test_support::running_leaving_one(&state, &dir, "s");
    let _guard = crate::test_support::KillOnDrop(vec![child]);
    let ledger = &state.process_ledger;
    let held = ledger.hold_for_launch("s");
    ledger.mark_carry_over(&first.launch_id, "s");
    ledger.end_launch(&first.launch_id);
    assert!(crate::test_support::is_running(child));

    keep_what_a_failed_restart_carried(&state, "s", held);

    assert!(
        crate::test_support::stops_running(&state, child).await,
        "kept for an archived session"
    );
    assert!(ledger.trees_of_project(&[], "project-1", &[]).is_empty());
}

/// A hub session keeps nothing: what its process had started is stopped when its switch
/// fails, as an interrupted session's is.
#[tokio::test(flavor = "multi_thread")]
async fn a_hub_session_whose_switch_fails_stops_what_its_process_started() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-workspace-failed");
    std::fs::create_dir_all(dir.join("claude-a")).unwrap();
    state
        .store
        .insert_session(&hub_session("hub", SessionStatus::Idle))
        .unwrap();
    let (_first, child) = crate::test_support::running_leaving_one(&state, &dir, "hub");
    let _guard = crate::test_support::KillOnDrop(vec![child]);

    switch_session_account_with(
        &state,
        "hub",
        Some(Some("claude-a".to_string())),
        None,
        None,
        LaunchEdit::default(),
        || Ok(HashMap::new()),
        |_| Err(anyhow::anyhow!("the agent could not be started")),
    )
    .await
    .expect_err("the relaunch failed");

    assert!(
        crate::test_support::stops_running(&state, child).await,
        "kept running past the failed switch"
    );
}

#[tokio::test(start_paused = true)]
async fn compatibility_account_switch_reads_session_switches_into_its_launch() {
    use std::sync::Mutex;
    let (state, dir) = workspace_with_project_and_accounts("compatibility-account-switch");
    let mut project = state.store.require_project("project-1").unwrap();
    project.path = dir.to_string_lossy().into_owned();
    project.launch[AgentId::CODEX]
        .compatibility
        .insert("claude_compatibility".into(), false);
    state.store.update_project(&project).unwrap();
    std::fs::create_dir_all(dir.join("codex-a")).unwrap();
    let mut session = project_session("s", AgentId::CODEX, SessionStatus::Interrupted);
    session
        .compatibility
        .insert("claude_compatibility".into(), true);
    state.store.insert_session(&session).unwrap();
    let observed = Arc::new(Mutex::new(None));
    let seen = observed.clone();
    let result = switch_session_account_with(
        &state,
        "s",
        Some(Some("codex-a".into())),
        None,
        None,
        LaunchEdit::default(),
        || Ok(HashMap::new()),
        move |request| {
            *seen.lock().unwrap() = Some(request.settings.switch("claude_compatibility"));
            Err(anyhow::anyhow!("fixture stops before creating a process"))
        },
    )
    .await;
    assert!(result.is_err());
    assert_eq!(*observed.lock().unwrap(), Some(true));
    assert_eq!(
        state.session_record("s").unwrap().compatibility,
        session.compatibility
    );
}
