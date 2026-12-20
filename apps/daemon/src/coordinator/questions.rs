//! A session's unanswered question set (`ask_questions`): storing the set a tool call hands over,
//! the card's read of it and its answers, which mark the set as being delivered before they
//! deliver and take the mark back only when the delivery certainly failed, and the withdrawal of
//! the set, when its session is archived or its agent asks for it (`withdraw_questions`). The only
//! writer of the `question_sets` table.
//!
//! The set is no hold on the session: its status is the hand only on the record a client receives
//! (`AppState::wire_session`), so the answers are written into the session like any message, and
//! nothing that reads the agent's own status (a message's hold, an interrupt's refusal) changes.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{bail, Result};
use uuid::Uuid;

use crate::messaging::delivery;
use crate::messaging::texts;
use crate::protocol::{
    error_code, normalised_segments, quoted_path, segments_files, segments_images,
    segments_with_paths, CodedError, Event, MessageSegment, PageContent, QuestionImage,
    QuestionSet, Submission,
};
use crate::session::queued_files;
use crate::state::AppState;
use crate::store::{QuestionSetMark, QuestionSetStored, QuestionSetWithdrawn};
use crate::time::now_millis;

use super::composer::paragraph_breaks::with_paragraph_breaks;
use super::messages::{require_message_images, shaped_message};

/// Whether the message may have reached the session though the write failed: its agent's own queue
/// did not confirm taking it, or the blocking task that wrote it did not come back, and may have
/// written it before it did not.
fn may_have_written(err: &anyhow::Error) -> bool {
    delivery::acceptance_uncertain(err) || err.downcast_ref::<tokio::task::JoinError>().is_some()
}

/// What [`ask`] stored.
pub(crate) struct Asked {
    /// The new set's id.
    pub id: String,
    /// The id of the set it replaced, where the session had one unanswered.
    pub replaced: Option<String>,
}

/// Stores `content` and `images` as `session_id`'s unanswered set, in place of the one it has, and
/// publishes the session, which is what shows the hand and brings the card up in every window.
/// Refused in words for a session that is archived or gone.
pub(crate) fn ask(
    state: &Arc<AppState>,
    session_id: &str,
    content: PageContent,
    images: std::collections::BTreeMap<String, Vec<QuestionImage>>,
) -> Result<Asked> {
    let set = QuestionSet {
        id: Uuid::new_v4().to_string(),
        session_id: session_id.to_string(),
        content,
        images,
        created_at: now_millis(),
    };
    match state.store.replace_question_set(&set)? {
        QuestionSetStored::Stored { replaced } => {
            state.forget_question_set(session_id);
            state.publish_session_by_id(session_id);
            Ok(Asked {
                id: set.id,
                replaced,
            })
        }
        QuestionSetStored::NoSession => {
            bail!("this session is archived, so it cannot ask questions")
        }
    }
}

/// Answers a `get_question_set` request with the set `session` has not had answered, or none.
pub(super) fn get_question_set(
    state: &Arc<AppState>,
    request_id: Option<String>,
    session: String,
) -> Result<Option<Event>> {
    state.session_record(&session)?;
    let question_set = state.store.question_set_of(&session)?;
    Ok(Some(Event::QuestionSet {
        id: request_id,
        session,
        question_set,
    }))
}

/// A question set's answers, delivered to the session that asked. `data` is checked against the
/// set's content as a page's form is, and every shown field's value against its field
/// (`PageContent::check_answers`), a written field's lengths counting its text alone. The set is
/// marked as being delivered before the message is written, so that of several answers racing for
/// it exactly one is delivered and the others are refused with `question_set_already_submitted`.
///
/// `segments` gives written answers as a composer message's segments, by field name. They are
/// checked, and their files planned, before the mark, so a refusal leaves the set answerable; the
/// files are staged in the session's composer directory once the mark is taken. The originals
/// stay available for a retry if delivery certainly failed. Without segments the message
/// carries only the answers in `data`.
///
/// A delivery that certainly failed (the session is not running, the daemon is stopping, the agent
/// refused the message) takes the mark off, so the user can answer again; the set never stopped
/// being pending, so nothing is published. One that was delivered, queued or may have been written
/// deletes the set, and publishes the session, which lowers the hand. A set replaced meanwhile is
/// simply gone by then.
pub(super) async fn submit_question_set(
    state: &Arc<AppState>,
    set_id: &str,
    mut data: serde_json::Value,
    segments: BTreeMap<String, Vec<MessageSegment>>,
) -> Result<()> {
    let unknown = || {
        CodedError::raised(
            error_code::UNKNOWN_QUESTION_SET,
            format!("unknown question set {set_id}"),
            &[("question_set", set_id)],
        )
    };
    let set = state.store.question_set(set_id)?.ok_or_else(unknown)?;
    // Read before anything is checked or planned: a second submission of a set whose answers are
    // being delivered is refused as submitted, whatever it carries.
    if state.store.question_set_submitting(set_id)? == Some(true) {
        return Err(already_submitted(set_id));
    }
    let answers = checked_segments(state, &set, segments)?;
    if let Some(fields) = data.as_object_mut() {
        // In the set's order, so the answers read in the order of the questions.
        for name in set.content.textarea_names() {
            if let Some(given) = answers.get(name) {
                fields.insert(
                    name.to_string(),
                    serde_json::Value::String(answer_text(given)),
                );
            }
        }
    }
    let text_lengths: BTreeMap<String, usize> = answers
        .iter()
        .map(|(name, given)| (name.clone(), text_length(given)))
        .collect();
    let submission = set
        .content
        .check_answers(&data, &text_lengths)
        .map_err(|reason| {
            CodedError::raised(
                error_code::UNREADABLE_REQUEST,
                format!("the answers do not fit the questions: {reason}"),
                &[],
            )
        })?;
    let planned = plan_files(state, &set.session_id, &answers).await?;
    match state.store.mark_question_set_submitting(set_id)? {
        QuestionSetMark::Marked => {}
        QuestionSetMark::Unknown => {
            abandon(planned).await;
            return Err(unknown());
        }
        QuestionSetMark::AlreadySubmitting => {
            abandon(planned).await;
            return Err(already_submitted(set_id));
        }
    }
    // Only the submission holding the mark stages the files. An uncertain write consumes
    // the set but keeps both paths, since the agent may already have the staged copy.
    let (answers, moved) = match commit(planned, answers).await {
        Ok(committed) => committed,
        Err(err) => {
            release(state, &set);
            return Err(err);
        }
    };
    let delivered = deliver(state, &set, &submission, &answers).await;
    match delivered {
        Ok(_) => {
            answered(state, &set);
            if let Some(moved) = moved {
                moved.finish_off_runtime().await;
            }
            Ok(())
        }
        Err(err) if may_have_written(&err) => {
            answered(state, &set);
            Err(err)
        }
        Err(err) => {
            if let Some(moved) = moved {
                let _ = tokio::task::spawn_blocking(move || moved.undo()).await;
            }
            release(state, &set);
            Err(err)
        }
    }
}

/// The refusal of answers for a set whose answers are being delivered.
fn already_submitted(set_id: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::QUESTION_SET_ALREADY_SUBMITTED,
        "this question set's answers are already being delivered",
        &[("question_set", set_id)],
    )
}

/// Writes the answers into the session that asked. The write blocks on the PTY. Queued rather than
/// refused: the user is the one answering, so there is nobody to tell to answer a prompt first,
/// and the answers must not be dropped. Answers with images are written as a composer message
/// with images is ([`super::messages::shaped_message`]), by the entry for Octoboard's own shaped
/// messages, whose queue entry survives a planned stop and a handover as text.
async fn deliver(
    state: &Arc<AppState>,
    set: &QuestionSet,
    submission: &Submission,
    answers: &BTreeMap<String, Vec<MessageSegment>>,
) -> Result<delivery::Delivery> {
    if answers.is_empty() {
        let message = texts::render_question_set_answers(&set.id, submission);
        return delivery::write_message_off_runtime(
            state,
            &set.session_id,
            message,
            delivery::WhenBlocked::Queue,
        )
        .await;
    }
    let spaced: BTreeMap<String, Vec<MessageSegment>> = answers
        .iter()
        .map(|(name, given)| (name.clone(), with_paragraph_breaks(given)))
        .collect();
    let segments = texts::question_set_answers_segments(&set.id, submission, &spaced);
    match shaped_message(&segments) {
        (text, None) => {
            delivery::write_message_off_runtime(
                state,
                &set.session_id,
                text,
                delivery::WhenBlocked::Queue,
            )
            .await
        }
        (text, Some(shape)) => {
            delivery::write_shaped_off_runtime(
                state,
                &set.session_id,
                text,
                shape,
                delivery::WhenBlocked::Queue,
            )
            .await
        }
    }
}

/// Takes the submitting mark off a set whose answers did not reach the session.
fn release(state: &Arc<AppState>, set: &QuestionSet) {
    if let Err(release) = state.store.release_question_set(&set.id) {
        tracing::warn!(
            question_set = %set.id, %release,
            "taking the submitting mark off a question set failed"
        );
    }
}

/// The written answers of a request as a composer message keeps them (`normalised_segments`), a
/// field left with none counting as not given, refused with nothing planned for a key that is no
/// text area of the set, for images to a provider that takes none, and for more than a message's
/// images over all the fields.
fn checked_segments(
    state: &Arc<AppState>,
    set: &QuestionSet,
    segments: BTreeMap<String, Vec<MessageSegment>>,
) -> Result<BTreeMap<String, Vec<MessageSegment>>> {
    let refused = |reason: String| {
        CodedError::raised(
            error_code::UNREADABLE_REQUEST,
            reason,
            &[("field", "segments")],
        )
    };
    let areas = set.content.textarea_names();
    let mut answers = BTreeMap::new();
    for (name, given) in segments {
        if !areas.contains(&name.as_str()) {
            return Err(refused(format!(
                "`{name}` is not a text area of this question set"
            )));
        }
        let given = normalised_segments(given);
        if !given.is_empty() {
            answers.insert(name, given);
        }
    }
    let images: usize = answers
        .values()
        .map(|given| segments_images(given).len())
        .sum();
    if images > 0 {
        require_message_images(state.session_record(&set.session_id)?.agent, images)?;
    }
    Ok(answers)
}

/// The text a written answer counts as in the form's check: its text with each file and image as
/// its path where it stands, so an attachment alone is an answer and a blank text is not.
fn answer_text(given: &[MessageSegment]) -> String {
    given
        .iter()
        .map(|segment| match segment {
            MessageSegment::Image { path } => quoted_path(path),
            other => other.sent().into_owned(),
        })
        .collect()
}

/// The length a written answer counts for its field's limits: the characters of its text, without
/// the files, images and mentions attached to it.
fn text_length(given: &[MessageSegment]) -> usize {
    given
        .iter()
        .map(|segment| match segment {
            MessageSegment::Text { text } => text.chars().count(),
            _ => 0,
        })
        .sum()
}

/// The files of all the written answers, planned together as a queued message's are
/// ([`queued_files::plan`], off the runtime): none for answers with no file.
async fn plan_files(
    state: &Arc<AppState>,
    session_id: &str,
    answers: &BTreeMap<String, Vec<MessageSegment>>,
) -> Result<Option<queued_files::Planned>> {
    let images: Vec<String> = answers
        .values()
        .flat_map(|given| segments_images(given))
        .collect();
    let files: Vec<String> = answers
        .values()
        .flat_map(|given| segments_files(given))
        .collect();
    if images.is_empty() && files.is_empty() {
        return Ok(None);
    }
    let (planning, id) = (state.clone(), session_id.to_string());
    let planned =
        tokio::task::spawn_blocking(move || queued_files::plan(&planning, &id, &images, &files))
            .await??;
    Ok(Some(planned))
}

/// Gives the claimed names of a plan back, moving nothing.
async fn abandon(planned: Option<queued_files::Planned>) {
    if let Some(planned) = planned {
        let _ = tokio::task::spawn_blocking(move || planned.abandon()).await;
    }
}

/// Stages the planned files and gives each answer's segments their composer paths.
async fn commit(
    planned: Option<queued_files::Planned>,
    answers: BTreeMap<String, Vec<MessageSegment>>,
) -> Result<(
    BTreeMap<String, Vec<MessageSegment>>,
    Option<queued_files::Moved>,
)> {
    let Some(planned) = planned else {
        return Ok((answers, None));
    };
    let (images, files) = (planned.images.clone(), planned.files.clone());
    let moved = tokio::task::spawn_blocking(move || planned.commit()).await??;
    let (mut images, mut files) = (images.into_iter(), files.into_iter());
    let answers = answers
        .into_iter()
        .map(|(name, given)| {
            let mine_images: Vec<String> = images
                .by_ref()
                .take(segments_images(&given).len())
                .collect();
            let mine_files: Vec<String> =
                files.by_ref().take(segments_files(&given).len()).collect();
            (name, segments_with_paths(&given, &mine_images, &mine_files))
        })
        .collect();
    Ok((answers, Some(moved)))
}

/// Drops the answered set, and publishes its session so that every window sees the hand lowered.
fn answered(state: &Arc<AppState>, set: &QuestionSet) {
    match state.store.delete_question_set(&set.id) {
        Ok(true) => {
            state.forget_question_set(&set.session_id);
            state.publish_session_by_id(&set.session_id)
        }
        Ok(false) => {}
        Err(err) => {
            tracing::warn!(question_set = %set.id, %err, "deleting an answered question set failed")
        }
    }
}

/// Withdraws the unanswered set of an archived session, and publishes the session when there was
/// one. Called by every archive.
pub(crate) fn withdraw(state: &Arc<AppState>, session_id: &str) {
    match state.store.delete_question_set_of(session_id) {
        Ok(Some(_)) => {
            state.forget_question_set(session_id);
            state.publish_session_by_id(session_id)
        }
        Ok(None) => {}
        Err(err) => {
            tracing::warn!(session = %session_id, %err, "withdrawing a question set failed")
        }
    }
}

/// Withdraws the unanswered set of a session at its agent's request (`withdraw_questions`), unless
/// its answers are being delivered, and publishes the session when it was withdrawn. [`withdraw`]
/// is the archive's, which takes the set whatever its state.
pub(crate) fn withdraw_pending(
    state: &Arc<AppState>,
    session_id: &str,
) -> Result<QuestionSetWithdrawn> {
    let withdrawn = state.store.withdraw_question_set(session_id)?;
    if let QuestionSetWithdrawn::Withdrawn(_) = &withdrawn {
        state.forget_question_set(session_id);
        state.publish_session_by_id(session_id);
    }
    Ok(withdrawn)
}

/// Settles the sets at the daemon's start (see `Store::settle_question_sets`).
pub(crate) fn settle_at_start(state: &Arc<AppState>) -> Result<()> {
    Ok(state.store.settle_question_sets()?)
}

#[cfg(test)]
mod tests;
