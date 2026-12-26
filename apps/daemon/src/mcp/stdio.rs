//! `octoboardd mcp` — the MCP server each adapter registers as a `command`-type server, one child
//! process per session.
//!
//! It owns no state of its own but which catalogue it announces. That comes from [`tools_offered`]
//! for the kind, binding and memory setting it was launched with, and follows the binding as the
//! daemon reports it with every answer: a session whose binding changes while it runs has its
//! agent told the tool list changed (`notifications/tools/list_changed`), for an agent that reads
//! it again on that. The daemon checks every call against the binding as it stands either way.
//! Every call is forwarded to the running daemon, which is where the sessions and the store
//! actually are. The session's identity travels in argv rather than in the environment: Claude
//! Code and Grok do export a session id to an MCP child, but Codex exports nothing, and Grok's
//! `{{session_id}}` templating does not work — argv is the one route all three agree on, and the
//! daemon is the one assigning the id anyway.
//!
//! The token says which session a call is for, and is issued only to the child the daemon
//! launched, so the MCP surface is not reachable by any local process that happens to guess the
//! port; the key is what every connection to the daemon has to carry, and it is read from the
//! session's key file, never from arguments.
//!
//! **Stdout belongs to the MCP protocol alone.** Nothing else may be written to it, which is why
//! this mode installs no tracing subscriber and reports its own failures on stderr.

use std::borrow::Cow;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ProtocolVersion, ServerCapabilities, ServerConfig,
    Tool,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt};
use serde_json::{json, Value};

use crate::protocol::SessionKind;
use crate::session_tools::catalogue::{
    tool_by_name, tools_offered, SERVER_KEY, WITHDRAWN_ON_CANCEL,
};
use crate::session_tools::CALL_TIMEOUT;

/// Runs the server until the agent closes the connection.
pub fn run(
    session: String,
    (kind, workspace_tools): (SessionKind, bool),
    worker: bool,
    memory: bool,
    port: u16,
    key_file: &Path,
    token: String,
) -> anyhow::Result<()> {
    // A key file that cannot be read is a key the daemon refuses, which every call then reports
    // as the daemon does.
    let key = crate::key_file::read(key_file).unwrap_or_default();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async move {
        let server = OctoboardMcp {
            session: Arc::new(session),
            kind,
            workspace_tools,
            worker: Arc::new(AtomicBool::new(worker)),
            listing_told: Arc::new(AtomicBool::new(false)),
            memory,
            port,
            key: Arc::new(key),
            token: Arc::new(token),
        };
        let running = server.serve(rmcp::transport::stdio()).await?;
        running.waiting().await?;
        Ok(())
    })
}

#[derive(Clone)]
struct OctoboardMcp {
    /// Named only in what the model is told when the daemon cannot be reached. The daemon
    /// resolves the session from the token, so a child that rewrote this argument still cannot act
    /// on a session other than its own.
    session: Arc<String>,
    kind: SessionKind,
    workspace_tools: bool,
    /// Whether the session is a worker, which decides the catalogue along with the kind: the
    /// launch argument at first, then what the daemon's latest answer said.
    worker: Arc<AtomicBool>,
    /// Whether the daemon has been told that a listing of the tools was answered
    /// ([`Self::tell_tools_listed`]).
    listing_told: Arc<AtomicBool>,
    /// Whether Octoboard's memory was on at the session's launch (`--memory`), which decides
    /// whether the memory tools are announced. A memory tool called anyway is forwarded, and the
    /// daemon refuses it while the setting is off at the time of the call.
    memory: bool,
    port: u16,
    /// The daemon's key, which every connection to it has to carry; the token only says which
    /// session a call is for.
    key: Arc<String>,
    token: Arc<String>,
}

impl OctoboardMcp {
    /// The tools this server announces: the catalogue for its kind, its binding as it now stands
    /// and the memory setting it was launched with.
    fn announced_tools(&self) -> Vec<Tool> {
        tools_offered(self.kind, self.worker.load(Ordering::Relaxed), self.memory)
            .into_iter()
            .map(|tool| {
                Tool::new(
                    tool.name,
                    tool.description,
                    (tool.schema)()
                        .as_object()
                        .cloned()
                        .expect("every tool schema is a JSON object"),
                )
            })
            .collect()
    }
}

impl ServerHandler for OctoboardMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_tool_list_changed()
                .build(),
        )
        .with_server_info(
            Implementation::new(SERVER_KEY, env!("CARGO_PKG_VERSION")).with_title("Octoboard"),
        )
    }

    /// Up to the last version with an `initialize` handshake. A newer client then falls back to
    /// it, rather than taking the stateless lifecycle, where the tool-list-changed notice above
    /// would have to travel over `subscriptions/listen`, which this server does not serve.
    fn supported_protocol_versions(&self) -> Cow<'static, [ProtocolVersion]> {
        Cow::Borrowed(ProtocolVersion::known_up_to(
            &ProtocolVersion::LATEST_WITH_INITIALIZE,
        ))
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        self.tell_tools_listed();
        Ok(ListToolsResult::with_all_items(self.announced_tools()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        // A name outside every catalogue this kind has is a protocol-level mistake rather than a
        // tool that failed, so it does not come back as a tool result the model is invited to
        // retry. A name that is only in the other binding's catalogue is forwarded: the binding
        // may have changed since this child last heard of it (a release, or a bind, that the
        // session learns of from a notice), and the daemon, which refuses what the session cannot
        // call, answers with the binding as it stands.
        let current = super::legacy::current_name(&request.name);
        if !self.is_known_tool(current) {
            return Err(ErrorData::invalid_params(
                format!("`{}` is not a tool this session can call", request.name),
                None,
            ));
        }

        let body = serde_json::to_vec(&json!({
            "tool": request.name,
            "workspace_tools": self.workspace_tools,
            "arguments": Value::Object(request.arguments.unwrap_or_default()),
        }))
        .map_err(|err| ErrorData::internal_error(err.to_string(), None))?;
        let path = format!("/mcp/{}", self.token);
        // Only the calls in `WITHDRAWN_ON_CANCEL` are withdrawn when cancelled: those waiting for
        // the user's answer. The daemon runs any other call to its end whatever becomes of its
        // connection, so that connection is left to carry the answer.
        let cancelled = async {
            if WITHDRAWN_ON_CANCEL.contains(&current) {
                context.ct.cancelled().await;
            } else {
                std::future::pending::<()>().await;
            }
        };
        let response = match forward_until(self.port, self.key.clone(), path, body, cancelled).await
        {
            Forwarded::Answered(response) => response,
            Forwarded::Cancelled => {
                return Ok(CallToolResult::error(vec![ContentBlock::text(
                    "The call was cancelled.",
                )])
                .into())
            }
        };

        let result = match response {
            Ok(body) => {
                if self.follow_capability(&body) {
                    // Best effort: an agent that ignores it still has every call checked by the
                    // daemon against the binding as it stands.
                    let _ = context.peer.notify_tool_list_changed().await;
                }
                read_outcome(&body)
            }
            // Octoboard itself being unreachable is the model's problem to work around, not a
            // protocol error: it should be able to say so to the user rather than have the call
            // fail opaquely.
            Err(err) => CallToolResult::error(vec![ContentBlock::text(failure_message(
                &self.session,
                &err,
            ))]),
        };
        Ok(result.into())
    }
}

impl OctoboardMcp {
    /// Tells the daemon that a listing of the tools is being answered, once: a launch whose
    /// agent offers Octoboard's tools to its model only from then on holds its first message for
    /// it. Off the answer, which does not wait for it, and best effort: a daemon that cannot be
    /// reached holds the message for its bound and no longer.
    fn tell_tools_listed(&self) {
        if self.listing_told.swap(true, Ordering::Relaxed) {
            return;
        }
        let (port, key) = (self.port, self.key.clone());
        let path = format!("/mcp/{}", self.token);
        tokio::spawn(async move {
            let body = br#"{"listed":true}"#.to_vec();
            let _ = forward_until(port, key, path, body, std::future::pending::<()>()).await;
        });
    }

    /// Whether `name` is a tool of this kind's catalogue for either capability. Only a project
    /// session's capability changes while it runs; for any other kind the two are the same.
    fn is_known_tool(&self, name: &str) -> bool {
        [true, false]
            .into_iter()
            .any(|worker| tool_by_name(self.kind, worker, name).is_some())
    }

    /// Takes the capability the daemon's answer reports, and says whether it changed the
    /// catalogue.
    fn follow_capability(&self, body: &[u8]) -> bool {
        let Some(worker) = serde_json::from_slice::<Value>(body)
            .ok()
            .and_then(|outcome| outcome.get("worker").and_then(Value::as_bool))
        else {
            return false;
        };
        self.kind == SessionKind::Project && self.worker.swap(worker, Ordering::Relaxed) != worker
    }
}

/// What became of a call forwarded to the daemon.
enum Forwarded {
    Answered(std::io::Result<Vec<u8>>),
    /// The agent cancelled the call, and the connection carrying it was closed.
    Cancelled,
}

/// Forwards one call to the daemon and waits for its answer, unless `cancelled` completes first —
/// for a call the agent cancels (`notifications/cancelled`, which cancels the call's context). A
/// cancelled call's connection is shut down rather than left to finish: that is how the daemon
/// learns the call is gone.
async fn forward_until(
    port: u16,
    key: Arc<String>,
    path: String,
    body: Vec<u8>,
    cancelled: impl std::future::Future<Output = ()>,
) -> Forwarded {
    tokio::pin!(cancelled);
    // The loopback client is blocking: the connect as well as the exchange, which can take minutes.
    let connecting =
        tokio::task::spawn_blocking(move || crate::loopback::connect(port, CALL_TIMEOUT));
    let stream = tokio::select! {
        connected = connecting => match connected {
            Ok(Ok(connected)) => Arc::new(connected),
            Ok(Err(err)) => return Forwarded::Answered(Err(err)),
            Err(err) => return Forwarded::Answered(Err(std::io::Error::other(err.to_string()))),
        },
        // Nothing has reached the daemon yet; a connection made after this is dropped unused.
        () = &mut cancelled => return Forwarded::Cancelled,
    };
    let exchanging = stream.clone();
    let exchange = tokio::task::spawn_blocking(move || {
        crate::loopback::exchange(&exchanging, port, &key, &path, &body)
    });
    tokio::select! {
        answered = exchange => Forwarded::Answered(answered.unwrap_or_else(|err| {
            Err(std::io::Error::other(err.to_string()))
        })),
        () = &mut cancelled => {
            // Through the handle the connection was made on, which the exchange's thread may be
            // blocked on: on Windows a duplicate of it (`try_clone`) can refuse the shutdown as
            // not connected (`WSAENOTCONN`) and send nothing, which leaves the daemon waiting.
            let _ = stream.shutdown(std::net::Shutdown::Both);
            Forwarded::Cancelled
        }
    }
}

/// What the model is told when a forwarded call failed before the daemon answered, or was answered
/// with an error status (a wrong key or an unreadable request, or a fault in the daemon; not a
/// tool's own refusal, which is an answer). A call that ran out of time is not one the daemon could
/// not be reached for: a read or write timeout surfaces as `TimedOut` or, on the platforms where it
/// is the socket's own error, `WouldBlock`. An empty or status-less response is one the daemon may
/// have acted on before it broke off.
fn failure_message(session: &str, err: &std::io::Error) -> String {
    use std::io::ErrorKind;
    if crate::loopback::is_no_daemon(err) {
        return format!(
            "Octoboard could not be reached for session {session}: no daemon is running."
        );
    }
    if crate::loopback::is_daemon_lost(err) {
        return format!(
            "Octoboard was lost while it handled the call for session {session}; the call may \
             have run."
        );
    }
    if let Some(status) = crate::loopback::error_status(err) {
        return format!(
            "Octoboard {} the call for session {session} (HTTP {status}).",
            crate::loopback::status_verb(status)
        );
    }
    match err.kind() {
        ErrorKind::InvalidData => format!(
            "Octoboard answered with something unreadable for session {session}; the call may \
             have run."
        ),
        ErrorKind::TimedOut | ErrorKind::WouldBlock => format!(
            "Octoboard did not answer for session {session} within {} seconds. The call may still \
             finish in Octoboard: check what it was to do before calling again.",
            CALL_TIMEOUT.as_secs()
        ),
        _ => format!("Octoboard could not be reached for session {session}: {err}"),
    }
}

/// Turns the daemon's answer into a tool result. A refusal comes back as an error *result* rather
/// than a protocol error, so the model reads the reason and can act on it — "this session is
/// waiting for the user" is advice, not a malfunction.
fn read_outcome(body: &[u8]) -> CallToolResult {
    let outcome: Value = match serde_json::from_slice(body) {
        Ok(value) => value,
        Err(err) => {
            return CallToolResult::error(vec![ContentBlock::text(format!(
                "Octoboard returned something unreadable: {err}"
            ))])
        }
    };
    if outcome.get("ok").and_then(Value::as_bool) == Some(true) {
        match outcome.get("result") {
            Some(result) if result.is_object() => CallToolResult::structured(result.clone()),
            // A tool with nothing to return still has to say it worked.
            _ => CallToolResult::success(vec![ContentBlock::text("Done.")]),
        }
    } else {
        let message = outcome
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Octoboard refused the call without saying why");
        CallToolResult::error(vec![ContentBlock::text(message.to_string())])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_structured_result_comes_through_as_structured_content() {
        let result = read_outcome(br#"{"ok":true,"result":{"session":"s-1"}}"#);
        assert_eq!(result.is_error, Some(false));
        assert_eq!(result.structured_content.unwrap()["session"], "s-1");
    }

    /// A refusal has to reach the model as a readable reason it can act on, not as a protocol
    /// failure: "this session is waiting for the user" is the hub session's cue to leave it
    /// alone.
    #[test]
    fn a_refusal_becomes_an_error_result_carrying_the_reason() {
        let result = read_outcome(br#"{"ok":false,"error":"this session is waiting for you"}"#);
        assert_eq!(result.is_error, Some(true));
        assert!(format!("{:?}", result.content).contains("waiting for you"));
    }

    /// A call the agent cancels has its connection closed at once, which is the only way the
    /// daemon learns of the cancellation; the daemon's side here never answers.
    #[tokio::test]
    async fn a_cancelled_call_closes_its_connection_to_the_daemon() {
        use tokio::io::AsyncReadExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (cancel, cancelled) = tokio::sync::oneshot::channel::<()>();
        let call = tokio::spawn(forward_until(
            port,
            Arc::new("k".to_string()),
            "/mcp/token".to_string(),
            b"{}".to_vec(),
            async {
                let _ = cancelled.await;
            },
        ));
        let mut daemon_side = crate::test_support::accepted_past_probes(&listener).await;
        let mut request = vec![0u8; 1024];
        let read = daemon_side.read(&mut request).await.unwrap();
        assert!(read > 0, "the call was sent");
        assert!(request.starts_with(b"POST /mcp/token?key=k HTTP/1.1\r\n"));

        cancel.send(()).unwrap();
        assert!(matches!(call.await.unwrap(), Forwarded::Cancelled));
        let mut rest = Vec::new();
        tokio::time::timeout(
            crate::test_support::PATIENCE,
            daemon_side.read_to_end(&mut rest),
        )
        .await
        .expect("the connection is closed rather than left open")
        .unwrap();
    }

    /// A timeout must not read as the daemon being unreachable: on macOS it surfaces as
    /// "Resource temporarily unavailable".
    #[test]
    fn a_timed_out_call_is_not_reported_as_unreachable() {
        use std::io::{Error, ErrorKind};

        for kind in [ErrorKind::TimedOut, ErrorKind::WouldBlock] {
            let message = failure_message("s-1", &Error::from(kind));
            assert!(message.contains("did not answer"), "{message}");
            assert!(message.contains("may still finish"), "{message}");
            assert!(!message.contains("could not be reached"), "{message}");
        }
        let refused = failure_message("s-1", &Error::from(ErrorKind::ConnectionRefused));
        assert!(refused.contains("could not be reached for session s-1"));
    }

    /// What forwarding a call fails with when a daemon answers it with `response` and hangs up.
    async fn forward_failure(response: &'static [u8]) -> std::io::Error {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let mut daemon_side = crate::test_support::accepted_past_probes(&listener).await;
            let mut request = vec![0u8; 1024];
            let _ = daemon_side.read(&mut request).await.unwrap();
            daemon_side.write_all(response).await.unwrap();
            // Hang up cleanly: closing with the request's body unread would reset the connection
            // under the answer.
            daemon_side.shutdown().await.unwrap();
            let mut rest = Vec::new();
            daemon_side.read_to_end(&mut rest).await.ok();
        });
        let forwarded = forward_until(
            port,
            Arc::new("k".to_string()),
            "/mcp/token".to_string(),
            b"{}".to_vec(),
            std::future::pending(),
        )
        .await;
        let Forwarded::Answered(Err(err)) = forwarded else {
            panic!("the answer is an error");
        };
        err
    }

    /// A daemon that answers with a refusal (401 for a wrong key) is not an unreadable answer and
    /// not an unreachable daemon: the model is told the call was refused, with the status.
    #[tokio::test]
    async fn a_refused_call_is_reported_as_refused_not_as_unreadable() {
        let err = forward_failure(
            b"HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\nmissing or wrong key",
        )
        .await;
        let message = failure_message("s-1", &err);
        assert!(message.contains("refused the call"), "{message}");
        assert!(message.contains("401"), "{message}");
    }

    /// A holder with no daemon, or one that lost the daemon with the call in flight, is told apart
    /// from a daemon that failed: the first says nothing ran, the second that the call may have.
    #[tokio::test]
    async fn a_holder_without_a_daemon_or_that_lost_it_is_reported_as_that() {
        let message = failure_message(
            "s-1",
            &forward_failure(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n")
                .await,
        );
        assert!(message.contains("no daemon is running"), "{message}");
        assert!(!message.contains("failed the call"), "{message}");

        let message = failure_message(
            "s-1",
            &forward_failure(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n").await,
        );
        assert!(message.contains("was lost while it handled"), "{message}");
        assert!(message.contains("may have run"), "{message}");
        assert!(!message.contains("failed the call"), "{message}");
    }

    /// A daemon that fails while handling the call did not refuse it: the model is told the call
    /// failed, with the status.
    #[tokio::test]
    async fn a_failed_call_is_reported_as_failed_not_as_refused() {
        let err =
            forward_failure(b"HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n")
                .await;
        let message = failure_message("s-1", &err);
        assert!(message.contains("failed the call"), "{message}");
        assert!(message.contains("500"), "{message}");
        assert!(!message.contains("refused"), "{message}");
    }

    /// A response that breaks off before it says anything is no unreachable daemon: it was
    /// reached, and may have acted on the call.
    #[tokio::test]
    async fn an_empty_response_is_reported_as_unreadable_not_as_unreachable() {
        let message = failure_message("s-1", &forward_failure(b"").await);
        assert!(
            message.contains("something unreadable for session s-1"),
            "{message}"
        );
        assert!(message.contains("may have run"), "{message}");
        assert!(!message.contains("could not be reached"), "{message}");
    }

    fn server(kind: SessionKind, worker: bool) -> OctoboardMcp {
        OctoboardMcp {
            session: Arc::new("s-1".to_string()),
            kind,
            workspace_tools: true,
            worker: Arc::new(AtomicBool::new(worker)),
            listing_told: Arc::new(AtomicBool::new(false)),
            memory: false,
            port: 0,
            key: Arc::new("k".to_string()),
            token: Arc::new("t".to_string()),
        }
    }

    /// The catalogue follows the capability each answer reports, and only a change of it is one
    /// the agent is told of; a hub session's never changes.
    #[test]
    fn the_catalogue_follows_the_capability_the_daemon_reports() {
        let project = server(SessionKind::Project, false);
        let worker = br#"{"ok":true,"result":{},"worker":true}"#;
        assert!(project.follow_capability(worker));
        assert!(!project.follow_capability(worker));
        assert!(project.worker.load(Ordering::Relaxed));
        assert!(!project.follow_capability(br#"{"ok":false,"error":"x"}"#));
        assert!(!server(SessionKind::Hub, false).follow_capability(worker));
    }

    /// A session released from its owner is told of tools its child's catalogue does not have yet,
    /// and following that notice has to reach the daemon, whose answer then updates the catalogue;
    /// a name no catalogue of the kind has stays a protocol error.
    #[test]
    fn a_tool_of_the_other_capability_is_forwarded_but_an_unknown_one_is_not() {
        for worker in [true, false] {
            let project = server(SessionKind::Project, worker);
            assert!(project.is_known_tool("report"));
            assert!(project.is_known_tool("open_session"));
            assert!(!project.is_known_tool("no_such_tool"));
        }
        assert!(!server(SessionKind::Hub, false).is_known_tool("report"));
    }

    /// The memory tools are announced exactly when the server was launched with `--memory`, for
    /// either kind of session.
    #[test]
    fn the_memory_tools_are_announced_only_with_memory_on() {
        for kind in [SessionKind::Hub, SessionKind::Project] {
            for memory in [false, true] {
                let announced: Vec<String> = OctoboardMcp {
                    memory,
                    ..server(kind, false)
                }
                .announced_tools()
                .into_iter()
                .map(|tool| tool.name.to_string())
                .collect();
                for name in crate::session_tools::catalogue::MEMORY_TOOLS {
                    assert_eq!(
                        announced.iter().any(|tool| tool == name),
                        memory,
                        "{kind:?} {name} with memory {memory}"
                    );
                }
            }
        }
    }

    #[test]
    fn an_unreadable_answer_is_an_error_result_rather_than_a_panic() {
        let result = read_outcome(b"not json");
        assert_eq!(result.is_error, Some(true));
    }

    /// Answering the agent's `tools/list` tells the daemon so, with the body
    /// `{"listed":true}` posted under the session's token (`POST /mcp/:token`): what a launch
    /// that waits for the listing holds its first message for.
    #[tokio::test]
    async fn answering_a_tool_listing_tells_the_daemon() {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mcp = OctoboardMcp {
            port: listener.local_addr().unwrap().port(),
            ..server(SessionKind::Project, false)
        };
        let (agent_side, server_side) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move {
            if let Ok(running) = mcp.serve(server_side).await {
                let _ = running.waiting().await;
            }
        });
        let (agent_reads, mut agent_writes) = tokio::io::split(agent_side);
        let mut agent_reads = BufReader::new(agent_reads).lines();
        let line = |value: Value| format!("{value}\n");
        agent_writes
            .write_all(
                line(json!({
                    "jsonrpc": "2.0", "id": 1, "method": "initialize",
                    "params": {
                        "protocolVersion": "2024-11-05",
                        "capabilities": {},
                        "clientInfo": {"name": "agent", "version": "0"},
                    },
                }))
                .as_bytes(),
            )
            .await
            .unwrap();
        agent_reads.next_line().await.unwrap().expect("initialized");
        let initialized = line(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));
        agent_writes
            .write_all(initialized.as_bytes())
            .await
            .unwrap();
        let list = line(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}));
        agent_writes.write_all(list.as_bytes()).await.unwrap();
        let answer = agent_reads.next_line().await.unwrap().expect("listed");
        assert!(answer.contains("\"tools\""), "{answer}");

        let mut daemon_side = crate::test_support::accepted_past_probes(&listener).await;
        let mut request = Vec::new();
        let body = br#"{"listed":true}"#;
        tokio::time::timeout(crate::test_support::PATIENCE, async {
            let mut chunk = [0u8; 1024];
            while !request.windows(body.len()).any(|window| window == body) {
                let read = daemon_side.read(&mut chunk).await.unwrap();
                assert!(read > 0, "the request ended without the body");
                request.extend_from_slice(&chunk[..read]);
            }
        })
        .await
        .expect("the daemon is told the tools were listed");
        assert!(
            request.starts_with(b"POST /mcp/t?key=k HTTP/1.1\r\n"),
            "{}",
            String::from_utf8_lossy(&request)
        );
    }
}
