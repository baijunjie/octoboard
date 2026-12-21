//! A session's unanswered set of questions, which a client shows in its Questions card
//! and answers with `submit_question_set` (`Session.pending_question_set`, `get_question_set`).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{PageContent, SessionStatus};

/// A session's unanswered set of questions, as `ask_questions` stored it. A session has at
/// most one: asking again replaces it under a new `id`, and the set's content never changes under
/// its `id`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuestionSet {
    pub id: String,
    /// The session that asked and receives the answers.
    pub session_id: String,
    /// The questions as a page, for the client to draw one per page, with a Submit of its own in
    /// place of the `submit` component. A question is either of:
    ///
    /// - one decision: a required `radio` (a `checkboxes` for a multiple choice) at the top of the
    ///   page, named for the question and labelled with it, whose last option is the generated
    ///   Other (`other: true`, value `__other__`); a `textarea` `<name>_note`, labelled with the
    ///   question's note label, shown while a preset is chosen; and a required `textarea`
    ///   `<name>_answer`, shown while Other is chosen;
    /// - a `section` at the top of the page, whose `heading` is the question's title, whose first
    ///   child is a `markdown` with the question's description where it has one, and whose other
    ///   children are its fields: input fields of a page, and decisions as above.
    ///
    /// A question may be skipped, and a field hidden, by a `visible_when` with a page's meaning: a
    /// question's is on its `section`, or on a decision's choice and note; it names a field of an
    /// earlier question, and a field's one of an earlier question or of its own. A question whose
    /// condition is not met is skipped; a hidden field or a skipped question is neither checked
    /// nor answered.
    ///
    /// A page has no title here.
    pub content: PageContent,
    /// The images each question shows, by the name of the question's first field (a decision's
    /// own name), in the order asked for; a question with none is left out, and so is the whole
    /// field when no question has any.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub images: BTreeMap<String, Vec<QuestionImage>>,
    pub created_at: i64,
}

/// An image a question shows.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuestionImage {
    /// Absent on snapshots taken before file origins were recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub source: Option<super::ImageOrigin>,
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
    /// The id of the set this one replaced, present when the session asked again while that set
    /// was unanswered and its answers were not being delivered. A client holding what the user
    /// had entered into that set (drafts, which question was open) can carry it over to this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub supersedes: Option<String>,
}
