//! The session composer's queue of the user's unsent messages, and each session's default send
//! mode. A queue is small (`crate::state::composer::MAX_QUEUED`), so a change writes the
//! session's whole queue in one transaction: its rows are its own, and nothing else writes them.

use std::collections::{BTreeMap, HashMap};

use rusqlite::params;

use super::rows::{enum_from_row, enum_to_text};
use super::{Result, Store};
use crate::protocol::{
    MessageSegment, QueuedMessage, QueuedMessageFailure, QueuedMessageState, QueuedMode, SendMode,
};

impl Store {
    /// Every session's composer queue, each in queue order, for the daemon to keep in memory from
    /// its start. A message is `waiting` as it is loaded: a hand-over a daemon was making when it
    /// stopped is gone with it. A row whose segments this build cannot read is left out, with a
    /// warning: it has nothing this build could send.
    pub fn load_queued_messages(&self) -> Result<BTreeMap<String, Vec<QueuedMessage>>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT session_id, id, segments, command, mode, failure, created_at
             FROM queued_messages ORDER BY session_id, position",
        )?;
        let rows = stmt.query_map([], |row| {
            let session: String = row.get(0)?;
            let id: String = row.get(1)?;
            let segments: String = row.get(2)?;
            let failure: Option<String> = row.get(5)?;
            let segments = match read_segments(&segments) {
                Ok(segments) => segments,
                Err(err) => {
                    tracing::warn!(%err, message = %id, "a queued message's segments are not segments this build reads; leaving the message out");
                    return Ok(None);
                }
            };
            Ok(Some((
                session,
                QueuedMessage {
                    id,
                    segments,
                    command: row.get(3)?,
                    mode: enum_from_row::<QueuedMode>(row, 4)?,
                    state: QueuedMessageState::Waiting,
                    failure: failure
                        .and_then(|text| serde_json::from_str::<QueuedMessageFailure>(&text).ok()),
                    created_at: row.get(6)?,
                    wait: None,
                },
            )))
        })?;
        let mut queues: BTreeMap<String, Vec<QueuedMessage>> = BTreeMap::new();
        for row in rows {
            if let Some((session, message)) = row? {
                queues.entry(session).or_default().push(message);
            }
        }
        Ok(queues)
    }

    /// The paths each queued message's own create or update moved into its session's composer
    /// directory, by message id, with the message's session; a message with none is left out.
    pub fn load_queued_owned(&self) -> Result<HashMap<String, (String, Vec<String>)>> {
        let conn = self.lock();
        let mut stmt = conn.prepare("SELECT id, session_id, owned FROM queued_messages")?;
        let rows = stmt.query_map([], |row| {
            let owned: String = row.get(2)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                serde_json::from_str::<Vec<String>>(&owned).unwrap_or_default(),
            ))
        })?;
        let mut owned = HashMap::new();
        for row in rows {
            let (id, session, paths) = row?;
            if !paths.is_empty() {
                owned.insert(id, (session, paths));
            }
        }
        Ok(owned)
    }

    /// Writes `messages` as the session's whole composer queue, in their order, with no files
    /// owned; see [`Self::replace_queued_messages_owning`].
    #[cfg(test)]
    pub fn replace_queued_messages(
        &self,
        session_id: &str,
        messages: &[QueuedMessage],
    ) -> Result<()> {
        self.replace_queued_messages_owning(session_id, messages, &HashMap::new())
    }

    /// Writes `messages` as the session's whole composer queue, in their order, each with the
    /// paths `owned` holds for it, in one transaction. A session that is gone has no rows
    /// written: the reference refuses them, and that is answered as the store answers any write
    /// it refuses.
    pub fn replace_queued_messages_owning(
        &self,
        session_id: &str,
        messages: &[QueuedMessage],
        owned: &HashMap<String, Vec<String>>,
    ) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        write_queue(&tx, session_id, messages, owned)?;
        tx.commit()?;
        Ok(())
    }

    /// Writes two sessions' whole composer queues, each with the paths `owned` holds for its
    /// messages, in one transaction: a transfer between them is stored whole or not at all.
    pub fn replace_two_queues_owning(
        &self,
        first: (&str, &[QueuedMessage]),
        second: (&str, &[QueuedMessage]),
        owned: &HashMap<String, Vec<String>>,
    ) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        write_queue(&tx, first.0, first.1, owned)?;
        write_queue(&tx, second.0, second.1, owned)?;
        tx.commit()?;
        Ok(())
    }

    /// Removes the session's whole composer queue from the store, the rows this build cannot read
    /// with the rest: the session's messages are discarded, not kept for another build.
    pub fn discard_queued_messages(&self, session_id: &str) -> Result<()> {
        self.lock().execute(
            "DELETE FROM queued_messages WHERE session_id = ?1",
            params![session_id],
        )?;
        Ok(())
    }

    /// Overwrites the stored segments of the queued message `id` with segments of a kind no build
    /// reads, as a newer build might have written them.
    #[cfg(test)]
    pub fn spoil_queued_segments(&self, id: &str) -> Result<()> {
        self.lock().execute(
            "UPDATE queued_messages SET segments = '[{\"kind\":\"video\"}]' WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }

    /// Sets the session's default send mode for new messages. Says whether the session exists.
    pub fn set_session_send_mode(&self, id: &str, mode: SendMode) -> Result<bool> {
        let changed = self.lock().execute(
            "UPDATE sessions SET send_mode = ?2 WHERE id = ?1",
            params![id, enum_to_text(&mode)],
        )?;
        Ok(changed > 0)
    }
}

/// A stored message's segments, as its `segments` column holds them; an error for segments this
/// build does not read, such as a kind a newer build writes.
fn read_segments(text: &str) -> serde_json::Result<Vec<MessageSegment>> {
    serde_json::from_str(text)
}

/// Replaces the session's rows of the queue with `messages`, in the transaction `tx`. A row whose
/// segments this build cannot read, which [`Store::load_queued_messages`] left out, is kept, with
/// the paths it owns, after `messages` in the order it had: the build that wrote it may read it
/// again.
fn write_queue(
    tx: &rusqlite::Transaction<'_>,
    session_id: &str,
    messages: &[QueuedMessage],
    owned: &HashMap<String, Vec<String>>,
) -> Result<()> {
    let unread: Vec<String> = {
        let mut stmt = tx.prepare(
            "SELECT id, segments FROM queued_messages WHERE session_id = ?1 ORDER BY position",
        )?;
        let rows = stmt.query_map(params![session_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut unread = Vec::new();
        for row in rows {
            let (id, segments) = row?;
            let written = messages.iter().any(|message| message.id == id);
            if !written && read_segments(&segments).is_err() {
                unread.push(id);
            }
        }
        unread
    };
    tx.execute(
        "DELETE FROM queued_messages WHERE session_id = ?1 AND id NOT IN (SELECT value FROM json_each(?2))",
        params![session_id, serde_json::to_string(&unread)?],
    )?;
    for (at, id) in unread.iter().enumerate() {
        tx.execute(
            "UPDATE queued_messages SET position = ?2 WHERE id = ?1",
            params![id, (messages.len() + at) as i64],
        )?;
    }
    for (position, message) in messages.iter().enumerate() {
        tx.execute(
            "INSERT INTO queued_messages
                (id, session_id, position, segments, command, mode, failure, created_at, owned)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                message.id,
                session_id,
                position as i64,
                serde_json::to_string(&message.segments)?,
                message.command,
                enum_to_text(&message.mode),
                message
                    .failure
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                message.created_at,
                serde_json::to_string(owned.get(&message.id).map_or(&[][..], Vec::as_slice))?,
            ],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::QueuedMessageFailureKind;
    use crate::store::test_support::{session, temp_db, workspace};

    const SESSION: &str = "session-1";

    fn store_with_session(name: &str) -> (Store, crate::test_support::ScratchFile) {
        let path = temp_db(name);
        let store = Store::open(&path).expect("store");
        store
            .insert_workspace(&workspace(None, None, None))
            .expect("workspace");
        store.insert_session(&session(None)).expect("session");
        (store, path)
    }

    fn message(id: &str, mode: QueuedMode) -> QueuedMessage {
        QueuedMessage {
            id: id.to_string(),
            segments: vec![
                MessageSegment::Image {
                    path: "/a.png".to_string(),
                },
                MessageSegment::Text {
                    text: format!("text of {id} "),
                },
                MessageSegment::File {
                    path: "src/main.rs".to_string(),
                },
            ],
            command: false,
            mode,
            state: QueuedMessageState::Sending,
            failure: None,
            created_at: 5,
            wait: None,
        }
    }

    /// A queue written is read back in its order, each message waiting whatever it was, and a
    /// later write replaces it whole.
    #[test]
    fn a_queue_is_written_whole_and_read_back_waiting_in_order() {
        let (store, _dir) = store_with_session("queued-messages-roundtrip");
        let mut second = message("b", QueuedMode::Manual);
        second.failure = Some(QueuedMessageFailure {
            kind: QueuedMessageFailureKind::NotDelivered,
            code: "message_not_taken".to_string(),
            params: [("detail".to_string(), "x".to_string())].into(),
            message: "not taken".to_string(),
        });
        second.segments = vec![
            MessageSegment::Text {
                text: "see ".to_string(),
            },
            MessageSegment::Mention {
                mention: crate::protocol::MentionKind::Session,
                label: "Work".to_string(),
                content: "s-1".to_string(),
            },
            MessageSegment::Image {
                path: "/b.png".to_string(),
            },
        ];
        store
            .replace_queued_messages(
                SESSION,
                &[message("a", QueuedMode::WhenIdle), second.clone()],
            )
            .unwrap();
        let loaded = store.load_queued_messages().unwrap();
        let queue = &loaded[SESSION];
        assert_eq!(queue.len(), 2);
        assert_eq!(queue[0].id, "a");
        assert_eq!(queue[0].state, QueuedMessageState::Waiting);
        assert_eq!(queue[1].failure, second.failure);
        assert_eq!(
            queue[0].segments,
            message("a", QueuedMode::WhenIdle).segments
        );
        assert_eq!(queue[1].segments, second.segments);

        store
            .replace_queued_messages(SESSION, &[message("b", QueuedMode::Manual)])
            .unwrap();
        let loaded = store.load_queued_messages().unwrap();
        assert_eq!(loaded[SESSION].len(), 1);
        store.replace_queued_messages(SESSION, &[]).unwrap();
        assert!(store.load_queued_messages().unwrap().is_empty());
    }

    /// A row whose segments this build cannot read is left out; the rest of the queue loads.
    #[test]
    fn a_row_with_unreadable_segments_is_left_out() {
        let (store, _dir) = store_with_session("queued-messages-unreadable");
        store
            .replace_queued_messages(
                SESSION,
                &[
                    message("a", QueuedMode::WhenIdle),
                    message("b", QueuedMode::Manual),
                ],
            )
            .unwrap();
        store.spoil_queued_segments("a").unwrap();
        let loaded = store.load_queued_messages().unwrap();
        let ids: Vec<&str> = loaded[SESSION]
            .iter()
            .map(|message| message.id.as_str())
            .collect();
        assert_eq!(ids, ["b"]);
    }

    /// A row left out as unreadable survives a write of its session's queue, with the paths it
    /// owns, after the messages written; a row the write names is replaced as any other.
    #[test]
    fn a_row_left_out_survives_a_write_of_its_queue() {
        let (store, _dir) = store_with_session("queued-messages-unreadable-kept");
        let owned: HashMap<String, Vec<String>> = [
            ("a".to_string(), vec!["/kept.png".to_string()]),
            ("b".to_string(), vec!["/b.png".to_string()]),
        ]
        .into();
        store
            .replace_queued_messages_owning(
                SESSION,
                &[
                    message("a", QueuedMode::WhenIdle),
                    message("b", QueuedMode::Manual),
                ],
                &owned,
            )
            .unwrap();
        store.spoil_queued_segments("a").unwrap();
        store
            .replace_queued_messages(
                SESSION,
                &[
                    message("c", QueuedMode::Manual),
                    message("d", QueuedMode::Manual),
                ],
            )
            .unwrap();
        let loaded = store.load_queued_messages().unwrap();
        let ids: Vec<&str> = loaded[SESSION]
            .iter()
            .map(|message| message.id.as_str())
            .collect();
        assert_eq!(ids, ["c", "d"]);
        let owned = store.load_queued_owned().unwrap();
        assert_eq!(
            owned
                .get("a")
                .map(|(session, paths)| (session.as_str(), paths.as_slice())),
            Some((SESSION, &["/kept.png".to_string()][..]))
        );
        assert!(!owned.contains_key("b"));
        let position: i64 = store
            .lock()
            .query_row(
                "SELECT position FROM queued_messages WHERE id = 'a'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(position, 2);

        store
            .replace_queued_messages(SESSION, &[message("a", QueuedMode::Manual)])
            .unwrap();
        let loaded = store.load_queued_messages().unwrap();
        assert_eq!(loaded[SESSION].len(), 1);
        assert!(store.load_queued_owned().unwrap().is_empty());
    }

    /// Discarding a session's queue removes every row of it, one this build cannot read included,
    /// and no other session's.
    #[test]
    fn discarding_a_queue_removes_its_unreadable_rows_too() {
        let (store, _dir) = store_with_session("queued-messages-discard");
        store
            .replace_queued_messages(
                SESSION,
                &[
                    message("a", QueuedMode::WhenIdle),
                    message("b", QueuedMode::Manual),
                ],
            )
            .unwrap();
        let mut other = session(None);
        other.id = "session-2".to_string();
        store.insert_session(&other).expect("session");
        store
            .replace_queued_messages("session-2", &[message("c", QueuedMode::Manual)])
            .unwrap();
        store.spoil_queued_segments("a").unwrap();
        store.discard_queued_messages(SESSION).unwrap();
        let ids: Vec<String> = store
            .lock()
            .prepare("SELECT id FROM queued_messages")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(ids, ["c"]);
    }

    /// Deleting the session takes its queue; its send mode is stored with it.
    #[test]
    fn the_send_mode_is_stored_and_the_queue_goes_with_the_session() {
        let (store, _dir) = store_with_session("queued-messages-cascade");
        assert_eq!(
            store.require_session(SESSION).unwrap().send_mode,
            SendMode::Now
        );
        assert!(store
            .set_session_send_mode(SESSION, SendMode::Manual)
            .unwrap());
        assert_eq!(
            store.require_session(SESSION).unwrap().send_mode,
            SendMode::Manual
        );
        assert!(!store
            .set_session_send_mode("gone", SendMode::Manual)
            .unwrap());
        store
            .replace_queued_messages(SESSION, &[message("a", QueuedMode::WhenIdle)])
            .unwrap();
        store.delete_session(SESSION).unwrap();
        assert!(store.load_queued_messages().unwrap().is_empty());
    }
}
