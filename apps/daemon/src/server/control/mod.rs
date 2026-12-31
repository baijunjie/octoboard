//! The control socket (`/ws/control`): the hello and the state snapshot a client opens with, the
//! broadcasts forwarded after them, the requests it sends and the one writer that puts all of them
//! on the wire.

use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::IntoResponse;
use axum::Extension;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{broadcast, mpsc};

use crate::authority::{Authority, Principal};
use crate::browse::budget;
use crate::browse::lane::{Frame, Lane};
use crate::coordinator::conversation_feed;
use crate::coordinator::Followup;
use crate::protocol::{
    BrowseRequest, Event, Request, BROWSE_REQUEST_TYPES, CONVERSATION_REQUEST_TYPES,
};
use crate::server::access::Admission;
use crate::state::{AppState, Stamp};

#[cfg(test)]
mod direct_tests;
mod uploads;

use uploads::{serve_upload, upload_request, ConnectionUploads, UploadFrame};

/// Events queued for one control client before its writer is considered the bottleneck. Small:
/// these are state records, not terminal output, and a client this far behind is better served by
/// the fresh snapshot a lagged broadcast receiver triggers.
const OUTBOX_CAPACITY: usize = 256;
/// Backpressure per paired control socket, independent of the browse lane.
const PAIRED_REQUEST_LIMIT: usize = 16;

/// The control socket's heartbeat (see "The heartbeat" in `apps/daemon/PROTOCOL.md`). The daemon
/// pings every `interval` and counts any frame the client sends, a WebSocket pong included, as a
/// sign of life; a client silent for `timeout` is taken as gone. A connection can die with no close
/// on either side (a network path dropping, a machine sleeping), and without this the daemon would
/// hold such a client's queues and its place in the broadcast channel for as long as TCP takes to
/// notice, which with nothing to send is never.
#[derive(Clone, Copy, Debug)]
struct Heartbeat {
    interval: std::time::Duration,
    timeout: std::time::Duration,
}

impl Heartbeat {
    /// Three missed intervals before the timeout, so one late pong is not a lost connection. A
    /// browser answers pings itself, even while its page's timers are held back.
    const STANDARD: Heartbeat = Heartbeat {
        interval: std::time::Duration::from_secs(15),
        timeout: std::time::Duration::from_secs(45),
    };
}

pub(super) async fn control_ws(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    Extension(admission): Extension<Admission>,
) -> impl IntoResponse {
    if !admission.application() {
        return axum::http::StatusCode::FORBIDDEN.into_response();
    }
    ws.on_upgrade(move |socket| handle_control(socket, state, Heartbeat::STANDARD, admission))
}

/// Serves one control client until it goes, its heartbeat times out, or the owner key that
/// admitted it (`admission`) is rotated away, which drops it at once, writer and all: a page
/// holding a key the owner has revoked gets nothing more.
async fn handle_control(
    socket: WebSocket,
    state: Arc<AppState>,
    heartbeat: Heartbeat,
    mut admission: Admission,
) {
    // One writer, many producers. Requests are handled in their own tasks rather than inline,
    // because some of them are long: `add_project` with a `git` source runs a `git clone`, which
    // is minutes on a large repository. Handled inline, that would stall every status event for
    // every session until the clone finished — and a stall long enough to overrun the broadcast
    // channel costs the client its place in it. Replies are correlated by request id, so they do
    // not have to come back in the order they were asked.
    let gone = octoboard_direct::CancellationToken::new();
    let _close = gone.clone().drop_guard();
    let caller = crate::server::direct::control_caller(admission.clone(), gone.clone());
    let state = match &admission.grant {
        Some(grant) => state.for_grant(grant.clone()),
        None => state,
    };
    let (sink, mut stream) = socket.split();
    let (outbound, outbox) = mpsc::channel::<Event>(OUTBOX_CAPACITY);
    let (content_tx, content) = mpsc::channel::<Frame>(CONTENT_QUEUE_CAPACITY);
    let lane = Arc::new(Lane::new(
        state.browse_gate.clone(),
        budget::MAX_PENDING_REQUESTS,
        budget::MAX_RETAINED_PER_CONNECTION,
        outbound.clone(),
        content_tx,
    ));

    // This connection's uploads, dropped with it, and with them their parts.
    let uploads = Arc::new(ConnectionUploads::new(&state));

    let mut writing = admission.clone();
    let direct = state.direct.get().cloned();
    let principal = admission.principal;
    let mut writer = tokio::spawn(async move {
        tokio::select! {
            biased;
            () = writing.revoked() => {}
            () = write_frames(sink, outbox, content, WRITE_DEADLINE, heartbeat.interval, principal, direct) => {}
        }
    });

    // The conversations this connection follows live with it: dropped, they are unsubscribed.
    let conversations = conversation_feed::Connection::start(state.clone(), outbound.clone());

    // Subscribed before anything is collected, so that a broadcast between collecting the state and
    // listening for changes is not lost. A repeat is harmless: the records are whole and the
    // application ignores a prompt or request it already holds.
    let broadcasts = state.subscribe();

    // The hello is unprompted and goes first, so that a client learns which protocol generation
    // it is talking to before it has to read anything of that generation. The snapshot follows:
    // it is the only way a client that just connected learns the current state. A lag recovery
    // resends the snapshot only; it is the same connection.
    let hello = Event::Hello {
        generation: crate::protocol::GENERATION,
        daemon_version: crate::protocol::DAEMON_VERSION.to_string(),
    };
    if outbound.send(hello).await.is_err() {
        return;
    }
    match build_snapshot(&state).await {
        Ok(snapshot) => {
            if outbound.send(snapshot).await.is_err() {
                return;
            }
        }
        Err(err) => {
            tracing::error!(%err, "building the state snapshot failed");
            return;
        }
    }

    // The snapshot cannot say that a session is waiting for the user's go-ahead or answer, and the
    // prompt or request was broadcast only once, so they are asked again. Deciding which prompts
    // to repeat looks at the file system (`trust::pending_prompts`), so it runs on the forwarder's
    // task rather than here, where it would hold up this client's first requests; the broadcasts
    // follow it there, so one that supersedes a repeated prompt still arrives after it.
    let forwarder = {
        let state = state.clone();
        let outbound = outbound.clone();
        tokio::spawn(async move {
            for question in pending_questions(&state).await {
                if outbound.send(question).await.is_err() {
                    return;
                }
            }
            forward_broadcasts(state, broadcasts, outbound).await;
        })
    };

    // The writer ends early when the client has stopped reading, or its socket failed; the
    // connection is then dropped, here, rather than left reading requests it can no longer answer.
    // A request this loop is awaiting on the way (a refusal waiting for room on the control queue)
    // returns as soon as the writer is gone, since that closes the queue. A client that sends
    // nothing within the heartbeat's timeout is dropped as well, writer and all: its socket is
    // presumed dead, so nothing still queued for it would arrive, and a write into it could hang
    // until the write deadline.
    let mut writer_done = false;
    let requests = Arc::new(tokio::sync::Semaphore::new(PAIRED_REQUEST_LIMIT));
    loop {
        let incoming = tokio::select! {
            incoming = tokio::time::timeout(heartbeat.timeout, stream.next()) => match incoming {
                Ok(incoming) => incoming,
                Err(_) => {
                    tracing::debug!("the control client's heartbeat timed out");
                    writer.abort();
                    writer_done = true;
                    break;
                }
            },
            _ = &mut writer => {
                writer_done = true;
                break;
            }
            () = admission.revoked() => {
                tracing::info!("control admission ended");
                writer.abort();
                writer_done = true;
                break;
            }
        };
        if !admission.application() {
            break;
        }
        let Some(incoming) = incoming else {
            break;
        };
        match incoming {
            Ok(Message::Text(text)) => {
                let kind = frame_type(&text);
                match browse_request(&text, kind.as_deref()) {
                    Some(Ok(request)) => {
                        tokio::select! {
                            biased;
                            () = admission.revoked() => break,
                            _ = submit_browse(&state, &lane, request) => {}
                        }
                        continue;
                    }
                    Some(Err(detail)) => {
                        let _ = outbound.send(Event::unreadable_request(&detail)).await;
                        continue;
                    }
                    None => {}
                }
                match conversation_request(&text, kind.as_deref()) {
                    Some(Ok(request)) => {
                        tokio::select! {
                            biased;
                            () = admission.revoked() => break,
                            _ = conversations.submit(request.id, request.body) => {}
                        }
                        continue;
                    }
                    Some(Err(detail)) => {
                        let _ = outbound.send(Event::unreadable_request(&detail)).await;
                        continue;
                    }
                    None => {}
                }
                match upload_request(&text, kind.as_deref()) {
                    Some(UploadFrame::Serve(request)) => {
                        tokio::select! {
                            biased;
                            () = admission.revoked() => break,
                            _ = serve_upload(&state, &uploads, &outbound, *request) => {}
                        }
                        continue;
                    }
                    // Answered as unreadable by the ordinary path below; the upload it names is
                    // discarded, as on any refusal of one of its requests.
                    Some(UploadFrame::Unreadable { kind, upload }) => {
                        uploads.discard(&kind, &upload);
                    }
                    None => {}
                }
                let in_order = matches!(
                    kind.as_deref(),
                    Some("publish_client_dialog" | "withdraw_client_dialog")
                );
                let state = state.clone();
                let outbound = outbound.clone();
                let slot = if matches!(principal, Principal::Paired(_)) {
                    tokio::select! {
                        biased;
                        () = admission.revoked() => break,
                        permit = requests.clone().acquire_owned() => permit.ok(),
                    }
                } else {
                    None
                };
                let caller = caller.clone();
                let dispatch = admission.grant.clone();
                let mut delivery = admission.clone();
                let handled = async move {
                    let _slot = slot;
                    let (reply, followup) = answered(request_id(&text), async move {
                        if let Some(grant) = dispatch {
                            // One request's accepted job never admits a sibling.
                            let request = state.for_grant(grant.clone());
                            let work = handle_request(&request, &text, principal, Some(&caller));
                            tokio::pin!(work);
                            tokio::select! {
                                biased;
                                () = grant.cancelled() => {
                                    if request.owns_job() {
                                        work.await
                                    } else {
                                        (Event::Ack { id: None }, None)
                                    }
                                }
                                handled = &mut work => handled,
                            }
                        } else {
                            // Rotation stops delivery and new owner admissions.
                            handle_request(&state, &text, principal, Some(&caller)).await
                        }
                    })
                    .await;
                    tokio::select! {
                        biased;
                        () = delivery.revoked() => return,
                        _ = outbound.send(reply) => {}
                    }
                    // After the reply is queued, never before: what the follow-up does (a launch
                    // that fails at once deletes the session just opened) is broadcast on a path
                    // of its own, and must not reach the client ahead of the reply that tells it
                    // the session exists.
                    if let Some(followup) = followup {
                        followup.start();
                    }
                };
                // A withdrawal must not overtake the publication it follows. Neither takes long.
                if in_order {
                    handled.await;
                } else {
                    tokio::spawn(handled);
                }
            }
            Ok(Message::Close(_)) => break,
            // Control is text-only; binary frames and pings are not ours to interpret. They, and
            // the pongs answering the heartbeat, still count as signs of life.
            Ok(_) => {}
            Err(err) => {
                tracing::debug!(%err, "control socket error");
                break;
            }
        }
    }

    gone.cancel();
    state.client_dialogs.connection_ended();
    forwarder.abort();
    drop(conversations);
    lane.close();
    drop(lane);
    drop(outbound);
    if !writer_done {
        let _ = writer.await;
    }
}

/// Browse replies queued for one client's socket, as frames; each also holds its share of the
/// retained-bytes budget, so this only bounds how many wait, not how much.
const CONTENT_QUEUE_CAPACITY: usize = 16;

/// How long the socket may take to accept one frame. On a loopback connection a client that takes
/// no bytes for this long has stopped reading, and holding its frames — browse replies above all,
/// which keep their share of the retained bytes until written — would hold up every other
/// connection; it is disconnected instead, and reconnects to a fresh `snapshot`.
const WRITE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(30);

/// Apply the same policy to initial and catch-up snapshots, private replies and broadcasts.
/// In particular, the browser address embeds the owner credential.
fn visible(event: &mut Event, principal: Principal) -> bool {
    if !principal.allows(Authority::Application) {
        return false;
    }
    if let Event::Snapshot { host, .. } = event {
        use crate::protocol::AccessVia;
        host.access_via = Some(match principal {
            Principal::LocalLaunch => AccessVia::Local,
            Principal::Launch | Principal::Owner => AccessVia::Ssh,
            Principal::Browser => AccessVia::Browser,
            Principal::Paired(_) => AccessVia::Direct,
            Principal::Anonymous | Principal::Agent => return false,
        });
        host.direct_device_rename = (host.direct_access == Some(true)
            && principal.allows(Authority::DirectManagement))
        .then_some(true);
        host.external_mcp = principal.allows(Authority::LaunchOnly).then_some(true);
    }
    if matches!(event, Event::ExternalMcpStatus { .. }) && !principal.allows(Authority::LaunchOnly)
    {
        return false;
    }
    if matches!(principal, Principal::Paired(_)) {
        // A pairing grants access without handing the owner key to another device.
        match event {
            Event::Snapshot {
                remote_access: Some(access),
                ..
            }
            | Event::RemoteAccessUpdated {
                remote_access: access,
            } => {
                access.address = None;
                access.forward_command = None;
            }
            _ => {}
        }
    }
    true
}

/// The one writer of a control socket. A control event (a broadcast, a reply to an ordinary
/// request, any `error`) is always written before a browse reply that is waiting at the same
/// moment, so a queue of file bodies delays a status change by at most the one frame already being
/// written. A heartbeat ping goes out every `ping_every`, between frames, ahead of both. Ends when
/// the control queue closes, which happens once the connection is done with, when a send fails, or
/// when the socket has not taken a frame within `deadline`.
async fn write_frames<S>(
    mut sink: S,
    mut control: mpsc::Receiver<Event>,
    mut content: mpsc::Receiver<Frame>,
    deadline: std::time::Duration,
    ping_every: std::time::Duration,
    principal: Principal,
    direct: Option<Arc<crate::coordinator::direct::host::Service>>,
) where
    S: futures_util::Sink<Message> + Unpin,
{
    let mut content_open = true;
    let mut pings = tokio::time::interval_at(tokio::time::Instant::now() + ping_every, ping_every);
    pings.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        // A browse reply's frame is held until its text has been written, so its share of the
        // retained bytes is given back only then.
        let mut written = None;
        // The ping comes first: a full control queue, from a busy daemon or a slow client, must
        // not hold it back, or a client that only answers pings would be dropped as silent. It is
        // due once an interval and tiny, so it delays a control event by little.
        let message = tokio::select! {
            biased;
            _ = pings.tick() => Message::Ping(Vec::new()),
            event = control.recv() => match event {
                Some(mut event) => {
                    if !visible(&mut event, principal) {
                        continue;
                    }
                    if let Some(service) = &direct {
                        service.refresh_connections(&mut event);
                    }
                    Message::Text(serde_json::to_string(&event).expect("protocol events always serialize"))
                }
                None => break,
            },
            frame = content.recv(), if content_open => match frame {
                Some(mut frame) => {
                    let text = std::mem::take(&mut frame.text);
                    written = Some(frame);
                    Message::Text(text)
                }
                None => {
                    content_open = false;
                    continue;
                }
            },
        };
        let sent = match tokio::time::timeout(deadline, sink.send(message)).await {
            Ok(result) => result.is_ok(),
            Err(_) => {
                tracing::debug!("the control client stopped reading");
                false
            }
        };
        if !sent {
            break;
        }
        drop(written);
    }
}

/// The `type` of a frame that is a JSON object with a string one.
fn frame_type(text: &str) -> Option<std::borrow::Cow<'_, str>> {
    #[derive(serde::Deserialize)]
    struct Kind<'a> {
        #[serde(rename = "type", borrow)]
        kind: Option<std::borrow::Cow<'a, str>>,
    }
    serde_json::from_str::<Kind>(text).ok()?.kind
}

/// The frame as a browse request, when its `type` (`kind`) is one: `Some(Ok)` to serve,
/// `Some(Err)` with why its fields do not read. Anything else, malformed frames included, is
/// `None` and left to the ordinary request path and its own error reply.
fn browse_request(text: &str, kind: Option<&str>) -> Option<Result<BrowseRequest, String>> {
    if !BROWSE_REQUEST_TYPES.contains(&kind?) {
        return None;
    }
    Some(serde_json::from_str::<BrowseRequest>(text).map_err(|err| err.to_string()))
}

/// The frame as a conversation request, when its `type` (`kind`) is one, as [`browse_request`]
/// does for a browse one.
fn conversation_request(text: &str, kind: Option<&str>) -> Option<Result<Request, String>> {
    if !CONVERSATION_REQUEST_TYPES.contains(&kind?) {
        return None;
    }
    Some(serde_json::from_str::<Request>(text).map_err(|err| err.to_string()))
}

async fn submit_browse(state: &Arc<AppState>, lane: &Arc<Lane>, request: BrowseRequest) {
    let state = state.clone();
    let id = request.id.clone();
    let reservation = budget::reservation_for(&request.body);
    let part_bytes = match request.body {
        // Already one part of a file; it is never held.
        crate::protocol::BrowseBody::ReadFileRange { .. } => None,
        _ => request.part_bytes.map(budget::reply_part_bytes),
    };
    let body = match request.body {
        crate::protocol::BrowseBody::ReadReplyPart {
            reply,
            offset,
            length,
        } => {
            lane.read_part(request.id, reply, offset, length).await;
            return;
        }
        crate::protocol::BrowseBody::SearchProjectContent(search) => {
            lane.submit_stream(
                request.id,
                request.slot,
                reservation,
                move |cancel, stream| {
                    state.store.check_grant()?;
                    crate::browse::search_content(
                        &state,
                        search,
                        &state
                            .host_tools
                            .isolated_git_per_request(request.asked_by_person),
                        cancel,
                        stream,
                    )
                },
            )
            .await;
            return;
        }
        body => body,
    };
    lane.submit_paged(
        request.id,
        request.slot,
        part_bytes,
        reservation,
        move |cancel| {
            state.store.check_grant()?;
            crate::browse::serve(
                &state,
                id,
                body,
                &state
                    .host_tools
                    .isolated_git_per_request(request.asked_by_person),
                cancel,
            )
        },
    )
    .await;
}

/// Forwards state broadcasts to one client. A client that fell behind cannot repair itself from
/// the stream, so it is sent a fresh snapshot instead.
async fn forward_broadcasts(
    state: Arc<AppState>,
    mut events: broadcast::Receiver<Event>,
    outbound: mpsc::Sender<Event>,
) {
    loop {
        let event = match events.recv().await {
            Ok(event) => event,
            Err(broadcast::error::RecvError::Lagged(_)) => match build_snapshot(&state).await {
                Ok(snapshot) => {
                    if outbound.send(snapshot).await.is_err() {
                        return;
                    }
                    // Whatever prompt or request the client lagged past is asked again; see the
                    // initial snapshot.
                    for question in pending_questions(&state).await {
                        if outbound.send(question).await.is_err() {
                            return;
                        }
                    }
                    continue;
                }
                Err(err) => {
                    tracing::error!(%err, "rebuilding the state snapshot failed");
                    return;
                }
            },
            Err(broadcast::error::RecvError::Closed) => return,
        };
        if outbound.send(event).await.is_err() {
            return;
        }
    }
}

/// What the daemon is waiting on the user for, to put to a client again after a `snapshot`: the
/// trust prompts, then the session requests, oldest first.
async fn pending_questions(state: &AppState) -> Vec<Event> {
    let mut questions = crate::session::trust::pending_prompts(state).await;
    questions.extend(crate::session_request::pending_events(state));
    questions
}

/// Check the live connection's principal before passing a request to the coordinator.
async fn handle_request(
    state: &Arc<AppState>,
    text: &str,
    principal: Principal,
    caller: Option<&crate::coordinator::direct::host::Caller>,
) -> (Event, Option<Followup>) {
    let request: Request = match serde_json::from_str(text) {
        Ok(request) => request,
        Err(err) => return (Event::unreadable_request(&err.to_string()), None),
    };
    let id = request.id.clone();
    let authority = request.body.authority();
    if !principal.allows(authority) {
        let refusal = if matches!(
            authority,
            Authority::LaunchOnly
                | Authority::EnableAccess
                | Authority::DisableSsh
                | Authority::ChangeBrowserPort
                | Authority::RotateOwnerKey
        ) {
            crate::coordinator::remote_access::refused_to_browser()
        } else {
            crate::coordinator::direct::Refusal::Forbidden.error()
        };
        return (Event::from_error(id, &refusal), None);
    }
    use crate::protocol::RequestBody;
    if matches!(
        request.body,
        RequestBody::GetExternalMcp
            | RequestBody::RefreshExternalMcpProfiles
            | RequestBody::SetExternalMcp { .. }
            | RequestBody::SetExternalMcpPort { .. }
            | RequestBody::IssueExternalMcpToken { .. }
            | RequestBody::EnableExternalMcpInternet { .. }
            | RequestBody::EnableManagedExternalMcp { .. }
            | RequestBody::RetryExternalMcpInternet { .. }
            | RequestBody::DisableExternalMcpInternet
            | RequestBody::IssueExternalMcpInternetToken { .. }
            | RequestBody::SetExternalMcpTokenInternet { .. }
            | RequestBody::RenameExternalMcpToken { .. }
            | RequestBody::RevokeExternalMcpToken { .. }
    ) {
        let reply = crate::mcp::external::manage(state, id.clone(), request.body).await;
        return (
            reply.unwrap_or_else(|err| Event::from_error(id, &err)),
            None,
        );
    }
    if let crate::protocol::RequestBody::Direct { operation } = request.body {
        let result = match (state.direct.get(), caller) {
            (Some(service), Some(caller)) => service.handle(state, caller, operation).await,
            _ => Err(crate::coordinator::direct::Refusal::Unavailable),
        };
        return (
            match result {
                Ok(result) => Event::DirectResult { id, result },
                Err(error) => Event::from_error(id, &error.error()),
            },
            None,
        );
    }
    match crate::coordinator::handle_deferred(state, request.id, request.body, caller).await {
        Ok((event, followup)) => (event.unwrap_or(Event::Ack { id }), followup),
        Err(err) => (Event::from_error(id, &err), None),
    }
}

/// The `id` a request text carries, if it is a JSON object with a string one.
fn request_id(text: &str) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct Frame<'a> {
        #[serde(borrow)]
        id: Option<std::borrow::Cow<'a, str>>,
    }
    let frame = serde_json::from_str::<Frame>(text).ok()?;
    frame.id.map(std::borrow::Cow::into_owned)
}

/// What `handling` ends with, run as a task of its own so that a panic in it ends there: the
/// request `id` is then answered with an internal error, never left for the client to wait on.
async fn answered(
    id: Option<String>,
    handling: impl std::future::Future<Output = (Event, Option<Followup>)> + Send + 'static,
) -> (Event, Option<Followup>) {
    match tokio::spawn(handling).await {
        Ok(handled) => handled,
        Err(err) => {
            tracing::error!(%err, request = ?id, "a request handler stopped unexpectedly");
            let failure = anyhow::anyhow!("the daemon failed while handling the request");
            (Event::from_error(id, &failure), None)
        }
    }
}

// Gathering the local connection details can wait on the system's SSH service manager.
async fn build_snapshot(state: &Arc<AppState>) -> anyhow::Result<Event> {
    let state = Arc::clone(state);
    tokio::task::spawn_blocking(move || snapshot(&state)).await?
}

fn snapshot(state: &Arc<AppState>) -> anyhow::Result<Event> {
    let mut workspaces = state.store.list_workspaces()?;
    for workspace in &mut workspaces {
        state
            .field_versions
            .stamp_workspace(workspace, Stamp::Snapshot);
    }
    let mut projects = state.store.list_projects()?;
    for project in &mut projects {
        state.field_versions.stamp_project(project, Stamp::Snapshot);
    }
    let mut settings = state.store.get_settings()?;
    state
        .field_versions
        .stamp_settings(&mut settings, Stamp::Snapshot);
    Ok(Event::Snapshot {
        hosts: state.store.list_hosts()?,
        workspaces,
        projects,
        sessions: state
            .store
            .list_sessions()?
            .into_iter()
            .map(|session| state.wire_session(session))
            .collect(),
        trusted_directories: state.store.trusted_directories()?,
        settings,
        providers: crate::protocol::registered_providers(),
        git_statuses: state.git_statuses(),
        agent_availability: state.agent_availability(),
        account_quotas: state.account_quotas.list(),
        account_logins: state.account_logins.running(),
        account_sharing: state.account_sharing_states()?,
        agent_cli_statuses: state.agent_clis.statuses(),
        daemon_update: state.daemon_update.status().map(Box::new),
        home_dir: crate::paths::known_home_dir().map(|home| home.to_string_lossy().into_owned()),
        host: {
            let mut host = crate::protocol::HostInfo::of(
                crate::platform::HostFacts::current(),
                state.follows_application(),
            );
            host.direct_access = Some(state.direct.get().is_some());
            host
        },
        keep_awake_held: state.keep_awake_held(),
        shell_terminals: state.shell_terminals.list(),
        remote_access: state.remote_access.info(state),
        attachments: Some(crate::session::attachment::limits()),
        message_queues: Some(state.message_queues()),
        held_messages: Some(state.held_messages()),
        push_service: crate::coordinator::push::service(state),
    })
}

#[cfg(test)]
mod uploads_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::PATIENCE;

    /// A sink that records what it is sent, or — `stalled` — never takes anything.
    struct RecordingSink {
        sent: Arc<std::sync::Mutex<Vec<String>>>,
        stalled: bool,
    }

    impl futures_util::Sink<Message> for RecordingSink {
        type Error = axum::Error;

        fn poll_ready(
            self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            if self.stalled {
                std::task::Poll::Pending
            } else {
                std::task::Poll::Ready(Ok(()))
            }
        }

        fn start_send(self: std::pin::Pin<&mut Self>, item: Message) -> Result<(), Self::Error> {
            if let Message::Text(text) = item {
                self.sent.lock().unwrap().push(text);
            }
            Ok(())
        }

        fn poll_flush(
            self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn poll_close(
            self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }
    }

    /// A frame as the connection's loop reads it for a conversation request.
    fn conversation_frame(text: &str) -> Option<Result<Request, String>> {
        conversation_request(text, frame_type(text).as_deref())
    }

    /// The three conversation requests are served by the connection itself, so they are picked out
    /// of the frames by their type; everything else, including a frame that is no request at all,
    /// goes the usual way, and a conversation request that does not read is answered as unreadable.
    #[test]
    fn conversation_requests_are_picked_out_of_the_frames_by_type() {
        let picked = conversation_frame(
            r#"{"type":"subscribe_session_conversation","id":"a","session":"s","limit":5}"#,
        );
        let Some(Ok(request)) = picked else {
            panic!("a conversation request");
        };
        assert_eq!(request.id.as_deref(), Some("a"));
        assert!(matches!(
            request.body,
            crate::protocol::RequestBody::SubscribeSessionConversation { limit: Some(5), .. }
        ));
        for frame in [
            r#"{"type":"unsubscribe_session_conversation","session":"s"}"#,
            r#"{"type":"read_session_conversation","session":"s","epoch":1,"before":2}"#,
        ] {
            assert!(matches!(conversation_frame(frame), Some(Ok(_))), "{frame}");
        }
        for frame in [
            r#"{"type":"read_session_history","session":"s"}"#,
            r#"{"type":"list_project_dir"}"#,
            r#"{"session":"s"}"#,
            r#"{"type":5}"#,
            "not json",
            "",
        ] {
            assert!(conversation_frame(frame).is_none(), "{frame}");
        }
        // Of a conversation type but not a readable request: reported, not passed on.
        assert!(matches!(
            conversation_frame(r#"{"type":"read_session_conversation","session":"s"}"#),
            Some(Err(_))
        ));
    }

    #[tokio::test]
    async fn the_writer_sends_a_waiting_control_event_before_waiting_browse_replies() {
        let (control_tx, control) = mpsc::channel(8);
        let (content_tx, content) = mpsc::channel(8);
        for n in 0..3 {
            content_tx
                .send(Frame::standalone(&format!("reply-{n}")))
                .await
                .unwrap();
        }
        control_tx
            .send(Event::Ack {
                id: Some("control".into()),
            })
            .await
            .unwrap();
        drop((control_tx, content_tx));
        let sent = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = RecordingSink {
            sent: sent.clone(),
            stalled: false,
        };
        write_frames(
            sink,
            control,
            content,
            PATIENCE,
            PATIENCE,
            Principal::LocalLaunch,
            None,
        )
        .await;
        let sent = sent.lock().unwrap();
        assert!(sent[0].contains("\"control\""), "{sent:?}");
    }

    #[tokio::test]
    async fn the_writer_gives_up_on_a_client_that_stops_reading() {
        let (control_tx, control) = mpsc::channel::<Event>(8);
        let (_content_tx, content) = mpsc::channel::<Frame>(8);
        control_tx.send(Event::Ack { id: None }).await.unwrap();
        let sink = RecordingSink {
            sent: Default::default(),
            stalled: true,
        };
        let deadline = std::time::Duration::from_millis(50);
        tokio::time::timeout(
            PATIENCE,
            write_frames(
                sink,
                control,
                content,
                deadline,
                PATIENCE,
                Principal::LocalLaunch,
                None,
            ),
        )
        .await
        .expect("the writer ends at its deadline while the control queue is still open");
    }

    /// A heartbeat short enough for a test to sit through.
    const QUICK: Heartbeat = Heartbeat {
        interval: std::time::Duration::from_millis(50),
        timeout: std::time::Duration::from_millis(300),
    };

    /// Serves the control socket alone, with `heartbeat`, on a loopback port; the access checks are
    /// not what these tests are about.
    async fn serve_control(
        heartbeat: Heartbeat,
    ) -> (u16, Arc<AppState>, crate::test_support::ScratchDir) {
        let (state, dir) = crate::test_support::app_state("control-heartbeat");
        let port = serve_control_of(state.clone(), heartbeat).await;
        (port, state, dir)
    }

    /// [`serve_control`] for a state the test made.
    pub(super) async fn serve_control_of(state: Arc<AppState>, heartbeat: Heartbeat) -> u16 {
        let served = state.clone();
        let app = axum::Router::new().route(
            "/ws/control",
            axum::routing::get(move |ws: WebSocketUpgrade| {
                let state = served.clone();
                async move {
                    ws.on_upgrade(move |socket| {
                        handle_control(socket, state, heartbeat, Admission::local())
                    })
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, app).await });
        port
    }

    /// Waits until `state` has `count` broadcast listeners.
    async fn wait_for_subscribers(state: &AppState, count: usize) {
        tokio::time::timeout(PATIENCE, async {
            while state.subscriber_count() != count {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{} listeners, not {count}", state.subscriber_count()));
    }

    #[tokio::test]
    async fn a_client_that_falls_silent_is_dropped_within_the_heartbeat_timeout() {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

        let (port, state, _dir) = serve_control(QUICK).await;
        let baseline = state.subscriber_count();
        // Taken before connecting, so it is earlier than the daemon starts timing the silence.
        let connected = tokio::time::Instant::now();
        // A raw client that completes the handshake and then sends nothing at all, not even the
        // pongs a WebSocket library answers pings with: its traffic is silently gone.
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        stream
            .write_all(
                format!(
                    "GET /ws/control HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: Upgrade\r\n\
                     Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\
                     Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line).await.unwrap();
        assert!(line.contains(" 101 "), "{line}");
        while line != "\r\n" {
            line.clear();
            reader.read_line(&mut line).await.unwrap();
        }
        wait_for_subscribers(&state, baseline + 1).await;

        // Frames until the daemon closes the connection, by opcode.
        let mut opcodes = Vec::new();
        tokio::time::timeout(PATIENCE, async {
            loop {
                let mut head = [0u8; 2];
                if reader.read_exact(&mut head).await.is_err() {
                    return;
                }
                let len = match head[1] & 0x7f {
                    126 => reader.read_u16().await.unwrap() as usize,
                    127 => reader.read_u64().await.unwrap() as usize,
                    len => len as usize,
                };
                let mut payload = vec![0u8; len];
                reader.read_exact(&mut payload).await.unwrap();
                opcodes.push(head[0] & 0x0f);
            }
        })
        .await
        .expect("the daemon drops the silent connection");
        let elapsed = connected.elapsed();

        assert_eq!(
            opcodes[..2],
            [0x1, 0x1],
            "the hello and the snapshot first: {opcodes:?}"
        );
        assert!(
            opcodes.contains(&0x9),
            "pinged while it lasted: {opcodes:?}"
        );
        assert!(
            elapsed >= QUICK.timeout,
            "dropped after {elapsed:?}, before the timeout"
        );
        // What the connection held is given back: its place among the broadcast's listeners.
        wait_for_subscribers(&state, baseline).await;
    }

    #[tokio::test]
    async fn a_client_that_answers_pings_stays_connected_and_its_ping_is_acknowledged() {
        use tokio_tungstenite::tungstenite::Message as Frame;

        let (port, state, _dir) = serve_control(QUICK).await;
        let baseline = state.subscriber_count();
        let (mut socket, _) =
            tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/ws/control"))
                .await
                .unwrap();
        // Reading is what makes the library answer pings; this reads, and answers, for three
        // timeouts' worth of time.
        let mut pings = 0;
        let quiet_until = tokio::time::Instant::now() + QUICK.timeout * 3;
        while let Ok(frame) = tokio::time::timeout_at(quiet_until, socket.next()).await {
            match frame.expect("the connection stays open").unwrap() {
                Frame::Ping(_) => pings += 1,
                Frame::Close(_) => panic!("closed while answering pings"),
                _ => {}
            }
        }
        assert!(pings >= 3, "{pings} pings");
        assert_eq!(state.subscriber_count(), baseline + 1);

        socket
            .send(Frame::Text(r#"{"type":"ping","id":"beat"}"#.into()))
            .await
            .unwrap();
        let reply = loop {
            match tokio::time::timeout(PATIENCE, socket.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap()
            {
                Frame::Text(text) => {
                    break serde_json::from_str::<serde_json::Value>(&text).unwrap()
                }
                _ => continue,
            }
        };
        assert_eq!(reply, serde_json::json!({"type": "ack", "id": "beat"}));
    }

    #[tokio::test]
    async fn a_request_handler_that_panics_is_answered_with_an_internal_error() {
        assert_eq!(
            request_id(r#"{"id":"r1","type":"x"}"#).as_deref(),
            Some("r1")
        );
        assert_eq!(request_id("not json"), None);
        let (reply, followup) = answered(Some("r1".to_string()), async {
            panic!("a handler bug");
        })
        .await;
        let reply = serde_json::to_value(reply).unwrap();
        assert_eq!(reply["type"], "error");
        assert_eq!(reply["id"], "r1");
        assert_eq!(reply["code"], "internal_error");
        assert!(followup.is_none());
    }

    #[tokio::test]
    async fn a_request_that_is_handled_is_answered_as_handled_whatever_happened_to_others() {
        // One request's handler panics; the one beside it, handled as usual, still has its own answer.
        let (panicked, handled) = tokio::join!(
            answered(Some("bad".to_string()), async {
                panic!("a handler bug");
            }),
            answered(Some("good".to_string()), async {
                (
                    Event::Ack {
                        id: Some("good".to_string()),
                    },
                    None,
                )
            }),
        );
        let panicked = serde_json::to_value(panicked.0).unwrap();
        assert_eq!(
            (panicked["type"].as_str(), panicked["id"].as_str()),
            (Some("error"), Some("bad"))
        );
        assert_eq!(
            serde_json::to_value(handled.0).unwrap(),
            serde_json::json!({"type": "ack", "id": "good"})
        );
    }

    #[tokio::test]
    async fn a_request_with_no_id_whose_handler_panics_is_still_answered_with_an_internal_error() {
        assert_eq!(request_id(r#"{"type":"x"}"#), None);
        assert_eq!(request_id(r#"{"id":7,"type":"x"}"#), None);
        let (reply, _) = answered(None, async {
            panic!("a handler bug");
        })
        .await;
        let reply = serde_json::to_value(reply).unwrap();
        assert_eq!(reply["type"], "error");
        assert_eq!(reply["code"], "internal_error");
        assert!(reply["id"].is_null());
    }

    #[test]
    fn the_snapshot_stamps_each_record_with_its_current_versions() {
        let (state, _dir) =
            crate::test_support::workspace_with_project_and_accounts("snapshot-versions");
        let stamped = |state: &Arc<AppState>| match snapshot(state).unwrap() {
            Event::Snapshot {
                workspaces,
                projects,
                settings,
                ..
            } => (workspaces, projects, settings),
            other => panic!("not a snapshot: {other:?}"),
        };
        let (workspaces, projects, settings) = stamped(&state);
        assert!(workspaces[0].versions.contains_key("launch.claude.model"));
        assert!(projects[0].versions.contains_key("git_workflow.delivery"));
        assert!(settings.versions.contains_key("auto_pull_repositories"));
        assert_eq!(settings.accounts.len(), 3);
        assert!(settings
            .accounts
            .iter()
            .all(|account| account.versions.contains_key("config_dir")));
        // Reading advances nothing: the same snapshot again carries the same versions.
        let (again, _, _) = stamped(&state);
        assert_eq!(again[0].versions, workspaces[0].versions);
    }

    /// The snapshot says whether the daemon is a desktop application's own, which `remote_access`
    /// does not tell: the server form's daemon that serves the browser carries one too.
    #[test]
    fn the_snapshot_says_whether_the_daemon_is_an_applications_own() {
        let (state, _dir) = crate::test_support::app_state("snapshot-application");
        let application = |state: &Arc<AppState>| {
            serde_json::to_value(snapshot(state).unwrap()).unwrap()["host"]["application"].clone()
        };
        assert_eq!(application(&state), false);
        state.set_follows_application();
        assert_eq!(application(&state), true);
    }

    /// The snapshot says where remote access stands only for a daemon that follows the desktop
    /// application: the field is there as null for any other, and a state, off until the user
    /// turns it on, for that one.
    #[test]
    fn the_snapshot_carries_remote_access_only_where_the_daemon_offers_it() {
        use crate::coordinator::remote_access::{WayIn, DEFAULT_BROWSER_PORT};
        use crate::protocol::RemoteAccessState;

        let (state, dir) = crate::test_support::app_state("snapshot-remote-access");
        let remote_access = |state: &Arc<AppState>| match snapshot(state).unwrap() {
            Event::Snapshot { remote_access, .. } => remote_access,
            other => panic!("not a snapshot: {other:?}"),
        };
        assert_eq!(remote_access(&state), None);
        let json = serde_json::to_value(snapshot(&state).unwrap()).unwrap();
        assert!(
            json.as_object().unwrap().contains_key("remote_access"),
            "the field is always there"
        );
        assert!(json["remote_access"].is_null());

        state.set_follows_application();
        state
            .remote_access
            .begin_with(&state, dir.to_path_buf(), true, WayIn::Port);
        let offered = remote_access(&state).expect("offered to the application's daemon");
        assert_eq!(
            (offered.browser_allowed, offered.browser_state),
            (false, RemoteAccessState::Off)
        );
        let json = serde_json::to_value(snapshot(&state).unwrap()).unwrap();
        assert_eq!(json["remote_access"]["browser_state"], "off");
        assert_eq!(json["remote_access"]["browser_allowed"], false);
        assert_eq!(json["remote_access"]["browser_port"], DEFAULT_BROWSER_PORT);
        assert!(json["remote_access"]["address"].is_null());
        drop(state.remote_access.close());
    }

    /// The snapshot carries the composer queue of each session that has queued messages, in the
    /// wire shape of `QueuedMessage`, and none for a session whose queue is empty.
    #[test]
    fn the_snapshot_carries_the_queues_that_hold_a_message() {
        use crate::protocol::{QueuedMessage, QueuedMessageState, QueuedMode, SessionStatus};
        use crate::state::test_support::insert_record;

        let (state, dir) = crate::test_support::app_state("snapshot-message-queues");
        insert_record(&state, &dir, "s", SessionStatus::Interrupted);
        let queues = |state: &Arc<AppState>| {
            serde_json::to_value(snapshot(state).unwrap()).unwrap()["message_queues"].clone()
        };
        assert_eq!(queues(&state), serde_json::json!([]), "none queued");
        state
            .composer_add(
                "s",
                QueuedMessage {
                    id: "m1".to_string(),
                    segments: vec![
                        crate::protocol::MessageSegment::Text {
                            text: "hello ".to_string(),
                        },
                        crate::protocol::MessageSegment::File {
                            path: "a.md".to_string(),
                        },
                    ],
                    command: false,
                    mode: QueuedMode::Manual,
                    state: QueuedMessageState::Waiting,
                    failure: None,
                    created_at: 5,
                    wait: None,
                },
                Vec::new(),
            )
            .unwrap();
        assert_eq!(
            queues(&state),
            serde_json::json!([{
                "session": "s",
                "messages": [{
                    "id": "m1",
                    "segments": [
                        {"kind": "text", "text": "hello "},
                        {"kind": "file", "path": "a.md"},
                    ],
                    "command": false, "mode": "manual", "state": "waiting",
                    "created_at": 5
                }]
            }])
        );
        state.composer_withdraw("s", "m1", |_| true).unwrap();
        assert_eq!(queues(&state), serde_json::json!([]), "emptied again");
    }

    #[tokio::test]
    async fn direct_requests_are_gated_on_the_connection_before_dispatch() {
        let (state, _dir) = crate::test_support::app_state("control-direct");
        let direct = r#"{"type":"direct","id":"d","operation":{"kind":"status"},"role":"launch"}"#;
        let list = r#"{"type":"direct","id":"d","operation":{"kind":"list"}}"#;
        let disable = r#"{"type":"direct","id":"d","operation":{"kind":"disable","revision":"r"},"role":"launch"}"#;
        let rename = r#"{"type":"direct","id":"d","operation":{"kind":"rename","revision":"r","device":"device","name":"Laptop"}}"#;
        let detached = r#"{"type":"direct","id":"d","operation":{"kind":"issue","revision":"r","detached":true}}"#;
        let access = r#"{"type":"set_remote_access","id":"d","allowed":false,"role":"launch"}"#;
        let paired = Principal::Paired([1; 32]);
        for (caller, frame, expected) in [
            (Principal::Owner, direct, "direct_unavailable"),
            (Principal::LocalLaunch, direct, "direct_unavailable"),
            (Principal::Launch, direct, "direct_unavailable"),
            (Principal::Browser, direct, "direct_unavailable"),
            (paired, direct, "direct_unavailable"),
            (Principal::Owner, list, "direct_unavailable"),
            (Principal::Launch, list, "direct_unavailable"),
            (paired, list, "direct_unavailable"),
            (Principal::LocalLaunch, disable, "direct_unavailable"),
            (Principal::Owner, disable, "direct_unavailable"),
            (Principal::Launch, disable, "direct_unavailable"),
            (Principal::Browser, disable, "direct_unavailable"),
            (paired, disable, "direct_forbidden"),
            (Principal::LocalLaunch, rename, "direct_unavailable"),
            (Principal::Owner, rename, "direct_unavailable"),
            (Principal::Launch, rename, "direct_unavailable"),
            (paired, rename, "direct_unavailable"),
            (Principal::LocalLaunch, detached, "direct_unavailable"),
            (Principal::Launch, detached, "direct_forbidden"),
            (Principal::Owner, detached, "direct_forbidden"),
            (Principal::Browser, detached, "direct_forbidden"),
            (paired, detached, "direct_forbidden"),
            (paired, access, "remote_access_unavailable"),
            (Principal::Browser, access, "remote_access_unavailable"),
            (Principal::Owner, access, "remote_access_refused_to_browser"),
            (
                Principal::Launch,
                access,
                "remote_access_refused_to_browser",
            ),
            (Principal::Anonymous, direct, "direct_forbidden"),
            (Principal::Agent, direct, "direct_forbidden"),
        ] {
            let (reply, followup) = handle_request(&state, frame, caller, None).await;
            let value = serde_json::to_value(reply).unwrap();
            assert!(followup.is_none());
            assert_eq!(value["id"], "d");
            assert_eq!(value["type"], "error");
            assert_eq!(value["code"], expected, "{caller:?}, {frame}");
        }
    }

    #[tokio::test]
    async fn a_snapshot_announces_the_live_access_path_and_offers_rename_on_a_supported_host() {
        let (state, _dir) = crate::test_support::app_state("control-direct-rename-capability");
        let mut unavailable = snapshot(&state).unwrap();
        assert!(visible(&mut unavailable, Principal::LocalLaunch));
        let value = serde_json::to_value(unavailable).unwrap();
        assert!(value["host"].get("direct_device_rename").is_none());

        for (principal, via) in [
            (Principal::LocalLaunch, "local"),
            (Principal::Launch, "ssh"),
            (Principal::Owner, "ssh"),
            (Principal::Browser, "browser"),
            (Principal::Paired([1; 32]), "direct"),
        ] {
            let mut supported = snapshot(&state).unwrap();
            let Event::Snapshot { host, .. } = &mut supported else {
                panic!("a control snapshot");
            };
            host.direct_access = Some(true);
            assert!(visible(&mut supported, principal));
            let value = serde_json::to_value(supported).unwrap();
            assert_eq!(value["host"]["access_via"], via);
            assert_eq!(value["host"]["direct_access"], true);
            assert_eq!(value["host"]["direct_device_rename"], true);
        }
    }

    /// `handle_request` for `body`, as the reply's JSON.
    async fn asked(state: &Arc<AppState>, body: serde_json::Value) -> serde_json::Value {
        let (reply, _) =
            handle_request(state, &body.to_string(), Principal::LocalLaunch, None).await;
        serde_json::to_value(reply).unwrap()
    }

    #[tokio::test]
    async fn only_local_launch_can_manage_external_mcp_tokens_or_receive_the_secret() {
        use serde_json::json;

        let (state, _dir) = crate::test_support::app_state("control-external-mcp");
        for principal in [
            Principal::Launch,
            Principal::Owner,
            Principal::Browser,
            Principal::Paired([1; 32]),
        ] {
            for request in [
                json!({"type":"get_external_mcp"}),
                json!({"type":"refresh_external_mcp_profiles"}),
                json!({"type":"retry_external_mcp_internet","audience":"stale"}),
                json!({"type":"enable_managed_external_mcp","audience":"stale"}),
                json!({"type":"set_external_mcp","enabled":true}),
                json!({"type":"set_external_mcp_port","port":2222}),
                json!({"type":"issue_external_mcp_token","name":"Refused"}),
                json!({"type":"enable_external_mcp_internet","audience":"unapproved"}),
                json!({"type":"disable_external_mcp_internet"}),
                json!({"type":"issue_external_mcp_internet_token","audience":"unapproved","name":"Refused"}),
                json!({"type":"set_external_mcp_token_internet","token_id":"test","audience":"unapproved","enabled":true}),
                json!({"type":"set_external_mcp_token_internet","token_id":"test","audience":"unapproved","enabled":false}),
                json!({"type":"rename_external_mcp_token","token_id":"test","name":"Refused"}),
                json!({"type":"revoke_external_mcp_token","token_id":"test"}),
            ] {
                let (reply, _) =
                    handle_request(&state, &request.to_string(), principal, None).await;
                let refused = serde_json::to_value(reply).unwrap();
                assert_eq!(
                    refused["code"], "remote_access_refused_to_browser",
                    "{refused}"
                );
            }
            let mut event = snapshot(&state).unwrap();
            assert!(visible(&mut event, principal));
            let snapshot = serde_json::to_value(event).unwrap();
            assert!(snapshot["host"].get("external_mcp").is_none());
            assert!(snapshot.get("internet").is_none());
            assert!(snapshot.get("secret").is_none());
        }

        let launch = Principal::LocalLaunch;
        let mut event = snapshot(&state).unwrap();
        assert!(visible(&mut event, launch));
        assert_eq!(
            serde_json::to_value(event).unwrap()["host"]["external_mcp"],
            true
        );
        let initial = asked(&state, json!({"type":"get_external_mcp"})).await;
        assert_eq!(initial["enabled"], false);
        assert_eq!(initial["tokens"], json!([]));
        let refreshed = asked(&state, json!({"type":"refresh_external_mcp_profiles"})).await;
        assert_eq!(refreshed["type"], "external_mcp_status");
        assert!(refreshed.get("secret").is_none());
        assert!(refreshed.get("issued_token_id").is_none());
        let stopped = asked(
            &state,
            json!({"type":"retry_external_mcp_internet","audience":"stale"}),
        )
        .await;
        assert_eq!(stopped["code"], "external_mcp_profile_changed", "{stopped}");
        let unapproved = asked(
            &state,
            json!({"type":"enable_managed_external_mcp","audience":"stale"}),
        )
        .await;
        assert_eq!(
            unapproved["code"], "external_mcp_profile_changed",
            "{unapproved}"
        );
        assert_eq!(initial["internet"]["state"], "setup_required");
        assert_eq!(initial["internet"]["enabled"], false);
        assert!(initial["internet"]["address"].is_null());
        assert!(initial["internet"]["audience"].is_null());

        let (issued, _) = handle_request(
            &state,
            &json!({"type":"issue_external_mcp_token","id":"issue","name":" Local "}).to_string(),
            launch,
            None,
        )
        .await;
        for principal in [
            Principal::Launch,
            Principal::Owner,
            Principal::Browser,
            Principal::Paired([1; 32]),
        ] {
            assert!(!visible(&mut issued.clone(), principal));
        }
        let issued = serde_json::to_value(issued).unwrap();
        assert_eq!(issued["id"], "issue");
        assert_eq!(issued["type"], "external_mcp_status");
        assert!(issued["secret"].as_str().is_some());
        assert_eq!(issued["tokens"][0]["name"], "Local");
        assert_eq!(issued["issued_token_id"], issued["tokens"][0]["id"]);
        let unapproved = asked(
            &state,
            json!({"type":"set_external_mcp_token_internet","token_id":issued["issued_token_id"],"audience":"unapproved","enabled":true}),
        )
        .await;
        assert_eq!(
            unapproved["code"], "external_mcp_profile_changed",
            "{unapproved}"
        );
        assert!(unapproved.get("secret").is_none());
        let listed = asked(&state, json!({"type":"get_external_mcp"})).await;
        assert!(listed.get("secret").is_none());
        assert!(listed.get("issued_token_id").is_none());
        assert_eq!(listed["tokens"], issued["tokens"]);
    }

    #[tokio::test]
    async fn the_control_connection_refuses_requests_for_the_retired_mcp_route() {
        use serde_json::json;

        let (state, _dir) = crate::test_support::app_state("control-external-mcp-retired");
        let audience = "compat:retired";
        let enabled = asked(&state, json!({"type":"set_external_mcp","enabled":true})).await;
        assert_eq!(enabled["enabled"], true, "{enabled}");
        assert!(enabled["address"].is_string(), "{enabled}");

        let refused = asked(
            &state,
            json!({"type":"enable_external_mcp_compatibility","audience":audience}),
        )
        .await;
        assert_eq!(refused["code"], "unreadable_request", "{refused}");
        let detail = refused["params"]["detail"].as_str().unwrap();
        assert!(
            detail.contains("unknown variant")
                && detail.contains("enable_external_mcp_compatibility"),
            "{refused}"
        );

        let request = json!({
            "type":"enable_managed_external_mcp",
            "audience":audience,
            "allow_termination":true
        });
        let refused = asked(&state, request).await;
        assert_eq!(refused["code"], "external_mcp_profile_changed", "{refused}");

        let status = asked(&state, json!({"type":"get_external_mcp"})).await;
        assert_eq!(status["internet"]["state"], "setup_required");
        assert_eq!(status["internet"]["enabled"], false);
        assert!(status.get("compatibility").is_none());
        assert_eq!(status["address"], enabled["address"]);
        assert!(state.store.internet_audience().unwrap().is_none());
        asked(&state, json!({"type":"set_external_mcp","enabled":false})).await;
    }

    #[tokio::test]
    async fn a_local_launch_connection_can_set_the_mcp_port() {
        use serde_json::json;

        let (state, _dir) = crate::test_support::app_state("control-external-mcp-port");
        let port = crate::test_support::ClosedPort::new();
        let changed = asked(
            &state,
            json!({"type":"set_external_mcp_port","id":"port","port":port.port()}),
        )
        .await;
        assert_eq!(changed["type"], "external_mcp_status", "{changed}");
        assert_eq!(changed["id"], "port");
        assert_eq!(changed["configured_port"], port.port());
        assert_eq!(changed["enabled"], false);
        assert!(changed["address"].is_null());
    }

    #[tokio::test]
    async fn a_local_rename_enforces_name_limits_and_cannot_restore_a_revoked_token() {
        use serde_json::json;

        let (state, _dir) = crate::test_support::app_state("control-external-mcp-rename");
        let issued = asked(
            &state,
            json!({"type":"issue_external_mcp_token","name":"Before"}),
        )
        .await;
        let id = issued["tokens"][0]["id"].as_str().expect("a token ID");
        let rename = |name: &str| {
            json!({
                "type": "rename_external_mcp_token", "id": "rename", "token_id": id, "name": name,
            })
        };
        let max_name = "\u{540d}".repeat(100);
        for (name, code) in [
            (" \t".to_owned(), "field_required"),
            (format!("{max_name}x"), "field_too_long"),
        ] {
            let refused = asked(&state, rename(&name)).await;
            assert_eq!(refused["type"], "error");
            assert_eq!(refused["code"], code);
            assert_eq!(refused["params"]["field"], "name");
        }
        let listed = asked(&state, json!({"type":"get_external_mcp"})).await;
        assert_eq!(listed["tokens"], issued["tokens"]);

        let renamed = asked(&state, rename(&format!(" {max_name} "))).await;
        assert_eq!(renamed["id"], "rename");
        assert_eq!(renamed["type"], "external_mcp_status");
        assert_eq!(renamed["tokens"][0]["id"], id);
        assert_eq!(renamed["tokens"][0]["name"], max_name);
        assert!(renamed.get("secret").is_none());

        asked(
            &state,
            json!({"type":"revoke_external_mcp_token","token_id":id}),
        )
        .await;
        let refused = asked(&state, rename("Another name")).await;
        assert_eq!(refused["type"], "error");
        assert_eq!(refused["code"], "external_mcp_token_revoked", "{refused}");
        let listed = asked(&state, json!({"type":"get_external_mcp"})).await;
        assert_eq!(listed["tokens"], json!([]));
    }

    /// A daemon with no push service configured, as every one is by default, says nothing of it in
    /// the snapshot, creates no binding, and knows no binding or occurrence a client names. A
    /// service address a client sends along changes none of it.
    #[tokio::test]
    async fn a_daemon_without_a_push_service_offers_none_and_holds_no_binding() {
        use serde_json::json;

        let (state, _dir) = crate::test_support::app_state("control-push");
        let snapshot = serde_json::to_value(snapshot(&state).unwrap()).unwrap();
        assert!(snapshot.get("push_service").is_none());

        let created = asked(
            &state,
            json!({"type": "create_push_binding", "id": "c", "installation": "key",
                   "origin": "https://elsewhere.example.test"}),
        )
        .await;
        assert_eq!(
            (created["id"].as_str(), created["code"].as_str()),
            (Some("c"), Some("push_binding_unavailable"))
        );
        for request in [
            json!({"type": "update_push_binding", "id": "b", "binding": "x", "generation": 1,
                   "expires_at": 1_800_000_000_000_i64}),
            json!({"type": "get_push_binding", "id": "b", "binding": "x"}),
            json!({"type": "revoke_push_binding", "id": "b", "binding": "x"}),
        ] {
            assert_eq!(
                asked(&state, request).await,
                json!({"type": "push_binding", "id": "b", "binding": "x", "state": "unknown",
                       "sending": "halted"})
            );
        }
        assert_eq!(
            asked(
                &state,
                json!({"type": "get_push_occurrence", "id": "o", "binding": "x",
                       "occurrence": "y"})
            )
            .await,
            json!({"type": "push_occurrence", "id": "o", "binding": "x", "occurrence": "y",
                   "state": "unknown", "session": null, "task": null})
        );
    }

    /// The composer queue's requests are read as the protocol words them: a position or a mode
    /// the protocol does not have is an unreadable request, a refusal carries its code and the
    /// ids it names, and every request that works is answered as the protocol says.
    #[tokio::test]
    async fn the_composer_queue_requests_are_answered_as_the_protocol_says() {
        use crate::protocol::SessionStatus;
        use crate::state::test_support::insert_record;
        use serde_json::json;

        let (state, dir) = crate::test_support::app_state("control-composer");
        insert_record(&state, &dir, "s", SessionStatus::Interrupted);
        let mut record = state.session_record("s").unwrap();
        record.agent = crate::protocol::AgentId::TEST;
        state.save_session(&record).unwrap();

        let a = asked(
            &state,
            json!({"type": "create_queued_message", "id": "r1", "session": "s",
                   "segments": [{"kind": "text", "text": "a"}], "mode": "manual"}),
        )
        .await;
        assert_eq!(
            (a["type"].as_str(), a["id"].as_str()),
            (Some("queued_message_created"), Some("r1"))
        );
        let a = a["message"]
            .as_str()
            .expect("the new message's id")
            .to_string();
        let b = asked(
            &state,
            json!({"type": "create_queued_message", "session": "s",
                   "segments": [{"kind": "text", "text": "b"}], "mode": "manual"}),
        )
        .await["message"]
            .as_str()
            .unwrap()
            .to_string();
        let order = |state: &Arc<AppState>| -> Vec<String> {
            state
                .queued_messages("s")
                .unwrap()
                .into_iter()
                .map(|message| crate::protocol::segments_text(&message.segments))
                .collect()
        };
        assert_eq!(order(&state), ["a", "b"]);

        let moved = asked(&state, json!({"type": "move_queued_message", "id": "m", "session": "s", "message": b, "position": 0})).await;
        assert_eq!(moved, json!({"type": "ack", "id": "m"}));
        assert_eq!(order(&state), ["b", "a"]);
        let past = asked(
            &state,
            json!({"type": "move_queued_message", "session": "s", "message": b, "position": 99}),
        )
        .await;
        assert_eq!(past["type"], "ack");
        assert_eq!(order(&state), ["a", "b"], "past the end puts it last");
        let negative = asked(
            &state,
            json!({"type": "move_queued_message", "session": "s", "message": b, "position": -1}),
        )
        .await;
        assert_eq!(
            (negative["type"].as_str(), negative["code"].as_str()),
            (Some("error"), Some("unreadable_request"))
        );
        assert_eq!(order(&state), ["a", "b"], "nothing moved");

        for (request, what) in [
            (
                json!({"type": "set_queued_message_mode", "session": "s", "message": a, "mode": "now"}),
                "now is no stored mode",
            ),
            (
                json!({"type": "set_session_send_mode", "session": "s", "mode": "sometimes"}),
                "no such default",
            ),
            (
                json!({"type": "create_queued_message", "session": "s"}),
                "no segments field",
            ),
        ] {
            let reply = asked(&state, request).await;
            assert_eq!(reply["code"], "unreadable_request", "{what}: {reply}");
        }
        assert_eq!(
            asked(&state, json!({"type": "set_queued_message_mode", "id": "x", "session": "s", "message": a, "mode": "when_idle"})).await,
            json!({"type": "ack", "id": "x"})
        );
        assert_eq!(
            asked(
                &state,
                json!({"type": "set_session_send_mode", "session": "s", "mode": "when_idle"})
            )
            .await["type"],
            "ack"
        );
        assert_eq!(
            state.session_record("s").unwrap().send_mode,
            crate::protocol::SendMode::WhenIdle
        );

        let blank = asked(
            &state,
            json!({"type": "create_queued_message", "session": "s",
                   "segments": [{"kind": "text", "text": ""}]}),
        )
        .await;
        assert_eq!(
            (blank["code"].as_str(), blank["params"]["field"].as_str()),
            (Some("field_required"), Some("segments"))
        );
        let gone = asked(
            &state,
            json!({"type": "create_queued_message", "session": "gone",
                   "segments": [{"kind": "text", "text": "x"}]}),
        )
        .await;
        assert_eq!(gone["code"], "unknown_session");

        let withdrawn = asked(
            &state,
            json!({"type": "withdraw_queued_message", "id": "w", "session": "s", "message": a}),
        )
        .await;
        assert_eq!(withdrawn, json!({"type": "ack", "id": "w"}));
        let again = asked(
            &state,
            json!({"type": "withdraw_queued_message", "session": "s", "message": a}),
        )
        .await;
        assert_eq!(again["code"], "queued_message_not_found");
        assert_eq!(again["params"]["session"], "s");
        assert_eq!(again["params"]["message"], json!(a));
        assert_eq!(order(&state), ["b"]);
    }

    type Socket = tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >;

    /// A control client that sends requests as JSON and takes the replies by request id,
    /// keeping whatever else arrives (the hello, the snapshot, broadcasts) out of the way.
    pub(super) struct Client {
        pub(super) socket: Socket,
        pub(super) spare: Vec<serde_json::Value>,
    }

    impl Client {
        pub(super) async fn connect(port: u16) -> Self {
            let (socket, _) =
                tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/ws/control"))
                    .await
                    .unwrap();
            Self {
                socket,
                spare: Vec::new(),
            }
        }

        pub(super) async fn send(&mut self, request: serde_json::Value) {
            use tokio_tungstenite::tungstenite::Message as Wire;
            self.socket
                .send(Wire::Text(request.to_string()))
                .await
                .unwrap();
        }

        /// The reply to request `id`, however many other frames come first.
        pub(super) async fn reply(&mut self, id: &str) -> serde_json::Value {
            use tokio_tungstenite::tungstenite::Message as Wire;
            if let Some(at) = self.spare.iter().position(|v| v["id"] == id) {
                return self.spare.remove(at);
            }
            loop {
                let frame = tokio::time::timeout(PATIENCE, self.socket.next())
                    .await
                    .unwrap_or_else(|_| panic!("no reply to {id}"))
                    .expect("the connection stays open")
                    .unwrap();
                if let Wire::Text(text) = frame {
                    let value: serde_json::Value = serde_json::from_str(&text).unwrap();
                    if value["id"] == id {
                        return value;
                    }
                    self.spare.push(value);
                }
            }
        }

        pub(super) async fn ask(
            &mut self,
            id: &str,
            request: serde_json::Value,
        ) -> serde_json::Value {
            self.send(request).await;
            self.reply(id).await
        }
    }

    /// A project of one large text file, served over a control connection.
    struct Browsed {
        fixture: crate::browse::tests::Fixture,
        _dir: crate::test_support::ScratchDir,
    }

    fn browsed(file: &str) -> Browsed {
        let fixture = crate::browse::tests::Fixture::new();
        let dir = crate::test_support::ScratchDir::new("control-parts");
        std::fs::write(dir.join("big.txt"), file).unwrap();
        fixture.project("parts-project", &dir);
        Browsed { fixture, _dir: dir }
    }

    fn read_file(id: &str, part_bytes: Option<u64>) -> serde_json::Value {
        let mut request = serde_json::json!({"id": id, "type": "read_project_file",
            "project": "parts-project", "path": "big.txt"});
        if let Some(part_bytes) = part_bytes {
            request["part_bytes"] = part_bytes.into();
        }
        request
    }

    fn lines(count: usize) -> String {
        (0..count)
            .map(|n| format!("line {n} of the file\n"))
            .collect()
    }

    #[tokio::test]
    async fn a_browse_reply_read_in_parts_joins_to_the_reply_sent_whole() {
        use base64::Engine;
        let b = browsed(&lines(8000));
        let port = serve_control_of(b.fixture.state.clone(), Heartbeat::STANDARD).await;
        let mut client = Client::connect(port).await;

        // A part size below the floor is raised to it.
        let first = client.ask("read", read_file("read", Some(1))).await;
        assert_eq!(first["type"], "reply_part", "{first}");
        let handle = first["reply"].as_str().unwrap().to_string();
        let total = first["total"].as_u64().unwrap();
        let decode = |part: &serde_json::Value| {
            base64::engine::general_purpose::STANDARD
                .decode(part["data"].as_str().unwrap())
                .unwrap()
        };
        let mut joined = decode(&first);
        assert_eq!(joined.len(), 16 * 1024);
        assert_eq!(first["offset"], 0);
        assert!(total > 3 * 16 * 1024, "several parts: {total}");

        let mut round = 0;
        while (joined.len() as u64) < total {
            let id = format!("part-{round}");
            let part = client
                .ask(
                    &id,
                    serde_json::json!({"id": id, "type": "read_reply_part", "reply": handle,
                        "offset": joined.len()}),
                )
                .await;
            assert_eq!(part["type"], "reply_part", "{part}");
            assert_eq!(part["offset"], joined.len());
            assert_eq!(part["total"], total);
            let data = decode(&part);
            assert!(!data.is_empty());
            joined.extend(data);
            round += 1;
        }
        assert_eq!(joined.len() as u64, total);

        // The reply the same request gets with no part size, byte for byte.
        let whole = client.ask("read", read_file("read", None)).await;
        assert_eq!(whole["type"], "project_file", "{whole}");
        let reassembled: serde_json::Value = serde_json::from_slice(&joined).unwrap();
        assert_eq!(reassembled, whole);

        // Its last part released it.
        let gone = client
            .ask(
                "late",
                serde_json::json!({"id": "late", "type": "read_reply_part", "reply": handle,
                    "offset": 0}),
            )
            .await;
        assert_eq!(gone["code"], "reply_part_unavailable", "{gone}");
        assert_eq!(gone["params"]["reply"], handle.as_str());
    }

    #[tokio::test]
    async fn a_reply_that_fits_the_part_size_comes_whole_and_a_newer_read_in_its_slot_supersedes_the_held_one(
    ) {
        let b = browsed(&lines(8000));
        let port = serve_control_of(b.fixture.state.clone(), Heartbeat::STANDARD).await;
        let mut client = Client::connect(port).await;
        let whole = client
            .ask("small", read_file("small", Some(4 * 1024 * 1024)))
            .await;
        assert_eq!(
            whole["type"], "project_file",
            "a part size above the file's reply: {whole}"
        );

        let mut held = read_file("held", Some(1));
        held["slot"] = "viewer".into();
        let first = client.ask("held", held).await;
        assert_eq!(first["type"], "reply_part", "{first}");
        let handle = first["reply"].as_str().unwrap().to_string();
        let mut newer = read_file("newer", None);
        newer["slot"] = "viewer".into();
        let newer = client.ask("newer", newer).await;
        assert_eq!(newer["type"], "project_file", "{newer}");
        let late = client
            .ask(
                "late",
                serde_json::json!({"id": "late", "type": "read_reply_part", "reply": handle,
                    "offset": 16 * 1024}),
            )
            .await;
        assert_eq!(late["code"], "request_superseded", "{late}");
    }

    #[tokio::test]
    async fn a_part_of_a_reply_this_connection_does_not_hold_is_unavailable() {
        let b = browsed(&lines(8000));
        let port = serve_control_of(b.fixture.state.clone(), Heartbeat::STANDARD).await;
        let mut held = Client::connect(port).await;
        let first = held.ask("read", read_file("read", Some(1))).await;
        let handle = first["reply"].as_str().unwrap().to_string();
        // Another connection has no such reply, whatever the handle names on the first.
        let mut other = Client::connect(port).await;
        let reply = other
            .ask(
                "steal",
                serde_json::json!({"id": "steal", "type": "read_reply_part", "reply": handle,
                    "offset": 0}),
            )
            .await;
        assert_eq!(reply["code"], "reply_part_unavailable", "{reply}");
    }
}
