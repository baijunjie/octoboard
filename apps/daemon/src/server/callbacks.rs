//! The HTTP routes the daemon's own helper processes and the agents' hooks call: the hook events
//! (queued here, applied by `crate::hooks::apply`), the branches a session's git created, the
//! revert gate's question, the context window a status line reports, the MCP tool calls, the
//! polls of a session's extension channel, and the
//! requests to stop: to shut down, to make a planned restart, and to make a planned stop.
//!
//! What each helper route does is [`handle`], which takes the route by name: the HTTP routes call
//! it, and so do the requests a holder relays from the helpers of the programs it runs
//! (`super::relay`), which come with the same bodies.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;

use crate::holder::protocol::{HookMark, HookQuery, RelayRoute};
use crate::hooks;
use crate::hooks::queue::{Push, QueuedHook};
use crate::state::{AppState, RestartRefusal};

/// What a helper route answers: a status, and a body that is JSON or empty.
pub(super) struct Reply {
    pub(super) status: StatusCode,
    pub(super) body: String,
}

impl Reply {
    fn status(status: StatusCode) -> Self {
        Self {
            status,
            body: String::new(),
        }
    }

    fn json(value: &impl serde::Serialize) -> Self {
        Self {
            status: StatusCode::OK,
            body: serde_json::to_string(value).expect("a reply is JSON"),
        }
    }
}

impl IntoResponse for Reply {
    fn into_response(self) -> Response {
        let json = !self.body.is_empty();
        let mut response = (self.status, self.body).into_response();
        if json {
            response.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            );
        }
        response
    }
}

/// Runs the helper route `route`, whose path parameter is `param` (the session id, for
/// [`RelayRoute::Hook`] followed by the launch where the hook names one ([`HookMark`]), or for
/// [`RelayRoute::Mcp`] the session's token, or for [`RelayRoute::Connector`] the token and the
/// connector's package id, joined by `/`) and whose body is `body`. The hook route can supply an event name separately.
pub(super) async fn handle(
    state: Arc<AppState>,
    route: RelayRoute,
    param: String,
    body: Bytes,
    event: Option<String>,
) -> Reply {
    match route {
        RelayRoute::Hook | RelayRoute::GitRef | RelayRoute::ContextWindow => {
            report(state, route, param, body, event)
        }
        RelayRoute::PromptContext => prompt_context(state, HookMark::parse(&param)).await,
        RelayRoute::RevertGate => revert_gate(state, param, body).await,
        RelayRoute::Mcp => mcp(state, param, body).await,
        RelayRoute::Channel => channel(state, param, body).await,
        RelayRoute::Connector => connector(state, param, body).await,
        RelayRoute::Unknown => Reply::status(StatusCode::NOT_FOUND),
    }
}

/// Runs a helper route that only reports (the hook, the git refs, the context window): it never
/// waits, so it is handled in the order the requests arrive. Anything else is not found. Starts
/// tasks, so it has to run inside the daemon's runtime.
pub(super) fn report(
    state: Arc<AppState>,
    route: RelayRoute,
    param: String,
    body: Bytes,
    event: Option<String>,
) -> Reply {
    match route {
        RelayRoute::Hook => hook(state, param, body, event),
        RelayRoute::GitRef => git_ref(state, param, body),
        RelayRoute::ContextWindow => context_window(&state, &param, &body),
        _ => Reply::status(StatusCode::NOT_FOUND),
    }
}

pub(super) async fn prompt_context_callback(
    Path((session, launch)): Path<(String, String)>,
    State(state): State<Arc<AppState>>,
) -> Reply {
    prompt_context(
        state,
        HookMark {
            session,
            launch: Some(launch),
        },
    )
    .await
}

// A hook report must survive a daemon restart. Context is useful only to the submitter
// waiting now, so it travels separately and never waits for the report queue to drain.
async fn prompt_context(state: Arc<AppState>, mark: HookMark) -> Reply {
    tokio::task::spawn_blocking(move || {
        let launch = mark.launch?;
        let id = &mark.session;
        let (set, false) = state.pending_question_set(id)? else {
            return None;
        };
        let agent = state.session_record(id).ok()?.agent;
        state
            .launch_is_current(id, &launch)
            .then(|| Reply::json(&(agent, set)))
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| Reply::status(StatusCode::NO_CONTENT))
}

pub(super) async fn hook_callback(
    Path(session_id): Path<String>,
    query: Option<Query<HookQuery>>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    handle(
        state,
        RelayRoute::Hook,
        session_id,
        body,
        HookQuery::event(query),
    )
    .await
}

/// The hook callback of a launch whose hooks name it ([`HookMark`]): the session
/// and the launch go on as one parameter, as a holder relays them.
pub(super) async fn launch_hook_callback(
    Path((session, launch)): Path<(String, String)>,
    query: Option<Query<HookQuery>>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    let mark = HookMark {
        session,
        launch: Some(launch),
    };
    handle(
        state,
        RelayRoute::Hook,
        mark.param(),
        body,
        HookQuery::event(query),
    )
    .await
}

pub(super) async fn git_ref_callback(
    Path(session_id): Path<String>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    handle(state, RelayRoute::GitRef, session_id, body, None).await
}

pub(super) async fn revert_gate_callback(
    Path(session_id): Path<String>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    handle(state, RelayRoute::RevertGate, session_id, body, None).await
}

pub(super) async fn context_window_callback(
    Path(session_id): Path<String>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    handle(state, RelayRoute::ContextWindow, session_id, body, None).await
}

pub(super) async fn channel_poll(
    Path(session_id): Path<String>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    handle(state, RelayRoute::Channel, session_id, body, None).await
}

pub(super) async fn mcp_call(
    Path(token): Path<String>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    handle(state, RelayRoute::Mcp, token, body, None).await
}

/// MCP messages to a connector that signs in with OAuth, from Octoboard's bridge of the session
/// the token names (`POST /connector/:token/:id`).
pub(super) async fn connector_call(
    Path((token, id)): Path<(String, String)>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    handle(
        state,
        RelayRoute::Connector,
        format!("{token}/{id}"),
        body,
        None,
    )
    .await
}

/// MCP messages to a plugin's MCP server that Octoboard signs in to, from the bridge of the
/// session the token names (`POST /connector/:token/:id/:server`).
pub(super) async fn plugin_server_call(
    Path((token, id, server)): Path<(String, String, String)>,
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Reply {
    handle(
        state,
        RelayRoute::Connector,
        format!("{token}/{id}/{server}"),
        body,
        None,
    )
    .await
}

/// MCP messages forwarded to a connector's server, or a plugin's MCP server that Octoboard signs
/// in to (`crate::coordinator::extensions::forward_to_connector`): `param` is the launch's MCP
/// token, the package id and, for a plugin's server, its name, joined by `/`. Always answered `200`
/// with the messages to write back to the agent, a refusal being JSON-RPC errors among them.
async fn connector(state: Arc<AppState>, param: String, body: Bytes) -> Reply {
    let mut parts = param.splitn(3, '/');
    let (Some(token), Some(id)) = (parts.next(), parts.next()) else {
        return Reply::status(StatusCode::NOT_FOUND);
    };
    let server = parts.next().map(str::to_string);
    let (token, id) = (token.to_string(), id.to_string());
    if let Some(session_id) = state.session_for_mcp_token(&token) {
        state.note_launch_shown(&session_id, None);
    }
    Reply::json(
        &crate::coordinator::extensions::forward_to_connector(
            state,
            token,
            id,
            server,
            body.to_vec(),
        )
        .await,
    )
}

/// The hook callback. It answers `200` with an empty body at once whatever happens, and applies the
/// event afterwards on the session's own queue, in the order the events arrived. Every registered
/// provider renders a failing hook to the user, and the daemon being busy or confused is not
/// something to show them; for Claude Code's own HTTP hook, which is synchronous, an answer that
/// waited would also hold the turn, and one that never came (an unreachable daemon, the hook's
/// timeout) shows a non-blocking error notice in the transcript. An empty `200` is read there as
/// "no decision", so the event cannot steer the turn either.
fn hook(state: Arc<AppState>, param: String, body: Bytes, event: Option<String>) -> Reply {
    let HookMark {
        session: session_id,
        launch,
    } = HookMark::parse(&param);
    // A hook of the launch under way says its program started (`session::startup`).
    state.note_launch_shown(&session_id, launch.as_deref());
    match state.hook_queues.push(
        &session_id,
        QueuedHook {
            launch,
            body,
            event,
        },
    ) {
        Push::StartWorker => {
            // Applying an event is blocking work on the store, so the drain runs on the blocking
            // pool; the tasks `apply_hook` starts find the runtime from there.
            tokio::task::spawn_blocking(move || {
                hooks::apply::drain_hook_queue(&state, &session_id)
            });
        }
        Push::Queued => {}
        Push::Coalesced => {
            tracing::warn!(session = %session_id, "the hook queue is full; the last event in line was replaced")
        }
    }
    Reply::status(StatusCode::OK)
}

/// A session's git reporting the branches it created and whether it moved refs a branch header
/// reads (`octoboardd git-ref`). Handled on the blocking pool, since it reads the repository's
/// files and writes the store; a move schedules a re-read of the repository's projects
/// (`crate::project_git::ref_moves`). The reply carries nothing, and the process that posted it
/// exits whatever it is.
fn git_ref(state: Arc<AppState>, session_id: String, body: Bytes) -> Reply {
    let Ok(report) = serde_json::from_slice::<crate::branch_origin::RefReport>(&body) else {
        return Reply::status(StatusCode::BAD_REQUEST);
    };
    tokio::task::spawn_blocking(move || {
        if report.moved {
            if let Some(repository) =
                crate::branch_origin::reported_repository(&report.cwd, report.git_dir.as_deref())
            {
                crate::project_git::ref_moves::moved(&state, repository);
            }
        }
        if !report.refs.is_empty() {
            crate::branch_origin::ref_created(&state, &session_id, &report);
        }
    });
    Reply::status(StatusCode::OK)
}

/// A session's git asking whether the revert gate applies to the update or push it is running a
/// hook for, and what the gate is to know (`octoboardd gate-hook`). The reply is the gate's inputs
/// with the verdict on the repository (see `session_git_hooks::gate_inputs::GateAnswer`), or `null`
/// to skip it all. Answered on the blocking pool, since it reads the store and runs `git`;
/// the hook is waiting on the answer, so nothing else is done here.
async fn revert_gate(state: Arc<AppState>, session_id: String, body: Bytes) -> Reply {
    let Ok(request) =
        serde_json::from_slice::<crate::session_git_hooks::gate_inputs::GateRequest>(&body)
    else {
        return Reply::status(StatusCode::BAD_REQUEST);
    };
    let answer = tokio::task::spawn_blocking(move || {
        crate::session_git_hooks::gate_inputs::answer(&state, &session_id, &request)
    })
    .await
    .ok()
    .flatten();
    Reply::json(&answer)
}

/// A Claude Code session's status line reporting the session's context window (`octoboardd
/// status-line`). Held for the record collector, which stores it with the session's context; the
/// reply carries nothing, and the reporter ignores it.
fn context_window(state: &AppState, session_id: &str, body: &[u8]) -> Reply {
    #[derive(serde::Deserialize)]
    struct Report {
        window: u64,
    }
    match serde_json::from_slice::<Report>(body) {
        Ok(Report { window }) if window > 0 => {
            state.note_launch_shown(session_id, None);
            state.context_windows.report(session_id, window);
            Reply::status(StatusCode::OK)
        }
        _ => Reply::status(StatusCode::BAD_REQUEST),
    }
}

/// One MCP tool call, forwarded here by the session's own MCP server. The token is what says which
/// session is calling: the child never names its own session, so one that rewrote its arguments
/// still cannot act on another.
async fn mcp(state: Arc<AppState>, token: String, body: Bytes) -> Reply {
    let Some(session_id) = state.session_for_mcp_token(&token) else {
        // No token, no session — and no detail either: an unrecognised token is either a stale
        // child or something that has no business here.
        return Reply::json(&serde_json::json!({
            "ok": false,
            "error": "this session's Octoboard connection is no longer valid",
        }));
    };
    // The token is the launch's own, issued for it alone.
    state.note_launch_shown(&session_id, None);

    // Not a call: the server saying it answered a listing of its tools, which a launch whose
    // agent offers them only from then on waits for (`AppState::awaits_tool_listing`).
    if serde_json::from_slice::<serde_json::Value>(&body)
        .is_ok_and(|request| request.get("listed") == Some(&serde_json::Value::Bool(true)))
    {
        state.note_mcp_tools_listed(&session_id);
        return Reply::json(&serde_json::json!({ "ok": true }));
    }

    let request: McpCall = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(err) => {
            return Reply::json(&serde_json::json!({
                "ok": false,
                "error": format!("unreadable tool call: {err}"),
            }))
        }
    };

    let arguments = match request.arguments {
        serde_json::Value::Object(arguments) => arguments,
        _ => serde_json::Map::new(),
    };
    let mut answer = match crate::mcp::dispatch::forwarded(
        &state,
        &session_id,
        &request.tool,
        arguments,
        request.workspace_tools,
    )
    .await
    {
        Ok(result) => serde_json::json!({ "ok": true, "result": result }),
        // The whole context chain, because this text is the only account the model gets of
        // why its call did not work.
        Err(err) => serde_json::json!({ "ok": false, "error": format!("{err:#}") }),
    };
    // Whether the session has a worker's tools as it stands after the call, which its binding
    // changing while it runs can have changed: the child announces the catalogue this names, and
    // tells the agent when it differs from the one it announced.
    if let Ok(session) = state.session_record(&session_id) {
        answer["worker"] = serde_json::json!(session.is_worker());
    }
    Reply::json(&answer)
}

/// One poll of a session's extension channel by its helper (`octoboardd channel`): the outcomes of
/// the messages handed over before, answered, for a poll that waits, with the messages to send
/// once there are some or with none once its window runs out (`crate::session::channel`). `404`
/// where the session has no channel: it does not run, its messages go through its terminal or a
/// server of its own, or it has ended. The helper ends on that, so a launch whose daemon or holder
/// knows no channel stays on its terminal.
///
/// `503`, on which the helper asks again, where the session does not run yet and its claim is
/// held: a launch is registered only once its process is up, and an extension that starts its
/// helper before that would otherwise lose the channel for the whole session.
async fn channel(state: Arc<AppState>, session_id: String, body: Bytes) -> Reply {
    let Ok(request) = serde_json::from_slice::<crate::session::channel::PollRequest>(&body) else {
        return Reply::status(StatusCode::BAD_REQUEST);
    };
    // Read before the running sessions: a launch registers its session and then releases its
    // claim, so read the other way round, one that did both in between would look like neither.
    let starting = state.is_launching(&session_id);
    let Some(live) = state.live_session(&session_id) else {
        return Reply::status(if starting {
            StatusCode::SERVICE_UNAVAILABLE
        } else {
            StatusCode::NOT_FOUND
        });
    };
    live.startup.note_shown();
    let transport = live.transport.clone();
    let Some(channel) = transport
        .as_deref()
        .and_then(|transport| transport.channel())
    else {
        return Reply::status(StatusCode::NOT_FOUND);
    };
    match channel.poll(request).await {
        Some(reply) => Reply::json(&reply),
        None => Reply::status(StatusCode::NOT_FOUND),
    }
}

#[derive(serde::Deserialize)]
struct McpCall {
    #[serde(default)]
    workspace_tools: bool,
    tool: String,
    #[serde(default)]
    arguments: serde_json::Value,
}

/// The request to shut the daemon down, which takes the path a termination signal takes: `main`
/// stops every process the daemon runs, then exits. It answers `202` at once and does not wait
/// for that, so the caller learns the daemon is gone from the daemon being gone. The application
/// sends it where it has no signal to send.
pub(super) async fn shutdown(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    state.request_shutdown();
    axum::http::StatusCode::ACCEPTED
}

/// The request to make a planned restart: `main` hands every terminal over to its holder, and the
/// next daemon comes up on the same address and adopts them. It answers `202` at once and does not
/// wait for that; a refusal (`RestartRefusal`, a download of the daemon's own update under way
/// among them) is `409` with a JSON body naming the reason, and stops nothing.
pub(super) async fn restart(State(state): State<Arc<AppState>>) -> Reply {
    match state.request_planned_restart() {
        Ok(()) => Reply::status(StatusCode::ACCEPTED),
        Err(refusal) => {
            tracing::info!(reason = refusal.code(), "a planned restart was refused");
            refusal_reply(refusal)
        }
    }
}

/// What `POST /restart-check` is asked: the next daemon's holder floor and version, either `null`
/// or left out where the caller does not know it.
#[derive(Debug, Default, serde::Deserialize)]
struct RestartCheckAsked {
    #[serde(default)]
    holder_floor: Option<String>,
    #[serde(default)]
    target_version: Option<String>,
}

/// The question a command line asks before a planned restart: what a restart into a daemon of the
/// holder floor and version given would interrupt, and whether it would be refused now
/// (`handover_check::restart_impact`). It first learns of an update or rollback `octoboardd
/// update` made under this daemon (`self_update::learn_of_command_line_update`), so that every
/// browser offers the restart at once when the command leaves it to the user. Answers `200` with
/// the impact as JSON; a body that does not read is `400`. Changes nothing else.
pub(super) async fn restart_check(State(state): State<Arc<AppState>>, body: Bytes) -> Reply {
    let asked: RestartCheckAsked = if body.iter().all(u8::is_ascii_whitespace) {
        RestartCheckAsked::default()
    } else {
        match serde_json::from_slice(&body) {
            Ok(asked) => asked,
            Err(_) => return Reply::status(StatusCode::BAD_REQUEST),
        }
    };
    let impact = tokio::task::spawn_blocking(move || {
        crate::self_update::learn_of_command_line_update(&state);
        crate::coordinator::handover_check::restart_impact(
            &state,
            asked.holder_floor.as_deref(),
            asked.target_version.as_deref(),
        )
    })
    .await;
    match impact {
        Ok(impact) => Reply::json(&impact),
        Err(err) => {
            tracing::error!(%err, "the restart check did not finish");
            Reply::status(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

/// What `octoboardd stop` asks before it stops the daemon: the sessions and shell terminals the
/// application's quit confirmation counts, which a stop would interrupt
/// (`coordinator::stop_check::stop_impact`). Answers `200` with them as JSON and changes nothing;
/// `500` where the sessions cannot be read, which `stop` takes as a daemon it cannot ask.
pub(super) async fn stop_check(State(state): State<Arc<AppState>>) -> Reply {
    match tokio::task::spawn_blocking(move || crate::coordinator::stop_check::stop_impact(&state))
        .await
    {
        Ok(Ok(impact)) => Reply::json(&impact),
        Ok(Err(err)) => {
            tracing::error!(%err, "the sessions could not be read for the stop check");
            Reply::status(StatusCode::INTERNAL_SERVER_ERROR)
        }
        Err(err) => {
            tracing::error!(%err, "the stop check did not finish");
            Reply::status(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

/// The request to make a planned stop with no successor: `main` hands every terminal over to its
/// holder and exits, leaving the sessions to whichever daemon starts next. It answers `202` at once
/// and does not wait for that; the one refusal, as `restart` answers it, is `holders_in_service`,
/// for a service-managed daemon with a holder running programs inside its own service, which the
/// service's stop after the daemon's exit would end.
pub(super) async fn planned_stop(State(state): State<Arc<AppState>>) -> Reply {
    match state.request_planned_stop_unless_holders_in_service() {
        Ok(()) => Reply::status(StatusCode::ACCEPTED),
        Err(refusal) => {
            tracing::info!(reason = refusal.code(), "a planned stop was refused");
            refusal_reply(refusal)
        }
    }
}

/// The `409` a refused planned restart or stop answers: a JSON body naming the reason.
fn refusal_reply(refusal: RestartRefusal) -> Reply {
    Reply {
        status: StatusCode::CONFLICT,
        body: serde_json::json!({
            "reason": refusal.code(),
            "message": refusal.message(),
        })
        .to_string(),
    }
}

#[cfg(test)]
mod tests {
    use crate::server::router;
    use crate::server::test_support::{keyed, serve, serve_state, status_of};
    use crate::test_support::{app_state, PATIENCE, TEST_KEY};
    use std::io::Write;
    use std::net::TcpStream;

    /// What Claude Code's own `"type": "http"` hook sends: the event's JSON as a POST with no
    /// `Origin`. It must get an empty `200`, which Claude Code reads as "no decision", and a page
    /// posting the same thing from a browser must still be refused.
    #[tokio::test]
    async fn a_claude_http_hook_post_is_answered_with_an_empty_200() {
        let port = serve("http-hook").await;
        tokio::task::spawn_blocking(move || {
            let payload = br#"{"hook_event_name":"Notification","notification_type":"idle_prompt","session_id":"agent-1"}"#;
            let post = |origin: Option<&str>| {
                let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
                write!(
                    stream,
                    "POST /hook/s?key={TEST_KEY} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{}\
                     Content-Type: application/json\r\nContent-Length: {}\r\n\
                     Connection: close\r\n\r\n",
                    origin.map(|o| format!("Origin: {o}\r\n")).unwrap_or_default(),
                    payload.len()
                )
                .expect("write head");
                stream.write_all(payload).expect("write body");
                let mut response = String::new();
                std::io::Read::read_to_string(&mut stream, &mut response).expect("read");
                response
            };
            let accepted = post(None);
            assert!(accepted.starts_with("HTTP/1.1 200"), "{accepted}");
            assert!(accepted.ends_with("\r\n\r\n"), "{accepted}");
            assert!(post(Some("https://evil.example")).starts_with("HTTP/1.1 403"));
        })
        .await
        .expect("the checks ran");
    }

    /// A hook whose payload names no event is applied under the `event` the route was given, as a
    /// percent-encoded query value, beside the key; a payload that names its event, in either
    /// spelling, keeps it whatever the route says; one with neither moves nothing.
    #[tokio::test]
    async fn a_hook_is_applied_under_the_routes_event_only_where_its_payload_names_none() {
        let (state, dir) = app_state("server-hook-event-name");
        state
            .store
            .insert_workspace(&crate::test_support::workspace(&dir))
            .unwrap();
        state
            .store
            .insert_session(&crate::test_support::hub_session(
                "s",
                crate::protocol::SessionStatus::Idle,
            ))
            .unwrap();
        let live = crate::test_support::idle_stand_in("s");
        state.register_live(live.clone());
        let port = serve_state(state.clone()).await;

        let applied = |path: &'static str, body: &'static [u8]| {
            let state = state.clone();
            async move {
                let answered = tokio::task::spawn_blocking(move || {
                    crate::loopback::post(port, TEST_KEY, path, body, PATIENCE)
                })
                .await
                .expect("the post ran")
                .expect("answered");
                assert!(answered.is_empty(), "{path}");
                state.hook_queues.settled("s").await;
                state.store.get_session("s").unwrap().unwrap().status
            }
        };
        use crate::protocol::SessionStatus::{Idle, Working};

        // Named by the route alone.
        assert_eq!(
            applied("/hook/s?event=UserPromptSubmit", b"{}").await,
            Working
        );
        // The payload's own name wins: `SessionStart` alone would put the session back to idle.
        assert_eq!(
            applied(
                "/hook/s?event=SessionStart",
                br#"{"hook_event_name": "PostToolUse"}"#
            )
            .await,
            Working
        );
        // Percent-encoded, and named by the route alone again: now it does move the session.
        assert_eq!(applied("/hook/s?event=Session%53tart", b"{}").await, Idle);
        // The other spelling of the payload's name wins as well.
        assert_eq!(
            applied("/hook/s?event=Stop", br#"{"hookEventName": "PostToolUse"}"#).await,
            Working
        );
        // No name anywhere: nothing to apply.
        assert_eq!(applied("/hook/s", b"{}").await, Working);
        assert_eq!(applied("/hook/s?event=", b"{}").await, Working);
    }

    /// The hook route answers `200` whatever its query is: an empty `event`, or one that cannot be
    /// read (a duplicated `event`, an unknown key) names no event, so a payload that names none is
    /// applied under nothing and a payload that names its event still is applied.
    #[tokio::test]
    async fn a_hook_query_that_names_no_event_or_cannot_be_read_is_answered_and_names_none() {
        let (state, dir) = app_state("server-hook-lenient-query");
        state
            .store
            .insert_workspace(&crate::test_support::workspace(&dir))
            .unwrap();
        state
            .store
            .insert_session(&crate::test_support::hub_session(
                "s",
                crate::protocol::SessionStatus::Idle,
            ))
            .unwrap();
        let live = crate::test_support::idle_stand_in("s");
        state.register_live(live.clone());
        let port = serve_state(state.clone()).await;

        let applied = |query: &'static str, body: &'static [u8]| {
            let state = state.clone();
            async move {
                let path = format!("/hook/s{query}");
                let answered = tokio::task::spawn_blocking(move || {
                    crate::loopback::post(port, TEST_KEY, &path, body, PATIENCE)
                })
                .await
                .expect("the post ran")
                .expect("answered with a success status");
                assert!(answered.is_empty(), "{query}");
                state.hook_queues.settled("s").await;
                state.store.get_session("s").unwrap().unwrap().status
            }
        };
        use crate::protocol::SessionStatus::{Idle, Working};

        // The event would put the session to work, if it were read.
        for query in [
            "?event=",
            "?event",
            "?event=UserPromptSubmit&event=UserPromptSubmit",
            "?event=UserPromptSubmit&event=Stop",
            "?unknown=UserPromptSubmit",
        ] {
            assert_eq!(applied(query, b"{}").await, Idle, "{query}");
        }
        // The payload's own name is applied whatever the query holds.
        assert_eq!(
            applied(
                "?event=Stop&event=Stop",
                br#"{"hook_event_name": "UserPromptSubmit"}"#
            )
            .await,
            Working
        );
    }

    /// What `octoboardd status-line` posts is held for the record collector; a body without a
    /// usable window is refused and holds nothing.
    #[tokio::test]
    async fn a_reported_context_window_is_held_for_the_collector() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a loopback port");
        let port = listener.local_addr().expect("a bound address").port();
        let (state, dir) = app_state("server-context-window");
        let served = state.clone();
        tokio::spawn(async move {
            let _dir = dir;
            axum::serve(listener, router(served)).await
        });
        tokio::task::spawn_blocking(move || {
            let post = |session: &str, body: &[u8]| {
                crate::loopback::post(
                    port,
                    TEST_KEY,
                    &format!("/context-window/{session}"),
                    body,
                    PATIENCE,
                )
            };
            assert!(post("s", br#"{"window":200000}"#)
                .expect("answered")
                .is_empty());
            for body in [&b"{}"[..], br#"{"window":0}"#, b"200000"] {
                let err = post("t", body).expect_err("an unusable report is refused");
                assert_eq!(crate::loopback::error_status(&err), Some(400));
            }
            let host = format!("Host: 127.0.0.1:{port}");
            assert_eq!(
                status_of(port, &keyed("POST /context-window/t"), &[&host]),
                400
            );
        })
        .await
        .expect("the checks ran");
        assert_eq!(
            state
                .context_windows
                .retain(&std::collections::HashSet::from(["s", "t"])),
            std::collections::HashMap::from([("s".to_owned(), 200_000)])
        );
    }

    /// A poll of a session's channel that comes while the session is still being started is told
    /// to ask again (`503`), since the launch registers its channel only once its process is up;
    /// once nothing starts the session and it does not run, the poll is answered that there is no
    /// channel (`404`), which ends the helper.
    #[tokio::test]
    async fn a_channel_poll_during_the_sessions_launch_is_told_to_ask_again() {
        let (state, _dir) = app_state("server-channel-during-launch");
        let port = serve_state(state.clone()).await;
        let poll = move || {
            tokio::task::spawn_blocking(move || {
                let answered = crate::loopback::post(
                    port,
                    TEST_KEY,
                    "/channel/s",
                    br#"{"wait":true}"#,
                    PATIENCE,
                );
                crate::loopback::error_status(&answered.expect_err("no channel yet"))
            })
        };
        let claim = state.begin_launch("s").expect("the launch's claim");
        assert_eq!(poll().await.unwrap(), Some(503));
        drop(claim);
        assert_eq!(poll().await.unwrap(), Some(404));
    }

    /// A call of the launch's helpers to the daemon is a sign its program started
    /// (`session::startup`): a hook naming the launch or none, the status line's context window,
    /// a poll of the extension channel (answered `404` where the launch has none), an MCP call
    /// under the launch's token. A hook that names another launch is no sign of this one.
    #[tokio::test]
    async fn a_helper_call_of_the_launch_says_its_program_started() {
        let (state, _dir) = app_state("server-helper-call-shown");
        let hooked = crate::test_support::idle_stand_in("hooked");
        let hooked_unmarked = crate::test_support::idle_stand_in("hooked-unmarked");
        let hooked_other = crate::test_support::idle_stand_in("hooked-other");
        let windowed = crate::test_support::idle_stand_in("windowed");
        let polled = crate::test_support::idle_stand_in("polled");
        let called = crate::test_support::idle_stand_in("called");
        let lives = [
            &hooked,
            &hooked_unmarked,
            &hooked_other,
            &windowed,
            &polled,
            &called,
        ];
        for live in lives {
            state.register_live((*live).clone());
        }
        let token = state.issue_mcp_token("called");
        let port = serve_state(state.clone()).await;
        let hooked_path = crate::holder::protocol::hook_path("hooked", &hooked.launch_id);
        let other_path = crate::holder::protocol::hook_path("hooked-other", "another-launch");
        let calls: Vec<(String, Vec<u8>)> = vec![
            (hooked_path, b"{}".to_vec()),
            ("/hook/hooked-unmarked".to_string(), b"{}".to_vec()),
            (other_path, b"{}".to_vec()),
            (
                "/context-window/windowed".to_string(),
                br#"{"window":200000}"#.to_vec(),
            ),
            ("/channel/polled".to_string(), br#"{"wait":false}"#.to_vec()),
            (format!("/mcp/{token}"), br#"{"listed":true}"#.to_vec()),
        ];
        for (path, body) in calls {
            tokio::task::spawn_blocking(move || {
                // The channel poll is answered `404`: only the sign matters here.
                let _ = crate::loopback::post(port, TEST_KEY, &path, &body, PATIENCE);
            })
            .await
            .expect("the post ran");
        }
        for id in ["hooked", "hooked-unmarked", "hooked-other"] {
            state.hook_queues.settled(id).await;
        }

        assert!(hooked.startup.has_shown(), "a hook naming the launch");
        assert!(hooked_unmarked.startup.has_shown(), "a hook naming none");
        assert!(
            !hooked_other.startup.has_shown(),
            "a hook naming another launch"
        );
        assert!(windowed.startup.has_shown(), "the context window");
        assert!(polled.startup.has_shown(), "a channel poll");
        assert!(called.startup.has_shown(), "an MCP call");
    }

    /// The body `{"listed":true}` the session's MCP server posts under its token, on answering a
    /// listing of its tools, is no tool call: it is answered `{"ok":true}` and ends the wait of a
    /// launch that holds its first message for the listing.
    #[tokio::test]
    async fn a_listing_told_under_a_token_ends_the_sessions_wait_for_it() {
        let _wait = crate::test_support::test_provider::declaring_tool_listing_wait(
            std::time::Duration::from_secs(3600),
        );
        let (state, _dir) = app_state("server-mcp-listed");
        let live = crate::test_support::idle_stand_in("s");
        state.register_live(live.clone());
        let token = state.issue_mcp_token("s");
        assert!(state.awaits_tool_listing(&live));
        let port = serve_state(state.clone()).await;

        let answered = tokio::task::spawn_blocking(move || {
            crate::loopback::post(
                port,
                TEST_KEY,
                &format!("/mcp/{token}"),
                br#"{"listed":true}"#,
                PATIENCE,
            )
        })
        .await
        .expect("the post ran")
        .expect("answered");
        let answer: serde_json::Value = serde_json::from_slice(&answered).unwrap();
        assert_eq!(answer, serde_json::json!({ "ok": true }));
        assert!(!state.awaits_tool_listing(&live));
    }
}
