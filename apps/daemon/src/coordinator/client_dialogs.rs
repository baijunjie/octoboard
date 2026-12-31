//! The blocking dialogs connected clients lend to external applications, so that an application
//! acting for the user can see and answer what holds up a device. The daemon only carries the
//! question and the answer: the client keeps every effect, and checks that the dialog still stands
//! as published before it presses anything. An entry lasts as long as the connection that
//! published it and is taken by its first answer.

use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::Result;
use tokio::sync::watch;

use super::direct::host::Caller;
use crate::protocol::{error_code, ClientDialogChoice, ClientDialogEffect, CodedError, Event};
use crate::state::AppState;

const MAX_PER_CONNECTION: usize = 16;
const MAX_CHOICES: usize = 8;
const MAX_ID: usize = 128;
const MAX_CLIENT: usize = 200;
const MAX_LABEL: usize = 1024;
const MAX_TITLE: usize = 2048;
const MAX_MESSAGE: usize = 32 * 1024;

/// A dialog as its client published it.
#[derive(Debug, Clone)]
pub(crate) struct ClientDialog {
    pub dialog: String,
    pub client: String,
    pub title: String,
    pub message: Option<String>,
    pub local_only: bool,
    pub choices: Vec<ClientDialogChoice>,
}

struct Published {
    owner: Caller,
    dialog: ClientDialog,
}

#[derive(Clone)]
pub(crate) struct ClientDialogs {
    published: Arc<Mutex<Vec<Published>>>,
    changed: watch::Sender<()>,
}

impl Default for ClientDialogs {
    fn default() -> Self {
        Self {
            published: Arc::default(),
            changed: watch::Sender::new(()),
        }
    }
}

fn refused(cause: &str, message: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::CLIENT_DIALOG_REFUSED,
        message,
        &[("cause", cause)],
    )
}

/// A dialog belongs to a control connection, which an external application does not have.
pub(crate) fn no_connection() -> anyhow::Error {
    CodedError::raised(
        error_code::UNREADABLE_REQUEST,
        "a dialog is published over a control connection",
        &[],
    )
}

impl ClientDialog {
    fn check(&self) -> Result<()> {
        let within = |text: &str, limit: usize| !text.trim().is_empty() && text.len() <= limit;
        let fits = within(&self.dialog, MAX_ID)
            && within(&self.client, MAX_CLIENT)
            && within(&self.title, MAX_TITLE)
            && self
                .message
                .as_ref()
                .is_none_or(|text| text.len() <= MAX_MESSAGE)
            && self.choices.len() <= MAX_CHOICES
            && self.choices.iter().enumerate().all(|(index, choice)| {
                within(&choice.id, MAX_ID)
                    && within(&choice.label, MAX_LABEL)
                    && !self.choices[..index]
                        .iter()
                        .any(|other| other.id == choice.id)
            });
        if fits {
            Ok(())
        } else {
            Err(refused(
                "invalid",
                "the dialog's contents are missing or too long",
            ))
        }
    }
}

impl ClientDialogs {
    /// The entries whose connection still stands.
    fn live(&self) -> MutexGuard<'_, Vec<Published>> {
        let mut published = self.published.lock().expect("client dialogs lock poisoned");
        published.retain(|entry| entry.owner.current());
        published
    }

    /// Notified after each publication, withdrawal, answer and lost connection.
    pub(crate) fn changes(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }

    pub(crate) fn list(&self) -> Vec<ClientDialog> {
        self.live()
            .iter()
            .map(|entry| entry.dialog.clone())
            .collect()
    }

    pub(crate) fn publish(&self, owner: &Caller, mut dialog: ClientDialog) -> Result<()> {
        dialog.check()?;
        // Held here too, so that a client's mistake cannot offer a remote confirmation of what it
        // says needs the device.
        if dialog.local_only {
            dialog
                .choices
                .retain(|choice| choice.effect == ClientDialogEffect::Dismiss);
        }
        {
            let mut published = self.live();
            if published
                .iter()
                .any(|entry| entry.dialog.dialog == dialog.dialog)
            {
                return Err(refused(
                    "already_published",
                    "this dialog is already published",
                ));
            }
            let own = published
                .iter()
                .filter(|entry| entry.owner.same_connection(owner))
                .count();
            if own >= MAX_PER_CONNECTION {
                return Err(refused(
                    "too_many",
                    "this connection has too many dialogs published",
                ));
            }
            published.push(Published {
                owner: owner.clone(),
                dialog,
            });
        }
        self.changed.send_replace(());
        Ok(())
    }

    /// Drops the dialogs of ended connections and wakes whoever waits on the list. A connection
    /// calls it as it ends.
    pub(crate) fn connection_ended(&self) {
        drop(self.live());
        self.changed.send_replace(());
    }

    pub(crate) fn withdraw(&self, owner: &Caller, dialog: &str) {
        self.live()
            .retain(|entry| !(entry.owner.same_connection(owner) && entry.dialog.dialog == dialog));
        self.changed.send_replace(());
    }

    /// Takes the dialog, so that one answer is all it gets, and tells its client. False when the
    /// dialog is gone or does not offer `choice`.
    pub(crate) fn answer(&self, state: &AppState, dialog: &str, choice: &str) -> bool {
        {
            let mut published = self.live();
            let Some(index) = published.iter().position(|entry| {
                entry.dialog.dialog == dialog
                    && entry
                        .dialog
                        .choices
                        .iter()
                        .any(|offered| offered.id == choice)
            }) else {
                return false;
            };
            published.remove(index);
        }
        self.changed.send_replace(());
        state.broadcast(Event::ClientDialogAnswered {
            dialog: dialog.to_owned(),
            choice: choice.to_owned(),
        });
        true
    }
}
