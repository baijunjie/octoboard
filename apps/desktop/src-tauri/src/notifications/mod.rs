//! System notifications, which each daemon's window raises for its own sessions, and a click on
//! one bringing forward the window that raised it, or the main one when that window has closed
//! since. A notification may carry a target of the window's own (what the click should open, as
//! the window spells it), which the click hands back to that window as the `notification-chosen`
//! event. The window takes back its notifications whose target no longer needs an answer
//! (`withdraw_notifications`), and a notification with a target takes the place of the window's
//! earlier one with the same target, where the platform can. Both go by the daemon the window
//! shows (its owner: the identity in a remote window's address, empty for the main window), not by
//! the window's label, which a remote window gets anew each time it opens: so a window also reaches
//! what an earlier window on the same daemon left. The window asks the shell to show it
//! (`show_notification`), and the platform's part shows it and hears the click:
//!
//! - `plugin.rs` (every target but macOS): the notification plugin shows it, marked with the
//!   window's label and the target, and reports a click on it to the handler `install` registers,
//!   as far as the system reports it (on Windows only while the toast is on screen, not once it is
//!   in the Action Center). The plugin neither replaces nor takes back a notification it showed.
//! - `macos.rs`: the shell delivers it itself, marked with the window's label, its owner and the
//!   target, and hears the click through a delegate of the user notification center, since the
//!   plugin reports none for a notification without buttons.

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::background::{show_main_window, show_window};
use crate::daemon_window;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;

#[cfg(not(target_os = "macos"))]
mod plugin;
#[cfg(not(target_os = "macos"))]
use plugin as platform;

/// Prepares hearing the clicks on the notifications, before any notification is shown.
pub fn install(app: &AppHandle) {
    platform::install(app);
}

/// The event a click on a notification that carries a target sends the window that raised it,
/// with the target as its payload.
const CHOSEN_EVENT: &str = "notification-chosen";

/// Shows a notification with `title` and `body`, raised by the asking window, and carrying
/// `target` for that window when given.
#[tauri::command]
pub fn show_notification(
    app: AppHandle,
    webview_window: WebviewWindow,
    title: String,
    body: String,
    target: Option<String>,
) -> Result<(), String> {
    let raiser = Raiser {
        label: webview_window.label(),
        owner: &owner_of(&webview_window),
    };
    platform::show(&app, title, body, &raiser, target)
}

/// Takes back the notifications of the asking window's daemon that `which` covers, whether still on
/// screen or left in the system's notification list, where the platform can.
#[tauri::command]
pub fn withdraw_notifications(
    webview_window: WebviewWindow,
    which: Withdrawal,
) -> Result<(), String> {
    platform::withdraw(&owner_of(&webview_window), &which)
}

/// The window raising a notification: its label, which a click brings forward, and its owner.
pub struct Raiser<'a> {
    label: &'a str,
    /// Only the macOS half takes notifications back.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    owner: &'a str,
}

/// Which notifications a withdrawal takes back, by their target. Only the macOS half takes
/// notifications back; elsewhere it is only read from the window's request.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Withdrawal {
    /// The ones carrying one of `targets`.
    Targets { targets: Vec<String> },
    /// The ones whose target starts with `prefix`, except those carrying one of `except`; what a
    /// window no longer needs of a kind after an earlier window on its daemon left some behind.
    AllBut { prefix: String, except: Vec<String> },
}

impl Withdrawal {
    /// Whether the withdrawal takes back a notification carrying `target`.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn covers(&self, target: &str) -> bool {
        match self {
            Withdrawal::Targets { targets } => targets.iter().any(|t| t == target),
            Withdrawal::AllBut { prefix, except } => {
                target.starts_with(prefix.as_str()) && !except.iter().any(|t| t == target)
            }
        }
    }
}

/// The owner of the notifications `window` raises: the identity of the daemon its address names,
/// empty for the main window.
fn owner_of(window: &WebviewWindow) -> String {
    window
        .url()
        .ok()
        .and_then(|url| daemon_window::daemon_identity_in(&url))
        .unwrap_or_default()
}

/// A click on a notification: brings forward the window labelled `label`, or the main one when
/// there is no such window, and hands the window that raised it the notification's `target`. A
/// target is that window's own, so it is dropped when the window has closed since.
fn chosen(app: &AppHandle, label: Option<&str>, target: Option<String>) {
    match label.and_then(|label| app.get_webview_window(label)) {
        Some(window) => {
            show_window(app, &window);
            if let Some(target) = target {
                let _ = app.emit_to(window.label(), CHOSEN_EVENT, target);
            }
        }
        None => show_main_window(app),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn targets(list: &[&str]) -> Vec<String> {
        list.iter().map(|target| (*target).to_owned()).collect()
    }

    #[test]
    fn a_withdrawal_of_targets_covers_those_listed_and_no_other() {
        let which = Withdrawal::Targets {
            targets: targets(&["session:s-1", "session:s-2"]),
        };
        assert!(which.covers("session:s-1"));
        assert!(which.covers("session:s-2"));
        assert!(!which.covers("session:s-3"));
        assert!(!which.covers("session:"));
        assert!(!Withdrawal::Targets { targets: vec![] }.covers("session:s-1"));
    }

    #[test]
    fn a_withdrawal_of_all_but_covers_what_has_the_prefix_and_is_not_excepted() {
        let which = Withdrawal::AllBut {
            prefix: "session:".to_owned(),
            except: targets(&["session:s-2"]),
        };
        assert!(which.covers("session:s-1"));
        assert!(!which.covers("session:s-2"));
        assert!(!which.covers("scheduled-task:t-1"));
        assert!(!which.covers("xsession:s-1"));

        let none_excepted = Withdrawal::AllBut {
            prefix: "session:".to_owned(),
            except: vec![],
        };
        assert!(none_excepted.covers("session:s-2"));
    }

    #[test]
    fn a_withdrawal_is_read_from_the_window_s_request() {
        let which: Withdrawal =
            serde_json::from_str(r#"{"kind":"targets","targets":["session:s-1"]}"#).unwrap();
        assert!(matches!(&which, Withdrawal::Targets { targets } if targets == &["session:s-1"]));

        let which: Withdrawal = serde_json::from_str(
            r#"{"kind":"allBut","prefix":"session:","except":["session:s-2"]}"#,
        )
        .unwrap();
        assert!(matches!(
            &which,
            Withdrawal::AllBut { prefix, except }
                if prefix == "session:" && except == &["session:s-2"]
        ));
    }

    #[test]
    fn a_withdrawal_of_an_unknown_kind_is_refused() {
        assert!(serde_json::from_str::<Withdrawal>(r#"{"kind":"everything"}"#).is_err());
        assert!(serde_json::from_str::<Withdrawal>(
            r#"{"kind":"all_but","prefix":"","except":[]}"#
        )
        .is_err());
    }
}
