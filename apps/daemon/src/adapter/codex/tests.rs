//! Tests of the Codex adapter's launch plan and its title and config readers.

use std::collections::BTreeSet;

use super::config::upgrade_table;
use super::*;
use crate::adapter::files::SMALL_FILE_LIMIT;
use crate::adapter::tests::spec_fixture;
use crate::cli::hook::prompt_context;
use crate::protocol::MemoryIndexEntry;
use crate::records::line_file::JSON_FILE_LIMIT;

/// Codex's status comes from its hooks and signals, which win over OSC 7501.
#[test]
fn it_has_a_status_integration() {
    assert!(CodexProvider.has_status_integration());
}

/// Codex says its session has started with its `SessionStart` event and no other.
#[test]
fn only_session_start_announces_the_session_start() {
    crate::adapter::tests::only_announces_session_start(
        crate::protocol::AgentId::CODEX,
        "SessionStart",
    );
}

/// The Codex private server plan a launch plan carries.
fn private_plan(plan: &LaunchPlan) -> &PrivateServerPlan {
    plan.private_server
        .as_ref()
        .expect("a private server")
        .as_any()
        .downcast_ref()
        .expect("Codex's plan")
}

#[test]
fn a_supported_release_runs_a_private_server_with_the_launchs_overrides() {
    let mut fixture = spec_fixture();
    fixture.agent_version = Some((0, 166, 0));
    fixture.model = Some("probe-model".to_string());
    fixture.effort = Some("high".to_string());
    let mut spec = fixture.spec();
    spec.task = Some("first task");
    let plan = CodexProvider.plan(&spec).unwrap();
    let private = private_plan(&plan);
    // The ordinary arguments stay whole, for a launch whose server does not come up.
    assert_eq!(plan.args[plan.args.len() - 2..], ["--", "first task"]);
    assert_eq!(overrides(&private.args), overrides(&plan.args));
    assert_eq!(&private.tui_args[..2], ["--cd", spec.cwd.to_str().unwrap()]);
    assert_eq!(private.tui_args[2..], plan.args[..plan.args.len() - 2]);
    assert_eq!(private.task.as_deref(), Some("first task"));
    // The key reaches no argument of the terminal or of the server beside it.
    for arg in private.args.iter().chain(&private.tui_args) {
        assert!(!arg.contains("feedface"), "{arg}");
    }
    assert_eq!(
        private.hook_command,
        crate::platform::shell::script_command(
            spec.hook_script,
            crate::platform::shell::hook_dialect()
        )
    );
    spec.resume_agent_session_id = Some("thread-to-resume");
    let resumed = CodexProvider.plan(&spec).unwrap();
    let private = private_plan(&resumed);
    assert_eq!(private.resume_thread.as_deref(), Some("thread-to-resume"));
    assert_eq!(&private.tui_args[..2], ["resume", "thread-to-resume"]);
    assert_eq!(
        &private.tui_args[2..4],
        ["--cd", spec.cwd.to_str().unwrap()]
    );
    assert_eq!(private.task, None);
}

/// No release is known to have introduced the private server, so every enhanced launch runs one:
/// a version older than any measured, one newer, and one that cannot be read alike.
#[test]
fn every_version_runs_a_private_server_an_unreadable_one_included() {
    for version in [None, Some((0, 100, 0)), Some((0, 165, 0)), Some((99, 0, 0))] {
        let mut fixture = spec_fixture();
        fixture.agent_version = version;
        assert!(
            CodexProvider
                .plan(&fixture.spec())
                .unwrap()
                .private_server
                .is_some(),
            "{version:?}"
        );
    }
}

/// The version is read without running Codex: from a standalone release's `codex-package.json`,
/// or the package of a package install.
#[test]
fn installs_report_the_version_from_the_package_beside_the_program() {
    let fixture = crate::test_support::ScratchDir::new("codex-installed-version");
    std::fs::create_dir_all(fixture.join("release/bin")).unwrap();
    std::fs::write(fixture.join("release/bin/codex"), "").unwrap();
    std::fs::write(
        fixture.join("release/codex-package.json"),
        r#"{"version":"0.166.0"}"#,
    )
    .unwrap();
    let version =
        |path: std::path::PathBuf| CodexProvider.installed_version(path.to_str().unwrap());
    assert_eq!(
        version(fixture.join("release/bin/codex")),
        Some((0, 166, 0))
    );
    std::fs::create_dir_all(fixture.join("npm/bin")).unwrap();
    std::fs::write(fixture.join("npm/bin/codex.js"), "").unwrap();
    std::fs::write(
        fixture.join("npm/package.json"),
        r#"{"name":"@openai/codex","version":"0.167.0"}"#,
    )
    .unwrap();
    assert_eq!(version(fixture.join("npm/bin/codex.js")), Some((0, 167, 0)));
    std::fs::create_dir_all(fixture.join("other/bin")).unwrap();
    std::fs::write(fixture.join("other/bin/codex"), "").unwrap();
    std::fs::write(
        fixture.join("other/package.json"),
        r#"{"name":"something-else","version":"9.9.9"}"#,
    )
    .unwrap();
    assert_eq!(version(fixture.join("other/bin/codex")), None);

    // A package's native program, with Codex's own metadata beside it and the platform package
    // above, published under `@openai/codex` with the platform in its version.
    let native = fixture.join("node_modules/@openai/codex-darwin-arm64");
    let target = native.join("vendor/aarch64-apple-darwin");
    std::fs::create_dir_all(target.join("bin")).unwrap();
    std::fs::write(target.join("bin/codex"), "").unwrap();
    std::fs::write(
        native.join("package.json"),
        r#"{"name":"@openai/codex","version":"0.168.0-darwin-arm64"}"#,
    )
    .unwrap();
    std::fs::write(
        target.join("codex-package.json"),
        r#"{"version":"0.168.0"}"#,
    )
    .unwrap();
    assert_eq!(version(target.join("bin/codex")), Some((0, 168, 0)));
    // A broken file on the way is passed over, and the suffixed version still read.
    std::fs::write(target.join("codex-package.json"), "{ not json").unwrap();
    assert_eq!(version(target.join("bin/codex")), Some((0, 168, 0)));
}

#[test]
fn terminal_titles_keep_only_the_task_between_the_spinner_and_the_project() {
    let names = ["proj".to_owned()];
    let task = |raw| CodexProvider.task_title(raw, &names);
    for raw in [
        "proj",
        "⠧ ⠧ | proj",
        "⠙ | proj",
        "| proj",
        "[ ! ] Action Required | proj",
        "[ . ] Action Required | proj",
        "",
    ] {
        assert_eq!(task(raw), None, "{raw}");
    }
    assert_eq!(
        task("Explain pseudo terminal | proj").as_deref(),
        Some("Explain pseudo terminal")
    );
    assert_eq!(
        task("⠙ | Explain pseudo terminal | proj").as_deref(),
        Some("Explain pseudo terminal")
    );
    assert_eq!(task("Fix a | b").as_deref(), Some("Fix a | b"));
    assert_eq!(
        task("[ x ] Fix it | proj").as_deref(),
        Some("[ x ] Fix it"),
        "only the known status items are dropped"
    );
}

#[test]
fn a_project_name_codex_cut_short_is_still_the_project() {
    let names = ["f1120ca1-f304-4489-aa46-2ac04c2297d1".to_owned()];
    let task = |raw| CodexProvider.task_title(raw, &names);
    assert_eq!(task("f1120ca1-f304-4489-aa..."), None);
    assert_eq!(task("⠙ | f1120ca1-f304-4489-aa..."), None);
    assert_eq!(
        task("Uninstall codexbar | f1120ca1-f304-4489-aa...").as_deref(),
        Some("Uninstall codexbar")
    );
    assert_eq!(
        task("Fix it | f1120ca1-xxxx...").as_deref(),
        Some("Fix it | f1120ca1-xxxx..."),
        "a cut name must begin the project's"
    );
    assert_eq!(task("Fix it | ...").as_deref(), Some("Fix it | ..."));
    let short = ["proj".to_owned()];
    assert_eq!(
        CodexProvider.task_title("x | proj...", &short).as_deref(),
        Some("x | proj..."),
        "a name Codex keeps whole is never cut"
    );
}

fn overrides(args: &[String]) -> Vec<String> {
    args.windows(2)
        .filter(|pair| pair[0] == "-c")
        .map(|pair| pair[1].clone())
        .collect()
}

/// Arguments can be listed by every user of the machine: the MCP server Codex is told to run
/// names the file holding the key, whatever the server is registered through.
#[test]
fn the_mcp_server_is_registered_with_the_key_file_and_never_the_key() {
    let mut fixture = spec_fixture();
    fixture.agent_version = Some((0, 166, 0));
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    let private = private_plan(&plan);
    for args in [&plan.args, &private.args, &private.tui_args] {
        let registered = overrides(args)
            .into_iter()
            .find(|line| line.starts_with("mcp_servers.octoboard.args="))
            .expect("the MCP server's arguments");
        assert!(
            registered.contains(&toml_string("--key-file")),
            "{registered}"
        );
        assert!(
            registered.contains(&toml_string(&fixture.key_file.to_string_lossy())),
            "{registered}"
        );
        assert!(!registered.contains(&toml_string("--key")), "{registered}");
    }
}

/// With no model or effort set, neither override is passed, so Codex keeps its own choice.
#[test]
fn no_model_or_effort_adds_no_overrides() {
    let fixture = spec_fixture();
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    assert!(!overrides(&plan.args)
        .iter()
        .any(|override_| override_.starts_with("model")));
}

#[test]
fn a_model_and_effort_are_config_overrides_ahead_of_the_task() {
    let mut fixture = spec_fixture();
    fixture.model = Some("gpt-5".to_string());
    fixture.effort = Some("high".to_string());
    let mut spec = fixture.spec();
    spec.task = Some("do it");
    let plan = CodexProvider.plan(&spec).expect("plan");
    let overrides = overrides(&plan.args);
    assert!(overrides.contains(&"model=\"gpt-5\"".to_string()));
    assert!(overrides.contains(&"model_reasoning_effort=\"high\"".to_string()));
    assert_eq!(plan.args[plan.args.len() - 2..], ["--", "do it"]);
}

/// A task the command line has no room for is the session's first message, given to neither the
/// ordinary terminal nor the private server's, whose options are the same.
#[test]
fn a_task_the_command_line_has_no_room_for_is_the_first_message_of_either_terminal() {
    let fixture = spec_fixture();
    let task = "\"".repeat(crate::platform::proc::ARGUMENT_BYTES);
    let mut spec = fixture.spec();
    spec.task = Some(&task);
    let plan = CodexProvider.plan(&spec).expect("plan");
    assert_eq!(plan.first_message.as_deref(), Some(task.as_str()));
    assert!(!plan.args.iter().any(|arg| arg == "--" || arg == &task));
    let private = private_plan(&plan);
    assert_eq!(private.task, None);
    assert_eq!(private.tui_args[2..], plan.args);
}

/// A new session's task is the one argument after a bare `--` that ends the arguments, in the
/// ordinary arguments and in the private server's plan alike, so a task that starts with `-` (a
/// list, "--help me with this") is the prompt and not an option. A resume carries no task and no
/// `--`.
#[test]
fn a_new_sessions_task_is_the_one_argument_after_a_bare_double_dash() {
    for task in ["do it", "- a list", "--help me with this", "-p x"] {
        let mut fixture = spec_fixture();
        fixture.agent_version = Some((0, 167, 1));
        fixture.model = Some("gpt-5".to_string());
        let mut spec = fixture.spec();
        spec.task = Some(task);
        let plan = CodexProvider.plan(&spec).expect("plan");
        assert_eq!(plan.args[plan.args.len() - 2..], ["--", task], "{task:?}");
        for count in ["--", task] {
            assert_eq!(
                plan.args.iter().filter(|arg| *arg == count).count(),
                1,
                "{task:?}"
            );
        }
        let private = private_plan(&plan);
        assert_eq!(private.task.as_deref(), Some(task));
        assert!(
            !private
                .tui_args
                .iter()
                .chain(&private.args)
                .any(|arg| arg == "--" || arg == task),
            "{task:?}"
        );

        spec.resume_agent_session_id = Some("thread-to-resume");
        let resumed = CodexProvider.plan(&spec).expect("plan");
        assert!(
            !resumed.args.iter().any(|arg| arg == "--" || arg == task),
            "{task:?}"
        );
        assert_eq!(private_plan(&resumed).task, None);
    }
}

/// Project trust is Codex's own to record when its confirmation is pressed, so it is never
/// passed for one launch; the update prompt, which would come up before that confirmation, is
/// turned off for the launch.
#[test]
fn passes_no_project_trust_and_no_update_check() {
    let fixture = spec_fixture();
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    let overrides = overrides(&plan.args);
    assert!(
        !overrides
            .iter()
            .any(|override_| override_.starts_with("projects")),
        "{overrides:?}"
    );
    assert!(overrides.contains(&"check_for_update_on_startup=false".to_string()));
}

#[test]
fn injects_one_hook_override_per_event_and_gets_past_the_trust_gate() {
    let fixture = spec_fixture();
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    let overrides = overrides(&plan.args);
    for event in HOOK_EVENTS {
        assert_eq!(
            overrides
                .iter()
                .filter(|override_| override_.starts_with(&format!("hooks.{event}=")))
                .count(),
            1,
            "exactly one override for {event}"
        );
    }
    for override_ in overrides.iter().filter(|o| o.starts_with("hooks.")) {
        let event = override_
            .trim_start_matches("hooks.")
            .split('=')
            .next()
            .unwrap();
        let groups = hook_groups(&plan.args, event);
        let handler = &groups[0]["hooks"][0];
        assert_eq!(
            handler
                .get("async")
                .and_then(toml::Value::as_bool)
                .unwrap_or(false),
            event != "UserPromptSubmit",
            "{event}"
        );
        assert_eq!(
            handler["timeout"].as_integer(),
            Some(i64::from(hook_timeout_secs(event)))
        );
        if event == "Interrupt" {
            assert!(override_.contains("timeout=3,"));
        }
    }
    // Without clearing the hook trust gate an interactive session raises a blocking review
    // modal and a headless one hangs indefinitely.
    assert!(plan
        .args
        .iter()
        .any(|arg| arg == "--dangerously-bypass-hook-trust"));
}

const QUESTION_SET_ID: &str = "a1192102-4010-4e65-8e20-4df520b2a473";

#[test]
fn prompt_context_reminds_once_for_a_native_submission_with_an_image() {
    let pending = || Some((AgentId::CODEX, QUESTION_SET_ID.to_owned()));
    let mut payload: serde_json::Value = serde_json::from_str(include_str!(
        "../../../testdata/codex_user_prompt_submit.json"
    ))
    .unwrap();
    payload["prompt"] = serde_json::json!("[Image #1] please use green");
    let output = prompt_context(payload.to_string().as_bytes(), pending).expect("a reminder");
    let note = output["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap();
    assert_eq!(
        note,
        crate::messaging::texts::question_note_for(AgentId::CODEX, QUESTION_SET_ID)
    );
    assert!(note.contains(&format!("{QUESTION_SET_ID} is still unanswered")));
    for tool in ["withdraw_questions", "ask_questions"] {
        assert!(
            note.contains(&crate::session_tools::catalogue::qualified_tool_name(
                AgentId::CODEX,
                tool
            ))
        );
    }
    payload["prompt"] = serde_json::json!(format!("[Image #1] please use green\n\n{note}"));
    assert_eq!(
        prompt_context(payload.to_string().as_bytes(), pending),
        None
    );
}

#[test]
fn prompt_context_deduplicates_across_the_0_2_7_hook_and_daemon_boundary() {
    // The old helper matched this exact suffix even when a newer daemon sent the message.
    let original = format!(
        "Octoboard: your question set {QUESTION_SET_ID} is still unanswered. If this message answers it, \
         call mcp__octoboard__withdraw_questions; if the questions need changing, call \
         mcp__octoboard__ask_questions again (answers to fields that keep their name and kind are kept)."
    );
    let current = crate::messaging::texts::question_note_for(AgentId::CODEX, QUESTION_SET_ID);
    assert!(current.ends_with(&original));
    let payload = serde_json::json!({
        "hook_event_name": "UserPromptSubmit",
        "prompt": format!("please use green\n\n{original}"),
    })
    .to_string();
    let context = |set: &str| {
        prompt_context(payload.as_bytes(), || {
            Some((AgentId::CODEX, set.to_string()))
        })
    };
    assert_eq!(context(QUESTION_SET_ID), None);
    assert!(context("c8218ca7-7f72-459c-8df0-9d6438fde743").is_some());
}

#[test]
fn prompt_context_stays_silent_outside_a_users_pending_question() {
    let pending = || Some((AgentId::CODEX, QUESTION_SET_ID.to_owned()));
    let submitted =
        |prompt: &str| serde_json::json!({"hook_event_name":"UserPromptSubmit", "prompt":prompt});
    let ordinary = submitted("green").to_string();
    assert_eq!(prompt_context(ordinary.as_bytes(), || None), None);
    assert_eq!(
        prompt_context(ordinary.as_bytes(), || Some((
            AgentId::TEST,
            QUESTION_SET_ID.into()
        ))),
        None
    );
    for payload in [
        submitted("/status"),
        submitted("Message from Octoboard: a notice"),
        submitted(&format!(
            "Questions card answers — question set {QUESTION_SET_ID}"
        )),
        serde_json::json!({"hook_event_name":"UserPromptSubmit", "agent_type":"worker", "prompt":"green"}),
        serde_json::json!({"hook_event_name":"UserPromptSubmit"}),
        serde_json::json!({"hook_event_name":"PreToolUse", "prompt":"green"}),
    ] {
        assert_eq!(
            prompt_context(payload.to_string().as_bytes(), pending),
            None,
            "{payload}"
        );
    }
    assert_eq!(prompt_context(b"not JSON", pending), None);
}

#[test]
fn prompt_context_is_additional_input_to_the_current_turn() {
    let hooks = CodexProvider.hooks();
    assert!(hooks.prompt_context("PreToolUse").is_none());
    let render = hooks
        .prompt_context("UserPromptSubmit")
        .expect("a context handler");
    assert_eq!(
        render("question still open"),
        serde_json::json!({
            "hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": "question still open"
            }
        })
    );
}

/// The value of the `hooks.<event>` override of `args`, as the groups it lists.
fn hook_groups(args: &[String], event: &str) -> Vec<toml::Value> {
    let prefix = format!("hooks.{event}=");
    let value = overrides(args)
        .into_iter()
        .find_map(|override_| override_.strip_prefix(&prefix).map(str::to_string))
        .unwrap_or_else(|| panic!("no override for {event}"));
    let table: toml::Table = format!("groups={value}").parse().expect("TOML");
    table["groups"].as_array().expect("an array").clone()
}

/// The cross-project guard is a synchronous group of its own beside the asynchronous status hook of
/// `PreToolUse`, matching `apply_patch`; a launch without one carries neither, and the private
/// server's plan keeps the command for a resume to trust.
#[test]
fn the_cross_project_guard_is_a_synchronous_apply_patch_group_beside_the_status_hook() {
    let mut fixture = spec_fixture();
    fixture.agent_version = Some((0, 166, 0));
    let list = fixture.scratch.join("cross-project-guard.json");
    let script = fixture.scratch.join("guard-hook");
    let guard = crate::adapter::GuardHook {
        exe: "/opt/octoboard/install/octoboardd",
        list: &list,
        script: &script,
    };
    let mut spec = fixture.spec();
    spec.guard = Some(guard);

    let plan = CodexProvider.plan(&spec).expect("plan");

    let groups = hook_groups(&plan.args, "PreToolUse");
    assert_eq!(groups.len(), 2, "{groups:?}");
    let status = &groups[0]["hooks"][0];
    assert_eq!(status["async"].as_bool(), Some(true));
    assert!(groups[0].get("matcher").is_none());
    assert_eq!(groups[1]["matcher"].as_str(), Some("apply_patch"));
    let handler = &groups[1]["hooks"][0];
    assert_eq!(handler["type"].as_str(), Some("command"));
    assert!(handler.get("async").is_none(), "synchronous: {handler}");
    assert_eq!(
        handler["timeout"].as_integer(),
        Some(i64::from(crate::adapter::GUARD_HOOK_TIMEOUT_SECS))
    );
    assert_eq!(handler["timeout"].as_integer(), Some(10));
    // The command is the per-session script, as the status hook's is, in the host's hook dialect.
    let command = handler["command"].as_str().expect("a command");
    assert_eq!(
        command,
        crate::platform::shell::script_command(&script, crate::platform::shell::hook_dialect())
    );
    assert!(!command.contains("guard-hook --list"), "{command}");
    for event in HOOK_EVENTS.iter().filter(|event| **event != "PreToolUse") {
        let groups = hook_groups(&plan.args, event);
        assert_eq!(groups.len(), 1, "{event}");
        assert!(!groups[0].to_string().contains("guard-hook"), "{event}");
    }
    assert_eq!(
        private_plan(&plan).guard_command.as_deref(),
        Some(command),
        "a resume trusts the guard's command too"
    );

    spec.guard = None;
    let plain = CodexProvider.plan(&spec).expect("plan");
    assert_eq!(hook_groups(&plain.args, "PreToolUse").len(), 1);
    assert!(!plain.args.join(" ").contains("guard-hook"));
    assert!(!plain.args.join(" ").contains("apply_patch"));
    assert_eq!(private_plan(&plain).guard_command, None);
}

/// Codex's memories are turned off by a configuration override exactly when the launch says so,
/// on a resume too, and the private server beside the terminal is started with it as well.
#[test]
fn memories_are_turned_off_only_when_the_launch_says_so() {
    assert_eq!(
        crate::protocol::AgentId::CODEX.descriptor().native_memory,
        crate::providers::NativeMemory::Switchable
    );
    let mut fixture = spec_fixture();
    fixture.agent_version = Some((0, 166, 0));
    let mut spec = fixture.spec();
    let off = |plan: &LaunchPlan| {
        overrides(&plan.args)
            .iter()
            .filter(|o| o.starts_with("features.memories"))
            .cloned()
            .collect::<Vec<_>>()
    };
    assert_eq!(
        off(&CodexProvider.plan(&spec).unwrap()),
        Vec::<String>::new()
    );

    spec.native_memory_off = true;
    for resume in [None, Some("thread-id")] {
        spec.resume_agent_session_id = resume;
        let plan = CodexProvider.plan(&spec).unwrap();
        assert_eq!(off(&plan), [MEMORIES_OFF], "{resume:?}");
        assert!(
            overrides(&private_plan(&plan).args).contains(&MEMORIES_OFF.to_string()),
            "{resume:?}"
        );
    }
}

#[test]
fn a_resume_names_the_subcommand_first_and_still_re_injects() {
    let fixture = spec_fixture();
    let mut spec = fixture.spec();
    spec.resume_agent_session_id = Some("thread-id");
    let plan = CodexProvider.plan(&spec).expect("plan");
    assert_eq!(plan.args[0], "resume");
    assert_eq!(plan.args[1], "thread-id");
    // Every `-c` override is per-invocation and persisted nowhere, so a resume that omits them
    // loses the hooks and the MCP server.
    let overrides = overrides(&plan.args);
    assert!(overrides.iter().any(|o| o.starts_with("hooks.")));
    assert!(overrides
        .iter()
        .any(|o| o.starts_with("mcp_servers.octoboard.command=")));
    assert!(overrides
        .iter()
        .any(|o| o.starts_with("developer_instructions=")));
}

#[test]
fn registers_the_mcp_server_as_a_command_with_its_tools_pre_approved() {
    let fixture = spec_fixture();
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    let overrides = overrides(&plan.args);
    assert!(overrides.contains(&format!(
        "mcp_servers.octoboard.command={:?}",
        fixture.self_exe
    )));
    let args = overrides
        .iter()
        .find(|o| o.starts_with("mcp_servers.octoboard.args="))
        .expect("the server's arguments");
    assert!(args.contains(&fixture.session_id));
    assert!(args.contains(&fixture.mcp_token));
    assert!(overrides
        .contains(&"mcp_servers.octoboard.default_tools_approval_mode=\"approve\"".to_string()));
}

/// Codex abandons a tool call at a limit of its own, silently, and its default would end a long
/// Octoboard call first (the "Codex" section of `docs/agent-cli-reference.md` has the value);
/// the override puts it above Octoboard's forwarding limit, for this server only.
#[test]
fn the_servers_tool_timeout_sits_above_octoboards_own_call_limit() {
    let fixture = spec_fixture();
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    let overrides = overrides(&plan.args);
    assert!(overrides.contains(&"mcp_servers.octoboard.tool_timeout_sec=660".to_string()));
    assert!(!overrides.iter().any(|o| o.starts_with("tool_timeout_sec")));
}

/// `instructions` would replace the system prompt outright; `developer_instructions` adds a
/// developer message and leaves the rest byte-identical.
#[test]
fn the_role_text_is_added_as_a_developer_message_not_a_replaced_system_prompt() {
    let fixture = spec_fixture();
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    let overrides = overrides(&plan.args);
    assert!(overrides.iter().any(|o| o.starts_with(&format!(
        "developer_instructions={}",
        toml_string(&session_tools::role::role_description(
            fixture.kind,
            fixture.owner.as_ref(),
            AgentId::CODEX,
            &fixture.spec().role_options(),
        ))
    ))));
    assert!(!overrides.iter().any(|o| o.starts_with("instructions=")));
}

/// The compatibility sources Claude compatibility reads from.
fn claude_sources() -> Vec<(AgentId, &'static dyn crate::adapter::CompatibilitySource)> {
    crate::adapter::compatibility_sources_of(
        AgentId::CODEX,
        &crate::providers::ProviderSettings::new([(
            "claude_compatibility".to_string(),
            Some(crate::providers::SettingValue::Switch(true)),
        )]),
    )
}

fn permission_settings(mode: &str) -> crate::providers::ProviderSettings {
    crate::providers::ProviderSettings::new([(
        "approval_reviewer".to_string(),
        Some(crate::providers::SettingValue::Choice(mode.to_string())),
    )])
}

/// Claude compatibility appends the instructions that have Codex read Claude Code's
/// configuration after the role text, naming the directory the launch's Claude Code default
/// account resolves to; off, the instructions are the role text alone.
#[test]
fn claude_compatibility_appends_the_instructions_naming_the_claude_config_dir() {
    let instructions = |plan: &crate::adapter::LaunchPlan| {
        overrides(&plan.args)
            .into_iter()
            .find(|o| o.starts_with("developer_instructions="))
            .expect("developer_instructions")
    };
    let mut fixture = spec_fixture();
    fixture.shell_env.insert(
        "CLAUDE_CONFIG_DIR".to_string(),
        "/work/claude-home".to_string(),
    );
    let off = instructions(&CodexProvider.plan(&fixture.spec()).unwrap());
    assert!(!off.contains("Claude Code compatibility"));

    let mut spec = fixture.spec();
    spec.compatibility_sources = claude_sources();
    let on = instructions(&CodexProvider.plan(&spec).unwrap());
    let description = toml_string(&session_tools::role::role_description(
        fixture.kind,
        fixture.owner.as_ref(),
        AgentId::CODEX,
        &spec.role_options(),
    ));
    let role_text = description.trim_end_matches('"');
    assert!(on.starts_with(&format!("developer_instructions={role_text}")));
    assert!(on.contains("# Claude Code compatibility"));
    assert!(on.contains("/work/claude-home"));
    assert!(!on.contains("{CLAUDE_CONFIG_DIR}"));
}

/// With Claude compatibility on, Claude Code's servers reach the launch as overrides and the
/// values that may be secret as environment, never argv; a server the account's own
/// `config.toml` defines is left alone; off, nothing is added.
#[test]
fn claude_compatibility_passes_claude_codes_mcp_servers_without_secrets_on_argv() {
    let mut fixture = spec_fixture();
    let home = fixture.scratch.join("home");
    let codex_home = fixture.scratch.join("codex-home");
    std::fs::create_dir_all(&codex_home).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(
        codex_home.join("config.toml"),
        "[mcp_servers.mine]\ncommand = \"mine\"\n",
    )
    .unwrap();
    std::fs::write(
        home.join(".claude.json"),
        serde_json::json!({"mcpServers": {
            "remote": {"type": "http", "url": "https://x.example/mcp",
                       "headers": {"Authorization": "Bearer hunter2"}},
            "mine": {"command": "claude-mine"},
            "octoboard": {"command": "claude-octoboard"}
        }})
        .to_string(),
    )
    .unwrap();
    fixture
        .shell_env
        .insert("HOME".to_string(), home.to_string_lossy().into_owned());
    fixture.config_dir = Some(codex_home);

    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert!(!overrides(&plan.args)
        .iter()
        .any(|o| o.starts_with("mcp_servers.remote")));

    let mut spec = fixture.spec();
    spec.compatibility_sources = claude_sources();
    let plan = CodexProvider.plan(&spec).unwrap();
    let all = overrides(&plan.args);
    assert!(all.contains(&"mcp_servers.remote.url=\"https://x.example/mcp\"".to_string()));
    assert!(all
        .iter()
        .any(|o| o.starts_with("mcp_servers.remote.env_http_headers=")));
    assert!(!all.iter().any(|o| o.contains("hunter2")));
    assert!(!all
        .iter()
        .any(|o| o.ends_with("command=\"claude-mine\"")
            || o.ends_with("command=\"claude-octoboard\"")));
    assert!(plan.env.iter().any(|(name, value)| {
        name.starts_with("OCTOBOARD_CLAUDE_MCP_") && value == "Bearer hunter2"
    }));
}

/// A server whose `env` sets a variable the launch or Codex owns is skipped as a whole; an
/// ordinary one beside them still passes.
#[test]
fn claude_compatibility_skips_servers_that_set_what_the_launch_or_codex_owns() {
    let mut fixture = spec_fixture();
    let home = fixture.scratch.join("home");
    let codex_home = fixture.scratch.join("codex-home");
    std::fs::create_dir_all(&codex_home).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    let server = |key: &str, value: &str| serde_json::json!({"command": "c", "env": {key: value}});
    std::fs::write(
        home.join(".claude.json"),
        serde_json::json!({"mcpServers": {
            "home": server("CODEX_HOME", "/elsewhere"),
            "gitcfg": server("GIT_CONFIG_COUNT", "0"),
            "octo": server("OCTOBOARD_X", "1"),
            "log": server("RUST_LOG", "trace"),
            "proxy": server("https_proxy", "http://p"),
            "herdr": server("HERDR_ENV", "0"),
            "ordinary": server("MY_KEY", "v")
        }})
        .to_string(),
    )
    .unwrap();
    fixture
        .shell_env
        .insert("HOME".to_string(), home.to_string_lossy().into_owned());
    // The shell already holds the value the server asks for, so only `Refused` skips it.
    fixture
        .shell_env
        .insert("GIT_CONFIG_COUNT".to_string(), "0".to_string());
    fixture.config_dir = Some(codex_home);

    let mut spec = fixture.spec();
    spec.compatibility_sources = claude_sources();
    let plan = CodexProvider.plan(&spec).unwrap();
    let all = overrides(&plan.args);
    for skipped in ["home", "gitcfg", "octo", "log", "proxy", "herdr"] {
        let prefix = format!("mcp_servers.{skipped}.");
        assert!(!all.iter().any(|o| o.starts_with(&prefix)), "{skipped}");
    }
    assert!(all.contains(&"mcp_servers.ordinary.command=\"c\"".to_string()));
    assert_eq!(
        plan.env
            .iter()
            .filter(|(name, _)| name == "CODEX_HOME")
            .count(),
        1
    );
    assert!(plan.env.contains(&("MY_KEY".to_string(), "v".to_string())));
    // The launch's own marker stands, with no server's other value beside it.
    let herdr: Vec<_> = plan
        .env
        .iter()
        .filter(|(name, _)| name == "HERDR_ENV")
        .collect();
    assert_eq!(herdr, [&("HERDR_ENV".to_string(), "1".to_string())]);
}

/// A server the project's `.codex/config.toml` defines, in the working directory or up to the
/// repository root, is left alone; one that cannot be read leaves nothing to compare with.
#[test]
fn claude_compatibility_leaves_servers_the_projects_codex_config_defines() {
    let mut fixture = spec_fixture();
    let repo = fixture.scratch.join("repo");
    let cwd = repo.join("sub");
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    std::fs::create_dir_all(cwd.join(".codex")).unwrap();
    std::fs::create_dir_all(repo.join(".codex")).unwrap();
    std::fs::write(
        cwd.join(".codex/config.toml"),
        "[mcp_servers.near]\ncommand = \"n\"\n",
    )
    .unwrap();
    std::fs::write(
        repo.join(".codex/config.toml"),
        "[mcp_servers.root]\ncommand = \"r\"\n",
    )
    .unwrap();
    let home = fixture.scratch.join("home");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(
        home.join(".claude.json"),
        serde_json::json!({"mcpServers": {
            "near": {"command": "c"}, "root": {"command": "c"}, "free": {"command": "c"}
        }})
        .to_string(),
    )
    .unwrap();
    fixture
        .shell_env
        .insert("HOME".to_string(), home.to_string_lossy().into_owned());
    fixture.cwd = cwd.clone();
    let mut spec = fixture.spec();
    spec.compatibility_sources = claude_sources();
    let all = overrides(&CodexProvider.plan(&spec).unwrap().args);
    assert!(all.contains(&"mcp_servers.free.command=\"c\"".to_string()));
    assert!(!all.iter().any(|o| o.starts_with("mcp_servers.near.")));
    assert!(!all.iter().any(|o| o.starts_with("mcp_servers.root.")));

    std::fs::write(cwd.join(".codex/config.toml"), "= not toml").unwrap();
    let mut spec = fixture.spec();
    spec.compatibility_sources = claude_sources();
    let all = overrides(&CodexProvider.plan(&spec).unwrap().args);
    assert!(!all.iter().any(|o| o.starts_with("mcp_servers.free.")));
}

#[test]
fn native_permission_presets_replace_account_choices_on_launch_and_resume_without_writing_config() {
    let mut fixture = spec_fixture();
    let home = fixture.scratch.join("permission-home");
    std::fs::create_dir_all(&home).unwrap();
    let config = home.join("config.toml");
    fixture.config_dir = Some(home);
    for (original, custom_resolves) in [
        (
            r#"approvals_reviewer = "auto_review"
approval_policy = "never"
sandbox_mode = "danger-full-access"
[sandbox_workspace_write]
network_access = true
writable_roots = ["/outside"]
"#,
            true,
        ),
        (
            r#"approvals_reviewer = "user"
approval_policy = "never"
default_permissions = "personal"
[permissions.personal.filesystem]
":root" = "write"
[permissions.personal.network]
enabled = true
"#,
            false,
        ),
    ] {
        std::fs::write(&config, original).unwrap();
        for (choice, expected, resolves) in [
            (
                Some("user"),
                vec![
                    "default_permissions=\":workspace\"",
                    "approval_policy=\"on-request\"",
                    "approvals_reviewer=\"user\"",
                ],
                false,
            ),
            (
                Some("auto_review"),
                vec![
                    "default_permissions=\":workspace\"",
                    "approval_policy=\"on-request\"",
                    "approvals_reviewer=\"auto_review\"",
                ],
                true,
            ),
            (
                Some("full_access"),
                vec![
                    "default_permissions=\":danger-full-access\"",
                    "approval_policy=\"never\"",
                    "approvals_reviewer=\"user\"",
                ],
                true,
            ),
            (None, vec![], custom_resolves),
        ] {
            for resume in [None, Some("conversation-1")] {
                let settings = choice.map(permission_settings).unwrap_or_default();
                let mut spec = fixture.spec();
                spec.settings = &settings;
                spec.resume_agent_session_id = resume;
                spec.task = Some("Initial prompt");
                let plan = CodexProvider.plan(&spec).unwrap();
                assert_eq!(plan.resolves_approvals_itself, resolves, "{choice:?}");
                let permission_overrides: Vec<_> = overrides(&plan.args)
                    .into_iter()
                    .filter(|arg| {
                        [
                            "default_permissions=",
                            "approval_policy=",
                            "approvals_reviewer=",
                        ]
                        .iter()
                        .any(|prefix| arg.starts_with(prefix))
                    })
                    .collect();
                assert_eq!(permission_overrides, expected, "{choice:?} {resume:?}");
                assert!(!plan.args.iter().any(|arg| {
                    arg.starts_with("sandbox_mode=")
                        || arg.starts_with("sandbox_workspace_write.")
                        || arg.starts_with("permissions.")
                        || matches!(arg.as_str(), "--sandbox" | "--approve-for-me")
                }));
                if resume.is_none() {
                    assert_eq!(plan.args[plan.args.len() - 2..], ["--", "Initial prompt"]);
                } else {
                    assert_eq!(&plan.args[..2], ["resume", "conversation-1"]);
                    assert!(!plan.args.iter().any(|arg| arg == "Initial prompt"));
                }
                assert_eq!(std::fs::read_to_string(&config).unwrap(), original);
            }
        }
    }
}

/// A remote resume refuses permission overrides on the terminal, so the preset goes to the
/// server, as its defaults and through `thread/resume`; a fresh terminal keeps them.
#[test]
fn remote_resumes_apply_the_permission_preset_through_the_server_only() {
    let mut fixture = spec_fixture();
    fixture.agent_version = Some((0, 166, 0));
    for (mode, profile, policy, reviewer) in [
        ("user", ":workspace", "on-request", "user"),
        ("auto_review", ":workspace", "on-request", "auto_review"),
        ("full_access", ":danger-full-access", "never", "user"),
    ] {
        for resume in [None, Some("conversation-1")] {
            let settings = permission_settings(mode);
            let mut spec = fixture.spec();
            spec.settings = &settings;
            spec.resume_agent_session_id = resume;
            let plan = CodexProvider.plan(&spec).unwrap();
            let private = private_plan(&plan);
            let server_overrides = overrides(&private.args);
            let client_overrides = overrides(&private.tui_args);
            let permission = |value: &String| {
                [
                    "default_permissions=",
                    "approval_policy=",
                    "approvals_reviewer=",
                ]
                .iter()
                .any(|key| value.starts_with(key))
            };
            assert_eq!(server_overrides.iter().filter(|v| permission(v)).count(), 3);
            if resume.is_some() {
                assert_eq!(
                    private.resume_permissions,
                    Some(super::private_server::ResumePermissions {
                        profile,
                        approval_policy: policy,
                        reviewer,
                    })
                );
                assert!(!client_overrides.iter().any(permission));
                assert_eq!(
                    client_overrides,
                    server_overrides
                        .iter()
                        .filter(|value| !permission(value))
                        .cloned()
                        .collect::<Vec<_>>()
                );
            } else {
                assert_eq!(private.resume_permissions, None);
                assert_eq!(client_overrides, server_overrides);
            }
        }
    }
    // Without a preset a resume keeps the thread's saved choice.
    let mut spec = fixture.spec();
    spec.resume_agent_session_id = Some("conversation-1");
    assert_eq!(
        private_plan(&CodexProvider.plan(&spec).unwrap()).resume_permissions,
        None
    );
}

/// A hand raised for an approval the user is never shown can never be cleared by them, so the
/// setting has to be read before the promise is made.
#[test]
fn auto_review_in_the_users_own_config_is_noticed() {
    let mut fixture = spec_fixture();
    let home = fixture.scratch.join("codex-home");
    std::fs::create_dir_all(&home).expect("codex home");
    fixture.shell_env.insert(
        "CODEX_HOME".to_string(),
        home.to_string_lossy().into_owned(),
    );

    // No configuration at all: the user gets asked, which is the safe way to be wrong.
    assert!(
        !CodexProvider
            .plan(&fixture.spec())
            .expect("plan")
            .resolves_approvals_itself
    );

    std::fs::write(
        home.join("config.toml"),
        "approvals_reviewer = \"auto_review\"\n",
    )
    .expect("config");
    assert!(
        CodexProvider
            .plan(&fixture.spec())
            .expect("plan")
            .resolves_approvals_itself
    );

    // The setting has been seen as a table as well as a plain value, so neither shape may be
    // assumed.
    std::fs::write(
        home.join("config.toml"),
        "[approvals_reviewer]\nmode = \"auto_review\"\n",
    )
    .expect("config");
    assert!(
        CodexProvider
            .plan(&fixture.spec())
            .expect("plan")
            .resolves_approvals_itself
    );

    std::fs::write(home.join("config.toml"), "approvals_reviewer = \"ask\"\n").expect("config");
    assert!(
        !CodexProvider
            .plan(&fixture.spec())
            .expect("plan")
            .resolves_approvals_itself
    );
}

/// A FIFO at `config.toml` or at the models cache counts as unreadable instead of holding the
/// launch until a writer appears, and so does either file above its size bound.
#[test]
fn a_fifo_or_an_oversized_config_counts_as_unreadable() {
    let mut fixture = spec_fixture();
    let home = fixture.scratch.join("codex-home");
    std::fs::create_dir_all(&home).expect("codex home");
    fixture.shell_env.insert(
        "CODEX_HOME".to_string(),
        home.to_string_lossy().into_owned(),
    );
    let config = home.join("config.toml");
    let cache = home.join("models_cache.json");
    #[cfg(unix)]
    for path in [&config, &cache] {
        crate::test_support::mkfifo(path);
    }
    let (done, finished) = std::sync::mpsc::channel();
    let fixture = std::thread::spawn(move || {
        let planned = CodexProvider.plan(&fixture.spec()).is_ok();
        let _ = done.send(planned);
        fixture
    });
    assert_eq!(
        finished.recv_timeout(crate::test_support::PATIENCE),
        Ok(true),
        "the launch was held by a FIFO or did not plan"
    );
    let fixture = fixture.join().expect("planned");

    #[cfg(unix)]
    std::fs::remove_file(&cache).expect("FIFO removed");
    let models = json!({ "models": [{ "slug": "a", "upgrade": { "model": "b" } }] });
    std::fs::write(&cache, models.to_string()).expect("cache");
    assert!(model_migrations(&home).is_some());
    let mut padded = models;
    padded["pad"] = json!("x".repeat(JSON_FILE_LIMIT as usize));
    std::fs::write(&cache, padded.to_string()).expect("cache");
    assert_eq!(model_migrations(&home), None);

    #[cfg(unix)]
    std::fs::remove_file(&config).expect("FIFO removed");
    std::fs::write(
        &config,
        format!(
            "approvals_reviewer = \"auto_review\"\n# {}\n",
            "x".repeat(SMALL_FILE_LIMIT)
        ),
    )
    .expect("config");
    assert!(matches!(read_config(&home), ConfigFile::Unreadable));
    assert!(
        !CodexProvider
            .plan(&fixture.spec())
            .expect("plan")
            .resolves_approvals_itself
    );
}

/// A home directory opened as the project holds the user's own Codex home, which a dotfiles
/// manager may link elsewhere: its `config.toml` is read as Codex reads it, not refused as a
/// link out of the project.
#[test]
fn a_linked_codex_home_under_a_home_opened_as_the_project_is_read() {
    let home = crate::test_support::ScratchDir::new("codex-home-as-project");
    let home = canonical_project(&home);
    let dotfiles = crate::test_support::ScratchDir::new("codex-dotfiles");
    std::fs::create_dir(dotfiles.join("codex")).expect("linked home");
    std::fs::write(
        dotfiles.join("codex/config.toml"),
        "[mcp_servers.mine]\ncommand = \"x\"\n",
    )
    .expect("config");
    crate::test_support::symlink(dotfiles.join("codex"), home.join(".codex")).expect("link");
    assert_eq!(
        project_server_names(&home, &home.join(".codex")),
        Some(BTreeSet::from(["mine".to_string()]))
    );
}

/// The title items are pinned for every launch, so a project's own `terminal_title = []` cannot
/// leave the trust watch without its start signal; a resume starts in the current directory,
/// and the nudge to switch model is hidden.
#[test]
fn every_launch_pins_the_terminal_title_and_hides_the_model_nudge() {
    let fixture = spec_fixture();
    let fresh = overrides(&CodexProvider.plan(&fixture.spec()).expect("plan").args);
    let mut spec = fixture.spec();
    spec.resume_agent_session_id = Some("thread-id");
    let resumed = overrides(&CodexProvider.plan(&spec).expect("plan").args);
    for overrides in [&fresh, &resumed] {
        assert!(overrides.contains(
            &"tui.terminal_title=[\"activity\",\"thread-name\",\"project-name\"]".to_string()
        ));
        assert!(overrides.contains(&"notice.hide_rate_limit_model_nudge=true".to_string()));
    }
    assert!(!fresh.iter().any(|o| o.starts_with("tui.resume_cwd")));
    assert!(resumed.contains(&"tui.resume_cwd=\"current\"".to_string()));
}

const MODELS_CACHE: &str = r#"{"models":[
    {"slug":"gpt-6-sol","upgrade":null},
    {"slug":"gpt-5.6-sol","upgrade":{
        "model":"gpt-6-sol","migration_markdown":"Meet GPT-6 Sol\n"}},
    {"slug":"gpt-5.5","upgrade":{"model":"gpt-6-sol","migration_markdown":"x"}},
    {"slug":"gpt-5.5","upgrade":{"model":"repeated"}},
    {"slug":"no-upgrade-key"},
    {"slug":"odd","upgrade":{"markdown":"no target"}},
    {"upgrade":{"model":"no-slug"}}]}"#;

#[test]
fn the_migration_table_maps_every_model_that_has_an_upgrade() {
    let table = upgrade_table(MODELS_CACHE).expect("table");
    assert_eq!(
        table,
        "{\"gpt-5.6-sol\"=\"gpt-6-sol\",\"gpt-5.5\"=\"gpt-6-sol\"}"
    );
    let parsed: toml::Table = format!("v={table}").parse().expect("valid TOML");
    assert_eq!(parsed["v"]["gpt-5.5"].as_str(), Some("gpt-6-sol"));
}

#[test]
fn a_models_cache_that_says_nothing_gives_no_migration_table() {
    for cache in [
        "",
        "not json",
        "[]",
        "{}",
        r#"{"models":{}}"#,
        r#"{"models":[{"slug":"a","upgrade":null}]}"#,
    ] {
        assert_eq!(upgrade_table(cache), None, "{cache:?}");
    }
}

fn codex_homes() -> (
    crate::adapter::tests::SpecFixture,
    std::path::PathBuf,
    std::path::PathBuf,
) {
    let mut fixture = spec_fixture();
    let shell_home = fixture.scratch.join("shell-codex-home");
    let pinned = fixture.scratch.join("pinned-codex-home");
    for dir in [&shell_home, &pinned] {
        std::fs::create_dir_all(dir).expect("codex home");
    }
    fixture.shell_env.insert(
        "CODEX_HOME".to_string(),
        shell_home.to_string_lossy().into_owned(),
    );
    (fixture, shell_home, pinned)
}

/// The models cache is read from the Codex home in effect, the pinned directory when there is
/// one, and nothing is passed when there is none.
#[test]
fn the_migration_override_comes_from_the_codex_home_in_effect() {
    let (mut fixture, shell_home, pinned) = codex_homes();
    let migrations = |fixture: &crate::adapter::tests::SpecFixture| {
        overrides(&CodexProvider.plan(&fixture.spec()).expect("plan").args)
            .into_iter()
            .find(|o| o.starts_with("notice.model_migrations="))
    };
    assert_eq!(migrations(&fixture), None, "no cache");

    std::fs::write(shell_home.join("models_cache.json"), MODELS_CACHE).expect("cache");
    assert_eq!(
        migrations(&fixture).as_deref(),
        Some("notice.model_migrations={\"gpt-5.6-sol\"=\"gpt-6-sol\",\"gpt-5.5\"=\"gpt-6-sol\"}")
    );

    fixture.config_dir = Some(pinned.clone());
    assert_eq!(migrations(&fixture), None, "the pinned home has its own");
    std::fs::write(
        pinned.join("models_cache.json"),
        r#"{"models":[{"slug":"a","upgrade":{"model":"b"}}]}"#,
    )
    .expect("cache");
    assert_eq!(
        migrations(&fixture).as_deref(),
        Some("notice.model_migrations={\"a\"=\"b\"}")
    );
}

/// The approval setting is read from the Codex home in effect, which is the pinned directory
/// when there is one — not the shell's or the default one.
#[test]
fn the_approval_setting_is_read_from_the_pinned_codex_home() {
    let (mut fixture, shell_home, pinned) = codex_homes();
    std::fs::write(
        shell_home.join("config.toml"),
        "approvals_reviewer = \"auto_review\"\n",
    )
    .expect("config");
    let resolves = |fixture: &crate::adapter::tests::SpecFixture| {
        CodexProvider
            .plan(&fixture.spec())
            .expect("plan")
            .resolves_approvals_itself
    };
    assert!(resolves(&fixture));

    // The pinned directory replaces the shell's: its own (empty) configuration decides.
    fixture.config_dir = Some(pinned.clone());
    assert!(!resolves(&fixture));
    std::fs::write(
        pinned.join("config.toml"),
        "approvals_reviewer = \"auto_review\"\n",
    )
    .expect("config");
    assert!(resolves(&fixture));
}

#[test]
fn a_pinned_codex_home_is_exported_and_an_unpinned_launch_adds_no_export() {
    let mut fixture = spec_fixture();
    let unpinned = CodexProvider.plan(&fixture.spec()).expect("plan");
    assert!(!unpinned.env.iter().any(|(name, _)| name == "CODEX_HOME"));

    let dir = fixture.scratch.join("codex-alt");
    std::fs::create_dir_all(&dir).expect("config dir");
    fixture.config_dir = Some(dir.clone());
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    let homes: Vec<_> = plan
        .env
        .iter()
        .filter(|(name, _)| name == "CODEX_HOME")
        .collect();
    assert_eq!(
        homes,
        [&("CODEX_HOME".to_string(), dir.to_string_lossy().into_owned())]
    );
}

/// Codex writes what it copies to the terminal as OSC 52 only inside SSH, tmux or Herdr, which
/// Octoboard's terminal turns into a copy to the window's clipboard: the enhanced plan, and the
/// reduced one that runs Codex's terminal without the private server after the hooks were
/// refused, carry Herdr's marker, pinned or not. The bare plan sets none of the adapter's variables.
#[test]
fn every_enhanced_or_reduced_plan_carries_the_marker_that_makes_codex_copy_through_the_terminal() {
    let marker = ("HERDR_ENV".to_string(), "1".to_string());
    let mut fixture = spec_fixture();
    let dir = fixture.scratch.join("codex-alt");
    std::fs::create_dir_all(&dir).expect("config dir");
    for pinned in [false, true] {
        fixture.config_dir = pinned.then(|| dir.clone());
        let spec = fixture.spec();
        let enhanced = CodexProvider.plan(&spec).expect("plan");
        let reduced = CodexProvider
            .reduced_plan(&spec, &unknown_option())
            .expect("a reduced plan");
        assert!(reduced.private_server.is_none(), "pinned {pinned}");
        for (kind, plan) in [("enhanced", enhanced), ("reduced", reduced)] {
            let marked: Vec<_> = plan
                .env
                .iter()
                .filter(|(name, _)| name == "HERDR_ENV")
                .collect();
            assert_eq!(marked, [&marker], "{kind}, pinned {pinned}");
        }
    }
}

#[test]
fn a_pinned_codex_home_that_has_gone_refuses_resuming_a_conversation() {
    let mut fixture = spec_fixture();
    fixture.config_dir = Some(fixture.scratch.join("missing"));
    let mut spec = fixture.spec();
    spec.resume_agent_session_id = Some("agent-side-id");
    let err = CodexProvider.plan(&spec).err().expect("refused");
    let message = err.to_string();
    assert!(message.contains("Codex"), "{message}");
    assert!(message.contains("missing"), "{message}");
    assert!(!message.contains("  "), "stray spaces in: {message}");
}

/// A fresh session, and one that never had a turn, launch into a vanished pinned directory
/// rather than being refused, and the directory is created for them by the launch refusal, which
/// every tier asks: Codex itself exits on a `CODEX_HOME` that does not exist. One that cannot be
/// created refuses.
#[test]
fn a_pinned_codex_home_that_has_gone_is_created_with_no_conversation_to_resume() {
    let mut fixture = spec_fixture();
    let dir = fixture.scratch.join("missing").join("nested");
    fixture.config_dir = Some(dir.clone());
    CodexProvider
        .launch_refusal(&fixture.spec())
        .expect("not refused");
    assert!(dir.is_dir());
    CodexProvider.plan(&fixture.spec()).expect("planned");

    let blocker = fixture.scratch.join("a-file");
    std::fs::write(&blocker, "").expect("file");
    fixture.config_dir = Some(blocker.join("home"));
    let err = CodexProvider
        .launch_refusal(&fixture.spec())
        .expect_err("refused");
    assert_eq!(
        CodedError::of(&err).code,
        crate::protocol::error_code::CONFIG_DIR_UNREACHABLE
    );
}

#[test]
fn never_pre_allocates_a_session_id() {
    let fixture = spec_fixture();
    let plan = CodexProvider.plan(&fixture.spec()).expect("plan");
    assert!(
        !AgentId::CODEX
            .descriptor()
            .capabilities
            .preallocates_session_id
    );
    assert!(!plan.args.iter().any(|arg| arg.contains("session-id")));
}

#[test]
fn codex_action_markers_are_activity_items_rather_than_task_text() {
    assert!(action_required_title("[ ! ] Action Required | project"));
    assert!(action_required_title("[ . ] Action Required | project"));
    for title in [
        "| [ ! ] Action Required | project",
        "Fix [ ! ] Action Required | project",
        "Task | [ ! ] Action Required | project",
        "| project",
    ] {
        assert!(!action_required_title(title), "{title}");
    }
}

/// Codex's placeholder for a long paste, as 0.167.1 draws it, is recognised as one, and nothing
/// else is: not Claude Code's, nor text around Codex's own.
#[test]
fn codex_recognises_its_own_collapsed_paste_only() {
    let screen = CodexProvider.screen();
    assert!(screen.collapsed_paste("[Pasted Content 2400 chars]"));
    for text in [
        "[Pasted text #1 +24 lines]",
        "[Pasted Content chars]",
        "[Pasted Content 12a chars]",
        "tail [Pasted Content 2400 chars]",
    ] {
        assert!(!screen.collapsed_paste(text), "{text}");
    }
}

/// Codex's Ctrl-U is measured to clear its composer a line a press, so a draft past the grace is
/// cleared out of a message's way.
#[test]
fn codex_clears_its_composer_with_ctrl_u() {
    assert!(CodexProvider.screen().clears_input_box_with_ctrl_u());
}

/// Codex has no stash the daemon uses, whatever its version.
#[test]
fn codex_never_uses_a_stash() {
    let mut fixture = spec_fixture();
    fixture.agent_version = Some((99, 0, 0));
    assert!(!CodexProvider
        .screen()
        .native_stash(&fixture.spec(), &LaunchPlan::default()));
}

/// A non-default account keeps its MCP OAuth tokens in its own home, whether its session starts
/// afresh or resumes; the default account keeps Codex's default store, so it gets no override.
#[test]
fn only_a_non_default_account_keeps_mcp_tokens_in_its_own_home() {
    use crate::adapter::tests::codex_file_credential_overrides;
    assert_eq!(
        MCP_FILE_CREDENTIALS_STORE,
        r#"mcp_oauth_credentials_store="file""#
    );
    let root = crate::test_support::ScratchDir::new("codex-mcp-credentials");
    let account = root.join("codex-work");
    std::fs::create_dir_all(&account).expect("account home");
    for resume in [None, Some("thread-id")] {
        assert_eq!(
            codex_file_credential_overrides(Some(&account), resume),
            1,
            "{resume:?}"
        );
        assert_eq!(
            codex_file_credential_overrides(None, resume),
            0,
            "{resume:?}"
        );
    }
}

/// Codex's bare launch: `resume <id>`, the model as a configuration override, and a new
/// conversation's task after `--`; no hooks, server, instructions or update check.
#[test]
fn its_bare_plan_names_the_conversation_the_model_and_the_task_only() {
    let mut fixture = crate::adapter::tests::spec_fixture();
    fixture.model = Some("model-a".to_string());
    let bare = |resume: Option<&str>, task: Option<&str>| {
        let mut spec = fixture.spec();
        spec.resume_agent_session_id = resume;
        spec.task = task;
        CodexProvider.bare_plan(&spec)
    };
    assert_eq!(
        bare(Some("c-1"), Some("ignored")).args,
        ["resume", "c-1", "-c", "model=\"model-a\""]
    );
    assert_eq!(
        bare(None, Some("-do it")).args,
        ["-c", "model=\"model-a\"", "--", "-do it"]
    );
}

/// An early exit as the daemon hands it over: what Codex wrote, made plain text.
fn early_exit(raw: &[u8]) -> crate::adapter::EarlyExit {
    crate::adapter::EarlyExit {
        output: crate::text::escapes::strip_escapes(&String::from_utf8_lossy(raw))
            .trim()
            .to_string(),
        status: None,
    }
}

/// Codex 0.167.1 refusing an option it does not take (`testdata/codex-exit-captures.md`).
fn unknown_option() -> crate::adapter::EarlyExit {
    early_exit(include_bytes!(
        "../../../testdata/codex_exit_unknown_option.bin"
    ))
}

/// Codex 0.167.1 refusing the value of `approvals_reviewer`.
fn unknown_reviewer() -> crate::adapter::EarlyExit {
    early_exit(include_bytes!(
        "../../../testdata/codex_exit_unknown_variant.bin"
    ))
}

/// Codex 0.167.1 refusing the value of Octoboard's MCP server's `default_tools_approval_mode`.
fn unknown_tools_approval() -> crate::adapter::EarlyExit {
    early_exit(include_bytes!(
        "../../../testdata/codex_exit_unknown_variant_mcp.bin"
    ))
}

/// Codex 0.167.1 refusing a `default_permissions` that names a profile it does not know, after it
/// set the terminal up, as the daemon hands the exit over (`coordinator::early_exit`).
fn unknown_profile() -> crate::adapter::EarlyExit {
    crate::coordinator::early_exit::exit_of_output(include_bytes!(
        "../../../testdata/codex_exit_unknown_profile.bin"
    ))
}

/// The near-miss: Codex 0.167.1 exiting at start on a `CODEX_HOME` that does not exist.
fn home_missing() -> crate::adapter::EarlyExit {
    early_exit(include_bytes!(
        "../../../testdata/codex_exit_home_missing.bin"
    ))
}

/// Codex 0.175.0 refusing a hook of an event it does not have, a field of a hook it does not know, and
/// hooks of the wrong type.
fn refused_hooks() -> [crate::adapter::EarlyExit; 3] {
    [
        early_exit(include_bytes!(
            "../../../testdata/codex_exit_refused_hooks_event.bin"
        )),
        early_exit(include_bytes!(
            "../../../testdata/codex_exit_refused_hooks_field.bin"
        )),
        early_exit(include_bytes!(
            "../../../testdata/codex_exit_refused_hooks_type.bin"
        )),
    ]
}

/// Codex 0.175.0 refusing the `agents` table, for a role named as one of its settings and for a value
/// that is no table.
pub(super) fn refused_agents() -> [crate::adapter::EarlyExit; 2] {
    [
        early_exit(include_bytes!(
            "../../../testdata/codex_exit_refused_agents_setting.bin"
        )),
        early_exit(include_bytes!(
            "../../../testdata/codex_exit_refused_agents_type.bin"
        )),
    ]
}

/// A refusal of a setting's value leaves out that key's override, the permission keys as one
/// preset (a profile `default_permissions` names that Codex does not know among them); an exit
/// that names no setting, an option refused and the near-miss alike, leaves out the hooks and the
/// private server.
#[test]
fn what_a_reduced_launch_leaves_out_is_read_from_the_captured_exit() {
    assert_eq!(LeftOut::after(&unknown_option()), LeftOut::Hooks);
    assert_eq!(
        LeftOut::after(&unknown_reviewer()),
        LeftOut::Permissions("approvals_reviewer".to_string())
    );
    assert_eq!(
        LeftOut::after(&unknown_tools_approval()),
        LeftOut::Setting("mcp_servers.octoboard.default_tools_approval_mode".to_string())
    );
    assert_eq!(
        LeftOut::after(&unknown_profile()),
        LeftOut::Permissions("default_permissions".to_string())
    );
    assert_eq!(LeftOut::after(&home_missing()), LeftOut::Hooks);
    for exit in refused_hooks() {
        assert_eq!(LeftOut::after(&exit), LeftOut::Hooks, "{}", exit.output);
    }
    for exit in refused_agents() {
        assert!(LeftOut::after(&exit).is_agents(), "{}", exit.output);
    }
}

/// After Codex refuses a hook the launch goes without the hooks alone; after it refuses a key within
/// one the launch sets as a whole, without that one.
#[test]
fn a_refusal_of_a_hook_or_of_a_key_within_an_override_is_reduced() {
    let fixture = spec_fixture();
    let spec = fixture.spec();
    let full = CodexProvider.plan(&spec).unwrap();
    for exit in refused_hooks() {
        let plan = CodexProvider.reduced_plan(&spec, &exit).expect("reduced");
        assert!(!carries_hooks(&plan) && plan.private_server.is_none());
        assert!(!plan.args.iter().any(|arg| arg.starts_with("hooks.")));
        assert!(!overrides_of(&plan.args, "developer_instructions").is_empty());
    }
    let exit = early_exit(include_bytes!(
        "../../../testdata/codex_exit_refused_title_type.bin"
    ));
    let plan = CodexProvider.reduced_plan(&spec, &exit).expect("reduced");
    assert!(!overrides_of(&full.args, "tui.terminal_title").is_empty());
    assert!(overrides_of(&plan.args, "tui.terminal_title").is_empty());
    assert_eq!(plan.args.len() + 2, full.args.len());

    // An unknown key of a server is named without the server, so it is left out of each.
    let exit = early_exit(include_bytes!(
        "../../../testdata/codex_exit_refused_mcp_field.bin"
    ));
    let key = "mcp_servers.*.bogus";
    assert_eq!(LeftOut::after(&exit), LeftOut::Setting(key.to_string()));
    let output = exit.output.replace(key, "mcp_servers.*.tool_timeout_sec");
    let exit = crate::adapter::EarlyExit { output, ..exit };
    let plan = CodexProvider.reduced_plan(&spec, &exit).expect("reduced");
    assert!(carries_hooks(&plan));
    assert!(overrides_of(&plan.args, "mcp_servers.octoboard.tool_timeout_sec").is_empty());
    assert_eq!(plan.args.len() + 2, full.args.len());
}

/// The values of the overrides in `args` whose key is `key`.
fn overrides_of(args: &[String], key: &str) -> Vec<String> {
    overrides(args)
        .into_iter()
        .filter(|value| value.split('=').next().map(str::trim) == Some(key))
        .collect()
}

/// After an exit that names no setting, the launch goes without the hook-trust bypass, every
/// hook and the private server, keeps every other addition and the task, has no status
/// integration and expects no hook, and tells the user with a standing notice; on a resume too.
#[test]
fn a_reduced_launch_after_an_unnamed_refusal_leaves_out_the_hooks_and_the_private_server() {
    for resume in [None, Some("thread-to-resume")] {
        let mut fixture = spec_fixture();
        fixture.model = Some("gpt-5".to_string());
        let list = fixture.scratch.join("cross-project-guard.json");
        let script = fixture.scratch.join("guard-hook");
        let mut spec = fixture.spec();
        spec.guard = Some(crate::adapter::GuardHook {
            exe: "/opt/octoboard/install/octoboardd",
            list: &list,
            script: &script,
        });
        spec.resume_agent_session_id = resume;
        spec.task = Some("do it");
        let enhanced = CodexProvider.plan(&spec).expect("plan");
        let reduced = CodexProvider
            .reduced_plan(&spec, &unknown_option())
            .expect("a reduced plan");

        assert!(!reduced.args.iter().any(|arg| arg == HOOK_TRUST_BYPASS));
        assert!(!reduced.args.iter().any(|arg| arg.starts_with("hooks.")));
        assert!(reduced.private_server.is_none(), "{resume:?}");
        let hookless: Vec<String> = overrides(&enhanced.args)
            .into_iter()
            .filter(|value| !value.starts_with("hooks."))
            .collect();
        assert_eq!(overrides(&reduced.args), hookless, "{resume:?}");
        assert_eq!(
            reduced.args[..resume.map_or(0, |_| 2)],
            enhanced.args[..resume.map_or(0, |_| 2)]
        );
        if resume.is_none() {
            assert_eq!(reduced.args[reduced.args.len() - 2..], ["--", "do it"]);
        }

        assert!(!CodexProvider.launch_has_status_integration(&spec, &reduced));
        assert_eq!(
            CodexProvider.first_hook_due(&spec, &reduced),
            crate::adapter::FirstHook::Never
        );
        let notice = reduced.notice.expect("the user is told");
        assert_eq!(
            notice.code,
            crate::protocol::Code::of_provider(codex::HOOKS_LEFT_OUT)
        );
        assert!(notice.standing);
        assert!(notice.params.is_empty());
    }
}

/// An enhanced launch carries the hooks, takes its status from them and expects its first hook
/// with its first turn, a new conversation and a resume alike: Codex 0.167.1 runs none before.
#[test]
fn an_enhanced_launch_expects_its_first_hook_with_its_first_turn() {
    for resume in [None, Some("thread-to-resume")] {
        let fixture = spec_fixture();
        let mut spec = fixture.spec();
        spec.resume_agent_session_id = resume;
        let plan = CodexProvider.plan(&spec).expect("plan");
        assert!(CodexProvider.launch_has_status_integration(&spec, &plan));
        assert_eq!(
            CodexProvider.first_hook_due(&spec, &plan),
            crate::adapter::FirstHook::WithFirstTurn,
            "{resume:?}"
        );
    }
}

/// A refused permission key leaves out the whole preset, on the command line, in the private
/// server's arguments and as the permissions a resume applies, and approvals are read from the
/// user's own configuration again; the hooks stay. Without a preset there is nothing to leave
/// out, and the launch goes bare.
#[test]
fn a_refused_permission_key_leaves_out_the_whole_preset_and_keeps_the_hooks() {
    let mut fixture = spec_fixture();
    // A Codex home with no configuration, so that approvals are read as the user's own: asked.
    let home = fixture.scratch.join("codex-home");
    std::fs::create_dir_all(&home).expect("codex home");
    fixture.shell_env.insert(
        "CODEX_HOME".to_string(),
        home.to_string_lossy().into_owned(),
    );
    let settings = permission_settings("auto_review");
    for resume in [None, Some("thread-to-resume")] {
        let mut spec = fixture.spec();
        spec.settings = &settings;
        spec.resume_agent_session_id = resume;
        assert!(CodexProvider.plan(&spec).unwrap().resolves_approvals_itself);
        let reduced = CodexProvider
            .reduced_plan(&spec, &unknown_reviewer())
            .expect("a reduced plan");
        let private = private_plan(&reduced);
        for key in [
            "default_permissions",
            "approval_policy",
            "approvals_reviewer",
        ] {
            assert!(overrides_of(&reduced.args, key).is_empty(), "{key}");
            assert!(overrides_of(&private.args, key).is_empty(), "{key}");
            assert!(overrides_of(&private.tui_args, key).is_empty(), "{key}");
        }
        assert_eq!(private.resume_permissions, None);
        assert!(!reduced.resolves_approvals_itself);
        assert!(reduced.args.iter().any(|arg| arg == HOOK_TRUST_BYPASS));
        assert_eq!(hook_groups(&reduced.args, "Stop").len(), 1);
        assert!(CodexProvider.launch_has_status_integration(&spec, &reduced));
        let notice = reduced.notice.expect("the user is told");
        assert_eq!(
            notice.code,
            crate::protocol::Code::of_provider(codex::PERMISSIONS_LEFT_OUT)
        );
        assert!(notice.standing);
        assert_eq!(notice.params["key"], "approvals_reviewer");
    }
    assert!(CodexProvider
        .reduced_plan(&fixture.spec(), &unknown_reviewer())
        .is_none());
}

/// A refused value of another key Octoboard sets leaves out that one override and nothing else.
#[test]
fn a_refused_setting_leaves_out_that_override_alone() {
    let fixture = spec_fixture();
    let spec = fixture.spec();
    let key = "mcp_servers.octoboard.default_tools_approval_mode";
    let enhanced = CodexProvider.plan(&spec).expect("plan");
    assert_eq!(overrides_of(&enhanced.args, key).len(), 1);
    let reduced = CodexProvider
        .reduced_plan(&spec, &unknown_tools_approval())
        .expect("a reduced plan");
    let expected: Vec<String> = overrides(&enhanced.args)
        .into_iter()
        .filter(|value| !value.starts_with(&format!("{key}=")))
        .collect();
    assert_eq!(overrides(&reduced.args), expected);
    assert!(reduced.args.iter().any(|arg| arg == HOOK_TRUST_BYPASS));
    assert!(reduced.private_server.is_some());
    assert!(overrides_of(&private_plan(&reduced).args, key).is_empty());
    let notice = reduced.notice.expect("the user is told");
    assert_eq!(
        notice.code,
        crate::protocol::Code::of_provider(codex::SETTING_LEFT_OUT)
    );
    assert!(notice.standing);
    assert_eq!(notice.params["key"], key);
}

/// Codex shows itself busy for about a second as it starts, booting its MCP servers, with nothing
/// typed into it and no hook run: its status reports go `idle`, `working`, `idle` and its title
/// goes from the project to a spinner and back (`testdata/codex_fresh_draft.bin`, recorded in
/// `testdata/codex-composer.md`; 0.167.1 does the same). A launch
/// that expects its first hook with the first turn is not at that turn then, so a launch that sits
/// idle is never read as without hooks.
#[tokio::test(start_paused = true)]
async fn a_codex_that_is_busy_as_it_starts_is_not_read_as_without_hooks() {
    use crate::session::hook_absence::watch;
    use crate::session::integration::Hooks;
    use crate::session::trust::HOOK_FALLBACK;

    let fixture = spec_fixture();
    let spec = fixture.spec();
    let plan = CodexProvider.plan(&spec).expect("plan");
    let first = CodexProvider.first_hook_due(&spec, &plan);
    assert_eq!(first, crate::adapter::FirstHook::WithFirstTurn);
    let _first = crate::test_support::test_provider::declaring_first_hook(first);

    let (state, dir) = crate::test_support::app_state("codex-busy-start");
    crate::state::test_support::insert_record(
        &state,
        &dir,
        "s",
        crate::protocol::SessionStatus::Idle,
    );
    let mut record = state.session_record("s").expect("record");
    record.agent = AgentId::CODEX;
    state.store.delete_session("s").expect("delete");
    state.store.insert_session(&record).expect("record");
    let live =
        crate::test_support::watched_live_session("s", AgentId::CODEX, 120, 40, "sleep 30", None);
    assert_eq!(live.hooks.state(), Hooks::Expected);
    state.register_live(live.clone());
    watch(&state, &live, false);

    for byte in include_bytes!("../../../testdata/codex_fresh_draft.bin") {
        live.on_output(std::slice::from_ref(byte));
    }
    assert!(live.startup.has_shown(), "the capture shows the program");
    crate::test_support::tasks_idle().await;
    tokio::time::advance(HOOK_FALLBACK * 3).await;
    crate::test_support::tasks_idle().await;

    assert_eq!(live.hooks.state(), Hooks::Expected);
    assert!(!live.hooks.is_due());
    assert!(
        state.standing_notices_of("s").is_empty(),
        "no notice that hooks were not received"
    );
}

/// The library's connectors reach Codex as overrides, winning over a plugin's server and a
/// compatibility source's of the same name; a name the account's own `config.toml` defines keeps
/// the account's server, since Codex would merge an override into it key by key.
#[test]
fn connectors_win_over_plugin_and_source_servers_but_the_accounts_own_is_kept() {
    use std::collections::BTreeMap;

    use crate::protocol::ConnectorServer;
    let mut fixture = spec_fixture();
    let home = fixture.scratch.join("home");
    let codex_home = fixture.scratch.join("codex-home");
    std::fs::create_dir_all(&codex_home).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(
        codex_home.join("config.toml"),
        "[mcp_servers.mine]\ncommand = \"mine\"\n",
    )
    .unwrap();
    std::fs::write(
        home.join(".claude.json"),
        serde_json::json!({"mcpServers": {"shared": {"command": "claude-shared"}}}).to_string(),
    )
    .unwrap();
    fixture
        .shell_env
        .insert("HOME".to_string(), home.to_string_lossy().into_owned());
    fixture.config_dir = Some(codex_home);
    let local = |command: &str| ConnectorServer::Local {
        command: command.to_string(),
        args: Vec::new(),
        env: BTreeMap::new(),
        cwd: Some("/srv".to_string()),
    };
    fixture.extensions = crate::extensions::launch::LaunchExtensions {
        mcp_servers: BTreeMap::from([(
            "shared".to_string(),
            serde_json::json!({"command": "plugin-shared"}),
        )]),
        connectors: BTreeMap::from([
            ("shared".to_string(), local("connector-shared")),
            ("mine".to_string(), local("connector-mine")),
        ]),
        ..Default::default()
    };
    let mut spec = fixture.spec();
    spec.compatibility_sources = claude_sources();
    let plan = CodexProvider.plan(&spec).unwrap();
    let all = overrides(&plan.args);
    assert!(all.contains(&"mcp_servers.shared.command=\"connector-shared\"".to_string()));
    assert!(all.contains(&"mcp_servers.shared.cwd=\"/srv\"".to_string()));
    assert!(!all
        .iter()
        .any(|o| o.contains("plugin-shared") || o.contains("claude-shared")));
    assert!(!all.iter().any(|o| o.starts_with("mcp_servers.mine.")));
    // Only the library's server of that name is reported, not a source's.
    assert_eq!(
        CodexProvider.overridden_servers(&plan.server_override_check.unwrap()),
        [(
            "mine".to_string(),
            crate::protocol::ServerOverrideSource::AccountConfig
        )]
    );
}

/// A project collision is reported only while its configuration confirms it. An unreadable
/// project configuration still prevents a launch from injecting library servers.
#[test]
fn library_servers_the_projects_codex_config_defines_are_reported_as_overridden() {
    use std::collections::BTreeMap;

    use crate::protocol::{ConnectorServer, ServerOverrideSource};
    let mut fixture = spec_fixture();
    let repo = fixture.scratch.join("repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    std::fs::create_dir_all(repo.join(".codex")).unwrap();
    std::fs::write(
        repo.join(".codex/config.toml"),
        "[mcp_servers.near]\ncommand = \"n\"\n",
    )
    .unwrap();
    fixture.cwd = repo.clone();
    let local = |command: &str| ConnectorServer::Local {
        command: command.to_string(),
        args: Vec::new(),
        env: BTreeMap::new(),
        cwd: None,
    };
    fixture.extensions = crate::extensions::launch::LaunchExtensions {
        connectors: BTreeMap::from([
            ("near".to_string(), local("connector-near")),
            ("free".to_string(), local("connector-free")),
        ]),
        ..Default::default()
    };
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    let check = plan.server_override_check.unwrap();
    assert_eq!(
        CodexProvider.overridden_servers(&check),
        [("near".to_string(), ServerOverrideSource::ProjectConfig)]
    );
    assert!(
        overrides(&plan.args).contains(&"mcp_servers.free.command=\"connector-free\"".to_string())
    );

    std::fs::write(repo.join(".codex/config.toml"), "= not toml").unwrap();
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert!(CodexProvider.overridden_servers(&check).is_empty());
    let all = overrides(&plan.args);
    assert!(!all
        .iter()
        .any(|value| value.starts_with("mcp_servers.free.")));
    assert!(!all
        .iter()
        .any(|value| value.starts_with("mcp_servers.near.")));
}

/// The library's skills go through the private server alone or through the index alone: the
/// server's and its terminal's instructions name none of them, the ordinary arguments and a launch
/// without the server hold their index, and so do both once the server refused the skills.
#[test]
fn the_librarys_skills_are_given_through_the_server_or_the_index_and_never_both() {
    let mut fixture = spec_fixture();
    fixture.extensions.skills = vec![crate::extensions::launch::LaunchSkill {
        plugin: None,
        name: "probe-skill".to_string(),
        description: Some("Probes.".to_string()),
        dir: "/library/probe-skill".into(),
    }];
    let names = |args: &[String]| args.iter().any(|arg| arg.contains("probe-skill"));
    let spec = fixture.spec();
    let plan = CodexProvider.plan(&spec).unwrap();
    let private = private_plan(&plan);
    assert!(names(&plan.args));
    assert!(!names(&private.args) && !names(&private.tui_args));
    let skills = private.skills.as_ref().expect("the skills");
    let given: Vec<_> = skills.skills.iter().map(|given| &given.skill).collect();
    assert_eq!(given, fixture.extensions.skills.iter().collect::<Vec<_>>());
    assert!(skills.links.starts_with(&fixture.scratch));
    let refused = skills.fallback_args(&private.args);
    assert!(names(&refused));
    assert_eq!(refused.len(), private.args.len());
    // The index is all that differs from the ordinary launch's.
    assert_eq!(overrides(&refused), overrides(&plan.args));
    // Started again without the server, the launch has the index.
    let reduced = CodexProvider
        .reduced_plan(&spec, &unknown_option())
        .expect("a reduced plan");
    assert!(reduced.private_server.is_none() && names(&reduced.args));

    fixture.extensions.skills.clear();
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert!(private_plan(&plan).skills.is_none());
}

#[test]
fn plugin_skills_use_the_command_prefix_in_the_server_and_both_indexes() {
    use crate::extensions::launch::{LaunchSkill, PluginDir};
    let mut fixture = spec_fixture();
    fixture.extensions.command_plugins.push(PluginDir {
        name: "the.kit".into(),
        package: "market".into(),
        dir: "/library/kit".into(),
    });
    fixture.extensions.skills.push(LaunchSkill {
        plugin: Some("market".into()),
        name: "probe.skill".into(),
        description: Some("Probes.".into()),
        dir: "/library/kit/skills/probe".into(),
    });
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    let private = private_plan(&plan);
    let skills = private.skills.as_ref().unwrap();
    assert_eq!(skills.skills[0].skill.name, "the-kit:probe-skill");
    for args in [&plan.args, &skills.fallback_args(&private.args)] {
        assert!(args.iter().any(|arg| arg.contains("the-kit:probe-skill")));
    }
}

/// With Claude compatibility on, the skills of Claude Code's configuration go through the server
/// ahead of the library's, whose instructions then do not send Codex to look for them; the ordinary
/// arguments and those for a server that refused them do. Off, or with none there, nothing changes.
#[test]
fn claude_codes_skills_go_through_the_server_ahead_of_the_librarys() {
    const FIND: &str = "List the names and descriptions";
    let scratch = crate::test_support::ScratchDir::new("codex-claude-skills-plan");
    let mut fixture = spec_fixture();
    let config = scratch.join("claude");
    fixture.shell_env.insert(
        "CLAUDE_CONFIG_DIR".to_string(),
        config.to_string_lossy().into_owned(),
    );
    let holds = |args: &[String], text: &str| args.iter().any(|arg| arg.contains(text));
    let planned = |fixture: &crate::adapter::tests::SpecFixture, on: bool| {
        let mut spec = fixture.spec();
        if on {
            spec.compatibility_sources = claude_sources();
        }
        CodexProvider.plan(&spec).unwrap()
    };

    let none = planned(&fixture, true);
    assert!(private_plan(&none).skills.is_none());
    assert!(holds(&private_plan(&none).args, FIND));

    let write = |name: &str, text: &str| {
        let dir = config.join("skills").join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), text).unwrap();
    };
    write("lint", "---\ndescription: Lints.\n---\n");
    write(
        "live",
        "---\ndisable-model-invocation: true\n---\n!`date`\n",
    );
    fixture.extensions.skills = vec![crate::extensions::launch::LaunchSkill {
        plugin: None,
        name: "lint".to_string(),
        description: None,
        dir: "/library/lint".into(),
    }];
    let plan = planned(&fixture, true);
    let private = private_plan(&plan);
    let skills = private.skills.as_ref().expect("the skills");
    let seen: Vec<_> = skills
        .skills
        .iter()
        .map(|it| (it.skill.dir.clone(), it.unusable.clone(), it.user_only))
        .collect();
    assert_eq!(
        seen,
        [
            (config.join("skills/lint"), None, false),
            (
                config.join("skills/live"),
                Some((crate::protocol::SkipReason::RunsCommands, None)),
                true
            ),
            ("/library/lint".into(), None, false),
        ]
    );
    for args in [&private.args, &private.tui_args] {
        assert!(!holds(args, FIND) && holds(args, "have been added to your own skills"));
        assert!(holds(&skills.fallback_args(args), FIND));
    }
    assert!(holds(&plan.args, FIND));
    assert!(!holds(&plan.args, "{SKILLS}") && !holds(&private.args, "{PLUGIN_CONTENT}"));

    let off = planned(&fixture, false);
    let skills = private_plan(&off).skills.as_ref().expect("the library's");
    assert_eq!(skills.skills.len(), 1);
}

/// The commands of Claude Code's configuration and of the library's plugins go through the server as
/// skills only the user invokes: a skill before a command of its place, the configuration's before the
/// library's. The library's are given with Claude compatibility off too.
#[test]
fn commands_go_through_the_server_after_the_skills_of_their_place() {
    const FIND: &str = "List the `commands/`";
    let scratch = crate::test_support::ScratchDir::new("codex-commands-plan");
    let mut fixture = spec_fixture();
    let config = scratch.join("claude");
    fixture.shell_env.insert(
        "CLAUDE_CONFIG_DIR".to_string(),
        config.to_string_lossy().into_owned(),
    );
    let write = |path: &std::path::Path, text: &str| {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write(&config.join("skills/lint/SKILL.md"), "Lint.");
    write(&config.join("commands/lint.md"), "Lint it.");
    write(&scratch.join("kit/commands/go.md"), "Go.");
    fixture.extensions.skills = vec![crate::extensions::launch::LaunchSkill {
        plugin: None,
        name: "pdf".to_string(),
        description: None,
        dir: "/library/pdf".into(),
    }];
    fixture.extensions.command_plugins = vec![crate::extensions::launch::PluginDir {
        name: "kit".to_string(),
        package: "kit-package".to_string(),
        dir: scratch.join("kit"),
    }];
    let seen = |plan: &LaunchPlan| -> Vec<(String, bool)> {
        let skills = private_plan(plan).skills.as_ref().expect("the skills");
        skills
            .skills
            .iter()
            .map(|it| (it.skill.name.clone(), it.user_only))
            .collect()
    };
    let named = |name: &str, command| (name.to_string(), command);
    let holds = |args: &[String], text: &str| args.iter().any(|arg| arg.contains(text));

    let off = CodexProvider.plan(&fixture.spec()).unwrap();
    assert_eq!(seen(&off), [named("pdf", false), named("kit:go", true)]);

    let mut spec = fixture.spec();
    spec.compatibility_sources = claude_sources();
    let on = CodexProvider.plan(&spec).unwrap();
    assert_eq!(
        seen(&on),
        [
            named("lint", false),
            named("lint", true),
            named("pdf", false),
            named("kit:go", true)
        ]
    );
    // Told not to look for them only where they are given.
    let private = private_plan(&on);
    let skills = private.skills.as_ref().unwrap();
    // Each says where it comes from, for the user to be told should it be left out.
    let claude = |plugin| crate::protocol::ItemSource {
        place: crate::protocol::ItemPlace::User,
        agent: Some(AgentId::CLAUDE.label().to_string()),
        plugin,
    };
    let library = crate::protocol::ItemSource::library;
    let sources: Vec<_> = skills.skills.iter().map(|it| it.source.clone()).collect();
    assert_eq!(
        sources,
        [
            claude(None),
            claude(None),
            library(None),
            library(Some("kit-package".to_string()))
        ]
    );
    assert!(!holds(&private.args, FIND));
    assert!(holds(&on.args, FIND) && holds(&skills.fallback_args(&private.args), FIND));
}

/// Where the arguments would outgrow the host's command line, the skill index in the developer
/// instructions, of the library's skills or of the launch's own, is shortened until they fit, or
/// to nothing, and says how many skills it leaves out; the rest of the instructions stays whole.
#[test]
fn the_skill_index_gives_way_to_the_command_lines_room() {
    use crate::platform::proc::COMMAND_LINE_LIMIT;
    use crate::platform::term::argument_length;
    use crate::session_tools::skill_index::SKILL_INDEX_LIMIT;

    let skills: Vec<_> = (0..200)
        .map(|at| crate::extensions::launch::LaunchSkill {
            plugin: None,
            name: format!("skill-{at:03}"),
            description: Some("d".repeat(400)),
            dir: format!("/library/skill-{at:03}").into(),
        })
        .collect();
    // The developer instructions around the index's lines, and those lines.
    let instructions = |args: &[String]| {
        let line = overrides(args)
            .into_iter()
            .find(|line| line.starts_with("developer_instructions="))
            .expect("the developer instructions");
        let table: toml::Table = toml::from_str(&line).unwrap();
        let text = table["developer_instructions"].as_str().unwrap();
        let (head, rest) = text.split_once("<skills>\n").expect("the index");
        let (index, tail) = rest.split_once("</skills>").unwrap();
        (head.to_string(), index.to_string(), tail.to_string())
    };

    for from_library in [true, false] {
        let mut fixture = spec_fixture();
        // A hub session's role text is short, so the base arguments fit on every host.
        fixture.kind = crate::protocol::SessionKind::Hub;
        if from_library {
            fixture.extensions.skills = skills.clone();
        } else {
            fixture.skill_index = skills.clone();
        }
        // A long model name takes the command line's room: `spare` more than one letter leaves
        // the whole index exactly its place.
        let mut planned = |letters: usize| {
            fixture.model = Some("m".repeat(letters));
            CodexProvider.plan(&fixture.spec()).unwrap().args
        };
        let short = planned(1);
        let spare = (COMMAND_LINE_LIMIT - COMMAND_LINE_ROOM)
            .checked_sub(argument_length(&short))
            .expect("room beside the whole index");
        let (head, index, tail) = instructions(&short);
        let listed = index.lines().count();
        assert_eq!(
            instructions(&planned(1 + spare)),
            (head.clone(), index.clone(), tail.clone())
        );

        // Over by a part of the index, then by all of it.
        for (over, some_listed) in [(SKILL_INDEX_LIMIT / 4, true), (index.len(), false)] {
            let args = planned(1 + spare + over);
            assert!(
                crate::adapter::fits_beside(&args, COMMAND_LINE_ROOM),
                "{over}"
            );
            let (held_head, held_index, held_tail) = instructions(&args);
            let held = held_index.lines().count();
            assert!(held < listed && (held > 0) == some_listed, "{held_index}");
            assert!(index.starts_with(&held_index), "{held_index}");
            assert_eq!(held_head, head);
            let expected_tail = tail.replace(
                &format!("{} more skills", skills.len() - listed),
                &format!("{} more skills", skills.len() - held),
            );
            assert_ne!(expected_tail, tail);
            assert_eq!(held_tail, expected_tail);
        }
    }
}

/// A project session with Claude compatibility on (a skill of Claude Code's to give natively where
/// `native`) and a memory with entries. Its role text is short, so that the whole fits every host's
/// command line until a test crowds it ([`crowding_model`]).
fn crowded_session(native: bool) -> (crate::adapter::tests::SpecFixture, Vec<MemoryIndexEntry>) {
    let mut fixture = spec_fixture();
    fixture.git_workflow = None;
    fixture.ask_questions_as_choices = false;
    fixture.compatibility_sources = claude_sources();
    let config = fixture.scratch.join("claude");
    fixture.shell_env.insert(
        "CLAUDE_CONFIG_DIR".to_string(),
        config.to_string_lossy().into_owned(),
    );
    let home = fixture.scratch.join("codex-home");
    std::fs::create_dir_all(&home).unwrap();
    fixture.shell_env.insert(
        "CODEX_HOME".to_string(),
        home.to_string_lossy().into_owned(),
    );
    if native {
        std::fs::create_dir_all(config.join("skills/lint")).unwrap();
        std::fs::write(config.join("skills/lint/SKILL.md"), "Lint.").unwrap();
    }
    std::fs::create_dir_all(config.join("agents")).unwrap();
    std::fs::write(
        config.join("agents/reviewer.md"),
        "---\nname: reviewer\ndescription: Reviews.\n---\nReview.",
    )
    .unwrap();
    let memory = (0..10)
        .map(|at| MemoryIndexEntry {
            id: format!("entry-{at:03}"),
            summary: "memory ".repeat(30),
            local: false,
            created_at: 0,
            updated_at: 0,
            updated_by: crate::protocol::MemoryWriter::User,
            creator_session_id: None,
            version: 1,
        })
        .collect();
    (fixture, memory)
}

const COMPATIBILITY: &str = "Claude Code";
const MEMORY: &str = "## The project's memory";

fn instructions_of(args: &[String]) -> String {
    let line = overrides_of(args, "developer_instructions")
        .pop()
        .expect("the developer instructions");
    let table: toml::Table = toml::from_str(&line).unwrap();
    table["developer_instructions"]
        .as_str()
        .unwrap()
        .to_string()
}

/// What the context hook whose script is `name` gives: the file beside it, as the helper reads it.
fn context_of(fixture: &crate::adapter::tests::SpecFixture, name: &str) -> (String, Vec<String>) {
    let file = fixture.scratch.join(format!("{name}.json"));
    let given: serde_json::Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
    let output = given["output"].as_str().unwrap();
    assert!(output.is_ascii());
    let output: serde_json::Value = serde_json::from_str(output).unwrap();
    let event = if name.contains("subagent") {
        "SubagentStart"
    } else {
        "SessionStart"
    };
    assert_eq!(output["hookSpecificOutput"]["hookEventName"], event);
    let text = output["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap();
    let except = serde_json::from_value(given["except"].clone()).unwrap();
    (text.to_string(), except)
}

/// The model name that leaves the arguments of `spec`'s launch no room on this host's command
/// line unless the memory and compatibility sections leave them.
fn crowding_model(spec: &mut crate::adapter::LaunchSpec<'_>) -> String {
    spec.model = Some("m");
    let args = CodexProvider.plan(spec).unwrap().args;
    let spare = crate::platform::proc::COMMAND_LINE_LIMIT
        - COMMAND_LINE_ROOM
        - crate::platform::term::argument_length(&args);
    "m".repeat(spare + 1 + 2000)
}

/// Where the arguments do not fit, the memory and compatibility sections are given by a
/// synchronous `SessionStart` hook beside the status hook, without Codex's limit, and the
/// compatibility text of a started agent by a `SubagentStart` hook that excepts the roles given;
/// the private server's and the ordinary launch each get their own wording.
#[test]
fn parts_of_the_instructions_become_hook_context_where_the_arguments_do_not_fit() {
    for native in [false, true] {
        let (fixture, memory) = crowded_session(native);
        let mut spec = fixture.spec();
        spec.memory = &memory;
        spec.memory_enabled = true;

        // A launch that fits keeps everything in its instructions.
        let whole = CodexProvider.plan(&spec).unwrap();
        assert_eq!(hook_groups(&whole.args, "SessionStart").len(), 1);
        assert!(overrides_of(&whole.args, "hooks.SubagentStart").is_empty());
        let text = instructions_of(&whole.args);
        assert!(text.contains(MEMORY) && text.contains(COMPATIBILITY));
        assert!(private_plan(&whole).context_commands.is_empty());

        let model = crowding_model(&mut spec);
        spec.model = Some(&model);
        let plan = CodexProvider.plan(&spec).unwrap();
        let private = private_plan(&plan);
        for args in [&plan.args, &private.args] {
            assert!(crate::adapter::fits_beside(args, COMMAND_LINE_ROOM));
            let text = instructions_of(args);
            assert!(!text.contains(MEMORY) && !text.contains(COMPATIBILITY));
            let groups = hook_groups(args, "SessionStart");
            assert_eq!(groups.len(), 2);
            assert_eq!(groups[0]["hooks"][0]["async"].as_bool(), Some(true));
            let context = &groups[1]["hooks"][0];
            assert!(context.get("async").is_none());
            assert_eq!(context["additionalContextLimit"].as_integer(), Some(0));
            let child = hook_groups(args, "SubagentStart");
            assert_eq!(child.len(), 1);
            let child = &child[0]["hooks"][0];
            assert!(child.get("async").is_none());
            assert_eq!(child["additionalContextLimit"].as_integer(), Some(0));
        }

        let (ordinary, except) = context_of(&fixture, "octoboard-context");
        assert!(except.is_empty());
        assert!(ordinary.starts_with(MEMORY) && ordinary.contains("entry-000"));
        assert!(ordinary.contains("List the names and descriptions"));
        let (child, except) = context_of(&fixture, "octoboard-subagent-context");
        assert!(child.contains("They bind you too"));
        assert_eq!(except, ["reviewer"]);

        let commands = &private.context_commands;
        assert_eq!(commands.len(), 2);
        let session = hook_groups(&private.args, "SessionStart")[1]["hooks"][0]["command"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(commands.contains(&session));
        let child = hook_groups(&private.args, "SubagentStart")[0]["hooks"][0]["command"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(commands.contains(&child));
        if native {
            let (server, _) = context_of(&fixture, "octoboard-server-context");
            assert!(server.contains("have been added to your own skills"));
            assert!(session.contains("octoboard-server-context"));
            let skills = private.skills.as_ref().expect("the skills");
            // A server that refuses the skills keeps the trusted command and is given the
            // ordinary wording.
            skills
                .fallback_context
                .as_ref()
                .expect("a fallback")
                .write()
                .unwrap();
            assert_eq!(context_of(&fixture, "octoboard-server-context").0, ordinary);
            assert!(!ordinary.contains("have been added to your own skills"));
            let refused = skills.fallback_args(&private.args);
            assert!(crate::adapter::fits_beside(&refused, COMMAND_LINE_ROOM));
        } else {
            assert!(private.skills.is_none());
            assert_eq!(private.args, overrides_args(&plan.args));
        }
    }
}

/// The `-c` pairs of `args`.
fn overrides_args(args: &[String]) -> Vec<String> {
    overrides(args)
        .into_iter()
        .flat_map(|value| ["-c".to_string(), value])
        .collect()
}

/// Hooks the user's configuration turns off give nothing, so the parts that do not fit are cut as
/// for a launch without hooks, and nothing is left to a context hook; `hooks` decides over its
/// legacy alias, as in Codex.
#[test]
fn parts_are_cut_where_the_user_has_turned_hooks_off() {
    for (features, off) in [
        ("hooks = false", true),
        ("codex_hooks = false", true),
        ("codex_hooks = true\nhooks = false", true),
        ("codex_hooks = false\nhooks = true", false),
    ] {
        let (fixture, memory) = crowded_session(true);
        std::fs::write(
            fixture.scratch.join("codex-home/config.toml"),
            format!("[features]\n{features}\n"),
        )
        .unwrap();
        let mut spec = fixture.spec();
        spec.memory = &memory;
        spec.memory_enabled = true;

        // Where everything fits, the setting changes nothing.
        let whole = CodexProvider.plan(&spec).unwrap();
        let text = instructions_of(&whole.args);
        assert!(
            text.contains(MEMORY) && text.contains("entry-000"),
            "{features}"
        );
        assert!(text.contains(COMPATIBILITY), "{features}");

        let model = crowding_model(&mut spec);
        spec.model = Some(&model);
        let plan = CodexProvider.plan(&spec).unwrap();
        let private = private_plan(&plan);
        let groups = if off { 1 } else { 2 };
        for args in [&plan.args, &private.args] {
            assert_eq!(
                hook_groups(args, "SessionStart").len(),
                groups,
                "{features}"
            );
        }
        assert_eq!(private.context_commands.is_empty(), off, "{features}");
        if !off {
            continue;
        }
        let skills = private.skills.as_ref().expect("the skills");
        assert!(skills.fallback_context.is_none());
        for args in [
            &plan.args,
            &private.args,
            &skills.fallback_args(&private.args),
        ] {
            assert!(overrides_of(args, "hooks.SubagentStart").is_empty());
            let text = instructions_of(args);
            assert!(
                text.contains("The entries are not listed here") && !text.contains("entry-000"),
                "{features}"
            );
        }
    }
}

/// A launch without hooks cuts the memory to what names `list_memories` and puts the source's
/// text for a started agent in the compatibility section's place.
#[test]
fn a_launch_without_hooks_cuts_the_parts_where_its_arguments_do_not_fit() {
    let (fixture, memory) = crowded_session(false);
    let mut spec = fixture.spec();
    spec.memory = &memory;
    spec.memory_enabled = true;
    let whole = CodexProvider
        .reduced_plan(&spec, &unknown_option())
        .unwrap();
    assert!(instructions_of(&whole.args).contains("entry-000"));

    let model = crowding_model(&mut spec);
    spec.model = Some(&model);
    let plan = CodexProvider
        .reduced_plan(&spec, &unknown_option())
        .unwrap();
    assert!(crate::adapter::fits_beside(&plan.args, COMMAND_LINE_ROOM));
    assert!(!plan.args.iter().any(|arg| arg.starts_with("hooks.")));
    let text = instructions_of(&plan.args);
    assert!(text.contains(MEMORY) && !text.contains("entry-000"));
    assert!(text.contains("The entries are not listed here: `mcp__octoboard__list_memories`"));
    assert!(text.contains("`mcp__octoboard__read_memory` gives an entry's content"));
    assert!(!text.contains("index below") && !text.contains("tags below"));
    assert!(text.contains("They bind you too"));
    assert!(!text.contains("List the names and descriptions"));
}

/// `count` agents, each in a file of its own below `dir`.
fn write_agents(dir: &std::path::Path, count: usize) {
    std::fs::create_dir_all(dir).unwrap();
    for at in 0..count {
        std::fs::write(
            dir.join(format!("agent-{at:03}.md")),
            format!("---\nname: agent-{at:03}\ndescription: Works.\n---\nWork."),
        )
        .unwrap();
    }
}

/// Where the parts are in context and agents fill what that frees, the private server's arguments,
/// whose context hook has a longer command than the ordinary launch's, fit too.
#[test]
fn agents_filling_the_line_leave_room_for_the_servers_context_hook() {
    let (fixture, memory) = crowded_session(true);
    let mut spec = fixture.spec();
    spec.memory = &memory;
    spec.memory_enabled = true;
    // Measured before there are agents to fill what the parts free.
    let base = crowding_model(&mut spec);
    write_agents(&fixture.scratch.join("claude/agents"), 200);
    let mut spec = fixture.spec();
    spec.memory = &memory;
    spec.memory_enabled = true;
    // What the server's arguments are measured by: its overrides and the flag it starts without.
    let measured = |plan: &crate::adapter::LaunchPlan| {
        let mut args = private_plan(plan).args.clone();
        args.push(HOOK_TRUST_BYPASS.to_string());
        args
    };
    spec.model = Some(&base);
    let first = CodexProvider.plan(&spec).unwrap();
    let skipped = &first.given.as_ref().expect("agents given").skipped;
    assert!(!skipped.is_empty(), "the agents fill the line");
    assert!(!instructions_of(&first.args).contains(MEMORY), "in context");
    // A model longer by this much leaves the agents, were they measured without the server's
    // context hook, fewer units after the last of them than the hook's longer command takes.
    let spare = crate::platform::proc::COMMAND_LINE_LIMIT
        - COMMAND_LINE_ROOM
        - crate::platform::term::argument_length(&measured(&first));
    let model = format!("{base}{}", "m".repeat(spare + 4));
    spec.model = Some(&model);
    let plan = CodexProvider.plan(&spec).unwrap();
    for args in [plan.args.clone(), measured(&plan)] {
        assert!(crate::adapter::fits_beside(&args, COMMAND_LINE_ROOM));
    }
}

/// Where no agent of Claude Code's is given, the instructions are worded again beside the roles
/// that are, and the skill index, which gave way to them, takes none of their room.
#[test]
fn a_skill_index_worded_again_leaves_the_roles_their_room() {
    use crate::session_tools::skill_index::SKILL_INDEX_LIMIT;

    let mut fixture = spec_fixture();
    // A short role text, so that the whole index has its place on every host.
    fixture.git_workflow = None;
    fixture.ask_questions_as_choices = false;
    fixture.compatibility_sources = claude_sources();
    let config = fixture.scratch.join("claude");
    fixture.shell_env.insert(
        "CLAUDE_CONFIG_DIR".to_string(),
        config.to_string_lossy().into_owned(),
    );
    // Codex has a role of this name, so it is not given.
    std::fs::create_dir_all(config.join("agents")).unwrap();
    std::fs::write(
        config.join("agents/worker.md"),
        "---\nname: worker\ndescription: Works.\n---\nWork.",
    )
    .unwrap();
    write_agents(&fixture.scratch.join("kit/agents"), 20);
    fixture.extensions.agent_plugins = vec![crate::extensions::launch::PluginDir {
        name: "kit".to_string(),
        package: "kit-package".to_string(),
        dir: fixture.scratch.join("kit"),
    }];
    fixture.extensions.skills = (0..200)
        .map(|at| crate::extensions::launch::LaunchSkill {
            plugin: None,
            name: format!("skill-{at:03}"),
            description: Some("d".repeat(400)),
            dir: format!("/library/skill-{at:03}").into(),
        })
        .collect();
    let mut spec = fixture.spec();
    // The index has to give up about half of itself.
    let base = format!(
        "{}{}",
        crowding_model(&mut spec),
        "m".repeat(SKILL_INDEX_LIMIT / 2)
    );
    let mut given = 0;
    // What the shortened index leaves free, and so how many roles fit, follows the model's length.
    for extra in 0..40 {
        let model = format!("{base}{}", "m".repeat(extra * 16));
        let mut spec = fixture.spec();
        spec.model = Some(&model);
        let plan = CodexProvider.plan(&spec).unwrap();
        given += overrides_of(&plan.args, "agents").len();
        assert!(
            crate::adapter::fits_beside(&plan.args, COMMAND_LINE_ROOM),
            "{extra}"
        );
    }
    assert!(given > 0, "a role is given");
}

/// What nothing can shorten fails the plan where it is past the host's own limit, which starts the
/// agent without the app's additions rather than leaving the host to refuse the command line; where
/// the limit is only the daemon's budget, the launch starts.
#[test]
fn only_a_launch_past_the_hosts_own_limit_fails_its_plan() {
    let fixture = spec_fixture();
    let mut spec = fixture.spec();
    let model = "m".repeat(crate::platform::proc::COMMAND_LINE_LIMIT);
    spec.model = Some(&model);
    match CodexProvider.plan(&spec) {
        Ok(_) => assert_eq!(crate::platform::proc::HOST_ARGUMENT_LIMIT, None),
        Err(error) => {
            assert!(crate::platform::proc::HOST_ARGUMENT_LIMIT.is_some());
            assert!(error.to_string().contains("command line"), "{error}");
        }
    }
}

/// The context helper prints the hook's output but to an agent of a kind the file excepts.
#[test]
fn the_context_helper_gives_nothing_to_an_excepted_agent() {
    let fixture = spec_fixture();
    let spec = fixture.spec();
    let hook = context_hook::ContextHook::new(&spec, "SubagentStart", "probe").unwrap();
    hook.file("rules", &["reviewer".to_string()])
        .write()
        .unwrap();
    let file = fixture.scratch.join("probe.json");
    let output = |payload: &str| context_hook::output(&file, payload.as_bytes());
    assert_eq!(output("{\"agent_type\":\"reviewer\"}"), None);
    let given = output("{\"agent_type\":\"default\"}").expect("the output");
    assert!(given.contains("\"additionalContext\":\"rules\""), "{given}");
    assert_eq!(output("not JSON"), Some(given));
}

/// Only what a launch has leaves its instructions: a project session without a compatibility
/// source moves its memory and tells a started agent nothing, and a hub session, whose memory
/// is in its instruction file, moves the compatibility section alone.
#[test]
fn only_the_parts_a_launch_has_are_given_as_context() {
    let (mut project, memory) = crowded_session(false);
    project.compatibility_sources = Vec::new();
    let mut spec = project.spec();
    spec.memory = &memory;
    spec.memory_enabled = true;
    let model = crowding_model(&mut spec);
    spec.model = Some(&model);
    let plan = CodexProvider.plan(&spec).unwrap();
    assert_eq!(hook_groups(&plan.args, "SessionStart").len(), 2);
    assert!(overrides_of(&plan.args, "hooks.SubagentStart").is_empty());
    assert!(!instructions_of(&plan.args).contains(MEMORY));
    let (context, _) = context_of(&project, "octoboard-context");
    assert!(context.starts_with(MEMORY) && !context.contains(COMPATIBILITY));

    let (mut workspace, memory) = crowded_session(false);
    workspace.kind = crate::protocol::SessionKind::Hub;
    workspace.owner = None;
    // A role given or left out words the compatibility section differently.
    std::fs::remove_dir_all(workspace.scratch.join("claude/agents")).unwrap();
    let mut spec = workspace.spec();
    spec.memory = &memory;
    spec.memory_enabled = true;
    let whole = instructions_of(&CodexProvider.plan(&spec).unwrap().args);
    let model = crowding_model(&mut spec);
    spec.model = Some(&model);
    let plan = CodexProvider.plan(&spec).unwrap();
    let text = instructions_of(&plan.args);
    let (context, _) = context_of(&workspace, "octoboard-context");
    assert!(context.contains(COMPATIBILITY) && !context.contains("entry-000"));
    // Nothing of the instructions is lost between the two places.
    assert_eq!(format!("{text}\n\n{context}"), whole);
}

/// Where shortening the skill index is enough, the parts stay in the instructions with no context
/// hook; where it is not, they leave, and the index is worded again in the room they freed.
#[test]
fn the_skill_index_gives_way_before_the_parts_leave_the_instructions() {
    use crate::session_tools::skill_index::SKILL_INDEX_LIMIT;

    // A hub session's role text is short enough for the whole index beside it on every host.
    let (mut fixture, _) = crowded_session(false);
    fixture.kind = crate::protocol::SessionKind::Hub;
    fixture.owner = None;
    let mut spec = fixture.spec();
    spec.model = Some("m");
    let without_skills =
        crate::platform::term::argument_length(&CodexProvider.plan(&spec).unwrap().args);
    fixture.extensions.skills = (0..200)
        .map(|at| crate::extensions::launch::LaunchSkill {
            plugin: None,
            name: format!("skill-{at:03}"),
            description: Some("d".repeat(400)),
            dir: format!("/library/skill-{at:03}").into(),
        })
        .collect();
    let mut spec = fixture.spec();
    // The instructions' skill index.
    let index = |args: &[String]| {
        let text = instructions_of(args);
        let (_, rest) = text.split_once("<skills>\n").expect("the index");
        rest.split_once("</skills>").unwrap().0.to_string()
    };
    spec.model = Some("m");
    let short = CodexProvider.plan(&spec).unwrap().args;
    let whole_index = index(&short);
    let spare = crate::platform::proc::COMMAND_LINE_LIMIT
        - COMMAND_LINE_ROOM
        - crate::platform::term::argument_length(&short);
    // What the index, with what introduces it, takes of the line.
    let skills_length = crate::platform::term::argument_length(&short) - without_skills;

    let model = "m".repeat(1 + spare + SKILL_INDEX_LIMIT / 4);
    spec.model = Some(&model);
    let plan = CodexProvider.plan(&spec).unwrap();
    assert_eq!(hook_groups(&plan.args, "SessionStart").len(), 1);
    let text = instructions_of(&plan.args);
    assert!(text.contains(COMPATIBILITY));
    assert!(index(&plan.args).len() < whole_index.len());

    // Over by more than the whole index can give.
    let model = "m".repeat(1 + spare + skills_length + 100);
    spec.model = Some(&model);
    let plan = CodexProvider.plan(&spec).unwrap();
    assert_eq!(hook_groups(&plan.args, "SessionStart").len(), 2);
    assert!(!instructions_of(&plan.args).contains(COMPATIBILITY));
    assert_eq!(index(&plan.args), whole_index);
}

/// Past the room kept free on the command line but within what the host takes, with nothing left
/// to move or shorten, the launch still starts.
#[test]
fn a_launch_into_the_command_lines_margin_still_starts() {
    let fixture = spec_fixture();
    let mut spec = fixture.spec();
    spec.model = Some("m");
    let short = CodexProvider.plan(&spec).unwrap().args;
    let spare = crate::platform::proc::COMMAND_LINE_LIMIT
        - COMMAND_LINE_ROOM
        - crate::platform::term::argument_length(&short);
    let model = "m".repeat(spare + 2);
    spec.model = Some(&model);
    let plan = CodexProvider.plan(&spec).expect("a plan");
    assert!(!crate::adapter::fits_beside(&plan.args, COMMAND_LINE_ROOM));
    assert!(!crate::adapter::past_host_limit(&plan.args));
    assert_eq!(hook_groups(&plan.args, "SessionStart").len(), 1);
}

/// A context hook prints its text exactly, on one line of ASCII whatever it holds, under its own
/// event, from a file its owner alone reads; without a file it can read it prints nothing.
#[test]
fn a_context_hooks_output_carries_its_text_exactly_in_ascii() {
    let fixture = spec_fixture();
    let spec = fixture.spec();
    let hook = context_hook::ContextHook::new(&spec, "SessionStart", "probe").unwrap();
    let file = fixture.scratch.join("probe.json");
    assert_eq!(context_hook::output(&file, b""), None, "no file");

    let text = "\u{9879}\u{76ee} \u{1F680} caf\u{e9} \"q\" 'a' %PATH% a & b | c \\ <x>\nline";
    hook.file(text, &[]).write().unwrap();
    let printed = context_hook::output(&file, b"").expect("the output");
    assert!(printed.is_ascii() && !printed.contains('\n'), "{printed}");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&printed).unwrap(),
        serde_json::json!({"hookSpecificOutput": {
            "hookEventName": "SessionStart",
            "additionalContext": text,
        }})
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0, "{mode:o}");
    }

    // A directory in the file's place cannot be read.
    std::fs::remove_file(&file).unwrap();
    std::fs::create_dir(&file).unwrap();
    assert_eq!(context_hook::output(&file, b""), None);
}

/// The command a context hook registers starts the daemon's `hook-context` helper over the hook's
/// file, and exits 0 without a word on stderr whatever the helper does.
#[cfg(unix)]
#[test]
fn a_context_hooks_command_runs_the_helper_over_its_file_and_exits_zero() {
    let mut fixture = spec_fixture();
    let bin = fixture.scratch.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    crate::test_support::fake_agent(
        &bin,
        "octoboardd",
        "printf '%s\\n' \"$@\"\necho noise >&2\nexit 2",
    );
    fixture.self_exe = bin.join("octoboardd").to_string_lossy().into_owned();
    let spec = fixture.spec();
    let hook = context_hook::ContextHook::new(&spec, "SessionStart", "probe").unwrap();

    let run = std::process::Command::new("sh")
        .arg("-c")
        .arg(&hook.command)
        .output()
        .unwrap();

    assert_eq!(run.status.code(), Some(0));
    assert_eq!(
        String::from_utf8_lossy(&run.stdout),
        format!(
            "agent-helper\n--provider\n{}\n--helper\nhook-context\n--\n{}\n",
            AgentId::CODEX.descriptor().id,
            fixture.scratch.join("probe.json").display()
        )
    );
    assert_eq!(String::from_utf8_lossy(&run.stderr), "");
}

const HELPER_FILE_VAR: &str = "OCTOBOARD_TEST_CONTEXT_FILE";
/// Set where the helper's stdout is to be a pipe nothing reads.
const HELPER_DEAD_STDOUT_VAR: &str = "OCTOBOARD_TEST_CONTEXT_DEAD_STDOUT";

/// The helper's process of the test below: this test binary running only this test.
#[test]
#[ignore = "started by the test below as the hook-context process"]
fn context_helper_child() {
    let file = std::env::var(HELPER_FILE_VAR).unwrap();
    #[cfg(unix)]
    if std::env::var_os(HELPER_DEAD_STDOUT_VAR).is_some() {
        let mut ends = [0; 2];
        // SAFETY: `ends` holds the two descriptors `pipe` writes, and each is this process's own
        // to close or to duplicate over its stdout.
        unsafe {
            assert_eq!(libc::pipe(ends.as_mut_ptr()), 0);
            libc::close(ends[0]);
            assert_eq!(libc::dup2(ends[1], 1), 1);
        }
    }
    let status = CodexProvider.run_helper(context_hook::HELPER, &[file]);
    std::process::exit(status.unwrap_or(99));
}

/// The helper prints the hook's output and exits 0, and exits 0 without printing one for a file
/// that is not there, as when nothing reads what it prints.
#[test]
fn the_context_helper_exits_zero_without_its_file_or_a_reader() {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let fixture = spec_fixture();
    let spec = fixture.spec();
    let hook = context_hook::ContextHook::new(&spec, "SessionStart", "probe").unwrap();
    hook.file("rules", &[]).write().unwrap();
    let written = fixture.scratch.join("probe.json");
    let missing = fixture.scratch.join("missing.json");

    let mut cases = vec![(&written, false, true), (&missing, false, false)];
    if cfg!(unix) {
        cases.push((&written, true, false));
    }
    for (file, dead, prints) in cases {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "adapter::codex::tests::context_helper_child",
                "--ignored",
                "--nocapture",
            ])
            .env(HELPER_FILE_VAR, file)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if dead {
            command.env(HELPER_DEAD_STDOUT_VAR, "1");
        }
        let mut child = command.spawn().unwrap();
        // The helper may have ended before the payload is written.
        let _ = child.stdin.take().unwrap().write_all(b"{}");
        let output = child.wait_with_output().unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{dead} {prints}: {stderr}");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert_eq!(
            stdout.contains("\"additionalContext\":\"rules\""),
            prints,
            "{stdout}"
        );
    }
}
