//! A session's unanswered set of decision questions, which a client shows in its Questions panel
//! and answers with `submit_question_set` (`Session.pending_question_set`, `get_question_set`).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{PageContent, SessionStatus};

/// A session's unanswered set of decision questions, as `ask_questions` stored it. A session has at
/// most one: asking again replaces it under a new `id`, and the set's content never changes under
/// its `id`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuestionSet {
    pub id: String,
    /// The session that asked and receives the answers.
    pub session_id: String,
    /// The questions as a page, for the client to draw one per page, with a Submit of its own in
    /// place of the `submit` component. For each question in the order asked: a required `radio`
    /// (a `checkboxes` for a multiple choice) named for the question, whose last option is the
    /// generated Other (`other: true`, value `__other__`); a `textarea` `<name>_note`, labelled
    /// with the question's note label, shown while a preset is chosen; and a required `textarea`
    /// `<name>_answer`, shown while Other is chosen. A page has no title here.
    pub content: PageContent,
    /// The images each question shows, by the question's `name`, in the order asked for; a question
    /// with none is left out, and so is the whole field when no question has any.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub images: BTreeMap<String, Vec<QuestionImage>>,
    pub created_at: i64,
}

/// An image a question shows.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuestionImage {
    /// The image as a `data:` address, embedded when the question was asked.
    pub url: String,
    /// What the image shows: its accessible name.
    pub description: String,
}

/// The unanswered question set a session has, as its record carries it
/// (`Session.pending_question_set`). The set itself is asked for with `get_question_set`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PendingQuestionSet {
    /// The set's id, as `QuestionSet.id` has it. A client holding another set of the session drops
    /// it when this changes.
    pub id: String,
    /// The status the session would show without the set, present only while the set alone makes
    /// the session `waiting_user`. A client keeps what it decides about the agent (whether a
    /// message can be sent now, whether the session is busy) on this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub status_beneath: Option<SessionStatus>,
}
