//! The assignment rules' requests end to end, and a launch given what they resolve.

use std::sync::{Arc, Mutex};

use crate::coordinator::handle;
use crate::protocol::{
    error_code, AgentId, Event, ExtensionPackage, ExtensionRule, ExtensionSessionKinds,
    RequestBody, SessionStatus,
};
use crate::state::AppState;
use crate::test_support::{
    code_of, console_with_project_and_accounts, param_of, project_session, stand_in_launch,
    Launched, StandIn,
};

fn write(path: &std::path::Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

async fn import(state: &Arc<AppState>, path: &std::path::Path) -> ExtensionPackage {
    match handle(
        state,
        None,
        RequestBody::ImportExtension {
            path: path.to_string_lossy().into_owned(),
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionImported { extension, .. }) => extension,
        other => panic!("{other:?}"),
    }
}

async fn set_rules(
    state: &Arc<AppState>,
    extension: &str,
    rules: Vec<ExtensionRule>,
) -> anyhow::Result<Vec<ExtensionRule>> {
    Ok(set_rules_at(state, extension, rules, None).await?.0)
}

/// `set_extension_rules` with `base_revision`; answers the rules and revision it replied with.
async fn set_rules_at(
    state: &Arc<AppState>,
    extension: &str,
    rules: Vec<ExtensionRule>,
    base_revision: Option<i64>,
) -> anyhow::Result<(Vec<ExtensionRule>, i64)> {
    match handle(
        state,
        Some("r".to_string()),
        RequestBody::SetExtensionRules {
            extension: extension.to_string(),
            rules,
            base_revision,
        },
    )
    .await?
    {
        Some(Event::ExtensionRules {
            id,
            rules,
            revision,
            ..
        }) => {
            assert_eq!(id.as_deref(), Some("r"));
            Ok((rules, revision))
        }
        other => panic!("{other:?}"),
    }
}

async fn get_rules(state: &Arc<AppState>, extension: &str) -> anyhow::Result<Vec<ExtensionRule>> {
    Ok(get_rules_at(state, extension).await?.0)
}

/// `get_extension_rules`; answers the rules, their revision and the most rules a package has.
async fn get_rules_at(
    state: &Arc<AppState>,
    extension: &str,
) -> anyhow::Result<(Vec<ExtensionRule>, i64, usize)> {
    match handle(
        state,
        None,
        RequestBody::GetExtensionRules {
            extension: extension.to_string(),
        },
    )
    .await?
    {
        Some(Event::ExtensionRules {
            rules,
            revision,
            max_rules,
            ..
        }) => Ok((rules, revision, max_rules)),
        other => panic!("{other:?}"),
    }
}

fn rule(session_kinds: ExtensionSessionKinds) -> ExtensionRule {
    ExtensionRule {
        console_ids: None,
        session_kinds,
        agents: None,
    }
}

/// A package's rules are replaced and read back, every client is told, and a refusal changes
/// nothing.
#[tokio::test]
async fn rules_are_read_and_replaced_through_the_protocol() {
    let (state, dir) = console_with_project_and_accounts("extension-rules-requests");
    let skill = dir.join("src/lint");
    write(&skill.join("SKILL.md"), "---\nname: lint\n---\nLint.\n");
    let package = import(&state, &skill).await;
    let mut events = state.subscribe();

    // An imported package starts with the default rule.
    assert_eq!(
        get_rules(&state, &package.id).await.unwrap(),
        vec![rule(ExtensionSessionKinds::Both)]
    );
    let rules = vec![ExtensionRule {
        console_ids: Some(vec!["console-1".to_string()]),
        ..rule(ExtensionSessionKinds::Project)
    }];
    assert_eq!(
        set_rules(&state, &package.id, rules.clone()).await.unwrap(),
        rules
    );
    assert_eq!(get_rules(&state, &package.id).await.unwrap(), rules);
    let told = loop {
        if let Event::ExtensionRules {
            id: None,
            extension,
            rules,
            ..
        } = events.recv().await.unwrap()
        {
            break (extension, rules);
        }
    };
    assert_eq!(told, (package.id.clone(), rules.clone()));

    let refused = set_rules(
        &state,
        &package.id,
        vec![ExtensionRule {
            console_ids: Some(vec!["no-such-console".to_string()]),
            ..rule(ExtensionSessionKinds::Both)
        }],
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNKNOWN_CONSOLE);
    assert_eq!(get_rules(&state, &package.id).await.unwrap(), rules);
    let unknown = get_rules(&state, "no-such-package").await.unwrap_err();
    assert_eq!(code_of(&unknown), error_code::UNKNOWN_EXTENSION);
}

/// A replacement naming the revision the rules are at replaces them and moves the revision on; one
/// naming an earlier revision is refused with `extension_rules_changed` and changes nothing, so a
/// client never overwrites a change it has not seen. Every reply serves the most rules a package
/// has.
#[tokio::test]
async fn a_replacement_from_a_stale_revision_is_refused() {
    let (state, dir) = console_with_project_and_accounts("extension-rules-revision");
    let skill = dir.join("src/lint");
    write(&skill.join("SKILL.md"), "---\nname: lint\n---\nLint.\n");
    let package = import(&state, &skill).await;

    let (_, read_at, max_rules) = get_rules_at(&state, &package.id).await.unwrap();
    assert_eq!(max_rules, crate::protocol::EXTENSION_MAX_RULES);
    let projects = vec![rule(ExtensionSessionKinds::Project)];
    let (_, now_at) = set_rules_at(&state, &package.id, projects.clone(), Some(read_at))
        .await
        .unwrap();
    assert_eq!(now_at, read_at + 1);

    let stale = set_rules_at(
        &state,
        &package.id,
        vec![rule(ExtensionSessionKinds::Console)],
        Some(read_at),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&stale), error_code::EXTENSION_RULES_CHANGED);
    assert_eq!(
        get_rules_at(&state, &package.id).await.unwrap(),
        (projects, now_at, max_rules)
    );
}

/// Deleting a console takes the rules naming it, moves the revision of each package that lost one
/// on, and tells every client its rules as they now stand, so that an open rules dialog cannot
/// write the old ones back.
#[tokio::test]
async fn deleting_a_console_announces_the_rules_it_took() {
    let (state, dir) = console_with_project_and_accounts("extension-rules-console-deleted");
    let skill = dir.join("src/lint");
    write(&skill.join("SKILL.md"), "---\nname: lint\n---\nLint.\n");
    let package = import(&state, &skill).await;
    let projects = rule(ExtensionSessionKinds::Project);
    let (_, read_at) = set_rules_at(
        &state,
        &package.id,
        vec![
            ExtensionRule {
                console_ids: Some(vec!["console-1".to_string()]),
                ..rule(ExtensionSessionKinds::Both)
            },
            projects.clone(),
        ],
        None,
    )
    .await
    .unwrap();
    let mut events = state.subscribe();

    handle(
        &state,
        None,
        RequestBody::DeleteConsole {
            console: "console-1".to_string(),
        },
    )
    .await
    .unwrap();
    let told = loop {
        if let Event::ExtensionRules {
            id: None,
            extension,
            rules,
            revision,
            ..
        } = events.recv().await.unwrap()
        {
            break (extension, rules, revision);
        }
    };
    assert_eq!(told, (package.id.clone(), vec![projects], read_at + 1));
    let stale = set_rules_at(&state, &package.id, Vec::new(), Some(read_at))
        .await
        .unwrap_err();
    assert_eq!(code_of(&stale), error_code::EXTENSION_RULES_CHANGED);
}

/// A second console beside `console-1`, for the rules that name several.
fn add_second_console(state: &Arc<AppState>) {
    let first = state.store.get_console("console-1").unwrap().unwrap();
    state
        .store
        .insert_console(&crate::protocol::Console {
            id: "console-2".to_string(),
            name: "Second".to_string(),
            workdir: format!("{}-second", first.workdir),
            ..first
        })
        .unwrap();
}

/// A rule's consoles are replied with each named once in the order first named; one that names no
/// console is refused as `field_required` for `console_ids`, one naming a console there is none of
/// as `unknown_console` for the first such, and neither changes the rules.
#[tokio::test]
async fn a_rule_names_each_console_once_and_names_existing_consoles_only() {
    let (state, dir) = console_with_project_and_accounts("extension-rules-console-lists");
    add_second_console(&state);
    let skill = dir.join("src/lint");
    write(&skill.join("SKILL.md"), "---\nname: lint\n---\nLint.\n");
    let package = import(&state, &skill).await;
    let named = |consoles: &[&str]| ExtensionRule {
        console_ids: Some(consoles.iter().map(|id| id.to_string()).collect()),
        ..rule(ExtensionSessionKinds::Both)
    };

    let replied = set_rules(
        &state,
        &package.id,
        vec![named(&["console-2", "console-1", "console-2"])],
    )
    .await
    .unwrap();
    assert_eq!(replied, vec![named(&["console-2", "console-1"])]);
    assert_eq!(
        get_rules(&state, &package.id).await.unwrap(),
        vec![named(&["console-2", "console-1"])]
    );

    let empty = set_rules(&state, &package.id, vec![named(&[])])
        .await
        .unwrap_err();
    assert_eq!(code_of(&empty), error_code::FIELD_REQUIRED);
    assert_eq!(param_of(&empty, "field"), "console_ids");
    let missing = set_rules(
        &state,
        &package.id,
        vec![named(&["console-1", "gone-first", "gone-second"])],
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&missing), error_code::UNKNOWN_CONSOLE);
    assert!(missing.to_string().contains("gone-first"), "{missing}");
    assert!(!missing.to_string().contains("gone-second"), "{missing}");
    assert_eq!(
        get_rules(&state, &package.id).await.unwrap(),
        vec![named(&["console-2", "console-1"])]
    );
}

/// Deleting one console of a rule that names two leaves the rule for the other, announced with the
/// revision moved on; deleting the last one takes the rule, and the rules then read as they stand.
#[tokio::test]
async fn deleting_a_console_takes_it_out_of_a_rule_naming_several_and_the_rule_with_the_last() {
    let (state, dir) = console_with_project_and_accounts("extension-rules-console-of-several");
    add_second_console(&state);
    let skill = dir.join("src/lint");
    write(&skill.join("SKILL.md"), "---\nname: lint\n---\nLint.\n");
    let package = import(&state, &skill).await;
    let both = ExtensionRule {
        console_ids: Some(vec!["console-1".to_string(), "console-2".to_string()]),
        ..rule(ExtensionSessionKinds::Project)
    };
    let kept = rule(ExtensionSessionKinds::Console);
    let (_, read_at) = set_rules_at(&state, &package.id, vec![both.clone(), kept.clone()], None)
        .await
        .unwrap();
    let mut events = state.subscribe();
    let told = |mut events: tokio::sync::broadcast::Receiver<Event>| async move {
        loop {
            if let Event::ExtensionRules {
                id: None,
                extension,
                rules,
                revision,
                ..
            } = events.recv().await.unwrap()
            {
                break (extension, rules, revision, events);
            }
        }
    };

    handle(
        &state,
        None,
        RequestBody::DeleteConsole {
            console: "console-1".to_string(),
        },
    )
    .await
    .unwrap();
    let (extension, rules, revision, events_after) = told(events).await;
    events = events_after;
    let left = ExtensionRule {
        console_ids: Some(vec!["console-2".to_string()]),
        ..both
    };
    assert_eq!(
        (extension, rules, revision),
        (
            package.id.clone(),
            vec![left.clone(), kept.clone()],
            read_at + 1
        )
    );

    handle(
        &state,
        None,
        RequestBody::DeleteConsole {
            console: "console-2".to_string(),
        },
    )
    .await
    .unwrap();
    let (extension, rules, revision, _) = told(events).await;
    assert_eq!(
        (extension, rules, revision),
        (package.id.clone(), vec![kept.clone()], read_at + 2)
    );
    assert_eq!(get_rules(&state, &package.id).await.unwrap(), vec![kept]);
}

/// A launch is given the packages the session's rules resolve, read out of the library: a skill
/// package's skill, a plugin's skills and MCP servers; a package whose rules match only console
/// sessions reaches no project session. The versions given are recorded as the session's before
/// its agent starts.
#[tokio::test]
async fn a_launch_is_given_the_packages_its_rules_resolve() {
    let (state, dir) = console_with_project_and_accounts("extension-rules-launch");
    let skill = dir.join("src/lint");
    write(
        &skill.join("SKILL.md"),
        "---\nname: lint\ndescription: Lints.\n---\nLint.\n",
    );
    let plugin = dir.join("src/tools");
    write(&plugin.join("plugin.json"), r#"{"name": "tools"}"#);
    write(
        &plugin.join("skills/review/SKILL.md"),
        "---\nname: review\n---\nReview.\n",
    );
    write(
        &plugin.join(".mcp.json"),
        r#"{"mcpServers": {"tool-server": {"command": "serve"}}}"#,
    );
    let consoles_only = dir.join("src/consoles-only");
    write(&consoles_only.join("SKILL.md"), "Console work.\n");
    let mut versions = Vec::new();
    for (source, kinds) in [
        (&skill, ExtensionSessionKinds::Both),
        (&plugin, ExtensionSessionKinds::Project),
        (&consoles_only, ExtensionSessionKinds::Console),
    ] {
        let package = import(&state, source).await;
        versions.push(package.current_version.clone());
        set_rules(&state, &package.id, vec![rule(kinds)])
            .await
            .unwrap();
    }
    state
        .store
        .insert_session(&project_session(
            "worker",
            AgentId::CLAUDE,
            SessionStatus::Interrupted,
        ))
        .unwrap();

    let seen = Arc::new(Mutex::new(None));
    let launches = Arc::new(Mutex::new(Vec::<Launched>::new()));
    let started = Arc::new(Mutex::new(Vec::<StandIn>::new()));
    let inner = stand_in_launch(&started, &launches, || {});
    let record = seen.clone();
    let recorded_before_start = Arc::new(Mutex::new(false));
    let before_start = recorded_before_start.clone();
    let (watched, first_version) = (state.clone(), versions[0].clone());
    let claim = state.begin_launch("worker").unwrap();
    crate::coordinator::launch::relaunch_session_with(
        &state,
        &claim,
        "worker",
        None,
        false,
        None,
        None,
        move |request| {
            *record.lock().unwrap() = Some(request.extensions.clone());
            *before_start.lock().unwrap() = watched
                .store
                .extension_version_users(&first_version)
                .unwrap()
                == ["worker"];
            inner(request)
        },
    )
    .await
    .unwrap();
    let given = seen.lock().unwrap().take().expect("a launch");
    let skills: Vec<_> = given
        .skills
        .iter()
        .map(|skill| skill.name.as_str())
        .collect();
    assert_eq!(skills, ["lint", "review"]);
    assert_eq!(given.skills[0].description.as_deref(), Some("Lints."));
    assert!(given.skills[0].skill_file().is_file());
    assert_eq!(given.plugins.len(), 1);
    assert_eq!(
        given.mcp_servers.keys().collect::<Vec<_>>(),
        ["tool-server"]
    );
    assert_eq!(given.mcp_servers["tool-server"]["command"], "serve");

    // The versions the launch was given are recorded as the session's before the agent starts,
    // and only those.
    assert!(*recorded_before_start.lock().unwrap());
    let users = |version: &str| state.store.extension_version_users(version).unwrap();
    assert_eq!(users(&versions[0]), ["worker"]);
    assert_eq!(users(&versions[1]), ["worker"]);
    assert!(users(&versions[2]).is_empty());
}
