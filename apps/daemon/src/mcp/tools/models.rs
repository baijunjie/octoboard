//! The tool with which a session reads the models an agent offers, `list_agent_models`: the values
//! the `model` and `effort` of every tool that starts or configures a session must be among. It
//! reads the listing the application's own pickers read, with its cache, so a call runs no agent
//! CLI while a listing is fresh.

use std::sync::Arc;

use anyhow::Result;
use serde_json::{json, Map, Value};

use crate::accounts::choice::started_session_account;
use crate::agents::launch_settings;
use crate::protocol::{AgentId, Session, SessionKind};
use crate::state::AppState;

use crate::mcp::lookup::{
    optional_string, own_console, own_project, parse_agent, required_str, resolve_account,
    resolve_project,
};
use crate::mcp::views::account_fields;

/// The models `agent` offers under `account` (an account's id or name, else the account a session
/// of `agent` the caller started now in `project` would open on), each with its efforts, and the
/// model a session gets when no setting names one. When the agent cannot be asked, `models` is
/// empty and `unavailable` says why, as the application's own listing does.
pub(in crate::mcp) async fn list_agent_models(
    state: &Arc<AppState>,
    caller: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let agent = parse_agent(required_str(arguments, "agent")?)?;
    let account = match optional_string(arguments, "account") {
        Some(wanted) => resolve_account(state, agent, &wanted)?,
        None => opening_account(state, caller, agent, arguments)?,
    };
    let (listing, default) = launch_settings::agent_models(state, agent, &account).await?;
    let (account, account_name) = account_fields(state, agent, account.as_deref())?;
    Ok(json!({
        "agent": agent,
        "account": account,
        "account_name": account_name,
        "default_model": default.as_ref().map(|default| &default.id),
        "default_model_source": default.as_ref().map(|default| default.source),
        "models": listing.models,
        "unavailable": listing
            .unavailable
            .map(|reason| json!({ "code": reason.code, "message": reason.message })),
    }))
}

/// The account a session of `agent` that `caller` started now without naming one would open on:
/// in the project `project` names (a console session's choice; a project session's own), else a
/// console session of the caller's console. Each account has its own catalogue (a plan can offer
/// fewer models), so another account's would have the caller choose a model the session's account
/// does not offer.
fn opening_account(
    state: &Arc<AppState>,
    caller: &Session,
    agent: AgentId,
    arguments: &Map<String, Value>,
) -> Result<Option<String>> {
    let console = own_console(state, caller)?;
    let named = optional_string(arguments, "project");
    let project = match caller.kind {
        SessionKind::Console => named
            .map(|wanted| resolve_project(state, &caller.console_id, &wanted))
            .transpose()?,
        SessionKind::Project => Some(own_project(state, caller, named, NAME_ONLY)?),
    };
    started_session_account(state, caller, &console, project.as_ref(), agent)
}

/// What a project session's `project` may name, worded for [`own_project`]'s refusal.
const NAME_ONLY: &str = "name only";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::models::Listing;
    use crate::mcp::dispatch::call;
    use crate::mcp::test_support::{
        account, arguments, console_session, peer_state, project_session,
    };
    use crate::mcp::tools::sessions::open_session;
    use crate::protocol::{AgentId, AgentModel, ModelsUnavailable, ProjectAccount};
    use crate::test_support::{stand_in_launch, Launched, ScratchDir, StandIn};
    use std::sync::Mutex;

    async fn list(state: &Arc<AppState>, caller: &str, input: Value) -> Result<Value> {
        call(state, caller, "list_agent_models", &arguments(input)).await
    }

    /// Every kind of caller reads an agent's models with their efforts, of an account named by id
    /// or by name, else of the default account, which nothing in this fixture references away from.
    #[tokio::test]
    async fn the_models_of_an_agent_are_listed_with_their_efforts() {
        let (state, _dir) = peer_state("list-agent-models");
        state
            .store
            .insert_account(&account(
                "claude-work",
                AgentId::CLAUDE,
                "Work",
                "/tmp/claude-work",
            ))
            .unwrap();
        // A console session, an unbound project session and a bound one.
        for caller in ["a", "starter", "mine"] {
            let listed = list(&state, caller, json!({ "agent": "claude" }))
                .await
                .unwrap();
            assert_eq!(listed["agent"], "claude", "{caller}");
            assert_eq!(listed["account"], "default", "{caller}");
            let models = listed["models"].as_array().unwrap();
            assert!(!models.is_empty(), "{caller}");
            assert!(models[0]["id"].is_string() && models[0]["name"].is_string());
            assert!(models[0]["efforts"].is_array());
            assert!(listed["unavailable"].is_null(), "{caller}");
        }
        for wanted in ["claude-work", "work", "Work", "default"] {
            let named = list(&state, "a", json!({ "agent": "claude", "account": wanted }))
                .await
                .unwrap();
            let expected = if wanted == "default" {
                "default"
            } else {
                "claude-work"
            };
            assert_eq!(named["account"], expected, "{wanted}");
            assert!(!named["models"].as_array().unwrap().is_empty());
        }
    }

    /// The result names the model a session of the account gets when no setting names one, with
    /// each model's version and availability, and the account's Claude Code configuration wins.
    #[tokio::test]
    async fn the_default_model_and_what_each_model_is_are_listed() {
        use crate::adapter::claude::models::fixtures::{write_claude_account, CLAUDE_CATALOGUE};
        let (state, dir) = peer_state("list-agent-models-default");
        let pinned = dir.join("pinned");
        std::fs::create_dir_all(&pinned).unwrap();
        write_claude_account(
            &pinned.join(".claude.json"),
            &pinned,
            "[]",
            Some(CLAUDE_CATALOGUE),
        );
        state
            .store
            .insert_account(&account(
                "claude-work",
                AgentId::CLAUDE,
                "Work",
                pinned.to_string_lossy(),
            ))
            .unwrap();
        let input = json!({ "agent": "claude", "account": "Work" });
        let listed = list(&state, "a", input.clone()).await.unwrap();
        assert_eq!(listed["default_model"], "opus");
        assert_eq!(listed["default_model_source"], "best_available");
        assert_eq!(listed["models"][0]["version"], "Fable 5.1");
        assert_eq!(listed["models"][0]["available"], false);
        assert_eq!(listed["models"][1]["available"], true);
        std::fs::write(pinned.join("settings.json"), r#"{"model":"sonnet"}"#).unwrap();
        let listed = list(&state, "a", input).await.unwrap();
        assert_eq!(listed["default_model"], "sonnet");
        assert_eq!(listed["default_model_source"], "configured");
        // The default account's home is unknown under test, and Codex has no default.
        let listed = list(&state, "a", json!({ "agent": "codex" }))
            .await
            .unwrap();
        assert!(listed["default_model"].is_null() && listed["default_model_source"].is_null());
    }

    /// The catalogue read is the named account's: a listing held for its directory is what comes
    /// back, and a listing that failed comes back empty with its reason.
    #[tokio::test]
    async fn the_named_accounts_own_catalogue_is_read() {
        let (state, _dir) = peer_state("list-agent-models-account");
        for (id, name) in [("codex-ok", "Ok"), ("codex-down", "Down")] {
            state
                .store
                .insert_account(&account(id, AgentId::CODEX, name, format!("/tmp/{id}")))
                .unwrap();
        }
        let held = |id: &str, listing: Listing| {
            state.agent_models.get_or_load(
                AgentId::CODEX,
                Some(std::path::Path::new(&format!("/tmp/{id}"))),
                || listing,
            );
        };
        held(
            "codex-ok",
            Listing {
                models: vec![AgentModel {
                    id: "gpt-test".to_string(),
                    name: "GPT Test".to_string(),
                    efforts: vec!["low".to_string(), "high".to_string()],
                    version: None,
                    available: None,
                }],
                unavailable: None,
            },
        );
        held(
            "codex-down",
            Listing {
                models: Vec::new(),
                unavailable: Some(ModelsUnavailable::new(
                    crate::protocol::models_unavailable_code::COMMAND_FAILED,
                    "the agent is down",
                    &[],
                )),
            },
        );
        for caller in ["a", "starter", "mine"] {
            let listed = list(&state, caller, json!({ "agent": "codex", "account": "Ok" }))
                .await
                .unwrap();
            assert_eq!(listed["account"], "codex-ok", "{caller}");
            assert_eq!(
                listed["models"],
                json!([{ "id": "gpt-test", "name": "GPT Test", "efforts": ["low", "high"] }]),
                "{caller}"
            );
            assert!(listed["unavailable"].is_null(), "{caller}");

            let down = list(
                &state,
                caller,
                json!({ "agent": "codex", "account": "codex-down" }),
            )
            .await
            .unwrap();
            assert_eq!(down["models"], json!([]), "{caller}");
            assert_eq!(
                down["unavailable"],
                json!({ "code": "models_command_failed", "message": "the agent is down" }),
                "{caller}"
            );
        }
    }

    /// An agent that is not one, a missing agent, an account that does not exist and one of
    /// another agent are refused.
    #[tokio::test]
    async fn an_unknown_agent_or_account_is_refused() {
        let (state, _dir) = peer_state("list-agent-models-refused");
        state
            .store
            .insert_account(&account(
                "codex-work",
                AgentId::CODEX,
                "Work",
                "/tmp/codex-work",
            ))
            .unwrap();
        for (input, reason) in [
            (json!({}), "`agent` is required"),
            (json!({ "agent": "no-such-agent" }), "is not one of"),
            (
                json!({ "agent": "claude", "account": "missing" }),
                "missing",
            ),
            // An account of Codex is no account of Claude, by id or by name.
            (
                json!({ "agent": "claude", "account": "codex-work" }),
                "codex-work",
            ),
            (json!({ "agent": "claude", "account": "Work" }), "Work"),
        ] {
            let err = list(&state, "a", input.clone()).await.expect_err("refused");
            assert!(err.to_string().contains(reason), "{input}: {err}");
        }
    }

    /// A Codex fixture whose default account is named "Free" and offers nothing the test holds,
    /// and whose stored accounts "Work" and "Other" each hold a catalogue of one model of their
    /// own, so the model listed tells whose catalogue was read.
    fn codex_state(name: &str) -> (Arc<AppState>, ScratchDir) {
        let (state, dir) = peer_state(name);
        state
            .store
            .set_default_account_name(AgentId::CODEX, Some("Free"))
            .unwrap();
        for (id, label, model) in [
            ("codex-work", "Work", "gpt-work"),
            ("codex-other", "Other", "gpt-other"),
        ] {
            let config_dir = format!("/tmp/{id}");
            state
                .store
                .insert_account(&account(id, AgentId::CODEX, label, config_dir.clone()))
                .unwrap();
            state.agent_models.get_or_load(
                AgentId::CODEX,
                Some(std::path::Path::new(&config_dir)),
                || Listing {
                    models: vec![AgentModel {
                        id: model.to_string(),
                        name: model.to_string(),
                        efforts: Vec::new(),
                        version: None,
                        available: None,
                    }],
                    unavailable: None,
                },
            );
        }
        (state, dir)
    }

    fn reference_console_account(state: &Arc<AppState>, account: Option<&str>) {
        let mut console = state.store.get_console("console-1").unwrap().unwrap();
        console.accounts[AgentId::CODEX] = account.map(str::to_string);
        state.store.update_console(&console).unwrap();
    }

    fn reference_project_account(state: &Arc<AppState>, account: ProjectAccount) {
        let mut project = state.store.get_project("project-1").unwrap().unwrap();
        project.accounts[AgentId::CODEX] = account;
        state.store.update_project(&project).unwrap();
    }

    /// Makes `session` a session of Codex on the account "Work".
    fn insert_codex_caller(state: &Arc<AppState>, mut session: Session) {
        session.agent = AgentId::CODEX;
        session.account_id = Some("codex-work".to_string());
        session.config_dir = Some("/tmp/codex-work".to_string());
        state.store.insert_session(&session).unwrap();
    }

    /// The account the answer names, its display name and the ids of the models it lists.
    async fn listed_from(
        state: &Arc<AppState>,
        caller: &str,
        input: Value,
    ) -> (String, String, Vec<String>) {
        let listed = list(state, caller, input).await.unwrap();
        let models = listed["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|model| model["id"].as_str().unwrap().to_string())
            .collect();
        (
            listed["account"].as_str().unwrap().to_string(),
            listed["account_name"].as_str().unwrap().to_string(),
            models,
        )
    }

    fn work() -> (String, String, Vec<String>) {
        (
            "codex-work".to_string(),
            "Work".to_string(),
            vec!["gpt-work".to_string()],
        )
    }

    fn other() -> (String, String, Vec<String>) {
        (
            "codex-other".to_string(),
            "Other".to_string(),
            vec!["gpt-other".to_string()],
        )
    }

    /// The default account is listed under its own name, whatever models it offers.
    async fn assert_default(state: &Arc<AppState>, caller: &str) {
        let (account, name, _) = listed_from(state, caller, json!({ "agent": "codex" })).await;
        assert_eq!(
            (account.as_str(), name.as_str()),
            ("default", "Free"),
            "{caller}"
        );
    }

    /// With no account named and automatic selection off, a project session reads the catalogue
    /// of the account its project references for the agent, as `open_session` would open it,
    /// else its console's where the project inherits, and the default account where the project
    /// says so.
    #[tokio::test]
    async fn a_project_sessions_listing_is_of_its_projects_account() {
        let (state, _dir) = codex_state("list-agent-models-project-account");
        reference_console_account(&state, Some("codex-other"));
        reference_project_account(
            &state,
            ProjectAccount::Account {
                id: "codex-work".to_string(),
            },
        );
        for caller in ["starter", "mine"] {
            assert_eq!(
                listed_from(&state, caller, json!({ "agent": "codex" })).await,
                work(),
                "{caller}"
            );
        }

        reference_project_account(&state, ProjectAccount::Inherit);
        assert_eq!(
            listed_from(&state, "starter", json!({ "agent": "codex" })).await,
            other()
        );

        reference_project_account(&state, ProjectAccount::Default);
        assert_default(&state, "starter").await;
    }

    /// A console session names the project the session would open in: it reads that project's
    /// reference for the agent, the console's where the project inherits, and the console's own
    /// where it names none.
    #[tokio::test]
    async fn a_console_sessions_listing_is_of_the_project_it_names_else_its_console() {
        let (state, _dir) = codex_state("list-agent-models-console-account");
        reference_console_account(&state, Some("codex-other"));
        reference_project_account(
            &state,
            ProjectAccount::Account {
                id: "codex-work".to_string(),
            },
        );
        let named = |project: &str| json!({ "agent": "codex", "project": project });
        assert_eq!(listed_from(&state, "a", named("project-1")).await, work());
        assert_eq!(
            listed_from(&state, "a", json!({ "agent": "codex" })).await,
            other()
        );

        let mut third = state.store.get_project("project-3").unwrap().unwrap();
        third.accounts[AgentId::CODEX] = ProjectAccount::Default;
        state.store.update_project(&third).unwrap();
        let (account, name, _) = listed_from(&state, "a", named("project-3")).await;
        assert_eq!((account.as_str(), name.as_str()), ("default", "Free"));

        third.accounts[AgentId::CODEX] = ProjectAccount::Inherit;
        state.store.update_project(&third).unwrap();
        assert_eq!(listed_from(&state, "a", named("project-3")).await, other());
    }

    /// A project session may name only its own project, and a console session only one of its
    /// console's; any other is refused. `project` is not read where `account` is named.
    #[tokio::test]
    async fn a_project_other_than_the_callers_is_refused() {
        let (state, _dir) = codex_state("list-agent-models-project-refused");
        for (caller, project, reason) in [
            ("starter", "project-3", "your own project"),
            ("a", "project-2", "no project"),
        ] {
            let err = list(
                &state,
                caller,
                json!({ "agent": "codex", "project": project }),
            )
            .await
            .expect_err("refused");
            assert!(err.to_string().contains(reason), "{caller}: {err}");
        }
        list(
            &state,
            "starter",
            json!({ "agent": "codex", "project": "project-1" }),
        )
        .await
        .unwrap();
        assert_eq!(
            listed_from(
                &state,
                "starter",
                json!({ "agent": "codex", "account": "Other", "project": "project-3" })
            )
            .await,
            other()
        );
    }

    /// A session of the listed agent is opened on its own account when that can open one,
    /// whatever its project or console references, as `open_session` does; when it cannot (turned
    /// off), the references decide.
    #[tokio::test]
    async fn a_caller_of_the_listed_agent_lists_its_own_account() {
        let (state, _dir) = codex_state("list-agent-models-callers-account");
        reference_console_account(&state, Some("codex-other"));
        reference_project_account(
            &state,
            ProjectAccount::Account {
                id: "codex-other".to_string(),
            },
        );
        insert_codex_caller(&state, project_session("codex-mine", "console-1", None));
        insert_codex_caller(&state, console_session("codex-console"));
        let named = json!({ "agent": "codex", "project": "project-3" });
        for automatic in [false, true] {
            state.store.set_auto_select_account(automatic).unwrap();
            for caller in ["codex-mine", "codex-console"] {
                assert_eq!(
                    listed_from(&state, caller, json!({ "agent": "codex" })).await,
                    work(),
                    "{caller} {automatic}"
                );
            }
            assert_eq!(
                listed_from(&state, "codex-console", named.clone()).await,
                work(),
                "{automatic}"
            );
            assert_eq!(
                listed_from(&state, "starter", json!({ "agent": "codex" })).await,
                other(),
                "{automatic}"
            );
        }

        state
            .store
            .set_account_disabled("codex-work", true)
            .unwrap();
        for automatic in [false, true] {
            state.store.set_auto_select_account(automatic).unwrap();
            for caller in ["codex-mine", "codex-console"] {
                assert_eq!(
                    listed_from(&state, caller, json!({ "agent": "codex" })).await,
                    other(),
                    "{caller} {automatic}"
                );
            }
        }
    }

    /// The account listed is the one `open_session` opens a session of the agent on, for every
    /// kind of caller and each way the settings can point: the references, the default account,
    /// the caller's own account and the automatic choice.
    #[tokio::test]
    async fn the_listed_account_is_the_one_open_session_opens_on() {
        let (state, _dir) = codex_state("list-agent-models-parity");
        insert_codex_caller(&state, project_session("codex-mine", "console-1", None));
        insert_codex_caller(&state, console_session("codex-console"));
        let launches = Arc::new(Mutex::new(Vec::<Launched>::new()));
        let started = Arc::new(Mutex::new(Vec::<StandIn>::new()));
        let settings = [
            // The references and the default account, then a default account that is turned off,
            // which only the automatic choice gets past.
            (
                "nothing referenced",
                false,
                false,
                None,
                ProjectAccount::Inherit,
            ),
            (
                "referenced",
                false,
                false,
                Some("codex-other"),
                ProjectAccount::Account {
                    id: "codex-work".to_string(),
                },
            ),
            (
                "project says default",
                false,
                false,
                Some("codex-other"),
                ProjectAccount::Default,
            ),
            (
                "default turned off, automatic",
                true,
                true,
                Some("codex-other"),
                ProjectAccount::Default,
            ),
        ];
        for (label, automatic, default_off, console_account, project_account) in settings {
            state.store.set_auto_select_account(automatic).unwrap();
            state
                .store
                .set_default_account_disabled(AgentId::CODEX, default_off)
                .unwrap();
            reference_console_account(&state, console_account);
            reference_project_account(&state, project_account);
            for caller in ["a", "starter", "codex-mine", "codex-console"] {
                let record = state.session_record(caller).unwrap();
                let input = json!({ "agent": "codex", "project": "project-1" });
                let listed = list(&state, caller, input.clone()).await.unwrap();
                let mut open = input;
                open["brief"] = json!({ "goal": "x" });
                let opened = open_session(
                    &state,
                    &record,
                    &arguments(open),
                    stand_in_launch(&started, &launches, || {}),
                )
                .await
                .unwrap();
                assert_eq!(listed["account"], opened["account"], "{label}: {caller}");
                assert_eq!(
                    listed["account_name"], opened["account_name"],
                    "{label}: {caller}"
                );
            }
        }
    }

    /// Where nothing references an account, every kind of caller reads the default account's.
    #[tokio::test]
    async fn the_default_accounts_listing_is_read_when_nothing_references_an_account() {
        let (state, _dir) = codex_state("list-agent-models-default-account");
        for caller in ["a", "starter", "mine"] {
            assert_default(&state, caller).await;
        }
    }

    /// An account that is named wins over what the caller's project or console references, and
    /// over the automatic choice, and the answer names it and its display name.
    #[tokio::test]
    async fn a_named_account_wins_over_the_references_and_the_automatic_choice() {
        let (state, _dir) = codex_state("list-agent-models-named-wins");
        reference_console_account(&state, Some("codex-work"));
        reference_project_account(
            &state,
            ProjectAccount::Account {
                id: "codex-work".to_string(),
            },
        );
        for automatic in [false, true] {
            state.store.set_auto_select_account(automatic).unwrap();
            for caller in ["a", "starter"] {
                for wanted in ["codex-other", "Other"] {
                    assert_eq!(
                        listed_from(
                            &state,
                            caller,
                            json!({ "agent": "codex", "account": wanted })
                        )
                        .await,
                        other(),
                        "{caller} {wanted} {automatic}"
                    );
                }
                let (account, name, _) = listed_from(
                    &state,
                    caller,
                    json!({ "agent": "codex", "account": "default" }),
                )
                .await;
                assert_eq!(
                    (account.as_str(), name.as_str()),
                    ("default", "Free"),
                    "{caller} {automatic}"
                );
            }
        }
    }

    /// While automatic selection is on, a left-out account is the one the automatic choice picks:
    /// a stored account in place of a default account that cannot open a session, which the
    /// references would otherwise name. With it off, the same caller reads the referenced one.
    #[tokio::test]
    async fn the_automatic_choice_is_listed_while_automatic_selection_is_on() {
        let (state, _dir) = codex_state("list-agent-models-automatic");
        state
            .store
            .set_default_account_disabled(AgentId::CODEX, true)
            .unwrap();
        reference_project_account(&state, ProjectAccount::Default);
        reference_console_account(&state, None);
        for caller in ["a", "starter", "mine"] {
            assert_default(&state, caller).await;
        }

        state.store.set_auto_select_account(true).unwrap();
        for caller in ["a", "starter", "mine"] {
            assert_eq!(
                listed_from(&state, caller, json!({ "agent": "codex" })).await,
                work(),
                "{caller}"
            );
        }
    }

    /// While automatic selection is on, an account the caller's project references that can open
    /// a session stays the one listed: the automatic choice keeps a usable reference.
    #[tokio::test]
    async fn a_usable_reference_stays_listed_while_automatic_selection_is_on() {
        let (state, _dir) = codex_state("list-agent-models-automatic-reference");
        state.store.set_auto_select_account(true).unwrap();
        reference_project_account(
            &state,
            ProjectAccount::Account {
                id: "codex-other".to_string(),
            },
        );
        assert_eq!(
            listed_from(&state, "starter", json!({ "agent": "codex" })).await,
            other()
        );
    }

    /// The automatic choice is restricted to the agent asked about: where none of its accounts
    /// can open a session it picks nothing, another agent's usable account is never the one
    /// listed, and the references decide, a turned off account included.
    #[tokio::test]
    async fn the_automatic_choice_does_not_leave_the_agent() {
        let (state, _dir) = codex_state("list-agent-models-automatic-agent");
        state.store.set_auto_select_account(true).unwrap();
        state
            .store
            .set_added_agents_if_undecided(&[AgentId::CODEX, AgentId::CLAUDE])
            .unwrap();
        state
            .store
            .insert_account(&account(
                "claude-work",
                AgentId::CLAUDE,
                "Claude Work",
                "/tmp/claude-work",
            ))
            .unwrap();
        state
            .store
            .set_default_account_disabled(AgentId::CODEX, true)
            .unwrap();
        for id in ["codex-work", "codex-other"] {
            state.store.set_account_disabled(id, true).unwrap();
        }
        reference_console_account(&state, Some("codex-other"));
        reference_project_account(
            &state,
            ProjectAccount::Account {
                id: "codex-work".to_string(),
            },
        );
        assert_eq!(
            listed_from(&state, "starter", json!({ "agent": "codex" })).await,
            work()
        );
        assert_eq!(
            listed_from(&state, "a", json!({ "agent": "codex" })).await,
            other()
        );
    }
}
