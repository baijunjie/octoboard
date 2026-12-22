use serde_json::json;

use super::requests::request_session_schema;
use super::schemas::{open_session_schema, NAMING_LANGUAGE, STARTED_BY_A_SESSION};
use super::*;
use crate::protocol::CATCH_UP_HOURS;

/// Only the calls withdrawn when cancelled, and the one that sees to its own end, run on the
/// call's own task.
#[test]
fn only_the_withdrawn_calls_and_the_model_change_run_on_the_call() {
    for tool in WITHDRAWN_ON_CANCEL {
        assert!(runs_on_the_call(tool), "{tool}");
    }
    assert!(runs_on_the_call("set_session_model"));
    for tool in [
        "open_session",
        "report",
        "transfer_session",
        "transfer_branches",
        "list_scheduled_tasks",
        "list_scheduled_task_runs",
    ] {
        assert!(!runs_on_the_call(tool), "{tool}");
    }
}

/// A worker is chosen an agent by capability: a project session that owns sessions chooses the
/// agent of the worker it starts by capability, weighing the agents' tags, unless the user named
/// one, and the text gives no reason for it. A console session and a `request_session` peer name
/// another agent only when the user asked for it, and give no reason either; the account is named
/// only when the user asked, and `handoff_session` says nothing of tags.
#[test]
fn a_worker_is_chosen_by_capability_but_a_coordinator_or_peer_gets_only_the_agent_asked_for() {
    let text = |kind, tool: &str| {
        let tool = tool_by_name(kind, false, tool).unwrap();
        let schema = (tool.schema)();
        (
            tool.description.to_string(),
            schema["properties"]["agent"]["description"]
                .as_str()
                .unwrap()
                .to_string(),
            schema["properties"]["account"]["description"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        )
    };
    // No text states a reason for the rule: a session's need of the project's skills and
    // instructions cannot be asserted either way.
    let no_rationale = |label: &str, text: &str| {
        for rationale in [
            "skills and instructions",
            "set up for",
            "grasp of the whole project",
            "concrete piece of work",
            "needs none",
            "no need of",
        ] {
            assert!(!text.contains(rationale), "{label}: {rationale}: {text}");
        }
    };
    let (description, agent, _) = text(SessionKind::Project, "open_session");
    for (name, text) in [("description", &description), ("agent", &agent)] {
        assert!(text.contains("choose it by capability"), "{name}: {text}");
        assert!(
            text.contains("weighing the agents' tags in `list_agents`"),
            "{name}: {text}"
        );
        assert!(text.contains("Unless the user"), "{name}: {text}");
        no_rationale(&format!("project open_session {name}"), text);
        assert!(!text.contains("fits the work better"), "{name}: {text}");
        assert!(
            !text.contains("only when the user asked for it or"),
            "{name}: {text}"
        );
    }
    assert!(agent.contains("Left out, it is your own agent"), "{agent}");
    // The sentence about the agent in the tool description, and the one in the `agent` field.
    for (kind, tool, in_description, in_field) in [
        (
            SessionKind::Console,
            "open_session",
            "Name another account or agent only when the user asked for it",
            "Pass another only when the user asked for it",
        ),
        (
            SessionKind::Console,
            "request_session",
            "Pass an account or an agent only when the user asked for one",
            "Pass one only when the user asked for it",
        ),
        (
            SessionKind::Project,
            "request_session",
            "Pass an account or an agent only when the user asked for one",
            "Pass one only when the user asked for it",
        ),
    ] {
        let (description, agent, account) = text(kind, tool);
        assert!(
            description.contains(in_description),
            "{tool}: {description}"
        );
        assert!(agent.contains(in_field), "{tool}: {agent}");
        for (name, text) in [("description", &description), ("agent", &agent)] {
            assert!(!text.contains("fit the work"), "{tool} {name}: {text}");
            assert!(!text.contains("fits the work"), "{tool} {name}: {text}");
            assert!(!text.contains("capability"), "{tool} {name}: {text}");
            assert!(!text.contains("`list_agents`"), "{tool} {name}: {text}");
            no_rationale(&format!("{tool} {name}"), text);
        }
        assert!(
            account.contains("Pass one only when the user asked for it"),
            "{tool}: {account}"
        );
        assert!(!account.contains("`list_agents`"), "{tool}: {account}");
    }
    let (description, _, _) = text(SessionKind::Console, "handoff_session");
    assert!(!description.contains("tags"), "{description}");
}

/// The wording every default agent and account setting shares tells a session to name another
/// account or agent only when the user asked, except that a project session chooses a worker's
/// agent by capability; it gives no reason.
#[test]
fn the_settings_wording_states_the_rule_and_the_worker_exception_only() {
    let text = STARTED_BY_A_SESSION;
    assert!(
        text.contains("Another account or agent is named only when the user asked for it"),
        "{text}"
    );
    assert!(
        text.contains("a project session chooses a worker's agent by capability (`list_agents`)"),
        "{text}"
    );
    assert!(!text.contains("fit the work"), "{text}");
    assert!(!text.contains("skills and instructions"), "{text}");
    assert!(!text.contains("set up for"), "{text}");
}

/// What a session is offered follows from its kind and whether it is bound: only a session that
/// can own sessions starts, transfers, hands off or drives them, only an unbound one binds itself,
/// only a project session can report, every session shares information and asks for a session with
/// no owner, and every read-only tool but `get_project` is offered to all three alike.
#[test]
fn the_tools_offered_follow_from_kind_and_binding() {
    let names = |kind, worker| -> Vec<&'static str> {
        tools_for(kind, worker)
            .iter()
            .map(|tool| tool.name)
            .collect()
    };
    assert_eq!(
        names(SessionKind::Project, true),
        [
            "report",
            "get_session",
            "list_sessions",
            "list_session_branches",
            "list_project_changes",
            "list_project_branches",
            "read_project_diff",
            "read_session_history",
            "list_agent_models",
            "list_consoles",
            "list_projects",
            "list_archived_sessions",
            "inform_session",
            "get_project",
            "list_agents",
            "request_session",
            "request_resume_session",
            "claim_branches",
            "save_memory",
            "list_memories",
            "read_memory",
            "delete_memory",
            "ask_questions",
            "withdraw_questions",
            "extensions_guide",
            "list_extensions",
            "list_extension_files",
            "read_extension_file",
            "list_extension_marketplaces",
            "list_marketplace_plugins"
        ]
    );
    assert_eq!(
        names(SessionKind::Project, false),
        [
            "open_session",
            "instruct_session",
            "interrupt_session",
            "get_session",
            "archive_session",
            "archive_self",
            "list_archived_sessions",
            "resume_session",
            "rename_session",
            "set_session_pinned",
            "session_moves_guide",
            "handoff_session",
            "transfer_branches",
            "transfer_processes",
            "switch_session_account",
            "set_session_model",
            "transfer_session",
            "release_session",
            "bind_to_session",
            "request_session",
            "request_resume_session",
            "claim_branches",
            "scheduled_tasks_guide",
            "list_scheduled_tasks",
            "list_scheduled_task_runs",
            "create_scheduled_task",
            "update_scheduled_task",
            "set_scheduled_task_enabled",
            "delete_scheduled_task",
            "run_scheduled_task",
            "report",
            "list_sessions",
            "list_session_branches",
            "list_project_changes",
            "list_project_branches",
            "read_project_diff",
            "read_session_history",
            "list_agent_models",
            "list_consoles",
            "list_projects",
            "inform_session",
            "get_project",
            "list_agents",
            "list_pages",
            "show_page",
            "page_guide",
            "delete_pages",
            "ask_questions",
            "withdraw_questions",
            "save_memory",
            "list_memories",
            "read_memory",
            "delete_memory",
            "extensions_guide",
            "list_extensions",
            "list_extension_files",
            "read_extension_file",
            "list_extension_marketplaces",
            "list_marketplace_plugins"
        ]
    );
    assert_eq!(
        names(SessionKind::Console, false),
        [
            "list_projects",
            "settings_guide",
            "add_project",
            "update_project",
            "get_console",
            "update_console",
            "get_settings",
            "update_settings",
            "save_memory",
            "list_memories",
            "read_memory",
            "delete_memory",
            "open_session",
            "instruct_session",
            "interrupt_session",
            "get_session",
            "rename_session",
            "set_session_pinned",
            "archive_session",
            "archive_self",
            "list_archived_sessions",
            "resume_session",
            "session_moves_guide",
            "handoff_session",
            "transfer_branches",
            "transfer_processes",
            "switch_session_account",
            "set_session_model",
            "transfer_session",
            "release_session",
            "request_session",
            "request_resume_session",
            "scheduled_tasks_guide",
            "list_scheduled_tasks",
            "list_scheduled_task_runs",
            "create_scheduled_task",
            "update_scheduled_task",
            "set_scheduled_task_enabled",
            "delete_scheduled_task",
            "run_scheduled_task",
            "list_sessions",
            "list_session_branches",
            "list_project_changes",
            "list_project_branches",
            "read_project_diff",
            "read_session_history",
            "list_agent_models",
            "list_consoles",
            "inform_session",
            "list_agents",
            "list_pages",
            "show_page",
            "page_guide",
            "delete_pages",
            "ask_questions",
            "withdraw_questions",
            "extensions_guide",
            "list_extensions",
            "list_extension_files",
            "read_extension_file",
            "list_extension_marketplaces",
            "list_marketplace_plugins",
            "refresh_extension_marketplace",
            "check_extension_updates",
            "test_connector",
            "add_extension_marketplace",
            "remove_extension_marketplace",
            "install_marketplace_plugin",
            "import_extension",
            "install_extension_update",
            "set_extension_auto_update",
            "set_extension_enabled",
            "delete_extension",
            "set_extension_rules",
            "create_connector",
            "update_connector",
            "update_plugin_server"
        ]
    );
    // The reads every role has, with one definition each, so that their descriptions cannot
    // differ by role.
    for read in [
        "get_session",
        "list_sessions",
        "read_session_history",
        "list_session_branches",
        "list_project_changes",
        "list_project_branches",
        "read_project_diff",
        "list_agent_models",
        "list_consoles",
        "list_projects",
        "list_archived_sessions",
        "list_agents",
        "ask_questions",
        "withdraw_questions",
        "extensions_guide",
        "list_extensions",
        "list_extension_files",
        "read_extension_file",
        "list_extension_marketplaces",
        "list_marketplace_plugins",
    ] {
        let described = |kind, worker| {
            let tool = tool_by_name(kind, worker, read).unwrap_or_else(|| panic!("{read}"));
            (tool.description.to_string(), (tool.schema)())
        };
        let console = described(SessionKind::Console, false);
        assert_eq!(console, described(SessionKind::Project, false), "{read}");
        assert_eq!(console, described(SessionKind::Project, true), "{read}");
    }
    // Console sessions are never bound, so the flag changes nothing for them.
    assert_eq!(
        names(SessionKind::Console, false),
        names(SessionKind::Console, true)
    );
    // A bound project session is a subset of what it may have had while it could own sessions,
    // so a session whose binding changes while it runs never calls a tool its child did not
    // announce.
    for tool in names(SessionKind::Project, true) {
        assert!(names(SessionKind::Project, false).contains(&tool), "{tool}");
    }
}

/// An unbound project session starts sessions only in its own project, so it is not asked
/// which one.
#[test]
fn only_the_console_sessions_open_session_asks_for_a_project() {
    let schema = |tools: &'static [ToolDef]| {
        let tool = tools
            .iter()
            .find(|tool| tool.name == "open_session")
            .unwrap();
        (tool.schema)()
    };
    let console = schema(tools_for(SessionKind::Console, false));
    let project = schema(tools_for(SessionKind::Project, false));
    assert!(console["properties"]["project"].is_object());
    assert!(project["properties"]["project"].is_null());
    assert_eq!(project["required"], json!(["brief"]));
}

/// Every parameter that takes a model or an effort, `launch` settings included, sends the
/// caller to `list_agent_models` for the values, and each role has that tool.
#[test]
fn every_model_parameter_points_to_the_tool_that_lists_the_models() {
    let mut checked = 0;
    for (kind, bound) in [
        (SessionKind::Console, false),
        (SessionKind::Project, true),
        (SessionKind::Project, false),
    ] {
        let tools = tools_for(kind, bound);
        assert!(tools.iter().any(|tool| tool.name == "list_agent_models"));
        for tool in tools {
            let schema = (tool.schema)();
            let mut described = Vec::new();
            for key in ["model", "effort", "launch", "project_session_launch"] {
                described.extend(schema["properties"][key]["description"].as_str());
            }
            for text in described {
                assert!(
                    text.contains("`list_agent_models`"),
                    "{}: {text}",
                    tool.name
                );
                checked += 1;
            }
        }
    }
    assert!(checked > 10, "{checked}");
}

/// Every tool that names a session says, on its `title`, which language to write the name in.
#[test]
fn every_title_says_which_language_to_write_the_name_in() {
    let mut naming = Vec::new();
    for (kind, bound) in [
        (SessionKind::Console, false),
        (SessionKind::Project, true),
        (SessionKind::Project, false),
    ] {
        for tool in tools_for(kind, bound) {
            // A page's title names a page, not a session.
            if tool.name == "show_page" {
                continue;
            }
            let schema = (tool.schema)();
            // A scheduled task's session is named in its `launch`.
            let Some(title) = schema["properties"]["title"]["description"]
                .as_str()
                .or_else(|| {
                    schema["properties"]["launch"]["properties"]["title"]["description"].as_str()
                })
            else {
                continue;
            };
            assert!(title.ends_with(NAMING_LANGUAGE), "{}: {title}", tool.name);
            naming.push(tool.name);
        }
    }
    naming.sort_unstable();
    naming.dedup();
    assert_eq!(
        naming,
        [
            "create_scheduled_task",
            "handoff_session",
            "open_session",
            "rename_session",
            "request_resume_session",
            "request_session",
            "update_scheduled_task"
        ]
    );
}

/// The prefix and the separator are the agent's own, and a role description that names the wrong
/// one points the model at a tool it cannot see.
#[test]
fn the_qualified_name_follows_the_agent() {
    assert_eq!(
        qualified_tool_name(AgentId::CLAUDE, "report"),
        "mcp__octoboard__report"
    );
    assert_eq!(
        qualified_tool_name(AgentId::CODEX, "report"),
        "mcp__octoboard__report"
    );
    assert_eq!(
        qualified_tool_name(AgentId::GROK, "report"),
        "octoboard__report"
    );
    assert_eq!(
        qualified_tool_name(AgentId::TEST, "report"),
        "mcp__octoboard.report"
    );
}

/// The additions that close the gaps of the reads and writes: each is in the schema its tool
/// announces, and the descriptions name the fields the results really carry.
#[test]
fn the_schemas_and_descriptions_name_what_the_tools_take_and_return() {
    let tool = |name| tool_by_name(SessionKind::Console, false, name).unwrap();
    let schema = |name| (tool(name).schema)();
    // A session reads itself by leaving `session` out.
    assert_eq!(schema("get_session")["required"], json!([]));
    assert!(
        tool("get_session")
            .description
            .contains("your own Octoboard id")
            || tool("get_session")
                .description
                .contains("its own Octoboard id")
    );
    for (name, key) in [
        ("list_archived_sessions", "before"),
        ("list_archived_sessions", "yours"),
        ("list_archived_sessions", "branch"),
        ("list_archived_sessions", "check_resumable"),
        ("list_sessions", "kind"),
        ("list_sessions", "branch"),
        ("list_projects", "project"),
        ("list_projects", "refresh"),
        ("archive_session", "keep"),
    ] {
        assert!(schema(name)["properties"][key].is_object(), "{name}.{key}");
        assert!(
            tool(name).description.contains(&format!("`{key}`")),
            "{name}.{key}"
        );
    }
    // A session reads its own history by leaving `session` out.
    assert_eq!(schema("read_session_history")["required"], json!([]));
    assert!(tool("read_session_history")
        .description
        .contains("`session` left out"));
    // The new fields are named where the results carry them.
    for (name, fields) in [
        (
            "list_session_branches",
            &[
                "`target_branch`",
                "`fork_point`",
                "`responsible_since`",
                "`archive`",
            ][..],
        ),
        (
            "list_project_branches",
            &[
                "`tip`",
                "`upstream`",
                "`worktree`",
                "`origin`",
                "`session_state`",
                "`target_branch`",
                "`fork_point`",
                "`default_branch`",
            ][..],
        ),
        ("get_session", &["`resumable`"][..]),
        ("list_archived_sessions", &["`resumable`"][..]),
    ] {
        for field in fields {
            assert!(tool(name).description.contains(field), "{name}: {field}");
        }
    }
    let project = tool_by_name(SessionKind::Project, true, "get_project").unwrap();
    assert!((project.schema)()["properties"]["refresh"].is_object());
    // The project entry is described by what it carries.
    assert!(!tool("list_projects").description.contains("`worktrees`"));
    assert!(tool("list_projects").description.contains("`git_workflow`"));
    for field in ["`project`", "`host`", "`trust_consent`"] {
        assert!(project.description.contains(field), "get_project: {field}");
    }
    assert!(tool("get_console").description.contains("`console`"));
    for field in ["`account_name`", "`account`"] {
        assert!(
            tool("open_session").description.contains(field),
            "open_session: {field}"
        );
    }
    assert!(tool("resume_session").description.contains("`effort`"));
    for field in [
        "`owned_sessions`",
        "`agent_session_id`",
        "`display_title`",
        "`origin`",
    ] {
        assert!(
            tool("get_session").description.contains(field),
            "get_session: {field}"
        );
    }
}

/// A project session is pointed at `get_project` for what its project sets, a console session
/// at `get_settings` for the accounts to choose from, and neither at what it cannot read.
#[test]
fn the_open_session_schema_points_each_role_at_what_it_can_read() {
    let text = |schema: &Value, field: &str| {
        schema["properties"][field]["description"]
            .as_str()
            .unwrap()
            .to_string()
    };

    let project = open_session_schema(false);
    let account = text(&project, "account");
    assert!(
        account.contains("for the agent (`get_project` gives it in `effective.accounts`)."),
        "{account}"
    );
    assert!(
        account.contains("an account's id or name, or `default`"),
        "{account}"
    );
    assert!(!account.contains("get_settings"), "{account}");
    for field in ["model", "effort"] {
        let text = text(&project, field);
        assert!(
            text.contains("`get_project` gives it in `effective.launch`"),
            "{text}"
        );
    }

    let console = open_session_schema(true);
    let account = text(&console, "account");
    assert!(
        account.contains("an account's id or name (see `get_settings`), or `default`"),
        "{account}"
    );
    assert!(account.contains("for the agent."), "{account}");
    assert!(!account.contains("get_project"), "{account}");
    for schema in [&project, &console] {
        let account = text(schema, "account");
        assert!(
            account.contains("Pass one only when the user asked for it"),
            "{account}"
        );
        assert!(
            account.contains("the server selects it according to the configured policy"),
            "{account}"
        );
    }
    for field in ["model", "effort"] {
        let text = text(&console, field);
        assert!(!text.contains("get_project"), "{text}");
    }

    // `request_session` can target any project and is a console session's tool too, so its
    // pointer names a project session's own project.
    let request = request_session_schema();
    for field in ["account", "model", "effort"] {
        let text = text(&request, field);
        assert!(
            text.contains("project session reads its own project's in `get_project`'s"),
            "{text}"
        );
    }
}

#[test]
fn every_tool_announces_an_object_schema() {
    for (kind, bound) in [
        (SessionKind::Console, false),
        (SessionKind::Project, true),
        (SessionKind::Project, false),
    ] {
        for tool in tools_for(kind, bound) {
            let schema = (tool.schema)();
            assert_eq!(schema["type"], "object", "{}", tool.name);
            assert!(schema["properties"].is_object(), "{}", tool.name);
            assert!(schema["required"].is_array(), "{}", tool.name);
        }
    }
}

/// PROTOCOL.md's table of the tools of each role names exactly the tools the catalogues announce,
/// so a tool added, renamed or dropped in one place cannot be missed in the other.
#[test]
fn the_protocol_tools_table_names_every_tool_of_the_catalogues() {
    use std::collections::BTreeSet;

    let protocol = include_str!("../../../PROTOCOL.md");
    let table = protocol
        .split("### The tools of each role\n")
        .nth(1)
        .expect("PROTOCOL.md has the section \"The tools of each role\"");
    let documented: BTreeSet<&str> = table
        .lines()
        .skip_while(|line| !line.starts_with('|'))
        .take_while(|line| line.starts_with('|'))
        .skip(2)
        .flat_map(|row| {
            let tools = row.split('|').nth(1).unwrap_or_default();
            tools.split('`').skip(1).step_by(2)
        })
        .collect();
    let catalogued: BTreeSet<&str> = [
        CONSOLE_SESSION_TOOLS.as_slice(),
        COORDINATOR_PROJECT_SESSION_TOOLS.as_slice(),
        WORKER_PROJECT_SESSION_TOOLS.as_slice(),
    ]
    .into_iter()
    .flatten()
    .map(|tool| tool.name)
    .collect();
    assert_eq!(documented, catalogued);
}

/// The five-hour window's names come from the providers that report one, in the registry's order.
#[test]
fn list_agents_names_the_five_hour_window_as_each_provider_reporting_one_does() {
    let tool = tool_by_name(SessionKind::Console, false, "list_agents").unwrap();
    let named: Vec<String> = crate::providers::descriptors()
        .filter(|descriptor| {
            descriptor
                .quota_windows
                .kinds
                .contains(&crate::protocol::QuotaWindowKind::Session)
        })
        .map(|descriptor| {
            format!(
                "{}'s {} limit",
                descriptor.label,
                descriptor.quota_windows.session_window.text()
            )
        })
        .collect();
    assert!(tool.description.contains(&format!(
        "(`kind` `session` is the five-hour window ({}), `weekly` the weekly one",
        named.join(", ")
    )));
    // The two real wordings; the test-only provider reports no window and is left out.
    assert!(named.starts_with(&[
        "Claude Code's session limit".to_string(),
        "Codex's 5h limit".to_string(),
    ]));
    assert!(!named.iter().any(|name| name.starts_with("Test Agent")));
}

#[test]
fn compatibility_session_and_launch_tools_advertise_nullable_boolean_overrides() {
    for name in [
        "open_session",
        "request_session",
        "request_resume_session",
        "handoff_session",
        "resume_session",
        "set_session_model",
    ] {
        let tool = tools_for(SessionKind::Console, false)
            .iter()
            .find(|tool| tool.name == name)
            .unwrap();
        let schema = (tool.schema)();
        assert_eq!(
            schema["properties"]["compatibility"]["type"], "object",
            "{name}"
        );
        assert_eq!(
            schema["properties"]["compatibility"]["additionalProperties"]["type"],
            json!(["boolean", "null"]),
            "{name}"
        );
    }
    for name in ["add_project", "update_project", "update_console"] {
        let tool = tools_for(SessionKind::Console, false)
            .iter()
            .find(|tool| tool.name == name)
            .unwrap();
        let schema = (tool.schema)();
        assert!(schema.to_string().contains("compatibility"), "{name}");
    }
    let tool = tools_for(SessionKind::Console, false)
        .iter()
        .find(|tool| tool.name == "update_settings")
        .unwrap();
    assert!((tool.schema)()["properties"].get("compatibility").is_none());
}

#[test]
fn compatibility_schema_names_the_launch_level_it_edits() {
    for name in ["add_project", "update_project", "update_console"] {
        let tool = tools_for(SessionKind::Console, false)
            .iter()
            .find(|tool| tool.name == name)
            .unwrap();
        let schema = (tool.schema)();
        for field in ["launch", "project_session_launch"] {
            let Some(launch) = schema["properties"].get(field) else {
                continue;
            };
            let description = launch["additionalProperties"]["properties"]["compatibility"]
                ["description"]
                .as_str()
                .unwrap();
            assert!(
                description.contains("for these launch settings"),
                "{name}.{field}: {description}"
            );
            assert!(
                !description.contains("for this session"),
                "{name}.{field}: {description}"
            );
        }
    }
}

/// The tools that take a `git_workflow` offer every delivery, `merge_and_push` between `merge`
/// and `pull_request`, each of them a delivery the protocol parses; a project's own choice
/// can also be `null`, going back to following the application-wide value.
#[test]
fn the_git_workflow_tools_offer_merge_and_push_between_merge_and_pull_request() {
    for (name, own) in [
        ("add_project", true),
        ("update_project", true),
        ("update_settings", false),
    ] {
        let schema = (tool_by_name(SessionKind::Console, false, name)
            .unwrap()
            .schema)();
        let delivery = &schema["properties"]["git_workflow"]["properties"]["delivery"];
        let mut expected = vec![
            json!("ask"),
            json!("merge"),
            json!("merge_and_push"),
            json!("pull_request"),
        ];
        if own {
            expected.push(json!(null));
        }
        assert_eq!(delivery["enum"], json!(expected), "{name}");
        assert!(
            delivery["description"]
                .as_str()
                .unwrap()
                .contains("`merge_and_push`"),
            "{name}"
        );
        for value in expected.iter().filter(|value| !value.is_null()) {
            assert!(
                serde_json::from_value::<crate::protocol::GitDelivery>(value.clone()).is_ok(),
                "{name}: {value}"
            );
        }
    }
}

/// The settings tools offer nothing about remote access, which is the user's alone.
#[test]
fn the_settings_tools_offer_no_remote_access() {
    let tool = |name| tool_by_name(SessionKind::Console, false, name).unwrap();
    let update = tool("update_settings");
    let schema = (update.schema)();
    let properties = schema["properties"].as_object().expect("properties");
    assert_eq!(properties["interface_language"]["type"], "string");
    assert!(properties.keys().all(|key| !key.contains("remote")));
    assert!(tool("get_settings")
        .description
        .contains("`interface_language`"));
    for name in ["get_settings", "update_settings"] {
        let text = format!("{} {}", tool(name).description, (tool(name).schema)());
        let text = text.to_lowercase();
        assert!(!text.contains("remote_access"), "{name}");
        assert!(!text.contains("remote access"), "{name}");
    }
}

/// The scheduled task tools are for console sessions and project coordinators, never workers; a
/// coordinator is not asked for a project, and every write says it waits for the user unless they
/// chose automatic approval.
#[test]
fn the_scheduled_task_tools_are_for_console_sessions_and_coordinators() {
    let reads = [
        "scheduled_tasks_guide",
        "list_scheduled_tasks",
        "list_scheduled_task_runs",
    ];
    let writes = [
        "create_scheduled_task",
        "update_scheduled_task",
        "set_scheduled_task_enabled",
        "delete_scheduled_task",
        "run_scheduled_task",
    ];
    for name in reads.into_iter().chain(writes) {
        assert!(
            tool_by_name(SessionKind::Project, true, name).is_none(),
            "{name}"
        );
        for kind in [SessionKind::Console, SessionKind::Project] {
            assert!(tool_by_name(kind, false, name).is_some(), "{name}");
        }
    }
    for name in writes {
        for kind in [SessionKind::Console, SessionKind::Project] {
            let tool = tool_by_name(kind, false, name).unwrap();
            assert!(
                tool.description.contains("approved automatically"),
                "{name}: {}",
                tool.description
            );
            assert!(WITHDRAWN_ON_CANCEL.contains(&name), "{name}");
        }
    }
    for name in ["create_scheduled_task", "update_scheduled_task"] {
        let schema = |kind| (tool_by_name(kind, false, name).unwrap().schema)();
        assert!(schema(SessionKind::Console)["properties"]["project"].is_object());
        assert!(schema(SessionKind::Project)["properties"]["project"].is_null());
    }
    // Reads need no approval and say nothing of asking.
    for name in reads {
        let tool = tool_by_name(SessionKind::Console, false, name).unwrap();
        assert!(
            !tool.description.contains("approved automatically"),
            "{name}"
        );
    }
}

/// The clean-up before Octoboard is uninstalled is done on the machine itself, in the
/// application's own window or by `octoboardd uninstall`: no session is offered a tool that lists
/// or clears what the features have in effect outside Octoboard's own directories, by its name,
/// its description or a property of its schema.
#[test]
fn no_session_is_offered_a_tool_for_the_clean_up_before_uninstalling() {
    const WORDS: [&str; 6] = [
        "system_change",
        "system change",
        "uninstall",
        "clean-up before",
        "cleanup before",
        "octoboardd uninstall",
    ];
    for (kind, worker) in [
        (SessionKind::Console, false),
        (SessionKind::Project, false),
        (SessionKind::Project, true),
    ] {
        for tool in tools_for(kind, worker) {
            let text =
                format!("{}\n{}\n{}", tool.name, tool.description, (tool.schema)()).to_lowercase();
            for word in WORDS {
                assert!(!text.contains(word), "{}: {word}", tool.name);
            }
        }
        for name in [
            "cleanup",
            "list_system_changes",
            "clear_system_changes",
            "system_changes",
        ] {
            assert!(tool_by_name(kind, worker, name).is_none(), "{name}");
        }
    }
}

/// The create and update tools of both kinds of session take the catch-up window as one of the
/// allowed hours, and a schedule of the every-year kind with its month; the read tools name the
/// window among what they return.
#[test]
fn the_scheduled_task_tools_take_the_catch_up_window_and_the_yearly_schedule() {
    for kind in [SessionKind::Console, SessionKind::Project] {
        for name in ["create_scheduled_task", "update_scheduled_task"] {
            let schema = (tool_by_name(kind, false, name).unwrap().schema)();
            let window = &schema["properties"]["catch_up_hours"];
            assert_eq!(window["enum"], json!(CATCH_UP_HOURS), "{name}");
            let schedule = &schema["properties"]["schedule"];
            assert!(
                schedule["properties"]["kind"]["enum"]
                    .as_array()
                    .unwrap()
                    .contains(&json!("yearly")),
                "{name}"
            );
            assert_eq!(schedule["properties"]["month"]["minimum"], 1, "{name}");
            assert_eq!(schedule["properties"]["month"]["maximum"], 12, "{name}");
            assert!(
                !schema["required"]
                    .as_array()
                    .map(|required| required.contains(&json!("catch_up_hours")))
                    .unwrap_or(false),
                "{name}: the window is optional"
            );
        }
        let update = tool_by_name(kind, false, "update_scheduled_task").unwrap();
        assert!(update.description.contains("catch_up_hours"));
        for name in ["list_scheduled_tasks", "create_scheduled_task"] {
            let tool = tool_by_name(kind, false, name).unwrap();
            assert!(tool.description.contains("catch_up_hours"), "{name}");
        }
    }
}

/// `withdraw_questions` is offered to every role beside `ask_questions`, takes no input, waits
/// on nothing (so neither withdrawn on cancel nor run on the call).
#[test]
fn withdraw_questions_is_offered_to_every_role_and_takes_no_input() {
    for (kind, worker) in [
        (SessionKind::Console, false),
        (SessionKind::Project, false),
        (SessionKind::Project, true),
    ] {
        let tool = tool_by_name(kind, worker, "withdraw_questions")
            .unwrap_or_else(|| panic!("{kind:?} {worker}"));
        assert_eq!((tool.schema)()["properties"], json!({}));
    }
    let tool = tool_by_name(SessionKind::Project, true, "withdraw_questions").unwrap();
    for rule in [
        "Call it immediately if the user answered the set or no decision is needed yet",
        "withdraw a merge question before making requested changes",
        "ask again after the work and checks are complete if still needed",
        "If some questions still apply, update the set with `ask_questions`",
    ] {
        assert!(tool.description.contains(rule), "{rule}");
    }
    assert!(!WITHDRAWN_ON_CANCEL.contains(&"withdraw_questions"));
    assert!(!runs_on_the_call("withdraw_questions"));
}

/// `ask_questions` is offered to every role, waits on nothing (so neither withdrawn on cancel nor
/// run on the call), and its description says what an agent has to know to use it: where the
/// questions show, what the app adds, that the call returns at once, the header and lines of the
/// answers, replacement, withdrawal on archive and the rules of its images.
#[test]
fn ask_questions_is_offered_to_every_role_and_describes_what_an_agent_needs() {
    for (kind, worker) in [
        (SessionKind::Console, false),
        (SessionKind::Project, false),
        (SessionKind::Project, true),
    ] {
        assert!(
            tool_by_name(kind, worker, "ask_questions").is_some(),
            "{kind:?} {worker}"
        );
    }
    assert!(!WITHDRAWN_ON_CANCEL.contains(&"ask_questions"));
    assert!(!runs_on_the_call("ask_questions"));

    let tool = tool_by_name(SessionKind::Project, true, "ask_questions").unwrap();
    for part in [
        "Questions card",
        "one question to a page",
        "each independent item its own question",
        "screenshots together in `images`",
        "`textarea` alone for free feedback",
        "`choice` with `note_label`",
        "waiting for the user",
        "returns at once",
        crate::messaging::texts::QUESTION_ANSWERS_OPENING,
        "`<name>_note`",
        "`<name>_answer`",
        "replaces the old one",
        "keep their `name`",
        "Remove questions the user has answered or that must wait for further work",
        "If none remain, call `withdraw_questions` before starting that work",
        "Ask deferred questions again only when needed",
        "`replaced`",
        "withdrawn when this session is",
        "`recommended: true`",
        "`__other__`",
        "absolute path",
        "2 MiB",
        "`title`",
        "`fields`",
        "`choice`",
        "50 questions, 200 fields",
        "rich text",
        "count only the text",
        "`visible_when`",
        "skipped",
    ] {
        assert!(tool.description.contains(part), "{part}");
    }
    let schema = (tool.schema)();
    assert_eq!(schema["required"], json!(["questions"]));
    let shapes = &schema["properties"]["questions"]["items"]["anyOf"];
    assert_eq!(schema["properties"]["questions"]["maxItems"], 50);
    let general = &shapes[0];
    assert_eq!(general["required"], json!(["title", "fields"]));
    for property in ["title", "description", "images", "fields"] {
        assert!(general["properties"][property].is_object(), "{property}");
    }
    let kinds = &general["properties"]["fields"]["items"]["properties"]["type"]["enum"];
    for kind in crate::protocol::INPUT_KINDS.into_iter().chain(["choice"]) {
        assert!(kinds.as_array().unwrap().contains(&json!(kind)), "{kind}");
    }
    let question = &shapes[1];
    assert_eq!(
        question["required"],
        json!(["name", "label", "options", "note_label"])
    );
    for property in [
        "name",
        "label",
        "description",
        "options",
        "multiple",
        "note_label",
        "images",
    ] {
        assert!(question["properties"][property].is_object(), "{property}");
    }
    for absent in ["type", "default", "required"] {
        assert!(question["properties"][absent].is_null(), "{absent}");
    }
    assert!(question["properties"]["visible_when"].is_object());
    assert!(general["properties"]["visible_when"].is_object());
    assert_eq!(question["properties"]["options"]["minItems"], 2);
    let choice = super::field_schema("choice").unwrap();
    assert_eq!(
        choice["required"],
        json!(["type", "name", "label", "options", "note_label"])
    );
    assert!(choice["properties"]["images"].is_null());
    for kind in ["text", "radio", "checkboxes"] {
        let field = super::field_schema(kind).unwrap();
        assert!(
            field["properties"]["visible_when"]["description"]
                .as_str()
                .is_some_and(|text| text.contains("earlier question")),
            "{kind}"
        );
        if let Some(option) = field["properties"]["options"]["items"]["properties"].as_object() {
            assert!(!option.contains_key("other"), "{kind}");
        }
    }
    assert!(super::field_schema("submit").is_none());
}
