//! The remote windows a launch could not bring back because their daemon is of another protocol
//! generation (`restore`), which are not left merely unconnected as the launch's other failures
//! are. Each one's version mismatch is recorded for its saved daemon, and the Remote devices page
//! marks the daemon by it (`remote_daemons_left_behind`), until a window of the application shows
//! that daemon, or it is removed or pointed elsewhere. Once every connection of the launch has
//! ended, the daemons left behind are announced to the main window's page once
//! (`NOTICE_EVENT`, `remote_launch_notice_take`), which raises one system notification naming
//! them; the page may not be listening yet at that moment, so what is announced waits to be taken,
//! as what is handed to the page does (`page`).

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use super::entries::Entry;
use super::outcome::ConnectOutcome;
use super::page::Pending;
use super::{RemoteState, CHANGED_EVENT};
use crate::daemon_window::is_main;
use crate::MAIN_WINDOW_LABEL;

/// The event the main window's page is told of the launch's notice with; it takes the notice with
/// `remote_launch_notice_take`.
pub const NOTICE_EVENT: &str = "remote-launch-notice";

#[derive(Default)]
pub struct LeftBehind {
    /// The version mismatch a launch's connection to each saved daemon ended with, by its id.
    records: Mutex<HashMap<String, ConnectOutcome>>,
    /// The saved daemons the launch's notice names, until the main window's page takes them.
    notice: Mutex<Vec<String>>,
}

impl LeftBehind {
    fn records(&self) -> MutexGuard<'_, HashMap<String, ConnectOutcome>> {
        self.records.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn notice(&self) -> MutexGuard<'_, Vec<String>> {
        self.notice.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records how the launch's connection to `id` ended, where it is a version mismatch; whether
    /// it was recorded.
    fn record(&self, id: &str, outcome: &ConnectOutcome) -> bool {
        if !matches!(outcome, ConnectOutcome::GenerationMismatch { .. }) {
            return false;
        }
        self.records().insert(id.to_owned(), outcome.clone());
        true
    }

    /// Another connection to `id` ended with `outcome`: a window showing the daemon ends its
    /// record, and a version mismatch again replaces it, where there is one. Anything else (a
    /// failure, the browser, which skips the version check) says nothing about the daemon's
    /// version and leaves it. Whether the record changed.
    fn settle(&self, id: &str, outcome: &ConnectOutcome) -> bool {
        let mut records = self.records();
        match outcome {
            ConnectOutcome::Opened => records.remove(id).is_some(),
            ConnectOutcome::GenerationMismatch { .. } => match records.get_mut(id) {
                Some(recorded) if recorded != outcome => {
                    *recorded = outcome.clone();
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    /// Drops the record of `id`, which no longer names the daemon it was made for; whether there
    /// was one.
    fn forget(&self, id: &str) -> bool {
        self.records().remove(id).is_some()
    }

    /// The saved daemon `saved` was saved, `before` being what it was (`None` for a new one):
    /// pointed at another daemon (another SSH destination), it no longer names the one its record
    /// was made for, which goes. Whether there was one.
    fn saved(&self, before: Option<&Entry>, saved: &Entry) -> bool {
        match before {
            Some(before) if before.identity() != saved.identity() => self.forget(&saved.id),
            _ => false,
        }
    }

    /// Every record, by saved daemon, in the order of their ids.
    fn list(&self) -> Vec<Pending> {
        let mut list: Vec<Pending> = self
            .records()
            .iter()
            .map(|(id, outcome)| Pending {
                id: id.clone(),
                outcome: outcome.clone(),
            })
            .collect();
        list.sort_by(|left, right| left.id.cmp(&right.id));
        list
    }

    /// Leaves the notice naming `ids` for the main window's page.
    fn announce(&self, ids: Vec<String>) {
        *self.notice() = ids;
    }

    /// What the notice names, which it empties, for the window labelled `label`: nothing for any
    /// window but the main one.
    fn take_notice_for(&self, label: &str) -> Vec<String> {
        if !is_main(label) {
            return Vec::new();
        }
        std::mem::take(&mut *self.notice())
    }
}

fn state(app: &AppHandle) -> &LeftBehind {
    &app.state::<RemoteState>().inner().left_behind
}

/// The launch's connection to `id` ended with `outcome`: a version mismatch is recorded, and every
/// window told; whether it was one.
pub fn record(app: &AppHandle, id: &str, outcome: &ConnectOutcome) -> bool {
    let recorded = state(app).record(id, outcome);
    if recorded {
        let _ = app.emit(CHANGED_EVENT, ());
    }
    recorded
}

/// A connection to `id` ended with `outcome`; see `LeftBehind::settle`.
pub fn settle(app: &AppHandle, id: &str, outcome: &ConnectOutcome) {
    if state(app).settle(id, outcome) {
        let _ = app.emit(CHANGED_EVENT, ());
    }
}

/// The saved daemon `id` was removed or pointed elsewhere: its record goes. The caller tells the
/// windows, as it does of the change itself.
pub fn forget(app: &AppHandle, id: &str) {
    state(app).forget(id);
}

/// The saved daemon `saved` was saved, `before` being what it was; see `LeftBehind::saved`. The
/// caller tells the windows, as it does of the change itself.
pub fn saved(app: &AppHandle, before: Option<&Entry>, saved: &Entry) {
    state(app).saved(before, saved);
}

/// Every connection of the launch has ended, those in `ids` with a version mismatch: they are
/// announced to the main window's page, which raises the notice. Nothing is announced for none.
pub fn announce(app: &AppHandle, ids: Vec<String>) {
    if ids.is_empty() {
        return;
    }
    state(app).announce(ids);
    let _ = app.emit_to(MAIN_WINDOW_LABEL, NOTICE_EVENT, ());
}

/// The saved daemons a launch left unconnected for a version mismatch, each with the mismatch.
#[tauri::command]
pub fn remote_daemons_left_behind(app: AppHandle) -> Vec<Pending> {
    state(&app).list()
}

/// The saved daemons the launch's notice names, which it empties; nothing for any window but the
/// main one.
#[tauri::command]
pub fn remote_launch_notice_take(app: AppHandle, webview_window: WebviewWindow) -> Vec<String> {
    state(&app).take_notice_for(webview_window.label())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mismatch(remote_version: &str) -> ConnectOutcome {
        ConnectOutcome::GenerationMismatch {
            remote_generation: 1,
            local_generation: 2,
            remote_version: remote_version.into(),
            local_version: "2.0.0".into(),
            update_offered: false,
        }
    }

    fn unreachable() -> ConnectOutcome {
        ConnectOutcome::Unreachable { detail: "x".into() }
    }

    #[test]
    fn a_launch_records_a_version_mismatch_and_nothing_else() {
        let state = LeftBehind::default();
        assert!(state.record("a", &mismatch("1.0.0")));
        for other in [
            ConnectOutcome::Opened,
            unreachable(),
            ConnectOutcome::SecretNeeded {
                kind: super::super::outcome::SecretKindName::Password,
            },
            ConnectOutcome::HostKeyUnknown {
                fingerprint: "SHA256:x".into(),
            },
        ] {
            assert!(!state.record("b", &other), "{other:?}");
        }
        assert_eq!(
            state.list(),
            [Pending {
                id: "a".into(),
                outcome: mismatch("1.0.0")
            }]
        );
    }

    #[test]
    fn a_window_showing_the_daemon_ends_its_record() {
        let state = LeftBehind::default();
        state.record("a", &mismatch("1.0.0"));
        assert!(state.settle("a", &ConnectOutcome::Opened));
        assert!(state.list().is_empty());
        assert!(!state.settle("a", &ConnectOutcome::Opened));
    }

    #[test]
    fn a_failure_or_the_browser_leaves_the_record() {
        let state = LeftBehind::default();
        state.record("a", &mismatch("1.0.0"));
        assert!(!state.settle("a", &unreachable()));
        assert!(!state.settle("a", &ConnectOutcome::OpenedInBrowser));
        assert_eq!(state.list().len(), 1);
    }

    #[test]
    fn a_later_mismatch_replaces_a_record_and_makes_none_by_itself() {
        let state = LeftBehind::default();
        state.record("a", &mismatch("1.0.0"));
        assert!(state.settle("a", &mismatch("1.1.0")));
        assert!(!state.settle("a", &mismatch("1.1.0")));
        assert_eq!(state.list()[0].outcome, mismatch("1.1.0"));
        // A connection made by the owner shows its own dialog: it marks nothing.
        assert!(!state.settle("b", &mismatch("1.0.0")));
        assert_eq!(state.list().len(), 1);
    }

    #[test]
    fn a_daemon_removed_or_pointed_elsewhere_loses_its_record() {
        let state = LeftBehind::default();
        state.record("a", &mismatch("1.0.0"));
        state.record("b", &mismatch("1.0.0"));
        assert!(state.forget("a"));
        assert!(!state.forget("a"));
        assert_eq!(
            state
                .list()
                .into_iter()
                .map(|pending| pending.id)
                .collect::<Vec<_>>(),
            ["b"]
        );
    }

    #[test]
    fn a_daemon_saved_to_another_destination_loses_its_record_and_one_saved_otherwise_keeps_it() {
        let entry = |host: &str, port: u16, user: &str, name: &str| Entry {
            direct_block: None,
            direct_preferences: false,
            direct: false,
            id: "a".into(),
            name: name.into(),
            host: host.into(),
            port: Some(port),
            user: user.into(),
            auth: super::super::entries::Auth::Password,
            key_path: None,
            fingerprint: None,
            octoboardd_path: None,
            device_key: Default::default(),
        };
        let state = LeftBehind::default();
        let before = entry("box", 22, "me", "Box");
        state.record("a", &mismatch("1.0.0"));
        // Renamed, or saved new: still the same daemon, or none recorded.
        assert!(!state.saved(Some(&before), &entry("box", 22, "me", "Renamed")));
        assert!(!state.saved(None, &before));
        assert_eq!(state.list().len(), 1);
        for elsewhere in [
            entry("other", 22, "me", "Box"),
            entry("box", 2222, "me", "Box"),
            entry("box", 22, "you", "Box"),
        ] {
            state.record("a", &mismatch("1.0.0"));
            assert!(state.saved(Some(&before), &elsewhere), "{elsewhere:?}");
            assert!(state.list().is_empty());
        }
    }

    #[test]
    fn the_records_are_listed_in_the_order_of_their_ids() {
        let state = LeftBehind::default();
        for id in ["c", "a", "b"] {
            state.record(id, &mismatch("1.0.0"));
        }
        let ids: Vec<String> = state.list().into_iter().map(|pending| pending.id).collect();
        assert_eq!(ids, ["a", "b", "c"]);
    }

    #[test]
    fn only_the_main_window_takes_the_notice_and_it_is_taken_once() {
        let state = LeftBehind::default();
        assert!(state.take_notice_for(MAIN_WINDOW_LABEL).is_empty());
        state.announce(vec!["a".into(), "b".into()]);
        assert!(state.take_notice_for("daemon-1").is_empty());
        assert!(state.take_notice_for("flyout").is_empty());
        assert_eq!(state.take_notice_for(MAIN_WINDOW_LABEL), ["a", "b"]);
        assert!(state.take_notice_for(MAIN_WINDOW_LABEL).is_empty());
    }
}
