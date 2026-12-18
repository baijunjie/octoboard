//! A session's pages on the report panel, apart from the tools with which it pushes, updates, lists
//! and deletes them: the panel's list of a session's pages, the refusal of a form submission (a
//! page is a report and takes none), withdrawing every page of a session that has become a worker,
//! the sweep at daemon start of the pages left on workers, and telling the panel which pages are
//! gone.

use std::sync::Arc;

use anyhow::Result;

use crate::protocol::{error_code, CodedError, Event};
use crate::state::AppState;

/// Withdraws every page `session_id` pushed, as `delete_pages` with `all` does, for a session that
/// has just lost the report panel's tools by becoming a worker: its pages would stay
/// on the panel with no way left for it to list or delete them.
pub(crate) fn withdraw_pages(state: &Arc<AppState>, session_id: &str) -> Result<()> {
    // With `None` the store names no id, so its `Err(id)` arm, a named id that is not the
    // session's, cannot happen.
    if let Ok(deleted) = state.store.delete_pages(session_id, None)? {
        announce_deleted(state, session_id, &deleted);
    }
    Ok(())
}

/// Withdraws the pages of every session that has the role of a worker now: those a binding
/// change could not withdraw (a failed withdrawal, a page stored while the binding was being
/// written) and those pushed before pages were withdrawn on binding. Run once when the daemon
/// starts. One session's failure is logged and does not stop the others.
pub(crate) fn withdraw_stray_pages(state: &Arc<AppState>) -> Result<()> {
    for session_id in state.store.session_ids_with_pages_and_worker_role()? {
        if let Err(err) = withdraw_pages(state, &session_id) {
            tracing::warn!(
                session = %session_id, %err, "withdrawing the pages of a worker session failed"
            );
        }
    }
    Ok(())
}

/// Tells the panel which of a session's pages the store removed; nothing when none was.
pub(crate) fn announce_deleted(state: &Arc<AppState>, session_id: &str, deleted: &[String]) {
    if !deleted.is_empty() {
        state.broadcast(Event::PagesDeleted {
            session_id: session_id.to_string(),
            pages: deleted.to_vec(),
        });
    }
}

/// A report panel form submission, which the daemon no longer takes: a page is a report, and what
/// the user is asked goes through a question set (`ask_questions`). The request stays in the
/// protocol, which only grows, and is refused for every page, an unknown one as `unknown_page`
/// and any other as `page_not_current`, so an older window that still offers a stored form is told
/// it can no longer be submitted. Nothing is stored, announced or delivered.
pub(super) fn submit_page(state: &Arc<AppState>, page_id: &str) -> Result<()> {
    if state.store.get_page(page_id)?.is_none() {
        return Err(CodedError::raised(
            error_code::UNKNOWN_PAGE,
            format!("unknown page {page_id}"),
            &[("page", page_id)],
        ));
    }
    Err(CodedError::raised(
        error_code::PAGE_NOT_CURRENT,
        "the report panel takes no form submissions; questions are asked as question sets",
        &[],
    ))
}

/// Answers a `list_pages` request with the pages `session` has pushed. A project session can have
/// pages too; only a session that does not exist is unknown.
pub(super) fn list_pages(
    state: &Arc<AppState>,
    request_id: Option<String>,
    session: String,
) -> Result<Option<Event>> {
    state.session_record(&session)?;
    let pages = state.store.list_pages(&session)?;
    Ok(Some(Event::PageList {
        id: request_id,
        session_id: session,
        pages,
    }))
}

#[cfg(test)]
mod tests;
