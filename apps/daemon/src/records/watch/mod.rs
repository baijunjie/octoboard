//! The mechanism behind watching an agent's own session record for something its hooks never
//! report. Each watcher is its provider's own, in that provider's adapter module, and armed by its
//! record store (`crate::records::RecordStore::arm_watch`): Claude Code's transcript watch for a
//! declined prompt or an interrupted turn, Codex's rollout watch for a turn that ended in an error.
//! Each of those owns what a line means, when a watch is armed and what a finding does; this owns
//! reading the file and the poll loop around it.
//!
//! A record is append-only JSONL that the agent flushes per line, and belongs to the agent, which
//! rewrites its format on upgrades. So every line is judged on its own, and one that is not UTF-8,
//! does not parse or has a shape the caller does not recognise is simply not a finding; nothing
//! here may abort a watch over a file it does not understand. A line can run to hundreds of KB (a
//! tool's output), so a caller's line check should rule most lines out with a plain
//! `str::contains` before it pays for a JSON parse; one past `line_file::LINE_LIMIT` is skipped
//! without reaching the line check, as no record that long is one a watch looks for. A watched
//! record is a live one, which an agent never compresses: offsets are compared with its on-disk
//! length, which a decompressed stream's would not match.
//!
//! [`scan_lines`] is the pure half: a path, an offset and a line check in, what was found among the
//! lines added since and where to read from next out. [`spawn`] is what calls it on a timer.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use crate::hooks::TurnEnd;
use crate::protocol::SessionStatus;
use crate::records::line_file;
use crate::state::{AppState, TurnClose};

/// What one scan of a record found.
pub struct Scan<T> {
    /// What the line check made of the last line it recognised, if any.
    pub found: Option<T>,
    /// Where the next scan should start: the offset just past the last complete line read. A line
    /// still being written, with no trailing newline yet, is left for the next scan, so an offset
    /// never splits a line in two.
    pub offset: u64,
}

/// Reads whatever full lines were appended to the record at `path` since `offset`, and runs
/// `line_found` over each, without its newline. An error is an I/O error opening or reading the
/// file, `NotFound` included, not a line that fails to parse.
pub fn scan_lines<T>(
    path: &Path,
    offset: u64,
    mut line_found: impl FnMut(&str) -> Option<T>,
) -> io::Result<Scan<T>> {
    let mut found = None;
    let offset = line_file::read_from(path, offset, |line| {
        if let Some(hit) = line_found(line.strip_suffix('\n').unwrap_or(line)) {
            found = Some(hit);
        }
    })?;
    Ok(Scan { found, offset })
}

/// Where a watch starts reading, which also decides how it recovers from a file that shrank and
/// what it does about a file that is not there. The three go together: each is what makes its
/// start safe.
///
/// No start can tell a shrink from a file replaced outright by a longer, unrelated one, since
/// length is all that is compared; that would resume the scan mid-record. Callers use them only
/// for per-session paths named for their own thread, where it does not happen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Start {
    /// At the file's end as it stands when the watch is armed, so a record left over from before
    /// is never mistaken for a new one. A file that is not there at that moment means the watch is
    /// never armed. A file that shrinks resumes at its new end, never from zero, which could
    /// re-read an old record still in the file as a fresh one.
    AtEnd,
    /// As [`Self::AtEnd`], except that a file not there yet when the watch is armed is waited for
    /// and read from its start once it appears. For a record the agent creates only once what the
    /// watch covers has begun. A file created then can still be seeded with older lines, a copied
    /// history for one, which the caller's line check has to tell apart for itself.
    AtEndOrNew,
    /// Where the session's previous watch of the same file got to, and the file's start for the
    /// first. For a record that can already hold the finding by the time the watch is armed, and
    /// whose lines say for themselves which watch they belong to. A file that is not there yet is
    /// waited for. A file that shrinks is read again from the start: skipping to its new end could
    /// skip the very record the watch is after.
    Carried,
}

/// What a watch's owner says about whether anything is still owed to it, asked once per poll.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owed {
    /// The watch is still wanted.
    Yes,
    /// It is not: the session has moved on, or is gone.
    No,
    /// That could not be told this time; ask again at the next poll.
    Unknown,
}

/// What a watch does once its owner has acted on a finding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Then {
    /// The watch is done.
    Stop,
    /// The watch goes on reading from where the scan that found it ended, for a record whose
    /// finding does not end what the watch covers.
    KeepWatching,
}

/// How a watch runs.
pub struct Watch {
    /// How often the file is checked for new lines.
    pub interval: Duration,
    pub start: Start,
}

/// Starts watching the record at `path` for `session_id`. Spawned, never awaited: a hook response
/// has to return inside the adapters' few-second timeout.
///
/// Each poll, the watch stops if a newer watch for the session has superseded it
/// (`AppState::begin_record_watch`) or a hook retired it (`AppState::end_record_watch`), if the
/// process is gone, or if `owed` says `No`. Otherwise it scans the lines added since it last read,
/// and when `line_found` recognises one it calls `on_found`, if it is still the session's current
/// watch, with what that returned and the watch's generation — for a caller whose write must not
/// land once the watch is retired (`AppState::while_record_watch_current`) — and then stops, unless
/// `on_found` says to keep watching. Only a scan's last finding is acted on: an earlier one in the
/// same scan is dropped, which a line check that keeps state across lines can rely on. Whether a
/// file that is not there yet is waited for is [`Start`]'s to say. Returns the watch's generation,
/// or `None` when the record could not be read and no watch was started.
///
/// The scan runs on a blocking worker: on a long session the added bytes run to megabytes, whose
/// reading must not sit on the runtime's threads. A read that fails for any other reason ends the
/// watch.
pub fn spawn<T, P, A>(
    state: &Arc<AppState>,
    session_id: &str,
    path: PathBuf,
    watch: Watch,
    owed: impl Fn(&AppState, &str) -> Owed + Send + 'static,
    line_found: P,
    on_found: A,
) -> Option<u64>
where
    T: Send + 'static,
    P: Fn(&str) -> Option<T> + Send + Sync + 'static,
    A: FnMut(&Arc<AppState>, &str, u64, T) -> Then + Send + 'static,
{
    let mut offset = match watch.start {
        Start::AtEnd => match std::fs::metadata(&path) {
            Ok(meta) => meta.len(),
            Err(err) => {
                tracing::debug!(
                    session = %session_id, %err,
                    "the record could not be read; it cannot be watched"
                );
                return None;
            }
        },
        Start::AtEndOrNew => match std::fs::metadata(&path) {
            Ok(meta) => meta.len(),
            Err(err) if err.kind() == io::ErrorKind::NotFound => 0,
            Err(err) => {
                tracing::debug!(
                    session = %session_id, %err,
                    "the record could not be read; it cannot be watched"
                );
                return None;
            }
        },
        Start::Carried => state.record_offset(session_id, &path),
    };

    let generation = state.begin_record_watch(session_id);
    let state = state.clone();
    let session_id = session_id.to_string();
    let line_found = Arc::new(line_found);
    let mut on_found = on_found;
    let task = tokio::spawn(async move {
        loop {
            tokio::time::sleep(watch.interval).await;

            if !state.record_watch_current(&session_id, generation) {
                return; // A newer watch, or a hook ending the turn, has taken over.
            }
            if state.live_session(&session_id).is_none() {
                return; // The process is gone.
            }
            match owed(&state, &session_id) {
                Owed::Yes => {}
                Owed::No => return,
                Owed::Unknown => continue,
            }

            let len = match tokio::fs::metadata(&path).await {
                Ok(meta) => meta.len(),
                Err(_) => continue, // Not created yet, or transient between writes.
            };
            if len < offset {
                // An offset left past the end would never again satisfy the `len == offset`
                // check below, so the watch would poll forever without scanning again.
                tracing::debug!(
                    session = %session_id, old_offset = offset, new_len = len,
                    "the record shrank; resetting the watch offset"
                );
                match watch.start {
                    Start::AtEnd | Start::AtEndOrNew => {
                        offset = len;
                        continue; // Recovers on the next append.
                    }
                    Start::Carried => offset = 0,
                }
            }
            if len == offset {
                // A cheap short-circuit, not a separately observable branch: a scan over zero
                // added bytes behaves the same from outside, so this only saves the file open.
                continue;
            }

            let scan = {
                let (path, line_found) = (path.clone(), line_found.clone());
                tokio::task::spawn_blocking(move || {
                    scan_lines(&path, offset, |line| line_found(line))
                })
                .await
            };
            let scan = match scan {
                Ok(Ok(scan)) => scan,
                Ok(Err(err)) if err.kind() == io::ErrorKind::NotFound => continue,
                Ok(Err(err)) => {
                    tracing::warn!(
                        session = %session_id, %err,
                        "reading the record failed while watching it"
                    );
                    return;
                }
                Err(err) => {
                    tracing::warn!(
                        session = %session_id, %err,
                        "the scan of the record panicked; ending the watch"
                    );
                    return;
                }
            };
            offset = scan.offset;
            if watch.start == Start::Carried {
                state.note_record_offset(&session_id, &path, offset);
            }
            let Some(found) = scan.found else {
                continue;
            };
            if state.record_watch_current(&session_id, generation)
                && on_found(&state, &session_id, generation, found) == Then::KeepWatching
            {
                continue;
            }
            return;
        }
    });
    // The watch runs detached; only a test keeps its task.
    #[cfg(test)]
    LAST_TASK.set(Some(task));
    #[cfg(not(test))]
    drop(task);
    Some(generation)
}

#[cfg(test)]
thread_local! {
    /// The task of the watch [`spawn`] last started from this thread.
    static LAST_TASK: std::cell::RefCell<Option<tokio::task::JoinHandle<()>>> =
        const { std::cell::RefCell::new(None) };
}

/// Returns once the watch [`spawn`] last started from the calling thread has ended, for a test
/// asserting what a watch that stops (retired, superseded, owed nothing, or done with its finding)
/// did not do: its task having ended is the signal that it never will. For a test on tokio's
/// paused clock (`#[tokio::test(start_paused = true)]`), where the wait for the watch's next poll
/// costs no real time; panics if the watch is still running after
/// [`crate::test_support::PATIENCE`] of that clock.
#[cfg(test)]
pub(crate) async fn last_ended() {
    let task = LAST_TASK
        .take()
        .expect("no watch was started from this thread");
    tokio::time::timeout(crate::test_support::PATIENCE, task)
        .await
        .expect("the watch never ended")
        .expect("the watch's task");
}

/// Lets a watch polling every `interval` poll [`TEST_POLLS`] times, for a test on tokio's paused
/// clock that then reads what the polls did; for a watch that goes on watching, which has no end
/// to wait for ([`last_ended`] is the wait for one that stops). A poll's reads are blocking tasks,
/// which hold that clock until they end, so each poll it reaches has run to its end when this
/// returns, however slowly the machine ran it; the last one falls due as this returns and may not
/// have run yet. A test that waits on the watch this way must not hold the clock with a blocking
/// wait of its own (`test_support::within`).
#[cfg(test)]
pub(crate) async fn polls_ran(interval: Duration) {
    tokio::time::sleep(interval * TEST_POLLS).await;
}

/// How many polls [`polls_ran`] lets a watch make: a few, so that a write the test made is read
/// by at least two.
#[cfg(test)]
const TEST_POLLS: u32 = 3;

/// Puts the session back at its prompt, from the `expected` status watch `generation` was armed
/// for, after a watch saw `found` — a rejection or an interrupt in the agent's record, or a cancel
/// read off the terminal title (`crate::session::title_interrupt`), named for the log.
pub(crate) fn back_at_prompt(
    state: &Arc<AppState>,
    session_id: &str,
    generation: u64,
    expected: SessionStatus,
    found: &str,
) {
    // Conditional, in one step, on the session still being where the watch found it and on the
    // watch still being current: between the poll's read and this write a real hook can have moved
    // the session on, which an unconditional write would lose, or the next prompt can have retired
    // the watch and opened a turn that is just as `Working`, which this write would end.
    let moved = state.while_record_watch_current(session_id, generation, || {
        // Every one of these ends the turn abnormally, so the session comes back paused.
        state.report_paused_if(session_id, expected)
    });
    match moved {
        Some(Ok(true)) => {
            tracing::debug!(
                session = %session_id,
                "a {found} was found; the agent is back at its prompt"
            );
            state.note_turn_end(session_id);
            // Mirrors the release the hook path pairs with every status change: a message queued
            // while the session could not take one is still queued, and nothing else is coming to
            // release it. `flush_outbox`'s gate asks for a hook-reported state, which this `Idle`
            // is not, but both states it accepts are reached here anyway: a genuine rejection or
            // interrupt leaves the agent at its prompt, and an exit a watch's match deliberately
            // over-catches (Claude Code's `Chat about this` after a rejection) leaves it working.
            state.spawn_flush_outbox(session_id, SessionStatus::Idle);
        }
        Some(Ok(false)) | None => {
            tracing::debug!(
                session = %session_id,
                "a {found} was found, but the session had already moved on"
            );
        }
        Some(Err(err)) => {
            tracing::debug!(
                session = %session_id, %err,
                "returning the session to its prompt after a {found} failed"
            );
        }
    }
}

/// Ends the open turn as a failed one, as if the agent had fired a failure event for it, for a
/// watch that found the failure in the agent's record: the turn closes with `message` as its
/// error text, a bound session's owner gets its report, and the session goes back to awaiting
/// instructions, paused ([`settle_failed_turn`]). Nothing is done once watch `generation` is no
/// longer the session's current one: the next prompt has retired it, and the turn now open is
/// not the one that failed.
pub(crate) fn end_failed_turn(
    state: &Arc<AppState>,
    session_id: &str,
    generation: u64,
    message: Option<String>,
) {
    let ended = state.while_record_watch_current(session_id, generation, || {
        let turn = TurnEnd {
            last_assistant_message: message,
            failed: true,
            backstop: false,
        };
        let close = crate::messaging::reporting::close_turn_and_report(state, session_id, turn);
        settle_failed_turn(state, session_id, close);
    });
    if ended.is_none() {
        tracing::debug!(
            session = %session_id,
            "a failed turn was found in the record, but the session had already moved on"
        );
    }
}

/// Puts the session back at its prompt, paused, after the turn it ended as failed was closed with
/// `close`. Whether it did: no turn open means a hook ended it first, and the session is already
/// where it belongs.
pub(crate) fn settle_failed_turn(
    state: &Arc<AppState>,
    session_id: &str,
    close: TurnClose,
) -> bool {
    match close {
        // `NotThisTurn` cannot come back for an end that is not clock-attributed; it is grouped
        // here only to keep the match exhaustive.
        TurnClose::NoTurn | TurnClose::NotThisTurn => {
            tracing::debug!(
                session = %session_id,
                "a failed turn was found in the record, but no turn was open"
            );
            false
        }
        TurnClose::OwesReport | TurnClose::Reported => {
            tracing::debug!(
                session = %session_id,
                "a turn ended in an error; the agent is back at its prompt"
            );
            // Before the status write, so the record it publishes carries the flag.
            state.set_paused(session_id, true);
            if let Err(err) = state.apply_hook_status(session_id, SessionStatus::Idle) {
                tracing::debug!(
                    session = %session_id, %err,
                    "applying the status after a failed turn failed"
                );
            }
            state.spawn_flush_outbox(session_id, SessionStatus::Idle);
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::io::Write;

    use super::*;
    use crate::protocol::{AgentId, Session, SessionKind, Workspace};
    use crate::test_support::{bare_session, idle_stand_in, ScratchDir, ScratchFile, StandIn};

    const LINE: &str = "{\"type\":\"summary\"}\n";
    const HIT: &str = "{\"type\":\"hit\"}\n";

    fn is_hit(line: &str) -> Option<()> {
        line.contains("\"hit\"").then_some(())
    }

    fn record(name: &str, content: &str) -> ScratchFile {
        let path = ScratchFile::new(&format!("record-watch-{name}"), "record.jsonl");
        let mut file = File::create(&path).expect("record file");
        file.write_all(content.as_bytes()).expect("write record");
        path
    }

    #[test]
    fn a_line_the_check_recognises_is_found_and_the_offset_moves_past_it() {
        let path = record("found", &format!("{LINE}{HIT}"));
        let scan = scan_lines(&path, 0, is_hit).expect("scan");
        assert_eq!(scan.found, Some(()));
        assert_eq!(scan.offset, (LINE.len() + HIT.len()) as u64);
    }

    #[test]
    fn a_record_with_nothing_recognised_finds_nothing() {
        let path = record("none", LINE);
        let scan = scan_lines(&path, 0, is_hit).expect("scan");
        assert_eq!(scan.found, None);
        assert_eq!(scan.offset, LINE.len() as u64);
    }

    /// The last recognised line is what is reported.
    #[test]
    fn the_last_recognised_line_wins() {
        let path = record("last", "first\nsecond\n");
        let scan = scan_lines(&path, 0, |line| Some(line.to_string())).expect("scan");
        assert_eq!(scan.found.as_deref(), Some("second"));
    }

    /// A line that is not UTF-8 never reaches the check, and the lines after it are still read.
    #[test]
    fn a_line_that_is_not_utf8_is_skipped() {
        let path = ScratchFile::new("record-watch-binary", "record.jsonl");
        std::fs::write(&path, [&[0xff, 0xfe, b'\n'][..], HIT.as_bytes()].concat()).expect("write");
        assert_eq!(scan_lines(&path, 0, is_hit).expect("scan").found, Some(()));
    }

    /// What a finding before the start offset belongs to is an earlier watch: a scan that starts
    /// after it must not report it.
    #[test]
    fn a_line_before_the_start_offset_is_not_read() {
        let path = record("before-offset", &format!("{HIT}{LINE}"));
        let scan = scan_lines(&path, HIT.len() as u64, is_hit).expect("scan");
        assert_eq!(scan.found, None);
        assert_eq!(scan.offset, (HIT.len() + LINE.len()) as u64);
    }

    /// A line with no trailing newline yet, the record still being written, is not read as though
    /// it were complete: the offset stops before it, and the next scan reads it whole.
    #[test]
    fn a_line_cut_mid_write_is_left_for_the_next_scan_and_read_once_complete() {
        let cut = &HIT[..HIT.len() / 2];
        let path = record("partial", &format!("{LINE}{cut}"));
        let first = scan_lines(&path, 0, is_hit).expect("scan");
        assert_eq!(first.found, None);
        assert_eq!(first.offset, LINE.len() as u64);

        std::fs::write(&path, format!("{LINE}{HIT}")).expect("complete the line");
        let second = scan_lines(&path, first.offset, is_hit).expect("scan");
        assert_eq!(second.found, Some(()));
        assert_eq!(second.offset, (LINE.len() + HIT.len()) as u64);
    }

    /// A line past the limit never reaches the check, a finding in it included, and the lines
    /// after it are still read; the offset moves past it.
    #[test]
    fn a_line_past_the_limit_is_skipped_and_the_lines_after_it_are_read() {
        let long = format!("{}{HIT}", "x".repeat(line_file::LINE_LIMIT));
        let path = record("long", &format!("{LINE}{long}"));
        let scan = scan_lines(&path, 0, is_hit).expect("scan");
        assert_eq!(scan.found, None);
        assert_eq!(scan.offset, (LINE.len() + long.len()) as u64);

        let path = record("long-then-hit", &format!("{long}{HIT}"));
        let scan = scan_lines(&path, 0, is_hit).expect("scan");
        assert_eq!(scan.found, Some(()));
        assert_eq!(scan.offset, (long.len() + HIT.len()) as u64);
    }

    /// The entry condition of a watch armed before the agent has created the file.
    #[test]
    fn a_file_that_does_not_exist_yet_reads_as_not_found() {
        let path = record("missing", "");
        std::fs::remove_file(&path).ok();
        let err = scan_lines(&path, 0, is_hit).err().expect("an error");
        assert_eq!(err.kind(), io::ErrorKind::NotFound);
    }
    /// A working session of the test-only provider with an open turn and a live process.
    struct Working {
        _live: StandIn,
        _dir: ScratchDir,
        state: Arc<AppState>,
    }

    impl Working {
        fn new(name: &str) -> Self {
            let (state, dir) = crate::test_support::app_state(&format!("record-watch-{name}"));
            state
                .store
                .insert_workspace(&Workspace {
                    id: "workspace-1".to_string(),
                    name: "Workspace".to_string(),
                    workdir: dir.to_string_lossy().into_owned(),
                    default_agent: AgentId::TEST,
                    project_session_agent: None,
                    accounts: Default::default(),
                    launch: Default::default(),
                    project_session_launch: Default::default(),
                    icon: None,
                    hub_session_prompt: None,
                    created_at: 0,
                    versions: Default::default(),
                })
                .expect("workspace");
            state
                .store
                .insert_session(&Session {
                    agent: AgentId::TEST,
                    status: SessionStatus::Working,
                    has_conversation: true,
                    ..bare_session("s", SessionKind::Project)
                })
                .expect("session");
            let live = idle_stand_in("s");
            state.register_live(live.clone());
            state.turn_started("s", None);
            Self {
                _live: live,
                _dir: dir,
                state,
            }
        }

        fn status(&self) -> SessionStatus {
            self.state.store.get_session("s").unwrap().unwrap().status
        }

        fn paused(&self) -> bool {
            self.state
                .wire_session(self.state.session_record("s").unwrap())
                .paused
        }
    }

    /// A turn closed as failed, with a report owed or made, puts the session back at its prompt,
    /// paused, and says it did; no turn open means a hook ended it first and nothing is touched.
    #[tokio::test]
    async fn a_failed_turn_that_was_closed_puts_the_session_back_at_its_prompt_paused() {
        for close in [TurnClose::OwesReport, TurnClose::Reported] {
            let working = Working::new("settle-closed");
            assert!(settle_failed_turn(&working.state, "s", close));
            assert_eq!(working.status(), SessionStatus::Idle, "{close:?}");
            assert!(working.paused(), "{close:?}");
        }
    }

    #[test]
    fn a_failed_turn_with_no_turn_open_leaves_the_session_where_it_is() {
        for close in [TurnClose::NoTurn, TurnClose::NotThisTurn] {
            let working = Working::new("settle-open");
            assert!(!settle_failed_turn(&working.state, "s", close));
            assert_eq!(working.status(), SessionStatus::Working, "{close:?}");
            assert!(!working.paused(), "{close:?}");
        }
    }

    /// A failed turn found by the session's current watch ends the open turn failed: closed, back at
    /// its prompt and paused.
    #[tokio::test]
    async fn the_current_watch_ends_the_failed_turn() {
        let working = Working::new("end-current");
        let generation = working.state.begin_record_watch("s");
        end_failed_turn(
            &working.state,
            "s",
            generation,
            Some("it failed".to_string()),
        );
        assert_eq!(working.status(), SessionStatus::Idle);
        assert!(working.paused());
        assert_eq!(working.state.close_turn("s", false), TurnClose::NoTurn);
    }

    /// A watch that has been superseded, or retired by the next prompt, writes nothing: the turn
    /// now open is not the one that failed.
    #[tokio::test]
    async fn a_superseded_or_retired_watch_ends_nothing() {
        let working = Working::new("end-superseded");
        let old = working.state.begin_record_watch("s");
        let _newer = working.state.begin_record_watch("s");
        end_failed_turn(&working.state, "s", old, Some("it failed".to_string()));
        assert_eq!(working.status(), SessionStatus::Working);
        assert!(!working.paused());
        assert_ne!(working.state.close_turn("s", false), TurnClose::NoTurn);

        let working = Working::new("end-retired");
        let generation = working.state.begin_record_watch("s");
        working.state.end_record_watch("s");
        end_failed_turn(&working.state, "s", generation, None);
        assert_eq!(working.status(), SessionStatus::Working);
        assert!(!working.paused());
        assert_ne!(working.state.close_turn("s", false), TurnClose::NoTurn);
    }

    /// With the current watch but no turn open, nothing changes: a hook ended the turn first.
    #[test]
    fn a_failure_found_with_no_turn_open_changes_nothing() {
        let working = Working::new("end-no-turn");
        assert_ne!(working.state.close_turn("s", false), TurnClose::NoTurn);
        let generation = working.state.begin_record_watch("s");
        end_failed_turn(&working.state, "s", generation, None);
        assert_eq!(working.status(), SessionStatus::Working);
        assert!(!working.paused());
    }
}
