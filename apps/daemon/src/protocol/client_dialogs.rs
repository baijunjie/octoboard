//! A blocking dialog a client shows, as it is lent to the external applications that act for the
//! user (`publish_client_dialog`).

use serde::{Deserialize, Serialize};

/// One button of a published dialog.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClientDialogChoice {
    /// What `client_dialog_answered` names the button by.
    pub id: String,
    /// The button's label as the client shows it.
    pub label: String,
    pub effect: ClientDialogEffect,
}

/// What pressing a button of a published dialog does.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientDialogEffect {
    /// Closes the dialog without doing what it asks about.
    Dismiss,
    /// Does what the dialog asks about.
    Confirm,
    /// Does what the dialog asks about, which destroys something or ends something running.
    Destroy,
    /// A way out that is neither.
    Other,
}
