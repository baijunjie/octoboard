//! The connector tools through the MCP dispatch: the reads showing a connector with its secrets
//! only as set or not set, each write's request and its outcome, what is refused before the user
//! is asked, and that no tool ever returns a secret's value.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::coordinator::extensions;
use crate::host_tools::Pace;
use crate::mcp::dispatch::call;
use crate::mcp::test_support::{arguments, shared_workspace_state, wait_for_request};
use crate::protocol::{
    ConnectorOAuthInput, ConnectorServer, ConnectorServerInput, ConnectorTransport, ConnectorValue,
    ConnectorValueInput, Event, ExtensionAsked, ExtensionKind, ExtensionPackage, RequestBody,
    SessionRequestAction,
};
use crate::session_request::{self, Edits};
use crate::state::AppState;
use crate::test_support::{running, ScratchDir};

/// The secret value the tests keep, which no tool may ever return.
const SECRET: &str = "s3cret-token-value";

fn spawn_call(
    state: &Arc<AppState>,
    tool: &'static str,
    input: Value,
) -> tokio::task::JoinHandle<anyhow::Result<Value>> {
    let state = state.clone();
    tokio::spawn(async move { call(&state, "a", tool, &arguments(input)).await })
}

/// Answers the request `a` waits with and gives what it asked.
async fn answer(state: &Arc<AppState>, approve: bool) -> (SessionRequestAction, ExtensionAsked) {
    let event = wait_for_request(state, "a").await;
    let Event::SessionRequest {
        request_id,
        action,
        extension,
        ..
    } = event
    else {
        panic!("a session request");
    };
    session_request::answer(state, &request_id, approve, Edits::default())
        .await
        .unwrap();
    (action, *extension.expect("what is asked"))
}

async fn nobody_waits(state: &Arc<AppState>) {
    tokio::task::yield_now().await;
    assert!(session_request::pending_events(state).is_empty());
}

/// A remote connector named `name` with an `Authorization` header kept as a secret, created
/// straight through the coordinator as Settings would.
async fn connector_with_secret(state: &Arc<AppState>, name: &str) -> ExtensionPackage {
    let server = ConnectorServerInput::Remote {
        url: "https://mcp.example.com/mcp".to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::from([
            (
                "Authorization".to_string(),
                ConnectorValueInput::Secret {
                    value: Some(SECRET.to_string()),
                    set: false,
                },
            ),
            (
                "X-Team".to_string(),
                ConnectorValueInput::Plain {
                    text: "core".to_string(),
                },
            ),
        ]),
        oauth: None,
    };
    match extensions::create_connector(state, None, name.to_string(), None, server, false)
        .await
        .unwrap()
    {
        Some(Event::ConnectorCreated { extension, .. }) => extension,
        other => panic!("{other:?}"),
    }
}

fn kept_secrets(state: &AppState) -> Vec<String> {
    state.secrets.memory().items().into_values().collect()
}

fn no_secret_in(value: &Value) {
    assert!(!value.to_string().contains(SECRET), "{value}");
}

/// Every session reads a connector through `list_extensions`: its server, each secret only as set.
#[tokio::test]
async fn the_reads_show_a_connector_with_its_secrets_only_as_set() {
    let (state, _dir) = shared_workspace_state("connector-tools-reads");
    running(&state, "a");
    let package = connector_with_secret(&state, "acme").await;
    for caller in ["a", "loose", "of-a"] {
        let listed = call(&state, caller, "list_extensions", &arguments(json!({})))
            .await
            .unwrap();
        no_secret_in(&listed);
        let shown = &listed["extensions"][0];
        assert_eq!(shown["id"], package.id.as_str(), "{caller}");
        assert_eq!(shown["kind"], "connector");
        assert_eq!(shown["origin"], "created");
        assert_eq!(
            shown["connector"],
            json!({
                "type": "remote",
                "url": "https://mcp.example.com/mcp",
                "transport": "streamable_http",
                "headers": {
                    "Authorization": { "kind": "secret", "set": true },
                    "X-Team": { "kind": "plain", "text": "core" },
                },
            }),
            "{caller}"
        );
    }
    let guide = call(&state, "a", "extensions_guide", &arguments(json!({})))
        .await
        .unwrap();
    let named: Vec<&str> = guide["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["tool"].as_str().unwrap())
        .collect();
    assert!(named.contains(&"create_connector") && named.contains(&"update_connector"));
}

/// A connector created from its definition waits for the user, who is shown its name, server and
/// rules; only an approval records it, and the result shows it as the reads do.
#[tokio::test]
async fn creating_a_connector_waits_for_the_users_approval() {
    let (state, _dir) = shared_workspace_state("connector-tools-create");
    running(&state, "a");
    let server = json!({
        "type": "local",
        "command": "npx",
        "args": ["-y", "@acme/mcp"],
        "env": {
            "ACME_TOKEN": { "kind": "env", "text": "${ACME_TOKEN}" },
            "ACME_KEY": { "kind": "secret" },
        },
    });
    let waiting = spawn_call(
        &state,
        "create_connector",
        json!({ "name": "acme", "description": "Acme's tools", "server": server }),
    );
    let event = wait_for_request(&state, "a").await;
    assert!(state.store.list_extensions().unwrap().is_empty());
    drop(event);
    let (action, what) = answer(&state, true).await;
    assert_eq!(action, SessionRequestAction::CreateConnector);
    assert_eq!(what.name.as_deref(), Some("acme"));
    assert_eq!(what.kind, Some(ExtensionKind::Connector));
    assert_eq!(what.description.as_deref(), Some("Acme's tools"));
    assert_eq!(what.rules, Some(extensions::default_rules()));
    let expected = ConnectorServer::Local {
        command: "npx".to_string(),
        args: vec!["-y".to_string(), "@acme/mcp".to_string()],
        env: BTreeMap::from([
            (
                "ACME_KEY".to_string(),
                ConnectorValue::Secret { set: false },
            ),
            (
                "ACME_TOKEN".to_string(),
                ConnectorValue::Env {
                    text: "${ACME_TOKEN}".to_string(),
                },
            ),
        ]),
        cwd: None,
    };
    assert_eq!(what.connector.as_ref(), Some(&expected));

    let result = waiting.await.unwrap().unwrap();
    let stored = state.store.list_extensions().unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].kind, ExtensionKind::Connector);
    assert_eq!(stored[0].connector.as_ref(), Some(&expected));
    assert_eq!(result["extension"]["id"], stored[0].id.as_str());
    assert_eq!(
        result["extension"]["connector"]["env"]["ACME_KEY"]["set"],
        false
    );
    assert!(result["note"].as_str().unwrap().contains("connector"));
    assert!(kept_secrets(&state).is_empty());
}

/// A connector created from an MCP JSON takes the server `name` picks of several, under that key,
/// with a `${…}` value as an environment reference; with several and no `name`, the call is told
/// the keys before anything is asked.
#[tokio::test]
async fn a_connector_is_created_from_an_mcp_json() {
    let (state, _dir) = shared_workspace_state("connector-tools-json");
    running(&state, "a");
    let mcp_json = r#"{"mcpServers": {
        "github": {"command": "npx", "args": ["-y", "@gh/mcp"],
                   "env": {"GITHUB_TOKEN": "${GH_TOKEN}"}},
        "linear": {"type": "sse", "url": "https://mcp.linear.app/sse"}
    }}"#;
    let err = call(
        &state,
        "a",
        "create_connector",
        &arguments(json!({ "mcp_json": mcp_json })),
    )
    .await
    .expect_err("several servers and no name");
    assert!(err.to_string().contains("`github`, `linear`"), "{err}");
    nobody_waits(&state).await;

    let waiting = spawn_call(
        &state,
        "create_connector",
        json!({ "mcp_json": mcp_json, "name": "GitHub", "rules": [{ "session_kinds": "hub" }] }),
    );
    let (action, what) = answer(&state, true).await;
    assert_eq!(action, SessionRequestAction::CreateConnector);
    assert_eq!(what.name.as_deref(), Some("github"));
    assert_eq!(what.rules.as_ref().map(Vec::len), Some(1));
    let Some(ConnectorServer::Local { env, .. }) = &what.connector else {
        panic!("{:?}", what.connector);
    };
    assert_eq!(
        env["GITHUB_TOKEN"],
        ConnectorValue::Env {
            text: "${GH_TOKEN}".to_string()
        }
    );
    let result = waiting.await.unwrap().unwrap();
    assert_eq!(result["extension"]["name"], "github");
    assert_eq!(result["extension"]["rules"][0]["session_kinds"], "hub");

    // A JSON of one server is created under its key, or under `name`, which renames it.
    let one = r#"{"mcpServers": {"docs": {"url": "https://docs.example.com/mcp"}}}"#;
    let waiting = spawn_call(
        &state,
        "create_connector",
        json!({ "mcp_json": one, "name": "team-docs" }),
    );
    let (_, what) = answer(&state, true).await;
    assert_eq!(what.name.as_deref(), Some("team-docs"));
    waiting.await.unwrap().unwrap();
}

/// What could never be carried out is refused before the user is asked: a secret given a value
/// (on a create or an update), a name the library refuses or another connector holds, a server
/// and an MCP JSON at once, an update of a package that is no connector, an update that changes
/// nothing, and keeping a secret that is not set.
#[tokio::test]
async fn what_could_never_be_carried_out_is_refused_before_the_user_is_asked() {
    let (state, _dir) = shared_workspace_state("connector-tools-refused");
    running(&state, "a");
    let package = connector_with_secret(&state, "acme").await;
    let skill_dir = ScratchDir::new("connector-tools-skill");
    std::fs::write(
        skill_dir.join("SKILL.md"),
        "---\nname: notes\ndescription: Notes.\n---\nDo it.\n",
    )
    .unwrap();
    let skill = match extensions::import(
        &state,
        None,
        skill_dir.to_string_lossy().into_owned(),
        Pace::Person,
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionImported { extension, .. }) => extension,
        other => panic!("{other:?}"),
    };
    let remote = |header: Value| {
        json!({
            "type": "remote",
            "url": "https://mcp.example.com/mcp",
            "transport": "streamable_http",
            "headers": { "Authorization": header },
        })
    };
    let secret_value = json!({ "kind": "secret", "value": "pasted-token" });
    let before = state.store.list_extensions().unwrap();
    for (tool, input, says) in [
        (
            "create_connector",
            json!({ "name": "other", "server": remote(secret_value.clone()) }),
            "environment reference",
        ),
        (
            "update_connector",
            json!({ "extension": package.id, "server": remote(secret_value.clone()) }),
            "environment reference",
        ),
        (
            "create_connector",
            json!({ "name": "bad name", "server": remote(json!({ "kind": "plain", "text": "x" })) }),
            "letters, digits",
        ),
        (
            "create_connector",
            json!({ "name": "octoboard", "server": remote(json!({ "kind": "plain", "text": "x" })) }),
            "Octoboard's own",
        ),
        (
            "create_connector",
            json!({ "name": "ACME", "server": remote(json!({ "kind": "plain", "text": "x" })) }),
            "already holds a connector",
        ),
        (
            "create_connector",
            json!({
                "name": "other",
                "server": remote(json!({ "kind": "plain", "text": "x" })),
                "mcp_json": "{\"a\": {\"command\": \"x\"}}",
            }),
            "not both",
        ),
        (
            "create_connector",
            json!({ "name": "other" }),
            "give the connector's",
        ),
        (
            "update_connector",
            json!({ "extension": skill.id, "name": "renamed" }),
            "is no connector",
        ),
        (
            "update_connector",
            json!({ "extension": package.id, "name": "acme" }),
            "nothing to change",
        ),
        (
            "update_connector",
            json!({
                "extension": package.id,
                "server": {
                    "type": "remote",
                    "url": "https://mcp.example.com/mcp",
                    "transport": "sse",
                    "headers": { "X-Other": { "kind": "secret", "set": true } },
                },
            }),
            "not set",
        ),
        (
            "update_connector",
            json!({ "extension": "no-such-package", "name": "x" }),
            "no-such-package",
        ),
    ] {
        let err = call(&state, "a", tool, &arguments(input))
            .await
            .expect_err(tool)
            .to_string();
        assert!(err.contains(says), "{tool}: {err}");
        assert!(!err.contains(SECRET), "{err}");
        nobody_waits(&state).await;
    }
    assert_eq!(state.store.list_extensions().unwrap(), before);
    assert_eq!(kept_secrets(&state), [SECRET]);
}

/// An update renames a connector and replaces its server, keeping the secret sent back as set: the
/// user is shown the new name and server, only an approval changes it, and the kept secret is the
/// same value; a refused update changes nothing.
#[tokio::test]
async fn updating_a_connector_waits_for_the_users_approval_and_keeps_its_secret() {
    let (state, _dir) = shared_workspace_state("connector-tools-update");
    running(&state, "a");
    let package = connector_with_secret(&state, "acme").await;
    let listed = call(&state, "a", "list_extensions", &arguments(json!({})))
        .await
        .unwrap();
    let mut server = listed["extensions"][0]["connector"].clone();
    server["transport"] = json!("sse");
    server["headers"]["X-Team"] = json!({ "kind": "env", "text": "${TEAM}" });

    let refused = spawn_call(
        &state,
        "update_connector",
        json!({ "extension": package.id, "name": "acme-two" }),
    );
    answer(&state, false).await;
    refused.await.unwrap().expect_err("refused");
    assert_eq!(
        state.store.require_extension(&package.id).unwrap().name,
        "acme"
    );

    let waiting = spawn_call(
        &state,
        "update_connector",
        json!({
            "extension": package.id,
            "name": "acme-two",
            "description": "Acme, second edition",
            "server": server,
        }),
    );
    let event = wait_for_request(&state, "a").await;
    assert_eq!(
        state.store.require_extension(&package.id).unwrap().name,
        "acme"
    );
    drop(event);
    let (action, what) = answer(&state, true).await;
    assert_eq!(action, SessionRequestAction::UpdateConnector);
    assert_eq!(what.extension.as_deref(), Some(package.id.as_str()));
    assert_eq!(what.name.as_deref(), Some("acme"));
    assert_eq!(what.new_name.as_deref(), Some("acme-two"));
    assert_eq!(what.description.as_deref(), Some("Acme, second edition"));
    assert!(!what.description_cleared);
    let Some(ConnectorServer::Remote {
        transport, headers, ..
    }) = &what.connector
    else {
        panic!("{:?}", what.connector);
    };
    assert_eq!(*transport, ConnectorTransport::Sse);
    assert_eq!(
        headers["Authorization"],
        ConnectorValue::Secret { set: true }
    );

    let result = waiting.await.unwrap().unwrap();
    no_secret_in(&result);
    let held = state.store.require_extension(&package.id).unwrap();
    assert_eq!(held.name, "acme-two");
    assert_eq!(result["extension"]["name"], "acme-two");
    assert_eq!(
        result["extension"]["connector"]["headers"]["X-Team"],
        json!({ "kind": "env", "text": "${TEAM}" })
    );
    assert_eq!(kept_secrets(&state), [SECRET]);

    // Clearing the description is told as such.
    let waiting = spawn_call(
        &state,
        "update_connector",
        json!({ "extension": package.id, "description": null }),
    );
    let (_, what) = answer(&state, true).await;
    assert!(what.description_cleared);
    assert_eq!(what.description, None);
    assert_eq!(what.connector, None);
    waiting.await.unwrap().unwrap();
    assert_eq!(
        state
            .store
            .require_extension(&package.id)
            .unwrap()
            .description,
        None
    );
}

/// With extension changes approved automatically, a connector is created and changed at once.
#[tokio::test]
async fn with_the_setting_on_the_connector_writes_run_at_once() {
    let (state, _dir) = shared_workspace_state("connector-tools-automatic");
    running(&state, "a");
    state
        .store
        .set_auto_approve_extension_changes(true)
        .unwrap();
    let created = call(
        &state,
        "a",
        "create_connector",
        &arguments(json!({
            "mcp_json": { "mcpServers": { "files": { "command": "mcp-files" } } },
        })),
    )
    .await
    .unwrap();
    nobody_waits(&state).await;
    let id = created["extension"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["extension"]["name"], "files");
    let changed = call(
        &state,
        "a",
        "update_connector",
        &arguments(json!({ "extension": id, "name": "files-two" })),
    )
    .await
    .unwrap();
    nobody_waits(&state).await;
    assert_eq!(changed["extension"]["name"], "files-two");
    assert_eq!(
        state.store.require_extension(&id).unwrap().name,
        "files-two"
    );
}

/// Starting OAuth needs consent even when ordinary extension changes are automatically approved.
/// The approving client alone gets the browser page. The tool and the library only see its run.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn oauth_sign_in_requires_consent_and_returns_the_page_only_to_the_approving_client() {
    let stand_in = crate::extensions::oauth::test_server::serve().await;
    let (state, _dir) = shared_workspace_state("sign-in-connector");
    let caller = running(&state, "a");
    state
        .store
        .set_auto_approve_extension_changes(true)
        .unwrap();
    let Some(Event::ConnectorCreated { extension, .. }) = extensions::create_connector(
        &state,
        None,
        "remote".to_owned(),
        None,
        ConnectorServerInput::Remote {
            url: stand_in.mcp_url(),
            transport: ConnectorTransport::StreamableHttp,
            headers: BTreeMap::new(),
            oauth: Some(ConnectorOAuthInput::default()),
        },
        false,
    )
    .await
    .unwrap() else {
        panic!("a connector");
    };

    let requested = || {
        spawn_call(
            &state,
            "sign_in_connector",
            json!({ "extension": extension.id }),
        )
    };
    let refused = requested();
    let (action, asked) = answer(&state, false).await;
    assert_eq!(action, SessionRequestAction::SignInConnector);
    assert_eq!(asked.extension.as_deref(), Some(extension.id.as_str()));
    assert_eq!(stand_in.seen.lock().unwrap().registrations, 0);
    assert!(refused
        .await
        .unwrap()
        .unwrap_err()
        .to_string()
        .contains("the user refused"));

    let mut events = state.subscribe();
    let approved = requested();
    let Event::SessionRequest { request_id, .. } = wait_for_request(&state, "a").await else {
        panic!("a session request");
    };
    let Some(Event::ConnectorSignInStarted {
        id,
        extension: target,
        server,
        run,
        authorization_url,
        callback: Some(_),
        confirm_browser_open: Some(true),
    }) = crate::coordinator::handle(
        &state,
        Some("approval-reply".to_owned()),
        RequestBody::AnswerSessionRequest {
            request_id,
            approve: true,
            agent: None,
            account: None,
            model: None,
            effort: None,
            compatibility: None,
        },
    )
    .await
    .unwrap()
    else {
        panic!("a private authorization page");
    };
    assert_eq!(id.as_deref(), Some("approval-reply"));
    assert_eq!(target, extension.id);
    assert!(server.is_none());
    assert!(authorization_url.starts_with(&format!("{}/authorize?", stand_in.base)));

    let result = approved.await.unwrap().unwrap();
    assert_eq!(result["extension"], extension.id);
    assert_eq!(result["server"], Value::Null);
    assert_eq!(result["run"], run);
    assert!(result["note"].is_string());
    assert_eq!(result.as_object().unwrap().len(), 4);
    let listed = call(&state, "a", "list_extensions", &arguments(json!({})))
        .await
        .unwrap();
    let shown = listed["extensions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|package| package["id"] == extension.id)
        .unwrap();
    assert_eq!(
        shown["connector_sign_in"],
        json!({ "state": "signed_out", "waiting_run": run })
    );
    assert!(!listed.to_string().contains(&authorization_url));
    while let Ok(event) = events.try_recv() {
        assert!(!matches!(event, Event::ConnectorSignInStarted { .. }));
    }
    extensions::cancel_connector_sign_in(&state, &extension.id, None, Some(run))
        .await
        .unwrap();
    let told = crate::test_support::output_containing(&caller, "was cancelled");
    assert!(
        told.contains("sign_in_connector") && told.contains(&format!("run {run}")),
        "{told}"
    );
    assert!(!told.contains(&authorization_url), "{told}");
}

#[tokio::test]
async fn sign_in_refuses_a_connector_without_oauth_before_asking() {
    let (state, _dir) = shared_workspace_state("sign-in-without-oauth");
    let _caller = running(&state, "a");
    let package = connector_with_secret(&state, "remote").await;

    let error = call(
        &state,
        "a",
        "sign_in_connector",
        &arguments(json!({ "extension": package.id })),
    )
    .await
    .unwrap_err();
    assert!(
        error.to_string().contains("does not sign in with OAuth"),
        "{error:#}"
    );
    nobody_waits(&state).await;
}
