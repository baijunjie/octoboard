//! The session composer's queue as clients manage it, and the sending of its messages: by the
//! daemon once the session is idle (`when_idle`), or at once by the user (send now), resuming a
//! session with no process. Every message is handed to the session's message delivery as the
//! user's own message (`crate::messaging::delivery::write_queued_off_runtime`), under its holds
//! and refusals; what delivery makes of it is placed back in the queue by
//! `crate::state::composer`. The rules are in "The composer queue" in `apps/daemon/PROTOCOL.md`.

use std::future::Future;
use std::sync::Arc;

use anyhow::Result;
use uuid::Uuid;

use super::messages::{checked_command, require_message_images, with_unanswered_note};
use crate::messaging::delivery;
use crate::protocol::{
    error_code, normalised_segments, segments_files, segments_images, segments_text,
    segments_with_paths, CodedError, MessageSegment, ProviderOperation, QueuedMessage,
    QueuedMessageBase, QueuedMessageFailureKind, QueuedMessageState, QueuedMode, SendMode, Session,
    SessionKind, SessionStatus,
};
use crate::session::queued_files;
use crate::session::term::{self, Shape};
use crate::state::composer::{failure_of, refuse_archived, How};
use crate::state::AppState;
use crate::time::now_millis;

/// What a message holds, as a client gives it.
pub(super) struct Content {
    pub segments: Vec<MessageSegment>,
    pub command: bool,
}

/// `create_queued_message`: puts the message at the end of the session's queue, in `mode` or the
/// session's default, and hands it over at once for `now`. Answers its id.
pub(super) async fn create(
    state: &Arc<AppState>,
    session: &str,
    content: Content,
    mode: Option<SendMode>,
) -> Result<String> {
    let record = state.session_record(session)?;
    refuse_archived(record.status, session)?;
    let (content, planned) = checked(state, session, content).await?;
    let mode = mode.unwrap_or(record.send_mode);
    let message = QueuedMessage {
        id: Uuid::new_v4().to_string(),
        segments: content.segments,
        command: content.command,
        // A message sent now that is refused waits for the user, never going by itself later.
        mode: match mode {
            SendMode::WhenIdle => QueuedMode::WhenIdle,
            SendMode::Now | SendMode::Manual => QueuedMode::Manual,
        },
        state: QueuedMessageState::Waiting,
        failure: None,
        created_at: now_millis(),
        wait: None,
    };
    let id = message.id.clone();
    // Stage the copies before publishing their paths. The originals stay available
    // for a retry until the queue accepts the message.
    let moved = commit(planned).await?;
    if let Err(err) = state.composer_add(session, message, moved.paths()) {
        undo(moved).await;
        return Err(err);
    }
    if mode == SendMode::Now {
        let (state, session, id) = (state.daemon_state(), session.to_string(), id.clone());
        tokio::spawn(async move {
            // Its refusal is on the message.
            let _ = send(&state, &session, &id).await;
        });
    } else {
        look_at_queue(state, session);
    }
    moved.finish_off_runtime().await;
    Ok(id)
}

/// What `update_queued_message` changes: each field given replaces its own.
pub(super) struct Change {
    pub base: Option<QueuedMessageBase>,
    pub segments: Option<Vec<MessageSegment>>,
    pub command: Option<bool>,
}

fn check_content(base: Option<&QueuedMessageBase>, message: &QueuedMessage) -> Result<()> {
    if let Some(base) = base {
        let fields = match (
            base.segments != message.segments,
            base.command != message.command,
        ) {
            (true, true) => "segments,command",
            (true, false) => "segments",
            (false, true) => "command",
            (false, false) => return Ok(()),
        };
        return Err(CodedError::raised(
            error_code::WRITE_CONFLICT,
            "queued message changed since it was read",
            &[("fields", fields), ("versions", "{}")],
        ));
    }
    Ok(())
}

/// `update_queued_message`: changes the waiting message, each field given replacing its own.
/// New files are staged before the update. Once accepted, the update removes files
/// the message owned and no longer names.
pub(super) async fn update(
    state: &Arc<AppState>,
    session: &str,
    id: &str,
    change: Change,
) -> Result<Option<QueuedMessageBase>> {
    let Change {
        base,
        segments,
        command,
    } = change;
    let record = state.session_record(session)?;
    refuse_archived(record.status, session)?;
    let current_message = || {
        state
            .queued_messages(session)?
            .into_iter()
            .find(|message| message.id == id)
            .ok_or_else(|| crate::state::composer::not_found(session, id))
    };
    let before = current_message()?;
    if before.state == QueuedMessageState::Sending {
        return Err(crate::state::composer::sending(session, id));
    }
    // A stale edit may still name files the other edit removed. Report the conflict before
    // checking those paths, then check again under the queue lock after moving any new files.
    let check_base = |message: &QueuedMessage| check_content(base.as_ref(), message);
    check_base(&before)?;
    // A concurrent edit can remove an attachment during preparation, before the locked
    // check runs. Prefer a confirmed content conflict over the resulting file error.
    let preparation_error = |err| {
        if base.is_none() {
            return err;
        }
        current_message()
            .ok()
            .and_then(|message| check_base(&message).err())
            .unwrap_or(err)
    };
    // Only what is given is written: a field left out keeps what a concurrent edit gave it.
    let given_segments = segments.is_some();
    let given_command = command.is_some();
    let (content, planned) = checked(
        state,
        session,
        Content {
            segments: segments.unwrap_or_else(|| before.segments.clone()),
            command: command.unwrap_or(before.command),
        },
    )
    .await
    .map_err(preparation_error)?;
    let moved = commit(planned).await.map_err(preparation_error)?;
    let mut saved = None;
    let changed = state.composer_update_files(session, id, moved.paths(), |message| {
        check_base(message)?;
        if given_segments {
            message.segments = content.segments;
        }
        if given_command {
            message.command = content.command;
        }
        // The checks above read the message before this change; a concurrent edit may have
        // changed what this one leaves alone, so what a command must be is checked again on the
        // message as it now stands, and a command's text written normalised.
        if message.command {
            message.segments = command_segments(state, session, &message.segments)?;
        }
        // A later read could already see another edit. Return the exact content this change stored.
        if base.is_some() {
            saved = Some(QueuedMessageBase {
                segments: message.segments.clone(),
                command: message.command,
            });
        }
        Ok(())
    });
    let dropped = match changed {
        Ok(dropped) => dropped,
        Err(err) => {
            undo(moved).await;
            return Err(err);
        }
    };
    state.composer_remove_files(session, &dropped);
    moved.finish_off_runtime().await;
    Ok(saved)
}

/// A command's segments as it is kept: its one text, normalised for the session's agent.
/// Refused for a command with images or files, which is sent alone, and as `send_command`
/// refuses its text.
fn command_segments(
    state: &Arc<AppState>,
    session: &str,
    segments: &[MessageSegment],
) -> Result<Vec<MessageSegment>> {
    if segments.iter().any(|segment| {
        matches!(
            segment,
            MessageSegment::Image { .. } | MessageSegment::File { .. }
        )
    }) {
        return Err(command_not_alone());
    }
    let text = checked_command(state, session, &segments_text(segments))?;
    Ok(vec![MessageSegment::Text { text }])
}

/// The refusal of a slash command given images or files: it is sent alone.
fn command_not_alone() -> anyhow::Error {
    CodedError::raised(
        error_code::FIELD_REQUIRED,
        "a slash command is sent alone, with no images or files",
        &[("field", "segments")],
    )
}

/// Stages the planned files under their claimed names, off the runtime ([`queued_files::Planned`]).
async fn commit(planned: queued_files::Planned) -> Result<queued_files::Moved> {
    tokio::task::spawn_blocking(move || planned.commit()).await?
}

/// Discards staged copies for a refused queue change, off the runtime.
async fn undo(moved: queued_files::Moved) {
    let _ = tokio::task::spawn_blocking(move || moved.undo()).await;
}

/// `set_queued_message_mode`: clears the message's failure, as any change to it does.
pub(super) fn set_message_mode(
    state: &Arc<AppState>,
    session: &str,
    id: &str,
    mode: QueuedMode,
    base: Option<&QueuedMessageBase>,
) -> Result<()> {
    state.composer_update(session, id, |message| {
        check_content(base, message)?;
        message.mode = mode;
        Ok(())
    })?;
    look_at_queue(state, session);
    Ok(())
}

/// `move_queued_message`.
pub(super) fn move_to(state: &Arc<AppState>, session: &str, id: &str, position: u32) -> Result<()> {
    state.composer_move(session, id, position as usize)?;
    look_at_queue(state, session);
    Ok(())
}

/// `withdraw_queued_message`: takes the message off the queue, waiting or waiting on a resume,
/// or out of delivery where it holds it unwritten, and removes the files its own create or update
/// moved in unless it was written already. Refused with `queued_message_sending` while it is being
/// handed over or written.
pub(super) fn withdraw(state: &Arc<AppState>, session: &str, id: &str) -> Result<()> {
    let (_, removable) = state.composer_withdraw(session, id, |ticket| {
        state.outbox.withdraw_queued(session, ticket)
    })?;
    state.composer_remove_files(session, &removable);
    state.after_queue_withdrawal(session);
    Ok(())
}

/// `transfer_queued_message`: moves the message to the end of the session `to`'s queue, as a new
/// message in the mode it has, waiting, with no failure and the time of the transfer. The files it
/// has in this session's composer directory are copied into `to`'s, and the source's removed as a
/// withdrawal removes them (so a message written already leaves them to its agent). Answers the new
/// message's id. Refused, with nothing changed, as a withdrawal is for the message, as
/// `create_queued_message` is for `to` and its agent, with `unreadable_request` (`field: to`) for
/// `to` being the session itself or not of the session's own level: a project session's message
/// goes only to another session of its project, a hub session's only to another hub
/// session of its workspace. Also refused with `queued_message_not_found` for a message whose
/// content changed while it was copied.
pub(super) async fn transfer(
    state: &Arc<AppState>,
    session: &str,
    id: &str,
    to: &str,
) -> Result<String> {
    let record = state.session_record(session)?;
    refuse_archived(record.status, session)?;
    let target = state.session_record(to)?;
    refuse_archived(target.status, to)?;
    refuse_out_of_scope(&record, &target)?;
    let before = state
        .queued_messages(session)?
        .into_iter()
        .find(|message| message.id == id)
        .ok_or_else(|| crate::state::composer::not_found(session, id))?;
    let content = checked_content(
        state,
        to,
        Content {
            segments: before.segments.clone(),
            command: before.command,
        },
    )?;
    let (copying, from, into) = (state.clone(), session.to_string(), to.to_string());
    let (images, files) = (
        segments_images(&content.segments),
        segments_files(&content.segments),
    );
    let copied = tokio::task::spawn_blocking(move || {
        queued_files::copy_between(&copying, &from, &into, &images, &files)
    })
    .await??;
    let message = QueuedMessage {
        id: Uuid::new_v4().to_string(),
        segments: segments_with_paths(&content.segments, &copied.images, &copied.files),
        command: content.command,
        mode: before.mode,
        state: QueuedMessageState::Waiting,
        failure: None,
        created_at: now_millis(),
        wait: None,
    };
    let new_id = message.id.clone();
    let swapped =
        state.composer_transfer(session, &before, to, message, copied.paths(), |ticket| {
            state.outbox.withdraw_queued(session, ticket)
        });
    let removable = match swapped {
        Ok(removable) => removable,
        Err(err) => {
            let _ = tokio::task::spawn_blocking(move || copied.discard()).await;
            // A target deleted meanwhile took its composer directory with it, but not the one the
            // copy made after: forgotten only where the store says the row is gone, never on a
            // failed read.
            if matches!(state.store.get_session(to), Ok(None)) {
                state.composer_forget(to);
            }
            return Err(err);
        }
    };
    state.composer_remove_files(session, &removable);
    state.after_queue_withdrawal(session);
    look_at_queue(state, to);
    Ok(new_id)
}

/// Where a session sits as far as a transfer's scope goes: its level, workspace and project.
struct Place<'a> {
    /// `None` for a level this daemon does not know.
    kind: Option<SessionKind>,
    workspace: &'a str,
    project: Option<&'a str>,
}

impl<'a> Place<'a> {
    fn of(session: &'a Session) -> Self {
        Self {
            kind: Some(session.kind),
            workspace: &session.workspace_id,
            project: session.project_id.as_deref(),
        }
    }
}

/// Whether a message may go from a session at `from` to one at `to`: the same level and workspace,
/// and for project sessions the same project. The UI's `transferableBetween`
/// (`packages/ui/src/sessions/order.ts`) and the iOS app's `QueueTransfer.transferable` are the
/// same rule, and the cases in `apps/daemon/testdata/transfer_scope_cases.json` hold all three to
/// it, run by a test of each.
fn in_transfer_scope(from: &Place, to: &Place) -> bool {
    from.kind == to.kind
        && from.workspace == to.workspace
        && match from.kind {
            Some(SessionKind::Hub) => true,
            Some(SessionKind::Project) => from.project.is_some() && from.project == to.project,
            None => false,
        }
}

/// Refuses a target `to` a message may not be transferred to: the session itself, or one of
/// another level or place ([`in_transfer_scope`]): a project session's message goes only to
/// another session of its project, a hub session's only to another hub session of its
/// workspace.
fn refuse_out_of_scope(from: &Session, to: &Session) -> Result<()> {
    let allowed = from.id != to.id && in_transfer_scope(&Place::of(from), &Place::of(to));
    if allowed {
        return Ok(());
    }
    Err(CodedError::raised(
        error_code::UNREADABLE_REQUEST,
        format!(
            "a queued message of `{}` cannot be transferred to `{}`: only to another session of its own level in its project or workspace",
            from.id, to.id
        ),
        &[("field", "to")],
    ))
}

/// `set_session_send_mode`.
pub(super) fn set_send_mode(state: &Arc<AppState>, session: &str, mode: SendMode) -> Result<()> {
    if !state.store.set_session_send_mode(session, mode)? {
        return Err(CodedError::unknown_session(session));
    }
    state.publish_session_by_id(session);
    Ok(())
}

/// `send_queued_message`: sends the waiting message now, resuming the session first where it has
/// no process.
pub(super) async fn send(state: &Arc<AppState>, session: &str, id: &str) -> Result<()> {
    send_with(state, session, id, |state, session| async move {
        super::resume::resume_session(&state, &session, None, None).await
    })
    .await
}

/// [`send`] with the resume of a session with no process supplied by the caller, so a test needs
/// no agent launched. The message is handed over once the resumed session can take one
/// ([`after_drain`]).
pub(super) async fn send_with<F, R>(
    state: &Arc<AppState>,
    session: &str,
    id: &str,
    resume: R,
) -> Result<()>
where
    R: FnOnce(Arc<AppState>, String) -> F,
    F: Future<Output = Result<()>>,
{
    let record = state.session_record(session)?;
    refuse_archived(record.status, session)?;
    if let Some(waiting) = state.row_told_waiting(session, id) {
        let (state, session) = (state.clone(), session.to_string());
        return tokio::task::spawn_blocking(move || state.send_waiting_message(&session, &waiting))
            .await?;
    }
    // A session still starting or ending reads as running with no process registered: delivery
    // answers for it as for any message of the user's.
    if record.status.has_no_process() {
        state.composer_begin_send(session, id, How::Now, true)?;
        if let Err(err) = resume(state.clone(), session.to_string()).await {
            put_back(state, session, id, How::Now, &err);
            return Err(marked_refusal(state, session, id, err));
        }
        // The resumed session ending again without taking it puts it back; one that has ended
        // already is put back now.
        if state.composer_resumed(id)
            && state
                .session_record(session)
                .is_ok_and(|record| record.status.has_no_process())
        {
            state.composer_resume_ended(session);
        }
        return Ok(());
    }
    let message = state.composer_begin_send(session, id, How::Now, false)?;
    hand_over(state, session, message, How::Now).await
}

/// Hands the message, begun as sending, to the session's delivery; a refusal puts it back as
/// `how` says, and is answered.
async fn hand_over(
    state: &Arc<AppState>,
    session: &str,
    message: QueuedMessage,
    how: How,
) -> Result<()> {
    let id = message.id.clone();
    let (text, shape) = written(state, session, &message);
    match delivery::write_queued_off_runtime(state, session, text, shape, id.clone()).await {
        Ok(_) => Ok(()),
        Err(err) => {
            put_back(state, session, &id, how, &err);
            Err(marked_refusal(state, session, &id, err))
        }
    }
}

/// `err`, the refusal of the hand-over of the message `id`, saying with `queue: "back"` where
/// the message is back in its queue marked with a failure (by [`put_back`] or by what delivery
/// reported of it): the queue's row is where a window shows it, rather than an alert.
fn marked_refusal(
    state: &Arc<AppState>,
    session: &str,
    id: &str,
    err: anyhow::Error,
) -> anyhow::Error {
    if !state.composer_marked(session, id) {
        return err;
    }
    let mut coded = CodedError::of(&err);
    coded.params.insert("queue".to_string(), "back".to_string());
    anyhow::Error::new(coded)
}

/// Puts the message back after its hand-over failed with `err`, before delivery held it, unless
/// what delivery reported of it placed it already. A send now keeps its mode. The daemon's own
/// dispatch leaves it waiting, as it was, where the refusal may pass by the next idle; any other
/// refusal of it is set as its failure and switches it to `manual`, so it is not sent again by
/// itself.
fn put_back(state: &Arc<AppState>, session: &str, id: &str, how: How, err: &anyhow::Error) {
    let coded = err.downcast_ref::<CodedError>();
    let passing = coded.is_some_and(|coded| {
        [
            error_code::SESSION_WAITING_FOR_USER,
            error_code::SESSION_TRUST_PENDING,
            error_code::SESSION_NOT_RUNNING,
            error_code::DAEMON_SHUTTING_DOWN,
        ]
        .contains(&coded.code)
    });
    match (how, passing) {
        (How::Idle, true) => state.composer_back(session, id, None, None),
        (how, _) => {
            let failure = coded.map_or_else(
                || crate::protocol::QueuedMessageFailure {
                    kind: QueuedMessageFailureKind::Refused,
                    code: error_code::INTERNAL_ERROR.as_str().to_string(),
                    params: [("detail".to_string(), err.to_string())].into(),
                    message: err.to_string(),
                },
                |coded| failure_of(QueuedMessageFailureKind::Refused, coded),
            );
            let mode = (how == How::Idle).then_some(QueuedMode::Manual);
            state.composer_back(session, id, Some(failure), mode);
        }
    }
}

/// The text a message is written as, and how it is written besides its text: a command as one,
/// any other as `send_message` writes its segments ([`super::messages::shaped_message`]), with a
/// blank line between its blocks ([`paragraph_breaks`]).
fn written(
    state: &Arc<AppState>,
    session: &str,
    message: &QueuedMessage,
) -> (String, Option<Shape>) {
    if message.command {
        return (segments_text(&message.segments), Some(Shape::Command));
    }
    // The note of an unanswered question set is added as the message is handed over, not when it
    // was queued, since the set may have come or gone meanwhile.
    let segments = with_unanswered_note(state, session, message.segments.clone());
    super::messages::shaped_message(&paragraph_breaks::with_paragraph_breaks(&segments))
}

/// The content checked as a queued message of the session takes it, with the plan of its files'
/// moves into the session's composer directory: nothing is moved yet.
async fn checked(
    state: &Arc<AppState>,
    session: &str,
    content: Content,
) -> Result<(Content, queued_files::Planned)> {
    let Content { segments, command } = checked_content(state, session, content)?;
    let (planning, id) = (state.clone(), session.to_string());
    let (images, files) = (segments_images(&segments), segments_files(&segments));
    let planned =
        tokio::task::spawn_blocking(move || queued_files::plan(&planning, &id, &images, &files))
            .await??;
    let segments = segments_with_paths(&segments, &planned.images, &planned.files);
    Ok((Content { segments, command }, planned))
}

/// The content checked as a queued message of the session takes it, its segments normalised
/// (`normalised_segments`) and a command's for its agent. Refused as `create_queued_message` is.
fn checked_content(state: &Arc<AppState>, session: &str, content: Content) -> Result<Content> {
    let agent = state.session_record(session)?.agent;
    let capabilities = agent.descriptor().capabilities;
    let Content { segments, command } = content;
    let mut segments = normalised_segments(segments);
    let images = segments_images(&segments);
    if command {
        if !capabilities.slash_commands {
            return Err(CodedError::provider_unsupported(
                agent,
                ProviderOperation::SlashCommands,
            ));
        }
        segments = command_segments(state, session, &segments)?;
    } else if term::is_blank_once_stripped(&segments_text(&segments))
        && images.is_empty()
        && segments_files(&segments).is_empty()
    {
        return Err(delivery::blank_text("segments"));
    }
    require_message_images(agent, images.len())?;
    Ok(Content { segments, command })
}

/// Looks at the session's queue after a change to it, as a drain does: a message that can go now
/// goes.
fn look_at_queue(state: &Arc<AppState>, session: &str) {
    if state.composer_has_work(session) {
        after_drain(state, session);
    }
}

/// What the composer queue does once delivery has drained the session `id`'s queue
/// (`AppState::flush_outbox`): hands over the messages a send now waits to give a resumed session
/// once it can take one, and, while the session is idle with nothing held or queued, the first
/// `when_idle` message, one per idle. Started on the runtime, never waited for: the drain that
/// calls it may be the hand-over's own.
pub(crate) fn after_drain(state: &Arc<AppState>, id: &str) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    let Ok(record) = state.session_record(id) else {
        return;
    };
    let Some(live) = state.live_session(id) else {
        return;
    };
    let status = state.agent_status(&record);
    let takes = matches!(status, SessionStatus::Working | SessionStatus::Idle)
        && !live.trust.holds_writes()
        && !record.status.has_no_process();
    if !takes {
        return;
    }
    for message in state.composer_take_after_resume(id) {
        let (state, id) = (state.daemon_state(), id.to_string());
        runtime.spawn(async move {
            let _ = hand_over(&state, &id, message, How::Now).await;
        });
    }
    let idle = status == SessionStatus::Idle
        && state.write_hold(id).is_none()
        && state.outbox.len(id) == 0;
    if idle {
        if let Some(message) = state.composer_take_idle(id) {
            let (state, id) = (state.daemon_state(), id.to_string());
            runtime.spawn(async move {
                let _ = hand_over(&state, &id, message, How::Idle).await;
            });
        }
    }
}

pub(super) mod paragraph_breaks;

#[cfg(all(test, unix))]
mod tests;
