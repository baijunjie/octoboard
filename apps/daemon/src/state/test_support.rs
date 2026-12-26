//! Fixtures the tests of the state's families share.

use crate::protocol::{BackgroundTask, Session, SessionKind, SessionStatus};
use crate::state::AppState;
use crate::test_support::bare_session;

pub(crate) fn session_record(id: &str, status: SessionStatus) -> Session {
    Session {
        status,
        ..bare_session(id, SessionKind::Project)
    }
}

/// Stores a session record, with the workspace it belongs to unless an earlier record stored it.
pub(crate) fn insert_record(
    state: &AppState,
    dir: &std::path::Path,
    id: &str,
    status: SessionStatus,
) {
    let workspace = crate::test_support::workspace(dir);
    if state.store.get_workspace(&workspace.id).unwrap().is_none() {
        state.store.insert_workspace(&workspace).unwrap();
    }
    state
        .store
        .insert_session(&session_record(id, status))
        .unwrap();
}

pub(super) fn subagent(id: &str) -> BackgroundTask {
    BackgroundTask {
        id: id.to_string(),
        kind: Some("subagent".to_string()),
        description: None,
        ..Default::default()
    }
}
