//! The report-panel pages sessions have pushed, and the submission of each one's form.

use super::Result;
use rusqlite::{params, OptionalExtension, Row};

use super::rows::enum_to_text;
use super::Store;
use crate::protocol::{Page, PageContent, Role};

impl Store {
    pub fn get_page(&self, id: &str) -> Result<Option<Page>> {
        let conn = self.lock();
        let page = conn
            .query_row(
                "SELECT id, session_id, content, submission, submission_revision, created_at, content_revision
                 FROM pages WHERE id = ?1",
                params![id],
                read_page,
            )
            .optional()?;
        Ok(page)
    }

    /// Stores `page` unless its session is a worker by now (see [`Session::is_worker`]), checked
    /// in the same statement so that a binding written meanwhile cannot leave a page behind it.
    /// Returns whether it was stored.
    ///
    /// [`Session::is_worker`]: crate::protocol::Session::is_worker
    pub fn insert_page_unless_worker(&self, page: &Page) -> Result<bool> {
        let inserted = self.lock().execute(
            "INSERT INTO pages (id, session_id, content, submission, submission_revision,
                                created_at, content_revision)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
             WHERE NOT EXISTS (SELECT 1 FROM sessions
                               WHERE id = ?2 AND role = ?8)",
            params![
                page.id,
                page.session_id,
                serde_json::to_string(&page.content)?,
                page.submission
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                page.submission_revision,
                page.created_at,
                page.content_revision,
                enum_to_text(&Role::Worker),
            ],
        )?;
        Ok(inserted > 0)
    }

    #[cfg(test)]
    pub fn insert_page(&self, page: &Page) -> Result<()> {
        self.lock().execute(
            "INSERT INTO pages (id, session_id, content, submission, submission_revision,
                                created_at, content_revision)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                page.id,
                page.session_id,
                serde_json::to_string(&page.content)?,
                page.submission
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                page.submission_revision,
                page.created_at,
                page.content_revision,
            ],
        )?;
        Ok(())
    }

    /// The role, ownership and submission checks run at the write, after any image reads.
    /// Returning the row from this statement ties the announcement to the revision we wrote.
    pub fn update_page(
        &self,
        session_id: &str,
        id: &str,
        content: PageContent,
    ) -> Result<Option<Page>> {
        let encoded = serde_json::to_string(&content)?;
        let updated = self
            .lock()
            .query_row(
                "UPDATE pages SET content = ?3, content_revision = content_revision + 1
             WHERE id = ?1 AND session_id = ?2 AND submission IS NULL
               AND EXISTS (SELECT 1 FROM sessions WHERE id = ?2 AND role = ?4)
             RETURNING created_at, submission_revision, content_revision",
                params![id, session_id, encoded, enum_to_text(&Role::Coordinator)],
                |row| {
                    Ok(Page {
                        id: id.to_owned(),
                        session_id: session_id.to_owned(),
                        content,
                        submission: None,
                        created_at: row.get(0)?,
                        submission_revision: row.get(1)?,
                        content_revision: row.get(2)?,
                    })
                },
            )
            .optional()?;
        Ok(updated)
    }

    /// Oldest first: `created_at` alone can tie at millisecond resolution, so `id` breaks the tie
    /// deterministically rather than leaving the order to SQLite's whim.
    pub fn list_pages(&self, session_id: &str) -> Result<Vec<Page>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, session_id, content, submission, submission_revision, created_at, content_revision
             FROM pages WHERE session_id = ?1 ORDER BY created_at, id",
        )?;
        let rows = stmt
            .query_map(params![session_id], read_page)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Deletes pages of the session `session_id` and returns the ids it removed: the `named` ones,
    /// each once and in the order given, or with `None` every page it has, oldest first. Checked
    /// and deleted in one transaction, so a page two callers delete at once is reported by only
    /// one of them. A named id that is not one of the session's pages (another session's, one
    /// already gone, one that never was) deletes nothing and comes back as the `Err`.
    pub fn delete_pages(
        &self,
        session_id: &str,
        named: Option<&[String]>,
    ) -> Result<std::result::Result<Vec<String>, String>> {
        let conn = self.lock();
        let tx = conn.unchecked_transaction()?;
        let ids: Vec<String> = match named {
            Some(named) => {
                let mut ids: Vec<String> = Vec::new();
                for id in named {
                    if !ids.contains(id) {
                        ids.push(id.clone());
                    }
                }
                ids
            }
            None => {
                let mut stmt = tx.prepare(
                    "SELECT id FROM pages WHERE session_id = ?1 ORDER BY created_at, id",
                )?;
                let ids = stmt
                    .query_map(params![session_id], |row| row.get(0))?
                    .collect::<rusqlite::Result<Vec<String>>>()?;
                ids
            }
        };
        let mut deleted = Vec::with_capacity(ids.len());
        for id in ids {
            let removed: Option<String> = tx
                .query_row(
                    "DELETE FROM pages WHERE id = ?1 AND session_id = ?2 RETURNING id",
                    params![id, session_id],
                    |row| row.get(0),
                )
                .optional()?;
            match removed {
                Some(removed) => deleted.push(removed),
                // Dropping the transaction rolls back the ones deleted before this one.
                None => return Ok(Err(id)),
            }
        }
        tx.commit()?;
        Ok(Ok(deleted))
    }

    /// The ids of the sessions that have a page and are workers (see [`Session::is_worker`]),
    /// whose pages no tool of theirs can list.
    ///
    /// [`Session::is_worker`]: crate::protocol::Session::is_worker
    pub fn session_ids_with_pages_and_worker_role(&self) -> Result<Vec<String>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT p.session_id FROM pages p
             JOIN sessions s ON s.id = p.session_id
             WHERE s.role = ?1
             ORDER BY p.session_id",
        )?;
        let ids = stmt
            .query_map(params![enum_to_text(&Role::Worker)], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(ids)
    }

    /// Records `submission` on a page as a report panel form once did, raising its submission
    /// revision; `false` when there is no such page. Only for tests: the panel takes no
    /// submission now, and a page stored with one is shown as it was submitted.
    #[cfg(test)]
    pub fn record_page_submission(
        &self,
        id: &str,
        submission: &crate::protocol::Submission,
    ) -> Result<bool> {
        let changed = self.lock().execute(
            "UPDATE pages SET submission = ?2, submission_revision = submission_revision + 1
             WHERE id = ?1",
            params![id, serde_json::to_string(submission)?],
        )?;
        Ok(changed > 0)
    }
}

fn read_page(row: &Row<'_>) -> rusqlite::Result<Page> {
    let unreadable = |index: usize, err: serde_json::Error| {
        rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, err.into())
    };
    let content: String = row.get(2)?;
    let submission: Option<String> = row.get(3)?;
    Ok(Page {
        id: row.get(0)?,
        session_id: row.get(1)?,
        content: serde_json::from_str(&content).map_err(|err| unreadable(2, err))?,
        submission: submission
            .map(|text| serde_json::from_str(&text))
            .transpose()
            .map_err(|err| unreadable(3, err))?,
        submission_revision: row.get(4)?,
        created_at: row.get(5)?,
        content_revision: row.get(6)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::store::test_support::*;

    /// Pages belong to the console session that pushed them: listing is per console session even
    /// within one console, a tie on `created_at` resolves by id, and deleting a console session
    /// takes its pages and no one else's.
    #[test]
    fn pages_are_scoped_to_their_console_session_and_deleted_with_it() {
        let path = temp_db("pages-per-console-session");
        let store = Store::open(&path).expect("store");
        store.insert_console(&console(None, None, None)).unwrap();
        for id in ["session-a", "session-b"] {
            store.insert_session(&console_session(id)).unwrap();
        }
        for page in [
            crate::test_support::test_page("a-1", "session-a", 1),
            crate::test_support::test_page("b-1", "session-b", 2),
            crate::test_support::test_page("a-2", "session-a", 3),
            crate::test_support::test_page("a-3", "session-a", 3),
        ] {
            store.insert_page(&page).unwrap();
        }

        let ids = |owner: &str| -> Vec<String> {
            store
                .list_pages(owner)
                .unwrap()
                .into_iter()
                .map(|page| page.id)
                .collect()
        };
        assert_eq!(ids("session-a"), ["a-1", "a-2", "a-3"]);
        assert_eq!(ids("session-b"), ["b-1"]);

        store.delete_session("session-a").unwrap();
        assert!(ids("session-a").is_empty());
        assert_eq!(ids("session-b"), ["b-1"]);

        store.delete_console("console-1").unwrap();
        assert!(ids("session-b").is_empty());
        assert!(store.get_page("b-1").unwrap().is_none());
    }

    /// `delete_pages` checks and removes in one transaction: it reports only what it removed, a
    /// foreign or already-deleted id rolls the whole call back, and a repeated delete of the same
    /// page reports it once.
    #[test]
    fn delete_pages_reports_only_what_it_removed_and_rolls_back_on_a_foreign_id() {
        let path = temp_db("delete-pages");
        let store = Store::open(&path).expect("store");
        store.insert_console(&console(None, None, None)).unwrap();
        for id in ["session-a", "session-b"] {
            store.insert_session(&console_session(id)).unwrap();
        }
        for page in [
            crate::test_support::test_page("a-1", "session-a", 1),
            crate::test_support::test_page("a-2", "session-a", 2),
            crate::test_support::test_page("b-1", "session-b", 3),
        ] {
            store.insert_page(&page).unwrap();
        }
        let named = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<Vec<_>>();

        // A foreign id after an own one undoes the own one.
        let refused = store
            .delete_pages("session-a", Some(&named(&["a-1", "b-1"])))
            .unwrap();
        assert_eq!(refused, Err("b-1".to_string()));
        assert_eq!(store.list_pages("session-a").unwrap().len(), 2);
        assert_eq!(store.list_pages("session-b").unwrap().len(), 1);

        // A repeated id is removed, and reported, once.
        let done = store
            .delete_pages("session-a", Some(&named(&["a-2", "a-2"])))
            .unwrap();
        assert_eq!(done, Ok(named(&["a-2"])));
        // The same delete again finds it gone, so a second caller does not report it too.
        let again = store
            .delete_pages("session-a", Some(&named(&["a-2"])))
            .unwrap();
        assert_eq!(again, Err("a-2".to_string()));

        assert_eq!(
            store.delete_pages("session-a", None).unwrap(),
            Ok(named(&["a-1"]))
        );
        assert_eq!(store.delete_pages("session-a", None).unwrap(), Ok(vec![]));
        assert_eq!(store.list_pages("session-b").unwrap().len(), 1);
    }

    /// A page's content and its submission are stored as JSON and read back as they were, the
    /// order of a submission's fields included.
    #[test]
    fn a_pages_content_and_submission_round_trip() {
        let path = temp_db("page-round-trip");
        let store = Store::open(&path).expect("store");
        store.insert_console(&console(None, None, None)).unwrap();
        store.insert_session(&console_session("session-a")).unwrap();
        let content = crate::protocol::PageContent::parse(&serde_json::json!({
            "title": "T",
            "body": [
                { "type": "number", "name": "n", "label": "N", "min": 1, "max": 2.5, "step": 0.5 },
                { "type": "submit" },
            ],
        }))
        .unwrap();
        let page = Page {
            content,
            ..crate::test_support::test_page("a-1", "session-a", 1)
        };
        assert!(store.insert_page_unless_worker(&page).unwrap());

        let read = store.get_page("a-1").unwrap().unwrap();
        assert_eq!(read.content, page.content);
        assert!(read.submission.is_none());
        let submission = serde_json::json!({ "z": "last", "a": ["x", "y"], "n": 2 });
        let submission = submission.as_object().unwrap();
        assert!(store.record_page_submission("a-1", submission).unwrap());
        assert!(!store.record_page_submission("nope", submission).unwrap());
        let read = store.get_page("a-1").unwrap().unwrap();
        assert_eq!(read.submission.as_ref(), Some(submission));
        assert_eq!(read.submission_revision, 1);
        assert_eq!(
            read.submission.unwrap().keys().collect::<Vec<_>>(),
            ["z", "a", "n"]
        );
        assert_eq!(
            store.list_pages("session-a").unwrap()[0]
                .submission
                .as_ref(),
            Some(submission)
        );
    }
}
