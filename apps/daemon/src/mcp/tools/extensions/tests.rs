use super::*;
use crate::mcp::dispatch::call;
use crate::mcp::test_support::{arguments, shared_workspace_state, wait_for_request};
use crate::protocol::{
    AgentId, ExtensionKind, ExtensionOrigin, ExtensionSessionKinds, ExtensionVersion, SessionKind,
    SessionRequestEnding,
};
use crate::session_request::Edits;
use crate::session_tools::catalogue::{tools_for, WITHDRAWN_ON_CANCEL};
use crate::test_support::{running, ScratchDir};
use std::path::Path;

const READS: [&str; 6] = [
    "extensions_guide",
    "list_extensions",
    "list_extension_files",
    "read_extension_file",
    "list_extension_marketplaces",
    "list_marketplace_plugins",
];

const WRITES: [&str; 12] = [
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
    "sign_in_connector",
];

/// The workspace-only tools that change no package and run without asking.
const WORKSPACE_READS: [&str; 2] = ["refresh_extension_marketplace", "check_extension_updates"];

fn write(dir: &Path, files: &[(&str, &str)]) {
    for (path, content) in files {
        let path = dir.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
}

/// A skill package's folder, named `name`.
fn skill_folder(name: &str) -> ScratchDir {
    let dir = ScratchDir::new(&format!("mcp-extensions-{name}"));
    write(
        &dir,
        &[
            (
                "SKILL.md",
                &format!("---\nname: {name}\ndescription: The {name} skill.\n---\nDo it.\n"),
            ),
            ("scripts/run.sh", "echo run\n"),
        ],
    );
    dir
}

/// Imports `name` as a skill package straight through the coordinator, as the user's client would.
async fn imported(state: &Arc<AppState>, name: &str) -> ExtensionPackage {
    let dir = skill_folder(name);
    match extensions::import(
        state,
        None,
        dir.to_string_lossy().into_owned(),
        Pace::Person,
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionImported { extension, .. }) => extension,
        other => panic!("{other:?}"),
    }
}

/// A Claude Code marketplace in a folder, offering the plugin `review-kit`.
fn marketplace_folder() -> ScratchDir {
    let dir = ScratchDir::new("mcp-extensions-market");
    write(
        &dir,
        &[
            (
                ".claude-plugin/marketplace.json",
                r#"{"name":"team-tools","owner":{"name":"t"},"plugins":[
                    {"name":"review-kit","source":"./plugins/review-kit"}
                ]}"#,
            ),
            (
                "plugins/review-kit/.claude-plugin/plugin.json",
                r#"{"name":"review-kit","version":"1.0.0"}"#,
            ),
            (
                "plugins/review-kit/skills/review/SKILL.md",
                "---\nname: review\n---\nReview.\n",
            ),
        ],
    );
    dir
}

fn spawn_call(
    state: &Arc<AppState>,
    caller: &'static str,
    tool: &'static str,
    input: Value,
) -> tokio::task::JoinHandle<Result<Value>> {
    let state = state.clone();
    tokio::spawn(async move { call(&state, caller, tool, &arguments(input)).await })
}

/// Answers the request `caller` is waiting with, approving it or not, and gives the event it was
/// told as.
async fn answer(state: &Arc<AppState>, caller: &str, approve: bool) -> Event {
    let event = wait_for_request(state, caller).await;
    let Event::SessionRequest { request_id, .. } = &event else {
        panic!("a session request");
    };
    session_request::answer(state, request_id, approve, Edits::default())
        .await
        .unwrap();
    event
}

fn asked(event: &Event) -> (SessionRequestAction, ExtensionAsked) {
    match event {
        Event::SessionRequest {
            action, extension, ..
        } => (*action, *extension.clone().expect("what is asked")),
        _ => panic!("a session request"),
    }
}

async fn nobody_waits(state: &Arc<AppState>) {
    tokio::task::yield_now().await;
    assert!(session_request::pending_events(state).is_empty());
}

/// The reads are offered to every session, hub sessions, coordinators and workers alike; the
/// writes, and the reads that fetch, only to hub sessions; and every write is withdrawn when
/// its call is cancelled.
#[test]
fn the_reads_are_offered_to_every_session_and_the_writes_to_hub_sessions_only() {
    let names = |kind, worker| -> Vec<&str> {
        tools_for(kind, worker)
            .iter()
            .map(|tool| tool.name)
            .collect()
    };
    for (kind, worker) in [
        (SessionKind::Hub, false),
        (SessionKind::Project, false),
        (SessionKind::Project, true),
    ] {
        let offered = names(kind, worker);
        for tool in READS {
            assert!(offered.contains(&tool), "{kind:?} {worker}: {tool}");
        }
        let workspace = kind == SessionKind::Hub;
        for tool in WRITES.iter().chain(&WORKSPACE_READS) {
            assert_eq!(
                offered.contains(tool),
                workspace,
                "{kind:?} {worker}: {tool}"
            );
        }
    }
    for tool in WRITES {
        assert!(WITHDRAWN_ON_CANCEL.contains(&tool), "{tool}");
    }
    for tool in READS.iter().chain(&WORKSPACE_READS) {
        assert!(!WITHDRAWN_ON_CANCEL.contains(tool), "{tool}");
    }
}

/// A project session, coordinator or worker, reads the library through the daemon, and is refused
/// every write and the reads that fetch, whatever its child announced.
#[tokio::test]
async fn a_project_session_reads_the_library_and_cannot_change_it() {
    let (state, _dir) = shared_workspace_state("extensions-project-reads");
    let package = imported(&state, "pdf-tools").await;
    for caller in ["loose", "of-a"] {
        let guide = call(&state, caller, "extensions_guide", &arguments(json!({})))
            .await
            .unwrap();
        let guided: Vec<&str> = guide["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["tool"].as_str().unwrap())
            .collect();
        assert_eq!(guided, READS[1..], "{caller}");
        let listed = call(&state, caller, "list_extensions", &arguments(json!({})))
            .await
            .unwrap();
        assert_eq!(
            listed["extensions"][0]["id"],
            package.id.as_str(),
            "{caller}"
        );
        let files = call(
            &state,
            caller,
            "list_extension_files",
            &arguments(json!({ "extension": package.id })),
        )
        .await
        .unwrap();
        assert!(files["files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["path"] == "scripts/run.sh"));
        let read = call(
            &state,
            caller,
            "read_extension_file",
            &arguments(json!({ "extension": package.id, "path": "scripts/run.sh" })),
        )
        .await
        .unwrap();
        assert_eq!(read["content"], "echo run\n");
        assert_eq!(read["truncated"], false);
        assert_eq!(read["media_type"], Value::Null);
        let marketplaces = call(
            &state,
            caller,
            "list_extension_marketplaces",
            &arguments(json!({})),
        )
        .await
        .unwrap();
        assert_eq!(marketplaces["marketplaces"], json!([]));

        for tool in WRITES.iter().chain(&WORKSPACE_READS) {
            let err = call(
                &state,
                caller,
                tool,
                &arguments(json!({ "extension": package.id, "rules": [] })),
            )
            .await
            .expect_err("not offered");
            assert!(
                err.to_string().contains("is not a tool"),
                "{caller} {tool}: {err}"
            );
        }
    }
    assert!(session_request::pending_events(&state).is_empty());
    assert_eq!(
        state.store.extension_rules(&package.id).unwrap(),
        crate::coordinator::extensions::default_rules()
    );
}

/// An import waits for the user, tells the dialog what it imports and with which rules, and only an
/// approval imports the package and gives it its rules.
#[tokio::test]
async fn a_write_is_applied_only_after_the_users_approval() {
    let (state, _dir) = shared_workspace_state("extensions-approved");
    running(&state, "a");
    let folder = skill_folder("notes");
    let path = folder.to_string_lossy().into_owned();
    let waiting = spawn_call(
        &state,
        "a",
        "import_extension",
        json!({
            "path": path,
            "rules": [{ "session_kinds": "project", "workspace_ids": ["workspace-1"], "agents": ["codex"] }],
        }),
    );
    let event = wait_for_request(&state, "a").await;
    let (action, what) = asked(&event);
    assert_eq!(action, SessionRequestAction::ImportExtension);
    assert_eq!(what.source.as_deref(), Some(path.as_str()));
    let rule = ExtensionRule {
        workspace_ids: Some(vec!["workspace-1".to_string()]),
        session_kinds: ExtensionSessionKinds::Project,
        agents: Some(vec![AgentId::CODEX]),
    };
    assert_eq!(what.rules, Some(vec![rule.clone()]));
    let Event::SessionRequest {
        workspace, project, ..
    } = &event
    else {
        unreachable!()
    };
    assert_eq!(
        (workspace.as_str(), project.as_deref()),
        ("workspace-1", None)
    );
    assert!(state.store.list_extensions().unwrap().is_empty());

    answer(&state, "a", true).await;
    let result = waiting.await.unwrap().unwrap();
    let stored = state.store.list_extensions().unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].name, "notes");
    assert_eq!(state.store.extension_rules(&stored[0].id).unwrap(), [rule]);
    assert_eq!(result["extension"]["id"], stored[0].id.as_str());
    assert_eq!(result["extension"]["kind"], "skill");
    assert_eq!(result["extension"]["rules"][0]["session_kinds"], "project");
    assert!(result["note"].as_str().unwrap().contains("restarted"));
}

/// An import naming no rules tells the dialog the rules the package will be given, the default
/// ones, which an approval gives it.
#[tokio::test]
async fn an_import_without_rules_shows_the_default_rules() {
    let (state, _dir) = shared_workspace_state("extensions-default-rules-asked");
    running(&state, "a");
    let folder = skill_folder("drafts");
    let waiting = spawn_call(
        &state,
        "a",
        "import_extension",
        json!({ "path": folder.to_string_lossy() }),
    );
    let (_, what) = asked(&wait_for_request(&state, "a").await);
    let defaults = crate::coordinator::extensions::default_rules();
    assert_eq!(what.rules, Some(defaults.clone()));
    answer(&state, "a", true).await;
    waiting.await.unwrap().unwrap();
    let stored = state.store.list_extensions().unwrap();
    assert_eq!(
        state.store.extension_rules(&stored[0].id).unwrap(),
        defaults
    );
}

/// Turning a package off waits for the user, tells the dialog the package and what it is set to,
/// and only an approval changes it; the package then shows as off in the tools' reads.
#[tokio::test]
async fn turning_a_package_off_waits_for_the_users_approval() {
    let (state, _dir) = shared_workspace_state("extensions-enable-approval");
    running(&state, "a");
    let package = imported(&state, "pdf-tools").await;
    let waiting = spawn_call(
        &state,
        "a",
        "set_extension_enabled",
        json!({ "extension": package.id, "enabled": false }),
    );
    let event = wait_for_request(&state, "a").await;
    let (action, what) = asked(&event);
    assert_eq!(action, SessionRequestAction::SetExtensionEnabled);
    assert_eq!(what.extension.as_deref(), Some(package.id.as_str()));
    assert_eq!(what.name.as_deref(), Some("pdf-tools"));
    assert_eq!(what.kind, Some(ExtensionKind::Skill));
    assert_eq!(what.enabled, Some(false));
    assert!(state.store.require_extension(&package.id).unwrap().enabled);

    answer(&state, "a", true).await;
    let result = waiting.await.unwrap().unwrap();
    assert!(!state.store.require_extension(&package.id).unwrap().enabled);
    assert_eq!(result["enabled"], false);
    assert!(result["note"].as_str().unwrap().contains("restarted"));
    let listed = call(&state, "a", "list_extensions", &arguments(json!({})))
        .await
        .unwrap();
    assert_eq!(listed["extensions"][0]["enabled"], false);

    let refused = spawn_call(
        &state,
        "a",
        "set_extension_enabled",
        json!({ "extension": package.id, "enabled": true }),
    );
    answer(&state, "a", false).await;
    refused.await.unwrap().expect_err("refused");
    assert!(!state.store.require_extension(&package.id).unwrap().enabled);
}

/// One skill of a plugin is turned off through `set_extension_enabled` with `skill`, after the user
/// approves it: the request names the skill, the plugin's other skills and the plugin stay on, and
/// `list_extensions` shows each skill's state; a skill the plugin does not hold is refused before
/// the user is asked.
#[tokio::test]
async fn a_plugins_skill_is_turned_off_after_approval() {
    let (state, _dir) = shared_workspace_state("extensions-skill-enable-approval");
    running(&state, "a");
    let folder = ScratchDir::new("mcp-extensions-kit");
    write(
        &folder,
        &[
            (".claude-plugin/plugin.json", r#"{"name":"kit"}"#),
            ("skills/review/SKILL.md", "---\nname: review\n---\nDo it.\n"),
            ("skills/lint/SKILL.md", "---\nname: lint\n---\nDo it.\n"),
        ],
    );
    let plugin = match extensions::import(
        &state,
        None,
        folder.to_string_lossy().into_owned(),
        Pace::Person,
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionImported { extension, .. }) => extension,
        other => panic!("{other:?}"),
    };
    let refused = call(
        &state,
        "a",
        "set_extension_enabled",
        &arguments(json!({ "extension": plugin.id, "skill": "nope", "enabled": false })),
    )
    .await;
    refused.expect_err("an unknown skill is refused before the user is asked");

    let waiting = spawn_call(
        &state,
        "a",
        "set_extension_enabled",
        json!({ "extension": plugin.id, "skill": "review", "enabled": false }),
    );
    let event = wait_for_request(&state, "a").await;
    let (action, what) = asked(&event);
    assert_eq!(action, SessionRequestAction::SetExtensionEnabled);
    assert_eq!(what.skill.as_deref(), Some("review"));
    assert_eq!(what.name.as_deref(), Some("kit"));
    assert!(state
        .store
        .require_extension(&plugin.id)
        .unwrap()
        .disabled_skills
        .is_empty());

    answer(&state, "a", true).await;
    let result = waiting.await.unwrap().unwrap();
    assert_eq!(result["skill"], "review");
    let held = state.store.require_extension(&plugin.id).unwrap();
    assert_eq!(held.disabled_skills, ["review"]);
    assert!(held.enabled);
    let listed = call(&state, "a", "list_extensions", &arguments(json!({})))
        .await
        .unwrap();
    assert_eq!(
        listed["extensions"][0]["skills"],
        json!([{ "name": "lint", "enabled": true }, { "name": "review", "enabled": false }])
    );
}

/// `update_plugin_server` gives a plugin's server values after the user approves it: the request
/// shows a secret only as set, a secret given a value and a server the plugin does not declare are
/// refused before the user is asked, and `list_extensions` shows what was given and what the server
/// names.
#[tokio::test]
async fn a_plugins_server_is_given_values_after_approval() {
    let (state, _dir) = shared_workspace_state("extensions-plugin-server-approval");
    running(&state, "a");
    let folder = ScratchDir::new("mcp-extensions-plugin-server-kit");
    write(
        &folder,
        &[
            (".claude-plugin/plugin.json", r#"{"name":"kit"}"#),
            (
                ".mcp.json",
                r#"{"mcpServers": {"api": {"type": "http", "url": "https://${HOST}/mcp"}}}"#,
            ),
        ],
    );
    let plugin = match extensions::import(
        &state,
        None,
        folder.to_string_lossy().into_owned(),
        Pace::Person,
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionImported { extension, .. }) => extension,
        other => panic!("{other:?}"),
    };
    for input in [
        json!({ "extension": plugin.id, "server": "nope", "variables": {} }),
        json!({ "extension": plugin.id, "server": "api" }),
        json!({ "extension": plugin.id, "server": "api",
                "variables": { "HOST": { "kind": "secret", "value": "x" } } }),
        json!({ "extension": plugin.id, "server": "api",
                "variables": { "HOST": { "kind": "secret", "set": true } } }),
        json!({ "extension": plugin.id, "server": "api",
                "env": { "A": { "kind": "plain", "text": "1" } } }),
    ] {
        call(&state, "a", "update_plugin_server", &arguments(input))
            .await
            .expect_err("refused before the user is asked");
    }

    let waiting = spawn_call(
        &state,
        "a",
        "update_plugin_server",
        json!({ "extension": plugin.id, "server": "api",
                "variables": { "HOST": { "kind": "plain", "text": "x.test" } } }),
    );
    let event = wait_for_request(&state, "a").await;
    let (action, what) = asked(&event);
    assert_eq!(action, SessionRequestAction::UpdatePluginServer);
    assert_eq!(what.server.as_deref(), Some("api"));
    assert!(what.plugin_server.as_ref().unwrap().variables.is_some());
    assert!(state
        .store
        .require_extension(&plugin.id)
        .unwrap()
        .plugin_servers
        .iter()
        .all(|server| server.variables.is_empty()));

    answer(&state, "a", true).await;
    waiting.await.unwrap().unwrap();
    let listed = call(&state, "a", "list_extensions", &arguments(json!({})))
        .await
        .unwrap();
    let server = &listed["extensions"][0]["servers"][0];
    assert_eq!(server["variables"]["HOST"]["text"], "x.test");
    assert_eq!(server["named_variables"][0]["name"], "HOST");
    assert_eq!(server["revision"], 1);
}

/// One MCP server of a plugin is turned off through `set_extension_enabled` with `server`, after
/// the user approves it: the request names the server, the plugin and its other server stay on, and
/// `list_extensions` shows each server's state; a server the plugin does not declare, and a call
/// naming both a skill and a server, are refused before the user is asked.
#[tokio::test]
async fn a_plugins_server_is_turned_off_after_approval() {
    let (state, _dir) = shared_workspace_state("extensions-server-enable-approval");
    running(&state, "a");
    let folder = ScratchDir::new("mcp-extensions-server-kit");
    write(
        &folder,
        &[
            (".claude-plugin/plugin.json", r#"{"name":"kit"}"#),
            ("skills/review/SKILL.md", "---\nname: review\n---\nDo it.\n"),
            (
                ".mcp.json",
                r#"{"mcpServers": {"github": {"command": "gh"}, "linear": {"command": "ln"}}}"#,
            ),
        ],
    );
    let plugin = match extensions::import(
        &state,
        None,
        folder.to_string_lossy().into_owned(),
        Pace::Person,
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionImported { extension, .. }) => extension,
        other => panic!("{other:?}"),
    };
    for input in [
        json!({ "extension": plugin.id, "server": "nope", "enabled": false }),
        json!({ "extension": plugin.id, "skill": "review", "server": "github", "enabled": false }),
    ] {
        call(&state, "a", "set_extension_enabled", &arguments(input))
            .await
            .expect_err("refused before the user is asked");
    }

    let waiting = spawn_call(
        &state,
        "a",
        "set_extension_enabled",
        json!({ "extension": plugin.id, "server": "github", "enabled": false }),
    );
    let event = wait_for_request(&state, "a").await;
    let (action, what) = asked(&event);
    assert_eq!(action, SessionRequestAction::SetExtensionEnabled);
    assert_eq!(what.server.as_deref(), Some("github"));
    assert_eq!(what.skill, None);
    assert!(state
        .store
        .require_extension(&plugin.id)
        .unwrap()
        .disabled_servers
        .is_empty());

    answer(&state, "a", true).await;
    let result = waiting.await.unwrap().unwrap();
    assert_eq!(result["server"], "github");
    assert_eq!(result["skill"], Value::Null);
    let held = state.store.require_extension(&plugin.id).unwrap();
    assert_eq!(held.disabled_servers, ["github"]);
    assert!(held.enabled);
    let listed = call(&state, "a", "list_extensions", &arguments(json!({})))
        .await
        .unwrap();
    let servers = listed["extensions"][0]["servers"].as_array().unwrap();
    let shown: Vec<_> = servers
        .iter()
        .map(|server| (server["name"].clone(), server["enabled"].clone()))
        .collect();
    assert_eq!(
        shown,
        [
            (json!("github"), json!(false)),
            (json!("linear"), json!(true))
        ]
    );
}

/// A refused write of each kind leaves the library as it was, and the call is told so.
#[tokio::test]
async fn a_refused_write_of_each_kind_changes_nothing() {
    let (state, _dir) = shared_workspace_state("extensions-refused");
    running(&state, "a");
    let package = imported(&state, "pdf-tools").await;
    let market = marketplace_folder();
    let marketplace = match extensions::add_marketplace(
        &state,
        None,
        market.to_string_lossy().into_owned(),
        None,
        crate::host_tools::Pace::Person,
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionMarketplaceAdded { marketplace, .. }) => marketplace,
        other => panic!("{other:?}"),
    };
    let other = skill_folder("other");
    let before = (
        state.store.list_extensions().unwrap(),
        state.store.list_extension_marketplaces().unwrap(),
    );
    for (tool, input) in [
        ("delete_extension", json!({ "extension": package.id })),
        (
            "set_extension_rules",
            json!({ "extension": package.id, "rules": [{ "session_kinds": "both" }] }),
        ),
        (
            "set_extension_auto_update",
            json!({ "extension": package.id, "auto_update": false }),
        ),
        (
            "set_extension_enabled",
            json!({ "extension": package.id, "enabled": false }),
        ),
        (
            "import_extension",
            json!({ "path": other.to_string_lossy() }),
        ),
        (
            "add_extension_marketplace",
            json!({ "source": "/somewhere/else" }),
        ),
        (
            "remove_extension_marketplace",
            json!({ "marketplace": marketplace.id }),
        ),
        (
            "install_marketplace_plugin",
            json!({ "marketplace": marketplace.id, "plugin": "review-kit" }),
        ),
    ] {
        let waiting = spawn_call(&state, "a", tool, input);
        answer(&state, "a", false).await;
        let err = waiting.await.unwrap().expect_err("refused");
        assert!(
            err.to_string().contains("the user refused"),
            "{tool}: {err}"
        );
        assert!(
            err.to_string().contains("nothing was changed"),
            "{tool}: {err}"
        );
        assert_eq!(
            (
                state.store.list_extensions().unwrap(),
                state.store.list_extension_marketplaces().unwrap(),
            ),
            before,
            "{tool}"
        );
        assert_eq!(
            state.store.extension_rules(&package.id).unwrap(),
            crate::coordinator::extensions::default_rules(),
            "{tool}"
        );
    }
}

/// A write whose call is cancelled while it waits is withdrawn and changes nothing; an approval
/// cannot reach it afterwards.
#[tokio::test]
async fn a_withdrawn_write_changes_nothing() {
    let (state, _dir) = shared_workspace_state("extensions-withdrawn");
    running(&state, "a");
    let package = imported(&state, "pdf-tools").await;
    let mut events = state.subscribe();
    let waiting = spawn_call(
        &state,
        "a",
        "delete_extension",
        json!({ "extension": package.id }),
    );
    let Event::SessionRequest { request_id, .. } = wait_for_request(&state, "a").await else {
        panic!("a session request");
    };
    waiting.abort();
    let _ = waiting.await;
    let deadline = std::time::Instant::now() + crate::test_support::PATIENCE;
    while !session_request::pending_events(&state).is_empty() {
        assert!(std::time::Instant::now() < deadline, "never withdrawn");
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    let mut ending = None;
    while let Ok(event) = events.try_recv() {
        if let Event::SessionRequestClosed {
            request_id: closed,
            reason,
        } = event
        {
            if closed == request_id {
                ending = Some(reason);
            }
        }
    }
    assert_eq!(ending, Some(SessionRequestEnding::Withdrawn));
    let _ = session_request::answer(&state, &request_id, true, Edits::default()).await;
    assert_eq!(state.store.list_extensions().unwrap(), vec![package]);
}

/// A second call of the same tool on the same package replaces the first, which is withdrawn.
#[tokio::test]
async fn a_request_replaces_the_same_tools_earlier_one_on_the_same_package() {
    let (state, _dir) = shared_workspace_state("extensions-replaced");
    running(&state, "a");
    let package = imported(&state, "pdf-tools").await;
    let first = spawn_call(
        &state,
        "a",
        "set_extension_rules",
        json!({ "extension": package.id, "rules": [] }),
    );
    wait_for_request(&state, "a").await;
    let second = spawn_call(
        &state,
        "a",
        "set_extension_rules",
        json!({ "extension": package.id, "rules": [{ "session_kinds": "hub" }] }),
    );
    let err = first.await.unwrap().expect_err("replaced");
    assert!(err.to_string().contains("withdrawn"), "{err}");
    let (_, what) = asked(&answer(&state, "a", true).await);
    assert_eq!(what.rules.unwrap().len(), 1);
    let result = second.await.unwrap().unwrap();
    assert_eq!(result["rules"][0]["session_kinds"], "hub");
}

/// With the user's standing approval on, every write runs at once: nothing is asked and no hand
/// goes up.
#[tokio::test]
async fn with_the_setting_on_a_write_runs_at_once() {
    let (state, _dir) = shared_workspace_state("extensions-automatic");
    running(&state, "a");
    assert!(!state.store.auto_approve_extension_changes().unwrap());
    state
        .store
        .set_auto_approve_extension_changes(true)
        .unwrap();
    let market = marketplace_folder();

    let added = call(
        &state,
        "a",
        "add_extension_marketplace",
        &arguments(json!({ "source": market.to_string_lossy() })),
    )
    .await
    .unwrap();
    let marketplace = added["marketplace"]["id"].as_str().unwrap().to_string();
    assert_eq!(added["marketplace"]["name"], "team-tools");
    let plugins = call(
        &state,
        "a",
        "list_marketplace_plugins",
        &arguments(json!({ "marketplace": marketplace })),
    )
    .await
    .unwrap();
    assert_eq!(plugins["plugins"][0]["name"], "review-kit");
    assert_eq!(plugins["plugins"][0]["installable"], true);
    assert_eq!(plugins["plugins"][0]["extension"], Value::Null);

    let installed = call(
        &state,
        "a",
        "install_marketplace_plugin",
        &arguments(json!({
            "marketplace": marketplace,
            "plugin": "review-kit",
            "rules": [{ "session_kinds": "both" }],
        })),
    )
    .await
    .unwrap();
    let id = installed["extension"]["id"].as_str().unwrap().to_string();
    assert_eq!(installed["extension"]["origin"], "marketplace");
    assert_eq!(installed["extension"]["version"], "1.0.0");
    assert_eq!(state.store.extension_rules(&id).unwrap().len(), 1);

    let again = call(
        &state,
        "a",
        "install_marketplace_plugin",
        &arguments(json!({ "marketplace": marketplace, "plugin": "review-kit" })),
    )
    .await
    .expect_err("installed already");
    assert!(
        again.to_string().contains("install_extension_update"),
        "{again}"
    );

    let updated = call(
        &state,
        "a",
        "install_extension_update",
        &arguments(json!({ "extension": id })),
    )
    .await
    .unwrap();
    assert!(updated["note"].as_str().unwrap().contains("up to date"));
    let auto = call(
        &state,
        "a",
        "set_extension_auto_update",
        &arguments(json!({ "extension": id, "auto_update": true })),
    )
    .await
    .unwrap();
    assert_eq!(auto["auto_update"], true);
    assert!(state.store.require_extension(&id).unwrap().auto_update);
    let off = call(
        &state,
        "a",
        "set_extension_enabled",
        &arguments(json!({ "extension": id, "enabled": false })),
    )
    .await
    .unwrap();
    assert_eq!(off["enabled"], false);
    assert!(!state.store.require_extension(&id).unwrap().enabled);
    let ruled = call(
        &state,
        "a",
        "set_extension_rules",
        &arguments(json!({ "extension": id, "rules": [] })),
    )
    .await
    .unwrap();
    assert_eq!(ruled["rules"], json!([]));
    call(
        &state,
        "a",
        "remove_extension_marketplace",
        &arguments(json!({ "marketplace": marketplace })),
    )
    .await
    .unwrap();
    assert!(state
        .store
        .list_extension_marketplaces()
        .unwrap()
        .is_empty());
    let deleted = call(
        &state,
        "a",
        "delete_extension",
        &arguments(json!({ "extension": id })),
    )
    .await
    .unwrap();
    assert_eq!(deleted["deleted"], id.as_str());
    assert!(state.store.list_extensions().unwrap().is_empty());
    nobody_waits(&state).await;
    assert!(!state.session_requests.is_waiting_for("a"));
}

/// What could never be carried out is refused before the user is asked: a built-in package's
/// delete, an imported package's update or automatic updates, a rule naming a workspace there is
/// none of, an unknown package or marketplace, and an import from nowhere.
#[tokio::test]
async fn what_could_never_be_carried_out_is_refused_before_the_user_is_asked() {
    let (state, _dir) = shared_workspace_state("extensions-refused-first");
    running(&state, "a");
    let package = imported(&state, "pdf-tools").await;
    let built_in = ExtensionPackage {
        id: "built-in-1".to_string(),
        kind: ExtensionKind::Skill,
        origin: ExtensionOrigin::BuiltIn,
        name: "orchestration".to_string(),
        description: None,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled: true,
        servers: Vec::new(),
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: 1,
        current_version: "built-in-v1".to_string(),
        connector: None,
        versions: vec![ExtensionVersion {
            id: "built-in-v1".to_string(),
            version: None,
            path: "/nowhere/built-in".to_string(),
            installed_at: 1,
        }],
        marketplace: None,
        marketplace_name: None,
        connector_revision: None,
        connector_sign_in: None,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: Vec::new(),
    };
    state.store.insert_extension(&built_in).unwrap();
    for (tool, input, says) in [
        (
            "delete_extension",
            json!({ "extension": "built-in-1" }),
            "cannot be deleted",
        ),
        (
            "install_extension_update",
            json!({ "extension": package.id }),
            "cannot be updated",
        ),
        (
            "set_extension_auto_update",
            json!({ "extension": package.id, "auto_update": true }),
            "cannot be updated",
        ),
        (
            "set_extension_rules",
            json!({ "extension": package.id, "rules": [{ "session_kinds": "both", "workspace_ids": ["nope"] }] }),
            "no workspace `nope`",
        ),
        (
            "set_extension_rules",
            json!({ "extension": package.id, "rules": [{ "session_kinds": "both", "workspace_ids": [] }] }),
            "names at least one",
        ),
        (
            "set_extension_rules",
            json!({ "extension": package.id, "rules": [{ "session_kinds": "some" }] }),
            "not a list of rules",
        ),
        ("delete_extension", json!({ "extension": "nope" }), "nope"),
        (
            "remove_extension_marketplace",
            json!({ "marketplace": "nope" }),
            "nope",
        ),
        (
            "add_extension_marketplace",
            json!({ "source": "owner/repo", "format": "no-such-agent" }),
            "`format` is one of",
        ),
    ] {
        let err = call(&state, "a", tool, &arguments(input))
            .await
            .expect_err("refused");
        assert!(err.to_string().contains(says), "{tool}: {err}");
        nobody_waits(&state).await;
    }
    // The built-in package's refusal is the coordinator's own coded one.
    let refused = call(
        &state,
        "a",
        "delete_extension",
        &arguments(json!({ "extension": "built-in-1" })),
    )
    .await
    .expect_err("refused");
    assert_eq!(
        crate::test_support::code_of(&refused),
        crate::protocol::error_code::EXTENSION_BUILT_IN
    );
    nobody_waits(&state).await;
    // A built-in package's rules can still be changed.
    let waiting = spawn_call(
        &state,
        "a",
        "set_extension_rules",
        json!({ "extension": "built-in-1", "rules": [] }),
    );
    let (action, what) = asked(&answer(&state, "a", true).await);
    assert_eq!(action, SessionRequestAction::SetExtensionRules);
    assert_eq!(what.extension.as_deref(), Some("built-in-1"));
    assert_eq!(what.name.as_deref(), Some("orchestration"));
    waiting.await.unwrap().unwrap();
}

/// The descriptions of the tools that change which packages sessions get say that the change
/// reaches only sessions started or restarted afterwards, and every write says it asks the user.
#[test]
fn the_descriptions_say_when_a_change_applies_and_that_the_user_is_asked() {
    let tools = tools_for(SessionKind::Hub, false);
    let description = |name: &str| {
        tools
            .iter()
            .find(|tool| tool.name == name)
            .unwrap()
            .description
    };
    for tool in [
        "set_extension_rules",
        "install_marketplace_plugin",
        "import_extension",
        "install_extension_update",
        "delete_extension",
    ] {
        assert!(
            description(tool).contains("started or restarted from then on"),
            "{tool}"
        );
    }
    for tool in WRITES
        .into_iter()
        .filter(|tool| *tool != "sign_in_connector")
    {
        assert!(
            description(tool).contains("approved automatically"),
            "{tool}"
        );
    }
    assert!(description("sign_in_connector").contains("explicit approval"));
}

/// A hub session reads a marketplace again and checks for updates without asking the user,
/// even with changes to the library left to approve: both answer at once, change no package, and
/// the check names the package a marketplace now offers another version of.
#[tokio::test]
async fn refreshing_and_checking_for_updates_never_ask_the_user() {
    let (state, _dir) = shared_workspace_state("extensions-fetching-reads");
    running(&state, "a");
    state
        .store
        .set_auto_approve_extension_changes(true)
        .unwrap();
    let market = marketplace_folder();
    let added = call(
        &state,
        "a",
        "add_extension_marketplace",
        &arguments(json!({ "source": market.to_string_lossy() })),
    )
    .await
    .unwrap();
    let marketplace = added["marketplace"]["id"].as_str().unwrap().to_string();
    let installed = call(
        &state,
        "a",
        "install_marketplace_plugin",
        &arguments(json!({ "marketplace": marketplace, "plugin": "review-kit" })),
    )
    .await
    .unwrap();
    let id = installed["extension"]["id"].as_str().unwrap().to_string();
    state
        .store
        .set_auto_approve_extension_changes(false)
        .unwrap();
    write(
        &market,
        &[(
            "plugins/review-kit/.claude-plugin/plugin.json",
            r#"{"name":"review-kit","version":"1.1.0"}"#,
        )],
    );

    let patience = crate::test_support::PATIENCE;
    let checked = tokio::time::timeout(
        patience,
        spawn_call(&state, "a", "check_extension_updates", json!({})),
    )
    .await
    .expect("a check does not wait for the user")
    .unwrap()
    .unwrap();
    assert_eq!(checked["updates"].as_array().unwrap().len(), 1);
    assert_eq!(checked["updates"][0]["extension"], id.as_str());
    assert_eq!(checked["updates"][0]["version"], "1.0.0");
    assert_eq!(checked["updates"][0]["latest_version"], "1.1.0");

    let refreshed = tokio::time::timeout(
        patience,
        spawn_call(
            &state,
            "a",
            "refresh_extension_marketplace",
            json!({ "marketplace": marketplace }),
        ),
    )
    .await
    .expect("a refresh does not wait for the user")
    .unwrap()
    .unwrap();
    assert_eq!(refreshed["marketplace"]["id"], marketplace.as_str());
    assert_eq!(refreshed["marketplace"]["name"], "team-tools");

    nobody_waits(&state).await;
    let package = state.store.require_extension(&id).unwrap();
    assert_eq!(package.version.as_deref(), Some("1.0.0"));
    assert_eq!(package.versions.len(), 1, "a check installs nothing");
}
