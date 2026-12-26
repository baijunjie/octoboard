//! The tests of `crate::accounts::choice`, which open sessions through the coordinator.

use crate::accounts::choice::*;
use crate::coordinator::account_switch::switch_session_account;
use crate::coordinator::accounts::{set_account_disabled, AccountGate};
use crate::coordinator::open::{
    check_handoff_open_asking, check_open, open_session, open_session_detached, resolve_open,
    resolve_open_trying, resolve_open_with, OpenRequest,
};
use crate::coordinator::test_support::{
    hold_used_up, hold_used_up_at, open_request, pins, project_of, shell_env, state_for_opening,
    workspace, workspace_workdir_in,
};
use crate::protocol::{
    error_code, Account, AgentId, Availability, CodedError, Origin, Project, ProjectAccount,
    SessionStatus,
};
use crate::state::AppState;
use crate::test_support::code_of;
use crate::test_support::{project_session, workspace_with_project_and_accounts};
use crate::time::now_millis;
use std::path::Path;
use std::sync::Arc;

/// A session whose resolved agent has been determined unavailable is refused before anything
/// is launched or written — no record, no claim, no process.
#[tokio::test]
async fn opening_a_session_is_refused_when_its_resolved_agent_is_unavailable() {
    let (state, dir) = crate::test_support::app_state("coordinator-open-session-agent-unavailable");
    let workdir = workspace_workdir_in(&dir);
    let default_agent = AgentId::ALL[0];
    state
        .store
        .insert_workspace(&workspace(default_agent, &workdir))
        .unwrap();
    state.set_agent_availability(
        AgentId::ALL
            .into_iter()
            .map(|agent| crate::protocol::AgentAvailability {
                agent,
                availability: Availability::Unavailable,
                default_account_dir: None,
            })
            .collect(),
    );
    let choices = std::iter::once((None, default_agent))
        .chain(AgentId::ALL.into_iter().map(|agent| (Some(agent), agent)));
    for (chosen, expected) in choices {
        let err = open_session(
            &state,
            OpenRequest {
                default_title: None,
                compatibility: Default::default(),
                workspace_id: "workspace-1".to_string(),
                project_id: None,
                agent: chosen,
                account: None,
                task: None,
                title: None,
                model: None,
                effort: None,
                origin: Origin::User,
                bound_to: None,
                resume_agent_session_id: None,
                session_id: None,
                terminal_appearance: None,
            },
        )
        .await
        .expect_err("refused");
        let coded = err.downcast_ref::<CodedError>().expect("a coded error");
        assert_eq!(coded.code, error_code::AGENT_NOT_AVAILABLE);
        assert_eq!(coded.params["agent"], expected.label());
        assert!(state.store.list_sessions().unwrap().is_empty());
    }
}

/// Under the full gate (a switch, a handoff's receiving session), an account whose held quota
/// reading has a window used up is refused with the window and its reset time when known, for the
/// default account and a stored one alike; an account with no reading is not.
#[test]
fn the_full_gate_refuses_an_account_whose_quota_is_used_up() {
    use crate::protocol::{AccountQuota, Params, QuotaWindow, QuotaWindowKind};

    let (state, dir) = crate::test_support::app_state("coordinator-open-quota-exhausted");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    state
        .store
        .insert_account(&Account {
            id: "claude-acct".to_string(),
            agent: AgentId::CLAUDE,
            name: "Claude work".to_string(),
            config_dir: "/home/u/.claude-alt".to_string(),
            share_default_config: false,
            share_default_config_incomplete: false,
            disabled: false,
            versions: Default::default(),
        })
        .unwrap();
    let reset = now_millis() + 60_000;
    let used_up = |account: Option<&str>, resets_at| AccountQuota {
        reset_credits: None,
        agent: AgentId::CLAUDE,
        account: account.map(str::to_string),
        fetched_at: 1,
        plan: None,
        email: None,
        windows: vec![QuotaWindow {
            kind: QuotaWindowKind::Weekly,
            label: None,
            used_percent: 100.0,
            resets_at,
            window_minutes: None,
        }],
        unavailable: None,
    };
    let request = |account: Option<String>| OpenRequest {
        default_title: None,
        compatibility: Default::default(),
        workspace_id: "workspace-1".to_string(),
        project_id: None,
        agent: None,
        account: Some(account),
        task: None,
        title: None,
        model: None,
        effort: None,
        origin: Origin::User,
        bound_to: None,
        resume_agent_session_id: None,
        session_id: None,
        terminal_appearance: None,
    };
    let refusal = |account: Option<&str>| {
        resolve_open_with(
            &state,
            &request(account.map(str::to_string)),
            AccountGate::Full,
        )
        .err()
    };
    let coded = |err: &anyhow::Error| -> (crate::protocol::Code, Params) {
        let coded = err.downcast_ref::<CodedError>().expect("a coded error");
        (coded.code, coded.params.clone())
    };

    // Nothing read yet: usable.
    assert!(refusal(Some("claude-acct")).is_none());
    assert!(refusal(None).is_none());

    state.account_quotas.hold_in_dir_for_test(
        &used_up(Some("claude-acct"), Some(reset)),
        "/home/u/.claude-alt",
    );
    let (code, params) = coded(&refusal(Some("claude-acct")).expect("refused"));
    assert_eq!(code, error_code::ACCOUNT_QUOTA_EXHAUSTED);
    assert_eq!(params["agent"], AgentId::CLAUDE.label());
    assert_eq!(params["account"], "Claude work");
    assert_eq!(params["window"], "Weekly");
    assert_eq!(params["window_kind"], "weekly");
    assert!(!params.contains_key("window_minutes"));
    assert!(!params.contains_key("model_weekly"));
    assert_eq!(params["resets_at"], reset.to_string());

    // The default account, whose reading does not say when it resets.
    state.account_quotas.hold_for_test(&used_up(None, None));
    let (code, params) = coded(&refusal(None).expect("refused"));
    assert_eq!(code, error_code::ACCOUNT_QUOTA_EXHAUSTED);
    assert_eq!(params["account"], crate::protocol::DEFAULT_ACCOUNT_NAME);
    assert!(!params.contains_key("resets_at"));

    // An account the reading found not logged in is refused too, the default one included.
    let signed_out = |account: Option<&str>| AccountQuota {
        windows: Vec::new(),
        unavailable: Some(crate::protocol::QuotaUnavailable::new(
            crate::protocol::quota_unavailable_code::NOT_SIGNED_IN,
            "x",
            &[("agent", "Claude Code")],
        )),
        ..used_up(account, None)
    };
    state
        .account_quotas
        .hold_in_dir_for_test(&signed_out(Some("claude-acct")), "/home/u/.claude-alt");
    state.account_quotas.hold_for_test(&signed_out(None));
    for account in [Some("claude-acct"), None] {
        let (code, params) = coded(&refusal(account).expect("refused"));
        assert_eq!(code, error_code::ACCOUNT_NOT_SIGNED_IN);
        assert_eq!(params["agent"], AgentId::CLAUDE.label());
        assert_eq!(params["agent_id"], "claude");
        // The default account's directory is not known until the agent's availability is.
        assert_eq!(
            params.get("config_dir").map(String::as_str),
            account.map(|_| "/home/u/.claude-alt")
        );
    }
    state.set_agent_availability(vec![crate::protocol::AgentAvailability {
        agent: AgentId::CLAUDE,
        availability: Availability::Available,
        default_account_dir: Some("/home/u/.claude".to_string()),
    }]);
    let (_, params) = coded(&refusal(None).expect("refused"));
    assert_eq!(params["config_dir"], "/home/u/.claude");
}

/// A disabled account, the default one included, is refused for a new session whether the
/// request names it or the workspace inherits it, is passed over by automatic selection and by
/// `account_can_open`, and turning it back on undoes all of that. A session already on the
/// account keeps it.
#[tokio::test]
async fn a_disabled_account_is_skipped_and_refused_for_new_sessions_but_not_for_running_ones() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-account-disabled");
    let alt_dir = state
        .store
        .account_dir(&Some("claude-a".to_string()))
        .unwrap()
        .unwrap();
    state
        .store
        .insert_session(&project_session(
            "s",
            AgentId::CLAUDE,
            SessionStatus::Working,
        ))
        .unwrap();
    state
        .store
        .set_session_account("s", Some("claude-a"), Some(&alt_dir))
        .unwrap();
    let request = |account: Option<Option<String>>| OpenRequest {
        default_title: None,
        compatibility: Default::default(),
        workspace_id: "workspace-1".to_string(),
        project_id: None,
        agent: None,
        account,
        task: None,
        title: None,
        model: None,
        effort: None,
        origin: Origin::User,
        bound_to: None,
        resume_agent_session_id: None,
        session_id: None,
        terminal_appearance: None,
    };
    let refused = |account: Option<Option<String>>| {
        resolve_open(&state, &request(account)).err().map(|err| {
            let coded = err.downcast_ref::<CodedError>().expect("a coded error");
            (coded.code, coded.params.clone())
        })
    };
    assert!(refused(Some(Some("claude-a".to_string()))).is_none());

    // An id that is no account of the agent cannot be turned off.
    let err = set_account_disabled(&state, AgentId::CODEX, Some("claude-a"), true)
        .expect_err("another agent's account");
    assert_eq!(code_of(&err), error_code::UNKNOWN_ACCOUNT);

    set_account_disabled(&state, AgentId::CLAUDE, Some("claude-a"), true).unwrap();
    set_account_disabled(&state, AgentId::CLAUDE, None, true).unwrap();
    let settings = state.store.get_settings().unwrap();
    assert!(settings.accounts[0].disabled);
    assert!(settings.disabled_default_accounts.contains("claude"));

    for account in [Some(Some("claude-a".to_string())), Some(None)] {
        let (code, params) = refused(account).expect("refused");
        assert_eq!(code, error_code::ACCOUNT_DISABLED);
        assert_eq!(params["agent"], AgentId::CLAUDE.label());
    }
    // One that names none is refused for every account it could have taken.
    let (code, params) = refused(None).unwrap();
    assert_eq!(code, error_code::NO_USABLE_ACCOUNT);
    let tried: serde_json::Value = serde_json::from_str(&params["accounts"]).unwrap();
    assert_eq!(tried.as_array().unwrap().len(), 2);
    for account in tried.as_array().unwrap() {
        assert_eq!(account["agent"], AgentId::CLAUDE.label());
        assert_eq!(account["cause"], "disabled");
    }
    assert!(!account_can_open(&state, AgentId::CLAUDE, Some("claude-a")).unwrap());
    assert!(!account_can_open(&state, AgentId::CLAUDE, None).unwrap());
    // Another agent's default account is unaffected.
    assert!(account_can_open(&state, AgentId::CODEX, None).unwrap());

    // Automatic selection passes over both, even with a reading that ranks them.
    let weekly = |account: Option<&str>| crate::protocol::AccountQuota {
        reset_credits: None,
        agent: AgentId::CLAUDE,
        account: account.map(str::to_string),
        fetched_at: 1,
        plan: None,
        email: None,
        windows: vec![crate::protocol::QuotaWindow {
            kind: crate::protocol::QuotaWindowKind::Weekly,
            label: None,
            used_percent: 10.0,
            resets_at: Some(now_millis() + 3_600_000),
            window_minutes: None,
        }],
        unavailable: None,
    };
    state
        .account_quotas
        .hold_in_dir_for_test(&weekly(Some("claude-a")), &alt_dir);
    state.account_quotas.hold_for_test(&weekly(None));
    assert_eq!(
        preferred_weekly_account(&state, AgentId::CLAUDE).unwrap(),
        None
    );

    // The running session keeps its account.
    let running = state.store.get_session("s").unwrap().unwrap();
    assert_eq!(running.account_id.as_deref(), Some("claude-a"));
    assert_eq!(running.status, SessionStatus::Working);

    // Turning one back on lets it be picked again; the other stays off.
    set_account_disabled(&state, AgentId::CLAUDE, Some("claude-a"), false).unwrap();
    assert!(refused(Some(Some("claude-a".to_string()))).is_none());
    assert_eq!(
        preferred_weekly_account(&state, AgentId::CLAUDE).unwrap(),
        Some(Some("claude-a".to_string()))
    );
    set_account_disabled(&state, AgentId::CLAUDE, None, false).unwrap();
    assert!(state
        .store
        .get_settings()
        .unwrap()
        .disabled_default_accounts
        .is_empty());
}

/// An account the last quota reading found not logged in is refused for a switch and passed
/// over by `account_can_open` and by the choice of a target, the signed-out reasons both
/// included; a reading that failed for another reason refuses and passes over nothing there
/// (the choice of a target for the automatic switch alone asks for a readable one).
#[tokio::test]
async fn an_account_found_not_logged_in_is_refused_and_a_failed_reading_is_not() {
    use crate::protocol::{
        quota_unavailable_code as code, AccountQuota, QuotaUnavailable, QuotaWindow,
        QuotaWindowKind,
    };

    let (state, dir) = workspace_with_project_and_accounts("coordinator-switch-signed-out");
    state
        .store
        .insert_session(&project_session(
            "s",
            AgentId::CLAUDE,
            SessionStatus::Interrupted,
        ))
        .unwrap();
    let alt_dir = state
        .store
        .account_dir(&Some("claude-a".to_string()))
        .unwrap()
        .unwrap();
    let reading = |unavailable: Option<QuotaUnavailable>| AccountQuota {
        reset_credits: None,
        agent: AgentId::CLAUDE,
        account: Some("claude-a".to_string()),
        fetched_at: 1,
        plan: None,
        email: None,
        windows: vec![QuotaWindow {
            kind: QuotaWindowKind::Weekly,
            label: None,
            used_percent: 10.0,
            resets_at: Some(now_millis() + 60_000),
            window_minutes: None,
        }],
        unavailable,
    };
    let switch = || {
        switch_session_account(
            &state,
            "s",
            Some(Some("claude-a".to_string())),
            None,
            shell_env(&dir),
        )
    };

    for reason in [code::NOT_SIGNED_IN, code::CONFIG_DIR_MISSING] {
        let held = reading(Some(QuotaUnavailable::new(
            reason,
            "x",
            &[("agent", "Claude")],
        )));
        state.account_quotas.hold_in_dir_for_test(&held, &alt_dir);
        let err = switch().await.expect_err("refused");
        assert_eq!(code_of(&err), error_code::ACCOUNT_NOT_SIGNED_IN, "{reason}");
        let coded = err.downcast_ref::<CodedError>().unwrap();
        assert_eq!(coded.params["agent"], AgentId::CLAUDE.label());
        assert!(!account_can_open(&state, AgentId::CLAUDE, Some("claude-a")).unwrap());
        assert_eq!(
            preferred_weekly_account(&state, AgentId::CLAUDE).unwrap(),
            None,
            "{reason}: not picked for a new session either"
        );
        assert_eq!(
            state.store.get_session("s").unwrap().unwrap().account_id,
            None
        );
    }

    // A reading that failed for a passing reason still counts for what it holds.
    let failed = reading(Some(QuotaUnavailable::new(
        code::COMMAND_FAILED,
        "x",
        &[("agent", "Claude"), ("detail", "network")],
    )));
    state.account_quotas.hold_in_dir_for_test(&failed, &alt_dir);
    assert!(account_can_open(&state, AgentId::CLAUDE, Some("claude-a")).unwrap());
    assert_eq!(
        preferred_weekly_account(&state, AgentId::CLAUDE).unwrap(),
        Some(Some("claude-a".to_string()))
    );
    assert_eq!(
        switch_target_except(&state, AgentId::CLAUDE, &[], true).unwrap(),
        None,
        "the automatic switch wants an account it can read now"
    );
    let err = switch()
        .await
        .expect_err("fails further on, for want of a process");
    assert_ne!(code_of(&err), error_code::ACCOUNT_NOT_SIGNED_IN);
}

/// An account the daemon holds no quota reading of yet (right after a start, before the first
/// probe finishes) opens a session; once the reading says it is not logged in, a new open on it is
/// refused and records nothing, leaving a session already on the account on record. Only the open
/// is checked.
#[tokio::test]
async fn an_account_not_read_yet_opens_and_is_refused_once_read_as_not_logged_in() {
    use crate::coordinator::open::open_session_with;
    use crate::protocol::{
        quota_unavailable_code as code, AccountQuota, QuotaUnavailable, QuotaWindow,
        QuotaWindowKind,
    };

    let (state, _dir) = workspace_with_project_and_accounts("coordinator-open-before-first-read");
    let alt_dir = state
        .store
        .account_dir(&Some("claude-a".to_string()))
        .unwrap()
        .unwrap();
    let request = || OpenRequest {
        agent: Some(AgentId::CLAUDE),
        account: Some(Some("claude-a".to_string())),
        ..open_request()
    };
    let reading = |unavailable: Option<QuotaUnavailable>| AccountQuota {
        reset_credits: None,
        agent: AgentId::CLAUDE,
        account: Some("claude-a".to_string()),
        fetched_at: 1,
        plan: None,
        email: None,
        windows: vec![QuotaWindow {
            kind: QuotaWindowKind::Weekly,
            label: None,
            used_percent: 10.0,
            resets_at: None,
            window_minutes: None,
        }],
        unavailable,
    };

    // No reading yet: the open is accepted. A session is already on the account.
    assert!(resolve_open(&state, &request()).is_ok());
    let mut existing = project_session("existing", AgentId::CLAUDE, SessionStatus::Idle);
    existing.account_id = Some("claude-a".to_string());
    state.store.insert_session(&existing).unwrap();

    for reason in [code::NOT_SIGNED_IN, code::CONFIG_DIR_MISSING] {
        let held = reading(Some(QuotaUnavailable::new(
            reason,
            "x",
            &[("agent", "Claude")],
        )));
        state.account_quotas.hold_in_dir_for_test(&held, &alt_dir);

        // The refusal comes before any launch; the closure only keeps a regression from starting
        // a real agent.
        let err = open_session_with(&state, request(), |_| {
            anyhow::bail!("an open that is refused must not launch")
        })
        .await
        .expect_err("refused");
        assert_eq!(code_of(&err), error_code::ACCOUNT_NOT_SIGNED_IN, "{reason}");
        let coded = err.downcast_ref::<CodedError>().unwrap();
        assert_eq!(coded.params["agent"], AgentId::CLAUDE.label());
        assert_eq!(coded.params["account"], "claude-a");
        assert_eq!(
            crate::test_support::session_ids(&state),
            ["existing"],
            "{reason}: the refused open recorded nothing"
        );
    }
}

/// Another agent is tried only for an opening that asks for it (a scheduled task that leaves its
/// agent to the run), and only once every account of the preferred agent is passed over, whichever
/// way automatic account selection is set. Every other opening is refused instead.
#[test]
fn only_an_opening_that_asks_for_it_goes_on_to_another_agent() {
    for auto_select in [false, true] {
        let (state, _dir) = state_for_opening("open-other-agents");
        state.store.set_auto_select_account(auto_select).unwrap();
        state
            .store
            .set_added_agents_if_undecided(&[AgentId::CLAUDE, AgentId::GROK, AgentId::CODEX])
            .unwrap();
        let trying =
            || resolve_open_trying(&state, &open_request(), AccountGate::Full, true).unwrap();
        assert_eq!(trying().agent, AgentId::CLAUDE, "{auto_select}");

        set_account_disabled(&state, AgentId::CLAUDE, None, true).unwrap();
        let moved = trying();
        assert_eq!(moved.agent, AgentId::GROK, "{auto_select}");
        assert_eq!(moved.preferred, AgentId::CLAUDE);
        assert_eq!(moved.account_id, None);
        for request in [
            open_request(),
            OpenRequest {
                agent: Some(AgentId::CLAUDE),
                ..open_request()
            },
            OpenRequest {
                account: Some(None),
                ..open_request()
            },
        ] {
            assert_eq!(
                code_of(&resolve_open(&state, &request).err().unwrap()),
                error_code::ACCOUNT_DISABLED,
                "{auto_select}"
            );
        }

        // An account of the preferred agent comes before any other agent, until it cannot be used.
        insert_claude_account(&state, "claude-unread", false);
        assert_eq!(trying().account_id.as_deref(), Some("claude-unread"));
        let account = state.store.get_account("claude-unread").unwrap().unwrap();
        let (_, lock) = state.lock_account_sharing(&account, |_, _| Ok(())).unwrap();
        assert_eq!(trying().agent, AgentId::GROK, "{auto_select}");
        drop(lock);

        // One whose quota is used up comes after another agent's usable one.
        hold_used_up(&state, Some("claude-unread"), Some(60_000), false);
        assert_eq!(trying().agent, AgentId::GROK, "{auto_select}");
    }
}

/// With no account of any agent usable, the refusal names each account tried and why, in order, and
/// each agent passed over because it is not installed.
#[test]
fn an_opening_with_no_usable_account_of_any_agent_says_why_for_each() {
    let (state, _dir) = state_for_opening("open-none-usable");
    state
        .store
        .set_added_agents_if_undecided(&[AgentId::GROK, AgentId::CODEX, AgentId::CLAUDE])
        .unwrap();
    crate::coordinator::test_support::set_availability(
        &state,
        AgentId::GROK,
        Availability::Unavailable,
    );
    for id in ["spent", "out"] {
        insert_claude_account(&state, id, false);
    }
    set_account_disabled(&state, AgentId::CLAUDE, None, true).unwrap();
    set_account_disabled(&state, AgentId::CODEX, None, true).unwrap();
    hold_used_up(&state, Some("spent"), Some(60_000), false);
    hold_used_up(&state, Some("out"), Some(60_000), true);

    let err = resolve_open_trying(&state, &open_request(), AccountGate::Full, true)
        .err()
        .unwrap();
    let coded = err.downcast_ref::<CodedError>().unwrap();
    assert_eq!(coded.code, error_code::NO_USABLE_ACCOUNT);
    let tried: Vec<serde_json::Value> = serde_json::from_str(&coded.params["accounts"]).unwrap();
    let told: Vec<_> = tried
        .iter()
        .map(|account| {
            (
                account["agent"].as_str().unwrap(),
                account["cause"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        told,
        [
            (AgentId::CLAUDE.label(), "disabled"),
            (AgentId::CLAUDE.label(), "quota_exhausted"),
            (AgentId::CLAUDE.label(), "not_signed_in"),
            (AgentId::GROK.label(), "agent_not_installed"),
            (AgentId::CODEX.label(), "disabled"),
        ]
    );
    assert!(tried[3].get("account").is_none());
    assert!(
        coded
            .message
            .contains(&format!("{}: not installed", AgentId::GROK.label())),
        "{}",
        coded.message
    );
}

/// The account an opening that names none takes, by the cases of
/// `apps/daemon/testdata/opening_account_cases.json`, which the desktop UI
/// (`packages/ui/src/accounts/openingAccountCases.test.ts`) and the iOS app
/// (`OpeningAccountCasesTests.swift`) run too.
#[test]
fn an_opening_takes_the_account_the_shared_cases_expect() {
    use crate::protocol::{
        quota_unavailable_code, AccountQuota, QuotaUnavailable, QuotaWindow, QuotaWindowKind,
    };
    #[derive(serde::Deserialize)]
    struct Window {
        kind: String,
        used_percent: f64,
        resets_in_minutes: i64,
    }
    #[derive(serde::Deserialize)]
    struct Held {
        id: Option<String>,
        windows: Vec<Window>,
        #[serde(default)]
        disabled: bool,
        #[serde(default)]
        signed_out: bool,
        #[serde(default)]
        changing_sharing: bool,
    }
    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        auto_select: bool,
        inherited: Option<String>,
        accounts: Vec<Held>,
        expected: Option<String>,
    }
    #[derive(serde::Deserialize)]
    struct Cases {
        cases: Vec<Case>,
    }
    let cases: Cases =
        serde_json::from_str(include_str!("../../testdata/opening_account_cases.json")).unwrap();
    assert!(!cases.cases.is_empty());
    for case in cases.cases {
        let (state, _dir) = state_for_opening("opening-account-cases");
        state
            .store
            .set_auto_select_account(case.auto_select)
            .unwrap();
        let now = now_millis();
        for account in &case.accounts {
            match &account.id {
                Some(id) => insert_claude_account(&state, id, account.disabled),
                None => {
                    set_account_disabled(&state, AgentId::CLAUDE, None, account.disabled).unwrap();
                }
            }
            let reading = AccountQuota {
                reset_credits: None,
                agent: AgentId::CLAUDE,
                account: account.id.clone(),
                fetched_at: 1,
                plan: None,
                email: None,
                windows: account
                    .windows
                    .iter()
                    .map(|window| QuotaWindow {
                        kind: match window.kind.as_str() {
                            "weekly" => QuotaWindowKind::Weekly,
                            "session" => QuotaWindowKind::Session,
                            other => panic!("a window kind no case uses: {other}"),
                        },
                        label: None,
                        used_percent: window.used_percent,
                        resets_at: Some(now + window.resets_in_minutes * 60_000),
                        window_minutes: None,
                    })
                    .collect(),
                unavailable: account.signed_out.then(|| {
                    QuotaUnavailable::new(quota_unavailable_code::NOT_SIGNED_IN, "x", &[])
                }),
            };
            match &account.id {
                Some(id) => state
                    .account_quotas
                    .hold_in_dir_for_test(&reading, &format!("/tmp/{id}")),
                None => state.account_quotas.hold_for_test(&reading),
            }
        }
        let order: Vec<_> = case.accounts.iter().map(|held| held.id.clone()).collect();
        state
            .store
            .reorder_accounts(AgentId::CLAUDE, &order)
            .unwrap();
        let mut workspace = state.store.require_workspace("workspace-1").unwrap();
        workspace.accounts[AgentId::CLAUDE] = case.inherited.clone();

        let _changing: Vec<_> = case
            .accounts
            .iter()
            .filter(|held| held.changing_sharing)
            .map(|held| {
                let id = held.id.as_deref().expect("an account of its own");
                let account = state.store.get_account(id).unwrap().unwrap();
                state.lock_account_sharing(&account, |_, _| Ok(())).unwrap()
            })
            .collect();

        let (agent, chosen) =
            opening_choice(&state, AgentId::CLAUDE, &workspace, None, None, false).unwrap();
        let (account, _) = session_account(&state, agent, &workspace, None, chosen).unwrap();
        assert_eq!(account, case.expected, "{}", case.name);
    }
}

#[test]
fn automatic_open_choice_uses_saved_account_order_for_unranked_accounts() {
    let (state, _dir) = state_for_opening("automatic-open-account-order");
    state.store.set_auto_select_account(true).unwrap();
    set_account_disabled(&state, AgentId::CLAUDE, None, true).unwrap();
    for id in ["first", "second"] {
        state
            .store
            .insert_account(&Account {
                id: id.to_string(),
                agent: AgentId::CLAUDE,
                name: id.to_string(),
                config_dir: format!("/tmp/{id}"),
                share_default_config: false,
                share_default_config_incomplete: false,
                disabled: false,
                versions: Default::default(),
            })
            .unwrap();
    }
    state
        .store
        .reorder_accounts(
            AgentId::CLAUDE,
            &[Some("second".to_string()), None, Some("first".to_string())],
        )
        .unwrap();
    assert_eq!(
        resolve_open(&state, &open_request())
            .unwrap()
            .account_id
            .as_deref(),
        Some("second")
    );
}

/// Accounts an automatic choice finds alike are taken in the order the user keeps them in: a
/// weekly tie, and a tie on when a used-up quota resets.
#[test]
fn automatic_choices_break_a_tie_in_the_users_account_order() {
    use crate::protocol::{AccountQuota, QuotaWindow, QuotaWindowKind};
    let (state, _dir) = state_for_opening("automatic-tie-account-order");
    for id in ["first", "second"] {
        insert_claude_account(&state, id, false);
    }
    let resets_at = now_millis() + 60_000;
    for id in ["first", "second"] {
        state.account_quotas.hold_in_dir_for_test(
            &AccountQuota {
                reset_credits: None,
                agent: AgentId::CLAUDE,
                account: Some(id.to_string()),
                fetched_at: 1,
                plan: None,
                email: None,
                windows: vec![QuotaWindow {
                    kind: QuotaWindowKind::Weekly,
                    label: None,
                    used_percent: 10.0,
                    resets_at: Some(resets_at),
                    window_minutes: None,
                }],
                unavailable: None,
            },
            &format!("/tmp/{id}"),
        );
    }
    assert_eq!(
        preferred_weekly_account(&state, AgentId::CLAUDE).unwrap(),
        Some(Some("first".to_string()))
    );
    state
        .store
        .reorder_accounts(
            AgentId::CLAUDE,
            &[Some("second".to_string()), None, Some("first".to_string())],
        )
        .unwrap();
    assert_eq!(
        preferred_weekly_account(&state, AgentId::CLAUDE).unwrap(),
        Some(Some("second".to_string()))
    );

    // One reset time for all three, so the tie does not depend on the clock ticking between holds.
    let resets_at = now_millis() + 3_600_000;
    for account in [None, Some("first"), Some("second")] {
        hold_used_up_at(&state, account, Some(resets_at), false);
    }
    assert_eq!(
        soonest_available_account(&state, AgentId::CLAUDE).unwrap(),
        Some(Some("second".to_string()))
    );
}

#[test]
fn automatic_open_choice_keeps_a_weekly_preference_within_its_agent() {
    use crate::protocol::{AccountQuota, QuotaWindow, QuotaWindowKind};
    let (state, _dir) = state_for_opening("automatic-open-weekly");
    state.store.set_auto_select_account(true).unwrap();
    state
        .store
        .insert_account(&Account {
            id: "claude-weekly".to_string(),
            agent: AgentId::CLAUDE,
            name: "Weekly".to_string(),
            config_dir: "/tmp/claude-weekly".to_string(),
            share_default_config: false,
            share_default_config_incomplete: false,
            disabled: false,
            versions: Default::default(),
        })
        .unwrap();
    state.account_quotas.hold_in_dir_for_test(
        &AccountQuota {
            reset_credits: None,
            agent: AgentId::CLAUDE,
            account: Some("claude-weekly".to_string()),
            fetched_at: 1,
            plan: None,
            email: None,
            unavailable: None,
            windows: vec![QuotaWindow {
                kind: QuotaWindowKind::Weekly,
                label: None,
                used_percent: 70.0,
                resets_at: Some(now_millis() + 60_000),
                window_minutes: None,
            }],
        },
        "/tmp/claude-weekly",
    );
    assert_eq!(
        resolve_open(&state, &open_request())
            .unwrap()
            .account_id
            .as_deref(),
        Some("claude-weekly")
    );
    assert_eq!(
        resolve_open(
            &state,
            &OpenRequest {
                account: Some(None),
                ..open_request()
            }
        )
        .unwrap()
        .account_id,
        None
    );
}

fn insert_claude_account(state: &Arc<AppState>, id: &str, disabled: bool) {
    state
        .store
        .insert_account(&Account {
            id: id.to_string(),
            agent: AgentId::CLAUDE,
            name: id.to_string(),
            config_dir: format!("/tmp/{id}"),
            share_default_config: false,
            share_default_config_incomplete: false,
            disabled,
            versions: Default::default(),
        })
        .unwrap();
}

/// With automatic selection on and no usable account, a new session opens on the account of the
/// preferred agent that becomes usable soonest, which the full gate (a scheduled task) refuses,
/// naming every account; an account that is turned off or logged out is not chosen, a missing reset
/// time counts as never, and an equal time keeps the default account.
#[test]
fn automatic_open_without_a_usable_account_opens_on_the_soonest_one() {
    let (state, _dir) = state_for_opening("automatic-open-soonest");
    state.store.set_auto_select_account(true).unwrap();
    state
        .store
        .set_added_agents_if_undecided(&[AgentId::CLAUDE])
        .unwrap();
    for (id, disabled) in [
        ("later", false),
        ("soonest", false),
        ("off", true),
        ("out", false),
    ] {
        insert_claude_account(&state, id, disabled);
    }
    let hour = 3_600_000;
    hold_used_up(&state, None, Some(5 * hour), false);
    hold_used_up(&state, Some("later"), Some(3 * hour), false);
    hold_used_up(&state, Some("soonest"), Some(2 * hour), false);
    hold_used_up(&state, Some("off"), Some(hour), false);
    hold_used_up(&state, Some("out"), Some(hour / 2), true);

    assert_eq!(
        resolve_open(&state, &open_request())
            .unwrap()
            .account_id
            .as_deref(),
        Some("soonest")
    );
    let refused = resolve_open_with(&state, &open_request(), AccountGate::Full)
        .err()
        .unwrap();
    let coded = refused.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::NO_USABLE_ACCOUNT);
    assert!(
        coded
            .message
            .contains("soonest (Claude Code): quota used up"),
        "{}",
        coded.message
    );
    assert_eq!(
        soonest_available_account(&state, AgentId::CLAUDE).unwrap(),
        Some(Some("soonest".to_string()))
    );

    // A reset time that is missing counts as never; equal times keep the earlier candidate.
    hold_used_up(&state, Some("soonest"), None, false);
    let mut tied = state
        .account_quotas
        .held(AgentId::CLAUDE, None, None)
        .unwrap();
    tied.account = Some("later".to_string());
    state
        .account_quotas
        .hold_in_dir_for_test(&tied, "/tmp/later");
    assert_eq!(
        soonest_available_account(&state, AgentId::CLAUDE).unwrap(),
        Some(None)
    );
    assert_eq!(
        resolve_open(&state, &open_request()).unwrap().account_id,
        None
    );

    // A usable account of the agent is preferred to every used-up one.
    insert_claude_account(&state, "fresh", false);
    assert_eq!(
        soonest_available_account(&state, AgentId::CLAUDE).unwrap(),
        None
    );
    assert_eq!(
        resolve_open(&state, &open_request())
            .unwrap()
            .account_id
            .as_deref(),
        Some("fresh")
    );

    // With automatic selection off the inherited default account is used, used up or not; the
    // full gate refuses it.
    state.store.delete_account("fresh").unwrap();
    state.store.set_auto_select_account(false).unwrap();
    assert_eq!(
        resolve_open(&state, &open_request()).unwrap().account_id,
        None
    );
    let refused = resolve_open_with(&state, &open_request(), AccountGate::Full)
        .err()
        .unwrap();
    assert!(
        refused
            .downcast_ref::<CodedError>()
            .unwrap()
            .message
            .contains("Default (Claude Code): quota used up"),
        "{refused}"
    );
}

/// A new session opens on an account whose quota is used up, whether the request names it, names
/// the default account or inherits it from the workspace.
#[test]
fn a_new_session_opens_on_an_account_whose_quota_is_used_up() {
    let (state, _dir) = state_for_opening("open-on-used-up");
    insert_claude_account(&state, "spent", false);
    hold_used_up(&state, Some("spent"), Some(60_000), false);
    hold_used_up(&state, None, Some(60_000), false);

    for account in [Some("spent"), None] {
        let request = OpenRequest {
            account: Some(account.map(str::to_string)),
            ..open_request()
        };
        let resolved = resolve_open(&state, &request).expect("opens");
        assert_eq!(resolved.account_id.as_deref(), account);
        let refused = resolve_open_with(&state, &request, AccountGate::Full)
            .err()
            .expect("refused under the full gate");
        assert_eq!(code_of(&refused), error_code::ACCOUNT_QUOTA_EXHAUSTED);
    }
    assert_eq!(
        resolve_open(&state, &open_request()).unwrap().account_id,
        None
    );
}

/// What each gate refuses of an account: turned off by all of them, used up by the full gate only,
/// logged out by the full and the new-session gate, and not by the gate of the user's own open,
/// which tells the session instead.
#[test]
fn each_account_gate_refuses_its_own_states() {
    use crate::protocol::{AccountQuota, QuotaUnavailable};

    let (state, _dir) = state_for_opening("account-gates");
    for (id, disabled) in [
        ("off", true),
        ("spent", false),
        ("out", false),
        ("fresh", false),
    ] {
        insert_claude_account(&state, id, disabled);
    }
    hold_used_up(&state, Some("spent"), Some(60_000), false);
    state.account_quotas.hold_in_dir_for_test(
        &AccountQuota {
            reset_credits: None,
            agent: AgentId::CLAUDE,
            account: Some("out".to_string()),
            fetched_at: 1,
            plan: None,
            email: None,
            windows: Vec::new(),
            unavailable: Some(QuotaUnavailable::new(
                crate::protocol::quota_unavailable_code::NOT_SIGNED_IN,
                "not signed in",
                &[],
            )),
        },
        "/tmp/out",
    );
    let refusal = |account: &str, gate: AccountGate| {
        let request = OpenRequest {
            account: Some(Some(account.to_string())),
            ..open_request()
        };
        resolve_open_with(&state, &request, gate)
            .err()
            .map(|err| code_of(&err))
    };
    let disabled = Some(error_code::ACCOUNT_DISABLED);
    let used_up = Some(error_code::ACCOUNT_QUOTA_EXHAUSTED);
    let signed_out = Some(error_code::ACCOUNT_NOT_SIGNED_IN);
    for (gate, expected) in [
        (AccountGate::Full, [disabled, used_up, signed_out, None]),
        (AccountGate::SignedIn, [disabled, None, signed_out, None]),
        (AccountGate::OwnOpen, [disabled, None, None, None]),
        (AccountGate::DisabledOnly, [disabled, None, None, None]),
    ] {
        let found = ["off", "spent", "out", "fresh"].map(|account| refusal(account, gate));
        assert_eq!(found, expected, "{gate:?}");
    }
}

/// A session or handoff request can name a used-up account and still refuses a turned-off account.
#[tokio::test]
async fn request_checks_accept_a_used_up_account_and_refuse_a_turned_off_one() {
    let (state, _dir) = state_for_opening("check-open-used-up");
    insert_claude_account(&state, "spent", false);
    insert_claude_account(&state, "off", true);
    hold_used_up(&state, Some("spent"), Some(60_000), false);
    let on = |account: &str| OpenRequest {
        account: Some(Some(account.to_string())),
        ..open_request()
    };

    assert_eq!(
        check_open(&state, &on("spent")).await.unwrap(),
        AgentId::CLAUDE
    );
    assert_eq!(
        check_handoff_open_asking(&state, &on("spent"))
            .await
            .unwrap(),
        Some("spent".to_string())
    );

    assert_eq!(
        code_of(&check_open(&state, &on("off")).await.unwrap_err()),
        error_code::ACCOUNT_DISABLED
    );
    assert_eq!(
        code_of(
            &check_handoff_open_asking(&state, &on("off"))
                .await
                .unwrap_err()
        ),
        error_code::ACCOUNT_DISABLED
    );
}

/// A session is opened only on an added agent, wherever the agent comes from: the request's
/// own choice or the workspace's default. An undecided list refuses nothing.
#[tokio::test]
async fn opening_a_session_is_refused_when_its_resolved_agent_is_not_added() {
    let (state, _dir) = state_for_opening("coordinator-open-session-agent-not-added");
    let refused = |err: anyhow::Error, agent: AgentId| {
        let coded = err.downcast_ref::<CodedError>().expect("a coded error");
        assert_eq!(coded.code, error_code::AGENT_NOT_ADDED);
        assert_eq!(coded.params["agent"], agent.label());
        assert!(coded.message.contains("Settings → Agent accounts"));
    };

    assert!(check_open(&state, &open_request()).await.is_ok());
    state
        .store
        .set_added_agents_if_undecided(&[AgentId::CODEX])
        .unwrap();

    // The workspace's default agent, Claude, is not added.
    refused(
        check_open(&state, &open_request()).await.unwrap_err(),
        AgentId::CLAUDE,
    );
    let err = open_session(&state, open_request()).await.unwrap_err();
    refused(err, AgentId::CLAUDE);
    let err = open_session_detached(
        &state,
        OpenRequest {
            agent: Some(AgentId::GROK),
            ..open_request()
        },
    )
    .await
    .map(|_| ())
    .unwrap_err();
    refused(err, AgentId::GROK);
    assert!(state.store.list_sessions().unwrap().is_empty());

    let codex = OpenRequest {
        agent: Some(AgentId::CODEX),
        ..open_request()
    };
    assert_eq!(check_open(&state, &codex).await.unwrap(), AgentId::CODEX);
}

/// A list emptied on purpose is decided, so it refuses every agent.
#[tokio::test]
async fn an_empty_added_list_refuses_every_agent() {
    let (state, _dir) = state_for_opening("coordinator-open-session-nothing-added");
    state.store.set_added_agents_if_undecided(&[]).unwrap();
    for agent in AgentId::ALL {
        let err = check_open(
            &state,
            &OpenRequest {
                agent: Some(agent),
                ..open_request()
            },
        )
        .await
        .unwrap_err();
        let coded = err.downcast_ref::<CodedError>().expect("a coded error");
        assert_eq!(coded.code, error_code::AGENT_NOT_ADDED);
    }
}

/// A session's account is its own pick, else the project's reference for its agent, else the
/// workspace's, else the default account: a project's reference overrides the workspace's, and one
/// left unset falls back to it, agent by agent. Another agent's account is never borrowed.
#[test]
fn a_sessions_account_is_its_own_pick_else_its_projects_else_its_workspaces() {
    let (state, _dir) = crate::test_support::app_state("coordinator-session-account");
    for (id, agent, name, dir) in [
        (
            "claude-acct",
            AgentId::CLAUDE,
            "Claude work",
            "/home/u/.claude-alt",
        ),
        (
            "claude-other",
            AgentId::CLAUDE,
            "Claude other",
            "/home/u/.claude-other",
        ),
        (
            "claude-project",
            AgentId::CLAUDE,
            "Claude project",
            "/home/u/.claude-project",
        ),
        (
            "codex-acct",
            AgentId::CODEX,
            "Codex work",
            "/home/u/.codex-alt",
        ),
        (
            "grok-project",
            AgentId::GROK,
            "Grok project",
            "/home/u/.grok-project",
        ),
    ] {
        state
            .store
            .insert_account(&Account {
                id: id.to_string(),
                agent,
                name: name.to_string(),
                config_dir: dir.to_string(),
                share_default_config: false,
                share_default_config_incomplete: false,
                disabled: false,
                versions: Default::default(),
            })
            .unwrap();
    }
    let mut workspace = workspace(AgentId::CLAUDE, Path::new("/tmp/unused"));
    workspace.accounts[AgentId::CLAUDE] = Some("claude-acct".to_string());
    workspace.accounts[AgentId::CODEX] = Some("codex-acct".to_string());

    let resolved = |agent: AgentId, project: Option<&Project>, chosen: Option<Option<&str>>| {
        session_account(
            &state,
            agent,
            &workspace,
            project,
            chosen.map(|choice| choice.map(str::to_string)),
        )
        .unwrap()
    };
    let account = |id: &str, dir: &str| (Some(id.to_string()), Some(dir.to_string()));
    let project = |claude: ProjectAccount, grok: ProjectAccount| {
        let mut project = project_of("workspace-1", "project-1");
        project.accounts[AgentId::CLAUDE] = claude;
        project.accounts[AgentId::GROK] = grok;
        Some(project)
    };
    let claude_acct = || account("claude-acct", "/home/u/.claude-alt");
    let claude_other = || account("claude-other", "/home/u/.claude-other");
    let claude_project = || account("claude-project", "/home/u/.claude-project");
    let codex_acct = || account("codex-acct", "/home/u/.codex-alt");

    // (agent, the session's project, the choice made for the session, what it launches under)
    let cases = [
        // No project and no choice: the workspace's account for the session's own agent.
        (AgentId::CLAUDE, None, None, claude_acct()),
        (AgentId::CODEX, None, None, codex_acct()),
        // Nothing referenced for Grok, and another agent's account is never borrowed for it:
        // the default account, which pins nothing.
        (AgentId::GROK, None, None, (None, None)),
        // A choice wins over the workspace's reference...
        (
            AgentId::CLAUDE,
            None,
            Some(Some("claude-other")),
            claude_other(),
        ),
        // ...and a choice of the default account wins over it too.
        (AgentId::CLAUDE, None, Some(None), (None, None)),
        // The project's reference wins over the workspace's...
        (
            AgentId::CLAUDE,
            project(pins("claude-project"), pins("grok-project")),
            None,
            claude_project(),
        ),
        // ...a project that sets nothing for the agent falls back to the workspace's...
        (
            AgentId::CODEX,
            project(pins("claude-project"), pins("grok-project")),
            None,
            codex_acct(),
        ),
        // ...and to the default account when the workspace sets nothing either; the project's
        // reference for another agent is never borrowed.
        (
            AgentId::GROK,
            project(pins("claude-project"), pins("grok-project")),
            None,
            account("grok-project", "/home/u/.grok-project"),
        ),
        (
            AgentId::GROK,
            project(pins("claude-project"), ProjectAccount::Inherit),
            None,
            (None, None),
        ),
        // A project that says the default account ends the chain there, where the workspace would
        // have named an account; the agents it says nothing for still inherit.
        (
            AgentId::CLAUDE,
            project(ProjectAccount::Default, ProjectAccount::Inherit),
            None,
            (None, None),
        ),
        (
            AgentId::CODEX,
            project(ProjectAccount::Default, ProjectAccount::Inherit),
            None,
            codex_acct(),
        ),
        // The session's own pick wins over the project's reference, the default account
        // included, and over a project that says the default account.
        (
            AgentId::CLAUDE,
            project(ProjectAccount::Default, ProjectAccount::Inherit),
            Some(Some("claude-other")),
            claude_other(),
        ),
        (
            AgentId::CLAUDE,
            project(pins("claude-project"), ProjectAccount::Inherit),
            Some(Some("claude-other")),
            claude_other(),
        ),
        (
            AgentId::CLAUDE,
            project(pins("claude-project"), ProjectAccount::Inherit),
            Some(None),
            (None, None),
        ),
    ];
    for (index, (agent, project, chosen, expected)) in cases.into_iter().enumerate() {
        assert_eq!(
            resolved(agent, project.as_ref(), chosen),
            expected,
            "case {index}: {agent:?} {chosen:?}"
        );
    }

    // A choice naming no account, or an account of another agent, is refused.
    for chosen in ["missing", "codex-acct"] {
        let err = session_account(
            &state,
            AgentId::CLAUDE,
            &workspace,
            None,
            Some(Some(chosen.to_string())),
        )
        .expect_err(chosen);
        let coded = err.downcast_ref::<CodedError>().expect("a coded error");
        assert_eq!(coded.code, error_code::UNKNOWN_ACCOUNT, "{chosen}");
    }
}

/// A project session falls back to the project's own default, then the workspace's project
/// session agent, then (for a workspace that names none) `default_agent`; a hub session
/// always takes `default_agent`.
#[test]
fn a_session_agent_falls_back_through_the_project_to_the_project_session_default() {
    let workdir = Path::new("/tmp/workspace-1");
    let mut workspace = workspace(AgentId::CLAUDE, workdir);
    let mut project = project_of("workspace-1", "p1");
    assert_eq!(
        session_agent(None, Some(&project), &workspace),
        AgentId::CLAUDE
    );

    workspace.project_session_agent = Some(AgentId::CODEX);
    assert_eq!(
        session_agent(None, Some(&project), &workspace),
        AgentId::CODEX
    );
    assert_eq!(session_agent(None, None, &workspace), AgentId::CLAUDE);

    project.default_agent = Some(AgentId::GROK);
    assert_eq!(
        session_agent(None, Some(&project), &workspace),
        AgentId::GROK
    );
    assert_eq!(
        session_agent(Some(AgentId::CLAUDE), Some(&project), &workspace),
        AgentId::CLAUDE
    );
}

/// What a listing says of an account's reason: turned off or gone first, then logged out, then a
/// used-up quota, and a running sharing change last, so an account found logged out is not named
/// for a quota it also happens to have used up.
#[test]
fn why_an_account_cannot_open_is_judged_in_a_fixed_order() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-cannot-open");
    let why = |account: Option<&str>| cannot_open(&state, AgentId::CLAUDE, account).unwrap();
    assert!(why(None).is_none());

    hold_used_up(&state, None, Some(60_000), false);
    assert!(matches!(why(None), Some(CannotOpen::QuotaUsedUp(_))));
    hold_used_up(&state, None, Some(60_000), true);
    assert!(matches!(why(None), Some(CannotOpen::SignedOut)));

    insert_claude_account(&state, "off", true);
    insert_claude_account(&state, "on", false);
    assert!(matches!(why(Some("off")), Some(CannotOpen::Unusable)));
    assert!(matches!(why(Some("gone")), Some(CannotOpen::Unusable)));
    assert!(why(Some("on")).is_none());
    let account = state.store.get_account("on").unwrap().unwrap();
    let (_, lock) = state.lock_account_sharing(&account, |_, _| Ok(())).unwrap();
    assert!(matches!(
        why(Some("on")),
        Some(CannotOpen::SharingInProgress)
    ));
    drop(lock);
    assert!(why(Some("on")).is_none());
}

/// The accounts of an agent as a listing shows them: the default account first under the name the
/// user gave it, then the stored ones, each with its directory and whether it is turned off.
#[test]
fn the_candidate_accounts_are_listed_with_their_names_and_directories() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-candidate-accounts");
    insert_claude_account(&state, "off", true);
    state
        .store
        .set_default_account_name(AgentId::CLAUDE, Some("Mine"))
        .unwrap();

    let listed: Vec<_> = candidate_accounts(&state, AgentId::CLAUDE)
        .unwrap()
        .into_iter()
        .map(|candidate| {
            (
                candidate.id,
                candidate.config_dir,
                candidate.name,
                candidate.disabled,
            )
        })
        .collect();

    let dir_of = |id: &str| state.store.get_account(id).unwrap().unwrap().config_dir;
    assert_eq!(
        listed,
        [
            (None, None, "Mine".to_string(), false),
            (
                Some("claude-a".to_string()),
                Some(dir_of("claude-a")),
                "claude-a".to_string(),
                false
            ),
            (
                Some("off".to_string()),
                Some("/tmp/off".to_string()),
                "off".to_string(),
                true
            ),
        ]
    );
}

/// A provider with no quota probe and no windows has its accounts' sign-in read apart from quota
/// (`AccountOps::sign_in_state`): opening a session on one is refused with `account_not_signed_in` once it
/// reads as signed out and accepted once it reads as signed in, and automatic selection passes a
/// signed-out account over without losing the signed-in one's place in the saved order. A reading
/// that cannot tell refuses nothing.
#[tokio::test]
async fn an_account_of_a_provider_with_no_quota_is_refused_and_chosen_by_its_sign_in_reading() {
    use crate::accounts::quotas::{refresh_for_test, Scope, ShellSource};
    use crate::providers::test_provider::SIGN_IN_RECORD;

    let (state, dir) = state_for_opening("sign-in-reading-choice");
    state.set_agent_availability(vec![crate::protocol::AgentAvailability {
        agent: AgentId::TEST,
        availability: Availability::Available,
        default_account_dir: None,
    }]);
    state.store.set_auto_select_account(true).unwrap();
    set_account_disabled(&state, AgentId::TEST, None, true).unwrap();
    let mut dirs = Vec::new();
    for id in ["first", "second"] {
        let account_dir = dir.join(id);
        std::fs::create_dir(&account_dir).unwrap();
        state
            .store
            .insert_account(&Account {
                id: id.to_string(),
                agent: AgentId::TEST,
                name: id.to_string(),
                config_dir: account_dir.to_string_lossy().into_owned(),
                share_default_config: false,
                share_default_config_incomplete: false,
                disabled: false,
                versions: Default::default(),
            })
            .unwrap();
        dirs.push(account_dir);
    }
    let shell: ShellSource = Arc::new(|| Ok(Default::default()));
    let scope = Scope {
        agent: Some(AgentId::TEST),
        account: None,
    };
    let record = |index: usize, text: &str| {
        std::fs::write(dirs[index].join(SIGN_IN_RECORD), text).unwrap();
    };
    let read_again = || async {
        for id in ["first", "second"] {
            state.account_quotas.make_due(AgentId::TEST, Some(id));
        }
        refresh_for_test(&state, &scope, shell.clone()).await;
    };
    let named = |account: &str| OpenRequest {
        agent: Some(AgentId::TEST),
        account: Some(Some(account.to_string())),
        ..open_request()
    };
    let chosen = || {
        resolve_open(
            &state,
            &OpenRequest {
                agent: Some(AgentId::TEST),
                ..open_request()
            },
        )
        .map(|resolved| resolved.account_id)
    };

    // Cannot tell: nothing is refused, and the saved order decides.
    read_again().await;
    assert!(resolve_open(&state, &named("first")).is_ok());
    assert_eq!(chosen().unwrap().as_deref(), Some("first"));

    record(0, "signed-out\n");
    record(1, "signed-in two@example.com\n");
    read_again().await;
    let refused = resolve_open(&state, &named("first"))
        .err()
        .expect("refused");
    assert_eq!(code_of(&refused), error_code::ACCOUNT_NOT_SIGNED_IN);
    assert!(resolve_open(&state, &named("second")).is_ok());
    // The signed-out account is passed over by automatic selection.
    assert_eq!(chosen().unwrap().as_deref(), Some("second"));

    record(0, "signed-in one@example.com\n");
    read_again().await;
    assert!(resolve_open(&state, &named("first")).is_ok());
    assert_eq!(chosen().unwrap().as_deref(), Some("first"));
}

/// Adds a stored account of the test-only provider (no quota probe, no windows) for each of
/// `readings` (its id, and whether it is signed in) and holds a reading for it, as the account poll
/// would publish it from the provider's sign-in reading: signed in with an email, or signed out.
/// The accounts' directories are `/tmp/<id>`.
fn hold_sign_in_readings(state: &Arc<AppState>, readings: &[(&str, bool)]) {
    use crate::protocol::{AccountQuota, QuotaUnavailable};

    state.set_agent_availability(vec![crate::protocol::AgentAvailability {
        agent: AgentId::TEST,
        availability: Availability::Available,
        default_account_dir: None,
    }]);
    set_account_disabled(state, AgentId::TEST, None, true).unwrap();
    for (id, signed_in) in readings {
        state
            .store
            .insert_account(&Account {
                id: id.to_string(),
                agent: AgentId::TEST,
                name: id.to_string(),
                config_dir: format!("/tmp/{id}"),
                share_default_config: false,
                share_default_config_incomplete: false,
                disabled: false,
                versions: Default::default(),
            })
            .unwrap();
        state.account_quotas.hold_in_dir_for_test(
            &AccountQuota {
                reset_credits: None,
                agent: AgentId::TEST,
                account: Some(id.to_string()),
                fetched_at: 1,
                plan: None,
                email: signed_in.then(|| format!("{id}@example.com")),
                windows: Vec::new(),
                unavailable: (!signed_in).then(|| {
                    QuotaUnavailable::new(
                        crate::protocol::quota_unavailable_code::NOT_SIGNED_IN,
                        "not signed in",
                        &[],
                    )
                }),
            },
            &format!("/tmp/{id}"),
        );
    }
}

/// An account of a provider with no quota can be opened on when signed in. Automatic selection
/// uses the saved order among signed-in accounts of that provider.
#[tokio::test]
async fn an_account_with_no_quota_is_never_used_up_and_keeps_its_place_in_the_saved_order() {
    let (state, _dir) = state_for_opening("no-quota-never-used-up");
    state.store.set_auto_select_account(true).unwrap();
    hold_sign_in_readings(&state, &[("first", true), ("second", true), ("out", false)]);
    let refusal = |account: &str, gate: AccountGate| {
        let request = OpenRequest {
            agent: Some(AgentId::TEST),
            account: Some(Some(account.to_string())),
            ..open_request()
        };
        resolve_open_with(&state, &request, gate)
            .err()
            .map(|err| code_of(&err))
    };
    for gate in [
        AccountGate::Full,
        AccountGate::SignedIn,
        AccountGate::DisabledOnly,
    ] {
        assert_eq!(refusal("first", gate), None, "{gate:?}");
    }
    for gate in [AccountGate::Full, AccountGate::SignedIn] {
        assert_eq!(
            refusal("out", gate),
            Some(error_code::ACCOUNT_NOT_SIGNED_IN),
            "{gate:?}"
        );
    }
    assert_eq!(refusal("out", AccountGate::DisabledOnly), None);

    let on = |account: &str| OpenRequest {
        agent: Some(AgentId::TEST),
        account: Some(Some(account.to_string())),
        ..open_request()
    };
    assert_eq!(
        check_open(&state, &on("first")).await.unwrap(),
        AgentId::TEST
    );
    let refused = check_open(&state, &on("out")).await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::ACCOUNT_NOT_SIGNED_IN);

    // The saved order decides among accounts of no quota, and a signed-out one is passed over.
    let chosen = || {
        resolve_open(
            &state,
            &OpenRequest {
                agent: Some(AgentId::TEST),
                ..open_request()
            },
        )
        .map(|resolved| resolved.account_id)
        .unwrap()
    };
    state
        .store
        .reorder_accounts(
            AgentId::TEST,
            &[
                Some("out".to_string()),
                Some("second".to_string()),
                None,
                Some("first".to_string()),
            ],
        )
        .unwrap();
    assert_eq!(chosen().as_deref(), Some("second"));
    state
        .store
        .reorder_accounts(
            AgentId::TEST,
            &[
                Some("first".to_string()),
                Some("second".to_string()),
                Some("out".to_string()),
                None,
            ],
        )
        .unwrap();
    assert_eq!(chosen().as_deref(), Some("first"));
    // No account is used up, so none qualifies as the one that becomes usable soonest.
    assert_eq!(
        soonest_available_account(&state, AgentId::TEST).unwrap(),
        None
    );
}

/// The automatic switch at a usage limit has no quota to weigh for a provider with no quota window:
/// its target is the first usable account in the saved order other than the current one, a
/// signed-out account is passed over, and none is picked when no other account is usable.
#[test]
fn the_switch_target_of_a_provider_with_no_quota_is_the_next_usable_account_in_saved_order() {
    let (state, _dir) = state_for_opening("no-quota-switch-target");
    hold_sign_in_readings(
        &state,
        &[("a", true), ("out", false), ("b", true), ("c", true)],
    );
    let order = |ids: &[&str]| {
        let mut order: Vec<Option<String>> = ids.iter().map(|id| Some(id.to_string())).collect();
        order.push(None);
        state.store.reorder_accounts(AgentId::TEST, &order).unwrap();
    };
    let target = |except: &[&str]| {
        let except: Vec<Option<String>> = except.iter().map(|id| Some(id.to_string())).collect();
        switch_target_except(&state, AgentId::TEST, &except, true).unwrap()
    };
    order(&["a", "out", "b", "c"]);
    // The next signed-in account in the saved order, the signed-out one passed over.
    assert_eq!(target(&["a"]), Some(Some("b".to_string())));
    assert_eq!(target(&["a", "b"]), Some(Some("c".to_string())));
    order(&["c", "b", "a", "out"]);
    assert_eq!(target(&["c"]), Some(Some("b".to_string())));
    // Nothing else usable: the default account is turned off, the rest are excepted or signed out.
    assert_eq!(target(&["a", "b", "c"]), None);
}
