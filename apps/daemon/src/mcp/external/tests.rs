use super::{manage, restore};
use crate::mcp::test_support::peer_state;
use crate::protocol::{Event, RequestBody};
use crate::state::AppState;
use crate::test_support::{
    app_state, app_state_again, output_containing, running, test_question_set, ClosedPort,
    PATIENCE, TEST_KEY,
};
use serde_json::{json, Value};
use std::io;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const MCP_VERSION: &str = "2025-06-18";

struct Status {
    enabled: bool,
    address: Option<String>,
    configured_port: Option<u16>,
    unavailable_port: Option<u16>,
    tokens: Vec<crate::protocol::ExternalMcpToken>,
    secret: Option<String>,
}

impl Status {
    fn port(&self) -> u16 {
        self.address
            .as_deref()
            .expect("an enabled endpoint")
            .strip_prefix("http://127.0.0.1:")
            .and_then(|address| address.strip_suffix("/mcp"))
            .expect("an HTTP endpoint bound to IPv4 loopback")
            .parse()
            .expect("a port number")
    }
}

async fn settings(state: &Arc<AppState>, request: RequestBody) -> Status {
    let Event::ExternalMcpStatus {
        enabled,
        address,
        configured_port,
        unavailable_port,
        tokens,
        secret,
        ..
    } = manage(state, None, request).await.unwrap()
    else {
        panic!("an MCP settings reply");
    };
    Status {
        enabled,
        address,
        configured_port,
        unavailable_port,
        tokens,
        secret,
    }
}

async fn set_enabled(state: &Arc<AppState>, enabled: bool) -> Status {
    settings(state, RequestBody::SetExternalMcp { enabled }).await
}

fn change_port(port: u16) -> RequestBody {
    RequestBody::SetExternalMcpPort {
        port: port.try_into().unwrap(),
    }
}

async fn issue(state: &Arc<AppState>, name: &str) -> (String, String) {
    let status = settings(
        state,
        RequestBody::IssueExternalMcpToken { name: name.into() },
    )
    .await;
    let entry = status
        .tokens
        .iter()
        .find(|token| token.name == name)
        .unwrap();
    assert!(entry.last_used_at.is_none());
    let secret = status.secret.expect("a newly issued bearer token");
    assert_ne!(secret, entry.id);
    (entry.id.clone(), secret)
}

struct HttpReply {
    status: u16,
    headers: String,
    body: String,
}

impl HttpReply {
    fn result(&self) -> Value {
        assert_eq!(self.status, 200, "{}", self.body);
        let body: Value = serde_json::from_str(&self.body).expect("JSON-RPC response");
        assert_eq!(body["jsonrpc"], "2.0");
        assert_eq!(body["id"], 1);
        assert!(body.get("error").is_none(), "{body}");
        body["result"].clone()
    }
}

/// One complete HTTP request sent to the real loopback listener. Close the connection after
/// the reply so rejection tests can read both the status and the authentication challenge.
async fn post(
    port: u16,
    path: &str,
    host: &str,
    bearer: Option<&str>,
    extra_headers: &[&str],
    body: Value,
) -> io::Result<HttpReply> {
    let body = body.to_string();
    let mut head = format!(
        "POST {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\
         Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\n\
         MCP-Protocol-Version: {MCP_VERSION}\r\nContent-Length: {}\r\n",
        body.len()
    );
    if let Some(bearer) = bearer {
        head.push_str(&format!("Authorization: Bearer {bearer}\r\n"));
    }
    for line in extra_headers {
        head.push_str(line);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");

    tokio::time::timeout(PATIENCE, async {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await?;
        stream.write_all(head.as_bytes()).await?;
        stream.write_all(body.as_bytes()).await?;
        let mut response = String::new();
        stream.read_to_string(&mut response).await?;
        let (headers, body) = response.split_once("\r\n\r\n").expect("an HTTP response");
        let status = headers
            .split_whitespace()
            .nth(1)
            .expect("an HTTP status")
            .parse()
            .unwrap();
        Ok(HttpReply {
            status,
            headers: headers.to_ascii_lowercase(),
            body: body.to_owned(),
        })
    })
    .await
    .expect("the MCP HTTP response arrived")
}

fn request(method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })
}

async fn rpc(port: u16, token: &str, body: Value) -> HttpReply {
    post(
        port,
        "/mcp",
        &format!("127.0.0.1:{port}"),
        Some(token),
        &[],
        body,
    )
    .await
    .unwrap()
}

async fn initialize(port: u16, token: &str) {
    let hello = rpc(
        port,
        token,
        request(
            "initialize",
            json!({
                "protocolVersion": MCP_VERSION,
                "capabilities": {},
                "clientInfo": { "name": "test connector", "version": "1" },
            }),
        ),
    )
    .await
    .result();
    assert_eq!(hello["protocolVersion"], MCP_VERSION);
    assert_eq!(hello["serverInfo"]["name"], "octoboard");
    assert!(hello["capabilities"]["tools"].is_object());
    let initialized = rpc(
        port,
        token,
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    )
    .await;
    assert_eq!(initialized.status, 202, "{}", initialized.body);
}

async fn call(port: u16, token: &str, name: &str, arguments: Value) -> Value {
    rpc(
        port,
        token,
        request(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        ),
    )
    .await
    .result()
}

fn tool_error(result: Value) -> Value {
    assert_eq!(result["isError"], true, "{result}");
    serde_json::from_str(
        result["content"][0]["text"]
            .as_str()
            .expect("tool error text"),
    )
    .expect("a coded error")
}

fn tool_value(result: Value) -> Value {
    assert_ne!(result["isError"], true, "{result}");
    if let Some(structured) = result.get("structuredContent") {
        return structured.clone();
    }
    serde_json::from_str(result["content"][0]["text"].as_str().expect("tool text")).unwrap()
}

#[tokio::test]
async fn a_connector_discovers_user_tools_and_reads_and_messages_an_owned_session() {
    let (state, _dir) = peer_state("external-mcp-user");
    let live = running(&state, "mine");
    let port = set_enabled(&state, true).await.port();
    let (id, token) = issue(&state, "Connector").await;
    initialize(port, &token).await;

    let tools = rpc(port, &token, request("tools/list", json!({})))
        .await
        .result();
    let find = |name: &str| {
        tools["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["name"] == name)
    };
    for name in [
        "list_workspaces",
        "list_projects",
        "list_sessions",
        "open_session",
        "send_message",
        "get_session",
    ] {
        assert!(find(name).is_some(), "{name}");
    }
    assert!(find("issue_external_mcp_token").is_none());
    assert!(find("rename_external_mcp_token").is_none());
    let requests = tool_value(call(port, &token, "list_session_requests", json!({})).await);
    assert_eq!(requests["requests"], json!([]));
    let schema = &find("get_session").unwrap()["inputSchema"];
    assert!(schema["required"]
        .as_array()
        .unwrap()
        .contains(&json!("session")));
    assert_eq!(schema["properties"]["since"]["type"], "string");

    let record = tool_value(call(port, &token, "get_session", json!({ "session": "mine" })).await);
    assert_eq!(record["session"], "mine");
    assert_eq!(record["owner"], "starter");
    assert!(record.get("yours").is_none());
    let set = test_question_set("connector-question", "mine", 1);
    state.store.replace_question_set(&set).unwrap();
    state.publish_session_by_id("mine");
    let waiting = tool_value(
        call(
            port,
            &token,
            "get_session",
            json!({
                "session": "mine", "since": record["revision"]
            }),
        )
        .await,
    );
    assert_eq!(waiting["status"], "waiting_user");
    assert_eq!(waiting["pending_question_set"]["id"], set.id);
    assert_eq!(waiting["timed_out"], false);
    assert_ne!(waiting["revision"], record["revision"]);

    state.store.withdraw_question_set("mine").unwrap();
    state.publish_session_by_id("mine");
    let instruction = "Please check the release build";
    let sent = tool_value(
        call(
            port,
            &token,
            "send_message",
            json!({
                "session": "mine", "text": instruction
            }),
        )
        .await,
    );
    assert_eq!(sent["type"], "ack");
    let echoed = output_containing(&live, instruction);
    assert!(echoed.contains(instruction), "{echoed}");
    assert!(
        !echoed.contains("Instructions from") && !echoed.contains("Information from"),
        "{echoed}"
    );

    for (tool, args) in [
        ("issue_external_mcp_token", json!({ "name": "Forbidden" })),
        (
            "rename_external_mcp_token",
            json!({ "token_id": id, "name": "Forbidden" }),
        ),
        (
            "open_session",
            json!({ "workspace_id": "workspace-1", "type": "issue_external_mcp_token" }),
        ),
    ] {
        let refusal = call(port, &token, tool, args).await;
        assert_eq!(refusal["isError"], true, "{refusal}");
        assert!(
            refusal["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("Unknown tool or argument"),
            "{refusal}"
        );
    }
    let listed = settings(&state, RequestBody::GetExternalMcp).await;
    assert_eq!(listed.tokens.len(), 1);
    assert_eq!(listed.tokens[0].name, "Connector");
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn a_local_endpoint_checks_each_bearer_and_rejects_foreign_origins_and_hosts() {
    let (state, _dir) = app_state("external-mcp-admission");
    let port = set_enabled(&state, true).await.port();
    let (_, token) = issue(&state, "Connector").await;
    let made_up = format!("obmcp_{TEST_KEY}");
    let host = format!("localhost:{port}");
    let list = || request("tools/list", json!({}));
    for bearer in [None, Some(TEST_KEY), Some(made_up.as_str())] {
        let refused = post(port, "/mcp", &host, bearer, &[], list())
            .await
            .unwrap();
        assert_eq!(refused.status, 401);
        assert!(refused
            .headers
            .lines()
            .any(|line| line == "www-authenticate: bearer"));
    }
    for (path, host, extra) in [
        (
            "/mcp",
            host.as_str(),
            &["Origin: https://foreign.example"][..],
        ),
        ("/mcp", "foreign.example", &[][..]),
        ("/mcp?key=example", host.as_str(), &[][..]),
    ] {
        let refused = post(port, path, host, Some(&token), extra, list())
            .await
            .unwrap();
        assert_eq!(refused.status, 403, "{}", refused.body);
    }
    let repeated = format!("Authorization: Bearer {token}");
    let refused = post(port, "/mcp", &host, Some(&token), &[&repeated], list())
        .await
        .unwrap();
    assert_eq!(refused.status, 401);
    let accepted = post(port, "/mcp", &host, Some(&token), &[], list())
        .await
        .unwrap();
    assert!(accepted.result()["tools"].is_array());
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn tokens_are_shown_once_survive_restart_and_can_be_revoked_individually() {
    let (state, mut dir) = app_state("external-mcp-tokens");
    let initial = settings(&state, RequestBody::GetExternalMcp).await;
    assert!(!initial.enabled);
    assert!(initial.address.is_none());
    assert!(initial.tokens.is_empty());

    let (first_id, first) = issue(&state, "First").await;
    let (_, second) = issue(&state, "Second").await;
    assert_ne!(first, second);
    let port = set_enabled(&state, true).await.port();
    let ping = || request("ping", json!({}));
    assert_eq!(rpc(port, &first, ping()).await.status, 200);
    let current = settings(&state, RequestBody::GetExternalMcp).await;
    assert!(current.secret.is_none());
    let first_status = current
        .tokens
        .iter()
        .find(|token| token.id == first_id)
        .unwrap();
    assert!(first_status.last_used_at.is_some());

    let latest = settings(
        &state,
        RequestBody::RevokeExternalMcpToken { token_id: first_id },
    )
    .await;
    assert!(latest.secret.is_none());
    assert_eq!(latest.tokens.len(), 1);
    assert_eq!(latest.tokens[0].name, "Second");
    assert_eq!(rpc(port, &first, ping()).await.status, 401);
    assert_eq!(rpc(port, &second, ping()).await.status, 200);

    // Simulate a daemon restart without changing the stored switch. Wait for the listener's
    // shutdown to finish before the new daemon binds its saved address.
    state.request_shutdown();
    let listener = state
        .external_mcp
        .serving
        .lock()
        .await
        .local
        .take()
        .unwrap();
    listener.task.await.unwrap();
    drop(state);
    assert!(crate::test_support::closed_port::let_go(port));
    let restarted = app_state_again(&mut dir);
    restore(&restarted).await;
    assert_eq!(
        settings(&restarted, RequestBody::GetExternalMcp)
            .await
            .port(),
        port
    );
    assert_eq!(rpc(port, &second, ping()).await.status, 200);
    assert_eq!(rpc(port, &first, ping()).await.status, 401);

    let disabled = set_enabled(&restarted, false).await;
    assert!(!disabled.enabled);
    assert!(disabled.address.is_none());
    assert!(crate::test_support::closed_port::let_go(port));
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
}

#[tokio::test]
async fn renaming_a_used_token_keeps_its_credential_and_metadata() {
    let (state, _dir) = app_state("external-mcp-rename");
    let (id, token) = issue(&state, "Before").await;
    let (other_id, _) = issue(&state, "Other").await;
    let port = set_enabled(&state, true).await.port();
    let ping = || request("ping", json!({}));
    assert_eq!(rpc(port, &token, ping()).await.status, 200);
    let before = settings(&state, RequestBody::GetExternalMcp).await;
    let original = before.tokens.iter().find(|entry| entry.id == id).unwrap();
    assert!(original.last_used_at.is_some());

    let after = settings(
        &state,
        RequestBody::RenameExternalMcpToken {
            token_id: id.clone(),
            name: " After ".into(),
        },
    )
    .await;
    assert!(after.secret.is_none());
    assert_eq!(after.tokens.len(), 2);
    let renamed = after.tokens.iter().find(|entry| entry.id == id).unwrap();
    assert_eq!(renamed.name, "After");
    assert_eq!(renamed.created_at, original.created_at);
    assert_eq!(renamed.last_used_at, original.last_used_at);
    let other = after
        .tokens
        .iter()
        .find(|entry| entry.id == other_id)
        .unwrap();
    assert_eq!(other.name, "Other");
    assert_eq!(rpc(port, &token, ping()).await.status, 200);
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn an_occupied_saved_port_is_reported_without_a_connectable_address() {
    let (state, _dir) = app_state("external-mcp-port-taken");
    let other_listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = other_listener.local_addr().unwrap().port();
    state.store.set_external_mcp(false, Some(port)).unwrap();

    let refused = set_enabled(&state, true).await;
    assert!(refused.enabled);
    assert_eq!(refused.unavailable_port, Some(port));
    assert!(refused.address.is_none());

    drop(other_listener);
    assert!(crate::test_support::closed_port::let_go(port));
    let recovered = set_enabled(&state, true).await;
    assert!(recovered.enabled);
    assert_eq!(recovered.port(), port);
    assert!(recovered.unavailable_port.is_none());
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn changing_the_mcp_port_while_off_saves_it_without_starting_the_service() {
    let (state, _dir) = app_state("external-mcp-port-off");
    let destination = ClosedPort::new();
    assert!(settings(&state, RequestBody::GetExternalMcp)
        .await
        .configured_port
        .is_none());

    let saved = settings(&state, change_port(destination.port())).await;
    assert!(!saved.enabled);
    assert!(saved.address.is_none());
    assert_eq!(saved.configured_port, Some(destination.port()));
    assert!(crate::test_support::closed_port::let_go(destination.port()));
    assert!(TcpStream::connect(("127.0.0.1", destination.port()))
        .await
        .is_err());

    let enabled = set_enabled(&state, true).await;
    assert_eq!(enabled.port(), destination.port());
    let disabled = set_enabled(&state, false).await;
    assert_eq!(disabled.configured_port, Some(destination.port()));
}

#[tokio::test]
async fn changing_the_mcp_port_preserves_access_and_keeps_the_old_listener_on_conflict() {
    let (state, _dir) = app_state("external-mcp-port-change");
    let original = ClosedPort::new();
    settings(&state, change_port(original.port())).await;
    let (token_id, token) = issue(&state, "Connector").await;
    assert_eq!(set_enabled(&state, true).await.port(), original.port());

    let other_listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let occupied = other_listener.local_addr().unwrap().port();
    let err = manage(&state, None, change_port(occupied))
        .await
        .unwrap_err();
    let refused = serde_json::to_value(Event::from_error(None, &err)).unwrap();
    assert_eq!(
        refused["code"], "external_mcp_port_unavailable",
        "{refused}"
    );
    assert_eq!(refused["message"], "The local MCP port is unavailable.");

    let after_refusal = settings(&state, RequestBody::GetExternalMcp).await;
    assert!(after_refusal.enabled);
    assert_eq!(after_refusal.configured_port, Some(original.port()));
    assert_eq!(after_refusal.port(), original.port());
    let ping = || request("ping", json!({}));
    assert_eq!(rpc(original.port(), &token, ping()).await.status, 200);

    let destination = ClosedPort::new();
    let changed = settings(&state, change_port(destination.port())).await;
    assert!(changed.enabled);
    assert_eq!(changed.configured_port, Some(destination.port()));
    assert_eq!(changed.port(), destination.port());
    assert_eq!(changed.tokens[0].id, token_id);
    assert!(changed.secret.is_none());
    assert_eq!(rpc(destination.port(), &token, ping()).await.status, 200);
    assert!(crate::test_support::closed_port::let_go(original.port()));
    assert!(TcpStream::connect(("127.0.0.1", original.port()))
        .await
        .is_err());
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn changing_the_mcp_port_recovers_from_an_unavailable_saved_port() {
    let (state, _dir) = app_state("external-mcp-port-recovery");
    let original = ClosedPort::new();
    settings(&state, change_port(original.port())).await;
    let other_listener = std::net::TcpListener::bind(("127.0.0.1", original.port())).unwrap();

    let failed = set_enabled(&state, true).await;
    assert!(failed.enabled);
    assert!(failed.address.is_none());
    assert_eq!(failed.configured_port, Some(original.port()));
    assert_eq!(failed.unavailable_port, Some(original.port()));

    let destination = ClosedPort::new();
    let recovered = settings(&state, change_port(destination.port())).await;
    assert!(recovered.enabled);
    assert_eq!(recovered.port(), destination.port());
    assert!(recovered.unavailable_port.is_none());
    set_enabled(&state, false).await;
    drop(other_listener);
}

#[tokio::test]
async fn opening_either_session_kind_as_the_user_returns_the_launch_failure() {
    use crate::protocol::{AgentId, Origin, Role, SessionKind, SessionStatus};
    use crate::test_support::workspace_with_project_and_accounts;

    // The launch refuses these fixture paths before it can run an agent binary.
    let (state, dir) = workspace_with_project_and_accounts("external-mcp-launch");
    let port = set_enabled(&state, true).await.port();
    let (_, token) = issue(&state, "Connector").await;

    for (project, kind, path) in [
        (None, SessionKind::Hub, dir.join("no-such-workdir")),
        (
            Some("project-1"),
            SessionKind::Project,
            dir.join("no-such-project"),
        ),
    ] {
        let mut events = state.subscribe();
        let refused = tool_error(
            call(
                port,
                &token,
                "open_session",
                json!({
                    "workspace_id": "workspace-1",
                    "project_id": project,
                    "agent": AgentId::TEST,
                    "account": "default",
                    "title": "From a connector",
                    "task": "Start the review"
                }),
            )
            .await,
        );
        assert_eq!(refused["type"], "error");
        assert_eq!(refused["code"], "directory_unreachable", "{refused}");
        assert_eq!(refused["params"]["path"], path.to_string_lossy().as_ref());
        let mut deleted = Vec::new();
        let mut starting = None;
        for event in std::iter::from_fn(|| events.try_recv().ok()) {
            match event {
                Event::SessionUpserted { session } if session.status == SessionStatus::Starting => {
                    starting = Some(session);
                }
                Event::SessionDeleted { session } => deleted.push(session),
                _ => {}
            }
        }
        let started = starting.expect("the user's starting session was published");
        assert_eq!(started.origin, Origin::User);
        assert_eq!(started.role, Role::Coordinator);
        assert_eq!(started.kind, kind);
        assert_eq!(started.project_id.as_deref(), project);
        assert!(started.bound_to.is_none());
        assert!(started.account_id.is_none());
        assert!(deleted.contains(&started.id));
        assert!(state.store.get_session(&started.id).unwrap().is_none());
    }
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn model_listing_and_account_switch_accept_the_default_account_alias() {
    use crate::protocol::{AgentId, SessionKind};
    use crate::test_support::{bare_session, offer_models, workspace_with_project_and_accounts};

    let (state, _dir) = workspace_with_project_and_accounts("external-mcp-default-account");
    offer_models(&state, AgentId::TEST, &[("test-model", &[])]);
    state
        .store
        .insert_session(&bare_session("already-on-default", SessionKind::Hub))
        .unwrap();
    let port = set_enabled(&state, true).await.port();
    let (_, token) = issue(&state, "Connector").await;
    let models = tool_value(
        call(
            port,
            &token,
            "list_agent_models",
            json!({ "agent": AgentId::TEST, "account": "default" }),
        )
        .await,
    );
    assert_eq!(models["type"], "agent_models");
    assert_eq!(models["account"], Value::Null);
    assert_eq!(models["models"][0]["id"], "test-model");

    // The default account resolves to the account already in use, so the switch needs no launch.
    let refused = tool_error(
        call(
            port,
            &token,
            "switch_session_account",
            json!({ "session": "already-on-default", "account": "default" }),
        )
        .await,
    );
    assert_eq!(refused["code"], "session_already_on_account", "{refused}");
    assert_eq!(refused["params"]["session"], "already-on-default");
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn workspace_and_project_reads_supply_account_settings_for_their_updates() {
    use crate::protocol::{AgentId, ProjectAccount};
    use crate::test_support::workspace_with_project_and_accounts;

    let (state, _dir) = workspace_with_project_and_accounts("external-mcp-settings-round-trip");
    let mut workspace = state.store.require_workspace("workspace-1").unwrap();
    std::fs::create_dir(&workspace.workdir).unwrap();
    *workspace.accounts.get_mut(AgentId::CLAUDE) = Some("claude-a".into());
    workspace.hub_session_prompt = Some("Report the result when the work is done.".into());
    state.store.update_workspace(&workspace).unwrap();

    let mut project = state.store.require_project("project-1").unwrap();
    std::fs::create_dir(&project.path).unwrap();
    *project.accounts.get_mut(AgentId::CODEX) = ProjectAccount::Default;
    *project.accounts.get_mut(AgentId::GROK) = ProjectAccount::Account {
        id: "grok-a".into(),
    };
    state.store.update_project(&project).unwrap();
    let port = set_enabled(&state, true).await.port();
    let (_, token) = issue(&state, "Connector").await;
    let get_workspace = || async {
        tool_value(
            call(
                port,
                &token,
                "get_workspace",
                json!({ "workspace": "workspace-1" }),
            )
            .await,
        )
    };
    let get_project = || async {
        tool_value(
            call(
                port,
                &token,
                "get_project",
                json!({ "project": "project-1" }),
            )
            .await,
        )
    };

    let workspace = get_workspace().await;
    assert_eq!(workspace["accounts"]["claude"], "claude-a");
    assert_eq!(workspace["accounts"].get("codex"), Some(&Value::Null));
    assert_eq!(
        workspace["hub_session_prompt"],
        "Report the result when the work is done."
    );
    let updated = tool_value(
        call(
            port,
            &token,
            "update_workspace",
            json!({
                "workspace": workspace["workspace"],
                "base_versions": workspace["versions"],
                "name": "Renamed workspace",
                "accounts": workspace["accounts"],
                "hub_session_prompt": workspace["hub_session_prompt"],
            }),
        )
        .await,
    );
    assert_eq!(updated["type"], "ack");
    let reread = get_workspace().await;
    assert_eq!(reread["name"], "Renamed workspace");
    assert_eq!(reread["accounts"], workspace["accounts"]);
    assert_eq!(
        reread["hub_session_prompt"],
        workspace["hub_session_prompt"]
    );

    let project = get_project().await;
    assert_eq!(project["accounts"]["claude"], json!({ "kind": "inherit" }));
    assert_eq!(project["accounts"]["codex"], json!({ "kind": "default" }));
    assert_eq!(
        project["accounts"]["grok"],
        json!({ "kind": "account", "id": "grok-a" })
    );
    let updated = tool_value(
        call(
            port,
            &token,
            "update_project",
            json!({
                "project": project["project"],
                "base_versions": project["versions"],
                "name": "Renamed project",
                "accounts": project["accounts"],
            }),
        )
        .await,
    );
    assert_eq!(updated["type"], "ack");
    let reread = get_project().await;
    assert_eq!(reread["name"], "Renamed project");
    assert_eq!(reread["accounts"], project["accounts"]);
    set_enabled(&state, false).await;
}

#[test]
fn a_git_refresh_reply_removes_url_credentials_from_its_error() {
    use crate::protocol::{GitActivity, GitStatus};

    let reply = super::tools::reply_value(Event::ProjectGitRechecked {
        id: None,
        status: Some(GitStatus {
            project: "project-1".into(),
            repository: true,
            branch: Some("main".into()),
            detached: false,
            upstream: Some("origin/main".into()),
            ahead: 0,
            behind: 0,
            activity: GitActivity::Idle,
            error: Some(
                "fatal: unable to access 'https://fixture-user:fixture-password@example.test/repo.git/': The requested URL returned error: 403"
                    .into(),
            ),
            error_code: None,
        }),
    })
    .unwrap();
    assert_eq!(reply["type"], "project_git_rechecked");
    assert_eq!(reply["status"]["branch"], "main");
    assert_eq!(
        reply["status"]["error"],
        "fatal: unable to access 'https://example.test/repo.git/': The requested URL returned error: 403"
    );
    assert!(!reply.to_string().contains("fixture-password"));
}

mod internet;

#[test]
fn external_project_updates_accept_settings_but_do_not_accept_directory_changes() {
    use crate::test_support::host_path;

    let known = |args: Value| {
        super::catalogue::known_arguments("update_project", args.as_object().unwrap())
    };

    assert!(known(json!({
        "project": "project-1",
        "name": "Renamed project",
        "base_versions": { "name": 1 },
    })));
    assert!(!known(json!({
        "project": "project-1",
        "path": host_path("/projects/new"),
    })));
    assert!(!known(json!({
        "project": "project-1",
        "move_from": host_path("/projects/old"),
    })));
    assert!(!known(json!({
        "project": "project-1",
        "migration_check": "empty",
    })));
}

#[tokio::test]
async fn external_mcp_can_answer_a_listed_project_migration_request_only_once() {
    use crate::mcp::dispatch;
    use crate::mcp::test_support::{arguments, hub_session, wait_for_request};
    use crate::test_support::workspace_with_project_and_accounts;
    use std::path::PathBuf;

    let (state, dir) = workspace_with_project_and_accounts("external-mcp-migration-approval");
    let project = state.store.require_project("project-1").unwrap();
    let source = PathBuf::from(&project.path);
    let destination = dir.join("destination");
    std::fs::create_dir(&source).unwrap();
    std::fs::write(source.join("keep.txt"), "preserve").unwrap();
    state.store.insert_session(&hub_session("a")).unwrap();
    let _live = running(&state, "a");

    let port = set_enabled(&state, true).await.port();
    let (_, token) = issue(&state, "Connector").await;
    initialize(port, &token).await;
    let list =
        || async { tool_value(call(port, &token, "list_session_requests", json!({})).await) };
    assert_eq!(list().await["requests"], json!([]));

    for approve in [false, true] {
        let waiting = {
            let state = state.clone();
            let input = arguments(json!({ "project": project.id, "path": destination }));
            tokio::spawn(
                async move { dispatch::call(&state, "a", "migrate_project", &input).await },
            )
        };
        wait_for_request(&state, "a").await;
        let pending = list().await;
        let requests = pending["requests"].as_array().unwrap();
        assert_eq!(requests.len(), 1);
        let asked = &requests[0];
        assert_eq!(asked["action"], "migrate_project");
        assert_eq!(asked["project"], project.id);
        assert_eq!(asked["session"], "a");
        assert_eq!(
            asked["migration"],
            json!({
                "source": source,
                "destination": destination,
                "check": "missing",
            })
        );
        let id = asked["request_id"].as_str().expect("a request ID");
        assert!(source.is_dir());
        assert!(!destination.try_exists().unwrap());

        let answered = tool_value(
            call(
                port,
                &token,
                "answer_session_request",
                json!({ "request_id": id, "approve": approve }),
            )
            .await,
        );
        assert_eq!(answered["type"], "ack");
        let result = waiting.await.unwrap();
        if approve {
            assert_eq!(
                result.unwrap()["path"],
                destination.to_string_lossy().as_ref()
            );
        } else {
            assert!(result.unwrap_err().to_string().contains("user refused"));
        }

        let replay = tool_error(
            call(
                port,
                &token,
                "answer_session_request",
                json!({ "request_id": id, "approve": true }),
            )
            .await,
        );
        assert_eq!(replay["code"], "session_request_answered", "{replay}");
        assert_eq!(list().await["requests"], json!([]));
        if approve {
            assert!(!source.try_exists().unwrap());
            assert_eq!(
                std::fs::read_to_string(destination.join("keep.txt")).unwrap(),
                "preserve",
            );
            assert_eq!(
                state.store.require_project(&project.id).unwrap().path,
                destination.to_string_lossy(),
            );
        } else {
            assert!(source.is_dir());
            assert!(!destination.try_exists().unwrap());
            assert_eq!(
                state.store.require_project(&project.id).unwrap().path,
                project.path
            );
        }
    }

    set_enabled(&state, false).await;
}
