//! The unanswered question sets sessions have asked (`ask_questions`), one per session.

use std::collections::BTreeMap;

use super::Result;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::rows::enum_to_text;
use super::Store;
use crate::protocol::{PageContent, QuestionImage, QuestionSet, SessionStatus};

/// What [`Store::replace_question_set`] came to.
#[derive(Debug, PartialEq, Eq)]
pub enum QuestionSetStored {
    /// Stored, in place of the set with this id where the session had one.
    Stored { replaced: Option<String> },
    /// The session is archived or gone, so nothing was stored.
    NoSession,
}

/// What [`Store::mark_question_set_submitting`] came to.
#[derive(Debug, PartialEq, Eq)]
pub enum QuestionSetMark {
    Marked,
    /// There is no set with that id.
    Unknown,
    /// A submission of it is being delivered already.
    AlreadySubmitting,
}

/// The `content` column: what a [`QuestionSet`] holds beside the columns of its own.
#[derive(Serialize)]
struct StoredRef<'a> {
    content: &'a PageContent,
    images: &'a BTreeMap<String, Vec<QuestionImage>>,
}

#[derive(Deserialize)]
struct Stored {
    content: PageContent,
    #[serde(default)]
    images: BTreeMap<String, Vec<QuestionImage>>,
}

const COLUMNS: &str = "id, session_id, content, created_at";

impl Store {
    /// Stores `set` as its session's unanswered set, in place of the one it has, unless the session
    /// is archived or gone: that is checked in the write itself, so that an archive written
    /// meanwhile cannot leave a set behind it.
    pub fn replace_question_set(&self, set: &QuestionSet) -> Result<QuestionSetStored> {
        let content = serde_json::to_string(&StoredRef {
            content: &set.content,
            images: &set.images,
        })?;
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let replaced: Option<String> = tx
            .query_row(
                "SELECT id FROM question_sets WHERE session_id = ?1",
                params![set.session_id],
                |row| row.get(0),
            )
            .optional()?;
        let stored = tx.execute(
            "INSERT INTO question_sets (session_id, id, content, submitting, created_at)
             SELECT ?1, ?2, ?3, 0, ?4
             WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?1 AND status != ?5)
             ON CONFLICT (session_id) DO UPDATE SET
                 id = excluded.id, content = excluded.content,
                 submitting = 0, created_at = excluded.created_at",
            params![
                set.session_id,
                set.id,
                content,
                set.created_at,
                enum_to_text(&SessionStatus::Archived),
            ],
        )?;
        tx.commit()?;
        Ok(if stored > 0 {
            QuestionSetStored::Stored { replaced }
        } else {
            QuestionSetStored::NoSession
        })
    }

    /// The session's unanswered set, read whole.
    pub fn question_set_of(&self, session_id: &str) -> Result<Option<QuestionSet>> {
        let set = self
            .lock()
            .query_row(
                &format!("SELECT {COLUMNS} FROM question_sets WHERE session_id = ?1"),
                params![session_id],
                read_question_set,
            )
            .optional()?;
        Ok(set)
    }

    /// The unanswered set with this id, read whole.
    pub fn question_set(&self, id: &str) -> Result<Option<QuestionSet>> {
        let set = self
            .lock()
            .query_row(
                &format!("SELECT {COLUMNS} FROM question_sets WHERE id = ?1"),
                params![id],
                read_question_set,
            )
            .optional()?;
        Ok(set)
    }

    /// Whether the set's answers are being delivered (`Some(true)`), or `None` for no such set:
    /// what a submission reads before it plans files, so a second one is refused as submitted.
    pub fn question_set_submitting(&self, id: &str) -> Result<Option<bool>> {
        let submitting = self
            .lock()
            .query_row(
                "SELECT submitting FROM question_sets WHERE id = ?1",
                params![id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?;
        Ok(submitting.map(|submitting| submitting != 0))
    }

    /// The id of the session's unanswered set, which is all a session's wire record carries.
    pub fn pending_question_set_id(&self, session_id: &str) -> Result<Option<String>> {
        let id = self
            .lock()
            .query_row(
                "SELECT id FROM question_sets WHERE session_id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(id)
    }

    /// Marks the set as having a submission being delivered, so that of several answers racing for
    /// it exactly one is.
    pub fn mark_question_set_submitting(&self, id: &str) -> Result<QuestionSetMark> {
        let conn = self.lock();
        let marked = conn.execute(
            "UPDATE question_sets SET submitting = 1 WHERE id = ?1 AND submitting = 0",
            params![id],
        )?;
        if marked > 0 {
            return Ok(QuestionSetMark::Marked);
        }
        // Read under the same hold of the connection, so that the reason is the state that refused.
        let exists = conn
            .query_row(
                "SELECT 1 FROM question_sets WHERE id = ?1",
                params![id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        Ok(if exists {
            QuestionSetMark::AlreadySubmitting
        } else {
            QuestionSetMark::Unknown
        })
    }

    /// Takes the submitting mark off the set again, for a delivery that certainly failed.
    pub fn release_question_set(&self, id: &str) -> Result<()> {
        self.lock().execute(
            "UPDATE question_sets SET submitting = 0 WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }

    /// Deletes the set with this id; whether there was one.
    pub fn delete_question_set(&self, id: &str) -> Result<bool> {
        let deleted = self
            .lock()
            .execute("DELETE FROM question_sets WHERE id = ?1", params![id])?;
        Ok(deleted > 0)
    }

    /// Deletes the session's set; the id it had, where it had one.
    pub fn delete_question_set_of(&self, session_id: &str) -> Result<Option<String>> {
        let id = self
            .lock()
            .query_row(
                "DELETE FROM question_sets WHERE session_id = ?1 RETURNING id",
                params![session_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(id)
    }

    /// What the daemon does with the sets at start: takes off every submitting mark, since a
    /// daemon that stopped mid-delivery leaves the user able to answer again (a second answer names
    /// the same set and harms nothing, where a lost one cannot be recovered), and deletes the sets
    /// of archived sessions, which an archive that did not finish withdrawing them left.
    pub fn settle_question_sets(&self) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE question_sets SET submitting = 0 WHERE submitting = 1",
            [],
        )?;
        tx.execute(
            "DELETE FROM question_sets
             WHERE session_id IN (SELECT id FROM sessions WHERE status = ?1)",
            params![enum_to_text(&SessionStatus::Archived)],
        )?;
        tx.commit()?;
        Ok(())
    }
}

fn read_question_set(row: &rusqlite::Row<'_>) -> rusqlite::Result<QuestionSet> {
    let content: String = row.get(2)?;
    let stored: Stored = serde_json::from_str(&content).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(2, rusqlite::types::Type::Text, err.into())
    })?;
    Ok(QuestionSet {
        id: row.get(0)?,
        session_id: row.get(1)?,
        content: stored.content,
        images: stored.images,
        created_at: row.get(3)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::store::test_support::*;
    use crate::test_support::test_question_set;

    /// A store holding a console and a console session for each of `ids`; the file goes with the
    /// first of the pair.
    fn store_with_sessions(name: &str, ids: &[&str]) -> (crate::test_support::ScratchFile, Store) {
        let path = temp_db(name);
        let store = Store::open(&path).expect("store");
        store.insert_console(&console(None, None, None)).unwrap();
        for id in ids {
            store.insert_session(&console_session(id)).unwrap();
        }
        (path, store)
    }

    /// A session has one set: storing another takes its place under its own id and says which it
    /// replaced, and the sets of other sessions are left alone.
    #[test]
    fn a_session_has_one_set_and_a_new_one_replaces_it() {
        let (_file, store) = store_with_sessions("question-set-replace", &["a", "b"]);
        let first = test_question_set("set-1", "a", 1);
        assert_eq!(
            store.replace_question_set(&first).unwrap(),
            QuestionSetStored::Stored { replaced: None }
        );
        store
            .replace_question_set(&test_question_set("set-b", "b", 2))
            .unwrap();
        assert_eq!(store.question_set_of("a").unwrap(), Some(first));

        let second = test_question_set("set-2", "a", 3);
        assert_eq!(
            store.replace_question_set(&second).unwrap(),
            QuestionSetStored::Stored {
                replaced: Some("set-1".to_string())
            }
        );
        assert_eq!(store.question_set("set-1").unwrap(), None);
        assert_eq!(store.question_set("set-2").unwrap(), Some(second));
        assert_eq!(
            store.pending_question_set_id("a").unwrap().as_deref(),
            Some("set-2")
        );
        assert_eq!(
            store.pending_question_set_id("b").unwrap().as_deref(),
            Some("set-b")
        );
    }

    /// An archived session or one that is gone stores nothing, and a replacement takes the
    /// submitting mark of the set it replaces with it.
    #[test]
    fn an_archived_or_missing_session_stores_nothing() {
        let (_file, store) = store_with_sessions("question-set-no-session", &["a"]);
        assert_eq!(
            store
                .replace_question_set(&test_question_set("set-1", "ghost", 1))
                .unwrap(),
            QuestionSetStored::NoSession
        );
        store.archive_session("a", 5, None).unwrap();
        assert_eq!(
            store
                .replace_question_set(&test_question_set("set-2", "a", 2))
                .unwrap(),
            QuestionSetStored::NoSession
        );
        assert_eq!(store.pending_question_set_id("a").unwrap(), None);
    }

    /// Of two marks on one set exactly one succeeds, a set that is not there is unknown, releasing
    /// lets it be marked again, and a replacement starts unmarked.
    #[test]
    fn the_submitting_mark_is_exclusive() {
        let (_file, store) = store_with_sessions("question-set-mark", &["a"]);
        store
            .replace_question_set(&test_question_set("set-1", "a", 1))
            .unwrap();
        assert_eq!(
            store.mark_question_set_submitting("set-1").unwrap(),
            QuestionSetMark::Marked
        );
        assert_eq!(
            store.mark_question_set_submitting("set-1").unwrap(),
            QuestionSetMark::AlreadySubmitting
        );
        assert_eq!(
            store.mark_question_set_submitting("nope").unwrap(),
            QuestionSetMark::Unknown
        );
        store.release_question_set("set-1").unwrap();
        assert_eq!(
            store.mark_question_set_submitting("set-1").unwrap(),
            QuestionSetMark::Marked
        );

        store
            .replace_question_set(&test_question_set("set-2", "a", 2))
            .unwrap();
        assert_eq!(
            store.mark_question_set_submitting("set-2").unwrap(),
            QuestionSetMark::Marked
        );
    }

    /// Deleting by id and by session each say whether a row went, and the second which one.
    #[test]
    fn a_set_is_deleted_by_its_id_or_its_session() {
        let (_file, store) = store_with_sessions("question-set-delete", &["a", "b"]);
        for (id, session) in [("set-a", "a"), ("set-b", "b")] {
            store
                .replace_question_set(&test_question_set(id, session, 1))
                .unwrap();
        }
        assert!(store.delete_question_set("set-a").unwrap());
        assert!(!store.delete_question_set("set-a").unwrap());
        assert_eq!(
            store.delete_question_set_of("b").unwrap().as_deref(),
            Some("set-b")
        );
        assert_eq!(store.delete_question_set_of("b").unwrap(), None);
    }

    /// Deleting a session takes its set with it.
    #[test]
    fn deleting_a_session_deletes_its_set() {
        let (_file, store) = store_with_sessions("question-set-cascade", &["a", "b"]);
        for (id, session) in [("set-a", "a"), ("set-b", "b")] {
            store
                .replace_question_set(&test_question_set(id, session, 1))
                .unwrap();
        }
        store.delete_session("a").unwrap();
        assert_eq!(store.question_set("set-a").unwrap(), None);
        assert!(store.question_set("set-b").unwrap().is_some());
    }

    /// Settling at start takes every submitting mark off and deletes the sets of archived sessions,
    /// whose archive did not withdraw them.
    #[test]
    fn settling_at_start_releases_marks_and_drops_the_sets_of_archived_sessions() {
        let (_file, store) = store_with_sessions("question-set-settle", &["a", "b"]);
        for (id, session) in [("set-a", "a"), ("set-b", "b")] {
            store
                .replace_question_set(&test_question_set(id, session, 1))
                .unwrap();
        }
        store.mark_question_set_submitting("set-a").unwrap();
        store.archive_session("b", 5, None).unwrap();

        store.settle_question_sets().unwrap();

        assert_eq!(
            store.mark_question_set_submitting("set-a").unwrap(),
            QuestionSetMark::Marked
        );
        assert_eq!(store.question_set("set-b").unwrap(), None);
    }

    /// A set's images come back as they were stored.
    #[test]
    fn a_sets_images_round_trip() {
        let (_file, store) = store_with_sessions("question-set-images", &["a"]);
        let mut set = test_question_set("set-1", "a", 1);
        set.images.insert(
            "q".to_string(),
            vec![QuestionImage {
                url: "data:image/png;base64,AAAA".to_string(),
                description: "A shot".to_string(),
            }],
        );
        store.replace_question_set(&set).unwrap();
        assert_eq!(store.question_set("set-1").unwrap(), Some(set));
    }
}
