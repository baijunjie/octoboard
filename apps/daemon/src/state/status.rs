//! The status a session is shown at and the status transitions made through the record, and
//! `wire_session`, which readies a record for the wire.

use anyhow::Result;

use super::AppState;
use crate::protocol::{PendingQuestionSet, Session, SessionStatus};
use crate::session::LiveSession;

impl AppState {
    /// The status a client is shown for a session: the stored one, or waiting for the user while
    /// its running process is held up by something only the user can answer that no hook reports,
    /// or starting while a change of its account's sharing has it ended and is to resume it, or
    /// while a change of its model restarts it, or dormant while its screen shows a view of its
    /// background agents over a working or idle session.
    pub(crate) fn shown_status(&self, session: &Session) -> SessionStatus {
        self.status_when(session, LiveSession::waits_for_user_outside_views)
    }

    /// [`Self::shown_status`] as an automatic account switch judges it: a session whose only wait
    /// is a usage-limit dialog is not waiting, since ending that dialog is what the switch is for.
    pub(crate) fn status_for_switch(&self, session: &Session) -> SessionStatus {
        self.status_when(session, LiveSession::waits_for_user_beyond_usage_limit)
    }

    /// What a session with a process is busy with, or `None` when it is at rest: waiting for
    /// instructions, or interrupted. Starting, mid-turn, waiting for the user, showing its
    /// background agents and idle with background tasks shown all count as at work; a wait only on
    /// a usage-limit dialog does not, as for [`Self::status_for_switch`]. An open in the agent's
    /// application judges a session by it; a handoff by [`Self::what_stops_a_handoff`].
    pub(crate) fn what_it_is_doing(&self, session: &Session) -> Option<&'static str> {
        self.busy_with(session, true)
    }

    /// [`Self::what_it_is_doing`] as a handoff judges it: idle with background tasks is at rest,
    /// since the receiving session is told of them, and every other state is as there.
    pub(crate) fn what_stops_a_handoff(&self, session: &Session) -> Option<&'static str> {
        self.busy_with(session, false)
    }

    fn busy_with(&self, session: &Session, background_counts: bool) -> Option<&'static str> {
        let shown = self.status_for_switch(session);
        match shown {
            SessionStatus::Starting => Some("still starting"),
            SessionStatus::Working => Some("in the middle of a turn"),
            SessionStatus::WaitingUser => Some("waiting for the user"),
            SessionStatus::Dormant => Some("showing its background agents"),
            SessionStatus::Idle
                if background_counts
                    && !self.shown_background_tasks(&session.id, shown).is_empty() =>
            {
                Some("running work in the background")
            }
            SessionStatus::Idle | SessionStatus::Interrupted | SessionStatus::Archived => None,
        }
    }

    /// [`Self::status_for_switch`] as a change of the session's model judges it, which holds the
    /// session's claim and may have it shown starting already: the status the session would be
    /// shown without that change.
    pub(crate) fn status_for_model_change(&self, session: &Session) -> SessionStatus {
        self.status_beside_model_change(session, LiveSession::waits_for_user_beyond_usage_limit)
    }

    fn status_when(&self, session: &Session, waits: fn(&LiveSession) -> bool) -> SessionStatus {
        if session.status != SessionStatus::Archived && self.is_changing_model(&session.id) {
            return SessionStatus::Starting;
        }
        self.status_beside_model_change(session, waits)
    }

    fn status_beside_model_change(
        &self,
        session: &Session,
        waits: fn(&LiveSession) -> bool,
    ) -> SessionStatus {
        let live = self
            .live_session(&session.id)
            .filter(|_| !session.status.has_no_process());
        if live.as_ref().is_some_and(|live| waits(live)) {
            SessionStatus::WaitingUser
        } else if session.status == SessionStatus::Interrupted && self.is_restarting(&session.id) {
            // Ended by a change of its account's sharing, which resumes it once it has ended.
            SessionStatus::Starting
        } else if matches!(session.status, SessionStatus::Working | SessionStatus::Idle)
            && live.is_some_and(|live| live.shows_agents_view())
        {
            SessionStatus::Dormant
        } else {
            session.status
        }
    }

    /// The session as a client receives it, with its resolved title and live user interactions.
    /// These leave the stored agent status intact so answering restores it even before a hook.
    pub(crate) fn wire_session(&self, mut session: Session) -> Session {
        let shown = self.shown_status(&session);
        // Judged on the record as stored, before the shown status replaces it: a session shown
        // waiting only for a usage-limit dialog over an idle turn is at rest for a handoff or a
        // switch, and a client is told so (a dialog over a turn still working is not at rest).
        session.at_usage_limit = shown == SessionStatus::WaitingUser
            && self.status_for_switch(&session) == SessionStatus::Idle;
        session.status = shown;
        // The work left in the background is the idle turn's, which the dialog hides from the shown
        // status but a handoff still counts.
        session.background_tasks = if session.at_usage_limit {
            self.background_tasks_of(&session.id)
        } else {
            self.shown_background_tasks(&session.id, shown)
        };
        session.paused = self.shown_paused(&session, session.status);
        session.switching_account = self.is_switching_account(&session.id);
        session.prompt_on_launch = self.is_prompted_on_launch(&session.id);
        session.screen_inexact = self
            .live_session(&session.id)
            .is_some_and(|live| live.screen_inexact());
        session.holder_link = self.shown_holder_link(&session.id);
        // What is published only while the session is shown waiting on the user.
        session.interaction = (session.status == SessionStatus::WaitingUser)
            .then(|| self.live_session(&session.id))
            .flatten()
            .and_then(|live| live.interaction.interaction());
        session.default_effort =
            if session.observed_model.is_some() && session.observed_effort.is_none() {
                self.default_effort_of(&session.id)
            } else {
                None
            };
        session.terminal_title = self.resolved_title(&session, &std::cell::OnceCell::new());
        session.standing_notices = self.standing_notices_of(&session.id);
        // The last step, after every field derived from the status shown: the hand is only what a
        // client is shown, over the status beneath, which stays what the daemon decides by.
        self.raise_hand_for_questions(&mut session);
        session
    }

    /// The id of the question set the session has not had answered (`ask_questions`), and whether
    /// its answers are being delivered. A failed read is logged and counts as none: it only decides
    /// what a client is shown and whether a message carries a note, and the set is still stored.
    pub(crate) fn pending_question_set(&self, id: &str) -> Option<(String, bool)> {
        match self.store.pending_question_set_of(id) {
            Ok(pending) => pending,
            Err(err) => {
                tracing::warn!(session = %id, %err, "reading a session's question set failed");
                None
            }
        }
    }

    /// The id of the question set the session has not had answered.
    pub(crate) fn pending_question_set_id(&self, id: &str) -> Option<String> {
        self.pending_question_set(id).map(|(id, _)| id)
    }

    /// The id of the set the question set `set_id` of `session_id` superseded. Read from the stored
    /// content once and kept, since a set's content never changes under its id and a session's
    /// wire record asks on every publish; [`Self::forget_question_set`] drops it when the set goes.
    /// A failed read is logged and counts as none, without being kept.
    pub(crate) fn question_set_supersedes(&self, session_id: &str, set_id: &str) -> Option<String> {
        let mut known = self.question_supersedes.lock().unwrap();
        if let Some((kept, supersedes)) = known.get(session_id) {
            if kept == set_id {
                return supersedes.clone();
            }
        }
        match self.store.question_set_supersedes(set_id) {
            Ok(Some(supersedes)) => {
                known.insert(
                    session_id.to_string(),
                    (set_id.to_string(), supersedes.clone()),
                );
                supersedes
            }
            Ok(None) => None,
            Err(err) => {
                tracing::warn!(question_set = %set_id, %err, "reading a question set's origin failed");
                None
            }
        }
    }

    /// Drops what is kept of the session's question set, which has gone: answered, replaced or
    /// withdrawn.
    pub(crate) fn forget_question_set(&self, session_id: &str) {
        self.question_supersedes.lock().unwrap().remove(session_id);
    }

    /// Sets `pending_question_set` on the wire record of a session with an unanswered question
    /// set, and, over a `working`, `idle` or `dormant` status, raises the hand: `status` becomes
    /// `waiting_user` and the status moves to `status_beneath`, with `paused`, `background_tasks`
    /// and `at_usage_limit` left as that status gave them. `starting` and `interrupted` stay what
    /// they are (the agent is not up to ask for the answers, or has none to wait for them), and so
    /// does a session already waiting on the user for another reason, which has no status beneath
    /// to tell. An archived session has no set to show; the store is not read for it.
    fn raise_hand_for_questions(&self, session: &mut Session) {
        if session.status == SessionStatus::Archived {
            return;
        }
        let Some((id, _)) = self.pending_question_set(&session.id) else {
            return;
        };
        let status_beneath = matches!(
            session.status,
            SessionStatus::Working | SessionStatus::Idle | SessionStatus::Dormant
        )
        .then(|| std::mem::replace(&mut session.status, SessionStatus::WaitingUser));
        session.pending_question_set = Some(PendingQuestionSet {
            supersedes: self.question_set_supersedes(&session.id, &id),
            id,
            status_beneath,
        });
    }

    /// Whether a client is shown the session as paused: the stored record `session` says its last
    /// turn ended abnormally (see [`Self::set_paused`]) and the status shown, `shown`, is `Idle`.
    /// A session shown at any other status is not paused, whatever its record says.
    pub(crate) fn shown_paused(&self, session: &Session, shown: SessionStatus) -> bool {
        shown == SessionStatus::Idle && session.paused
    }

    /// Whether the stored record of session `id` says its last turn ended abnormally, whatever
    /// its status, for tests to see the flag a client would be shown at `idle`.
    #[cfg(test)]
    pub(crate) fn last_turn_abnormal(&self, id: &str) -> bool {
        self.session_record(id)
            .expect("the session is recorded")
            .paused
    }

    /// Records whether the session's last turn ended abnormally (`true`) or normally (`false`),
    /// and publishes the session when that changes what a client is shown while it is already
    /// idle: a status write that follows does not publish for an unchanged `Idle`. Called before
    /// the status write of a turn's end, so that write carries the flag. A session without a
    /// process has nothing to record: its end settled how its last turn ended.
    pub fn set_paused(&self, id: &str, paused: bool) {
        match self.store.set_last_turn_abnormal(id, paused) {
            Ok(Some(session)) if session.status == SessionStatus::Idle => {
                self.publish_session(&session)
            }
            Ok(_) => {}
            Err(err) => {
                tracing::debug!(session = %id, %err, "recording how the last turn ended failed")
            }
        }
    }

    /// Publishes the stored session when it is idle, which is where a change of what a client is
    /// shown for it (its background tasks) is not carried by a status write.
    pub(super) fn publish_if_idle(&self, id: &str) {
        match self.store.get_session(id) {
            Ok(Some(session)) if session.status == SessionStatus::Idle => {
                self.publish_session(&session)
            }
            Ok(_) => {}
            Err(err) => {
                tracing::debug!(session = %id, %err, "reading the session to publish it failed")
            }
        }
    }

    /// Applies a status reported by a hook, unless a waiting session request is holding the
    /// hand up: then the status is only remembered, as what the agent's events say, and the record
    /// keeps `WaitingUser`. No-process statuses are never reached this way — a session becomes
    /// archived by the user's request and interrupted by its process going away, both of which are
    /// decided here rather than by the agent. Says whether the record's status changed.
    pub fn apply_hook_status(&self, id: &str, status: SessionStatus) -> Result<bool> {
        // Held across the write, so a request opening at the same moment cannot have its hand
        // lowered by a status read before it.
        let mut hands = self
            .request_hands
            .lock()
            .expect("request hands lock poisoned");
        let status = if let Some(remembered) = hands.get_mut(id) {
            *remembered = status;
            // The record keeps the request's `WaitingUser`, so the write below moves nothing: the
            // agent moving off its prompt clears the flag here instead, unpublished, since the
            // session is not shown paused while the hand is up.
            if status != SessionStatus::Idle {
                self.store.set_last_turn_abnormal(id, false)?;
            }
            SessionStatus::WaitingUser
        } else {
            status
        };
        match self.store.set_running_status(id, status)? {
            Some(session) => {
                self.publish_session(&session);
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// Lowers the hand of session `id` once the prompt Octoboard published for it has left the
    /// screen and no call waits on the user any more (`AppState::interaction_left`): a session still
    /// waiting on the user is put back to working, which is where answering leaves the agent (a
    /// decline the agent reports, or its record watch finds, moves it on from there), and its queued
    /// messages may go. A session request's hand stays up, the agent remembered as working beneath
    /// it. The session's interaction state is told first (`InteractionState::note_lowered`), so a
    /// record watch looking in between finds the mark with the status, and untold if nothing moved.
    pub(crate) fn lower_hand_left_by_prompt(self: &std::sync::Arc<Self>, id: &str) {
        let live = self.live_session(id);
        // A mark an earlier lowering set, not yet ended by a hook, is not this call's to clear.
        let marked_before = live.as_ref().is_some_and(|live| live.interaction.lowered());
        if let Some(live) = &live {
            live.interaction.note_lowered();
        }
        let mut lowered = false;
        let moved = {
            let mut hands = self
                .request_hands
                .lock()
                .expect("request hands lock poisoned");
            if let Some(remembered) = hands.get_mut(id) {
                if *remembered == SessionStatus::WaitingUser {
                    *remembered = SessionStatus::Working;
                    lowered = true;
                }
                None
            } else {
                match self.store.update_session_status_if(
                    id,
                    SessionStatus::WaitingUser,
                    SessionStatus::Working,
                ) {
                    Ok(moved) => moved,
                    Err(err) => {
                        tracing::debug!(session = %id, %err, "lowering the hand of an answered prompt failed");
                        None
                    }
                }
            }
        };
        if !lowered && moved.is_none() && !marked_before {
            if let Some(live) = &live {
                live.interaction.clear_lowered();
            }
        }
        if let Some(session) = moved {
            self.publish_session(&session);
            if tokio::runtime::Handle::try_current().is_ok() {
                self.spawn_flush_outbox(id, SessionStatus::Working);
            }
        }
    }

    /// The status the session's agent is at, which is the record's except while a session
    /// request holds the hand up or a visible action prompt overrides the hooks. Whatever the
    /// daemon decides about the agent itself reads this; clients receive `wire_session`.
    pub fn agent_status(&self, session: &Session) -> SessionStatus {
        if !session.status.has_no_process()
            && self
                .live_session(&session.id)
                .is_some_and(|live| live.needs_user_action())
        {
            return SessionStatus::WaitingUser;
        }
        self.request_hands
            .lock()
            .expect("request hands lock poisoned")
            .get(&session.id)
            .copied()
            .unwrap_or(session.status)
    }

    /// [`Self::apply_reported_status_if`] to `Idle` for a reporter that watches the agent's own
    /// status and has found its turn ended abnormally (cancelled, declined, a failure) outside the
    /// hooks: with a hand held and the agent remembered at `expected`, `Idle` replaces what is
    /// remembered and the record keeps the request's `WaitingUser`. Otherwise it is the record that
    /// is `expected` to be moved. Says whether anything moved. The session is marked paused only
    /// when it moved, in the same write, so the record published carries the flag and a session
    /// that had moved on is left as its own events say.
    pub fn report_paused_if(&self, id: &str, expected: SessionStatus) -> Result<bool> {
        debug_assert!(!expected.has_no_process());
        // Held across the fall-through, for the reason [`Self::apply_hook_status`] holds it.
        let mut hands = self
            .request_hands
            .lock()
            .expect("request hands lock poisoned");
        match hands.get_mut(id) {
            Some(remembered) if *remembered == expected => {
                self.store.set_last_turn_abnormal(id, true)?;
                *remembered = SessionStatus::Idle;
                Ok(true)
            }
            Some(_) => Ok(false),
            None => Ok(self.published_if_moved(self.store.pause_session_if(id, expected)?)),
        }
    }

    /// Puts the agent of session `id` back to working for a reporter that watches the agent's own
    /// status and has found, outside the hooks, that what it waited on the user for was answered
    /// and its turn carries on. Only while the agent is still waiting on the user, in one step, so
    /// that a turn's end that came meanwhile is not undone. With a session request's hand held and
    /// the agent remembered as waiting on the user, working replaces what is remembered and the
    /// record keeps the request's `WaitingUser`; otherwise it is the record that is moved, and
    /// published. Says whether the agent's own status moved. Flushing what was held for the
    /// session is the caller's to do.
    pub fn report_working_if_waiting(&self, id: &str) -> Result<bool> {
        self.report_from_waiting(id, SessionStatus::Working)
    }

    /// Puts the agent of session `id` at its prompt for a reporter that watches the agent's own
    /// status and has found, outside the hooks, that what it waited on the user for was answered
    /// and its turn is over: a hand raised late, by an event the agent posted after the turn's
    /// end. Only while the agent is still waiting on the user, in one step, so that whatever moved
    /// it on meanwhile is not undone. With a session request's hand held and the agent remembered
    /// as waiting on the user, idle replaces what is remembered and the record keeps the request's
    /// `WaitingUser`; otherwise it is the record that is moved, and published. The paused flag is
    /// left as the turn's end set it: nothing ended abnormally here ([`Self::report_paused_if`] is
    /// the reporter's for a turn that did). Says whether the agent's own status moved. Flushing
    /// what was held for the session is the caller's to do.
    pub fn report_idle_if_waiting(&self, id: &str) -> Result<bool> {
        self.report_from_waiting(id, SessionStatus::Idle)
    }

    /// Moves the agent of session `id` off `WaitingUser` to `to`, only while it is still waiting
    /// on the user, under the request hands' lock: what [`Self::report_working_if_waiting`] and
    /// [`Self::report_idle_if_waiting`] share. Says whether the agent's own status moved.
    fn report_from_waiting(&self, id: &str, to: SessionStatus) -> Result<bool> {
        // Held across the fall-through, for the reason [`Self::apply_hook_status`] holds it.
        let mut hands = self
            .request_hands
            .lock()
            .expect("request hands lock poisoned");
        match hands.get_mut(id) {
            Some(remembered) if *remembered == SessionStatus::WaitingUser => {
                *remembered = to;
                Ok(true)
            }
            Some(_) => Ok(false),
            None => Ok(self.published_if_moved(self.store.update_session_status_if(
                id,
                SessionStatus::WaitingUser,
                to,
            )?)),
        }
    }

    /// Applies a status on behalf of a reporter whose conclusion only holds while the session is
    /// still `expected`, and says whether it moved. The check and the write are one step, so a
    /// conclusion that has gone stale cannot overwrite what moved the session on.
    ///
    /// A hook event needs none of this and cannot use it: it reports an event that happened, which
    /// is true whatever the session's status is, so it has no status to expect.
    pub fn apply_reported_status_if(
        &self,
        id: &str,
        expected: SessionStatus,
        status: SessionStatus,
    ) -> Result<bool> {
        // `expected` is never a no-process status — the statuses a reporter waits on all mean a
        // process is running — which is what lets the conditional write stand in for the
        // no-process guard [`Self::apply_hook_status`] needs. `status` must not be a no-process
        // status either: a session loses its process together with its `ended_at`, and this
        // writes the status column alone. A status off the prompt clears the paused flag in the
        // same write.
        debug_assert!(!expected.has_no_process());
        debug_assert!(!status.has_no_process());
        Ok(self.published_if_moved(self.store.update_session_status_if(id, expected, status)?))
    }

    /// Publishes the record a conditional status write returned, and says whether it moved.
    fn published_if_moved(&self, moved: Option<Session>) -> bool {
        match moved {
            Some(session) => {
                self.publish_session(&session);
                true
            }
            None => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{AgentId, Event, SessionStatus};
    use crate::state::test_support::insert_record;
    use crate::test_support::screens::{CODEX_CREDIT_LIMIT, GROK_USAGE_LIMIT};
    use crate::test_support::{app_state, fake_live_session, SUBAGENT_VIEW};

    /// What is kept of a question set's origin serves only the set it was read for, is read again
    /// for a replacement, and goes with the session's record or its set.
    #[test]
    fn a_question_sets_origin_is_kept_for_that_set_only_and_dropped_with_it() {
        let (state, dir) = app_state("question-origin");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let set = |id: &str| crate::test_support::test_question_set(id, "s", 1);
        state.store.replace_question_set(&set("set-1")).unwrap();
        state.store.replace_question_set(&set("set-2")).unwrap();
        assert_eq!(
            state.question_set_supersedes("s", "set-2").as_deref(),
            Some("set-1")
        );
        assert_eq!(state.question_supersedes.lock().unwrap().len(), 1);

        state.store.replace_question_set(&set("set-3")).unwrap();
        assert_eq!(
            state.question_set_supersedes("s", "set-3").as_deref(),
            Some("set-2"),
            "a kept origin is not served for another set"
        );
        state.forget_question_set("s");
        assert!(state.question_supersedes.lock().unwrap().is_empty());

        state.question_set_supersedes("s", "set-3");
        state.forget_deleted("s");
        assert!(state.question_supersedes.lock().unwrap().is_empty());
    }

    #[test]
    fn codex_manual_approval_overrides_auto_review_and_concurrent_hook_statuses() {
        let (state, dir) = app_state("codex-manual-approval");
        insert_record(&state, &dir, "s", SessionStatus::Working);
        let mut record = state.session_record("s").unwrap();
        record.agent = AgentId::CODEX;
        state.save_session(&record).unwrap();
        let live = fake_live_session("s", AgentId::CODEX, 80, 24, "sleep 30").with_auto_review();
        assert!(live.resolves_approvals_itself);
        state.register_live(live.clone());
        live.on_output(include_bytes!("../../testdata/codex_working_title.bin"));
        let previous_title = state
            .wire_session(state.session_record("s").unwrap())
            .terminal_title;
        let mut events = state.subscribe();
        let approval = include_bytes!("../../testdata/codex_approval_title.bin");
        for byte in approval {
            live.on_output(std::slice::from_ref(byte));
        }
        assert_eq!(state.agent_status(&record), SessionStatus::WaitingUser);
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("the approval must publish its hand even when the task title stays the same")
        };
        assert_eq!(session.status, SessionStatus::WaitingUser);
        assert_eq!(session.terminal_title, previous_title);
        for status in [SessionStatus::Idle, SessionStatus::Working] {
            state.apply_hook_status("s", status).unwrap();
            let record = state.session_record("s").unwrap();
            assert_eq!(state.agent_status(&record), SessionStatus::WaitingUser);
            assert_eq!(
                state.wire_session(record).status,
                SessionStatus::WaitingUser
            );
        }
        live.on_output(b"\x1b]0;[ . ] Action Required | octoboard\x07");
        assert!(
            live.needs_user_action(),
            "the blinking title must keep the hand up"
        );
        state.raise_request_hand("s").unwrap();
        live.on_output(include_bytes!("../../testdata/codex_working_title.bin"));
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::WaitingUser
        );
        assert_eq!(
            state.agent_status(&state.session_record("s").unwrap()),
            SessionStatus::Working
        );
        state.forget_request_hand("s");
        // The no-process status is written by the coordinator, never by hooks.
        let mut record = state.session_record("s").unwrap();
        record.status = SessionStatus::Interrupted;
        state.save_session(&record).unwrap();
        live.on_output(approval);
        assert_eq!(
            state.wire_session(record.clone()).status,
            SessionStatus::Interrupted
        );
        assert_eq!(state.agent_status(&record), SessionStatus::Interrupted);
    }

    // Claude Code's other two views of its background agents, as drawn (see `session::dialogs`),
    // and a dialog that is a plain wait for the user.
    const AGENTS_VIEW: &str = "New sessions: Opus 5.5 \u{b7} medium effort\n\
        0 awaiting input \u{b7} 1 working \u{b7} 0 completed\n\
        \u{276F} describe a task for a new session\n  enter to return \u{b7} space to reply\n";
    const AGENT_LIST_FOCUS: &str = "\u{276F} \n  Enter to view \u{b7} x to stop\n  \u{23FA} main\n\
        \u{276F} \u{25EF} general-purpose  Slow probe agent\n";
    const RESUME_IDLE: &str = "  Resume this conversation?\n\
        \x20 This conversation has been inactive for 1h and is 42k tokens long.\n\
        \x20 \u{276F} Resume\n    Start a new conversation\n\n\
        \x20 Enter to confirm \u{b7} Esc to dismiss\n";

    /// A stored session at `stored` whose live process shows `screen`, as the shown status judges.
    fn showing(
        label: &str,
        stored: SessionStatus,
        screen: &str,
    ) -> (
        std::sync::Arc<AppState>,
        crate::test_support::ScratchDir,
        Session,
    ) {
        let (state, dir) = app_state(label);
        insert_record(&state, &dir, "s", stored);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        live.on_output(screen.as_bytes());
        assert!(live.look_for_dialog().current.is_some());
        let record = state.session_record("s").unwrap();
        (state, dir, record)
    }

    /// Each view of the background agents shows a working or idle session as dormant, in what a
    /// client receives and in what an automatic switch and a model change judge; the stored status
    /// stays what the agent reported.
    #[test]
    fn a_view_of_the_background_agents_shows_a_working_or_idle_session_as_dormant() {
        for screen in [SUBAGENT_VIEW, AGENTS_VIEW, AGENT_LIST_FOCUS] {
            for stored in [SessionStatus::Working, SessionStatus::Idle] {
                let (state, _dir, record) = showing("status-dormant", stored, screen);
                assert_eq!(state.shown_status(&record), SessionStatus::Dormant);
                assert_eq!(state.status_for_switch(&record), SessionStatus::Dormant);
                assert_eq!(
                    state.status_for_model_change(&record),
                    SessionStatus::Dormant
                );
                assert_eq!(state.wire_session(record).status, SessionStatus::Dormant);
                assert_eq!(state.session_record("s").unwrap().status, stored);
            }
        }
    }

    /// A hand a hook raised still wins over a view, and every other dialog is still a wait for the
    /// user, as is a view's session without a process or at starting.
    #[test]
    fn a_view_does_not_hide_a_wait_for_the_user() {
        let (state, _dir, record) = showing(
            "status-dormant-waiting",
            SessionStatus::WaitingUser,
            SUBAGENT_VIEW,
        );
        assert_eq!(state.shown_status(&record), SessionStatus::WaitingUser);
        assert_eq!(state.status_for_switch(&record), SessionStatus::WaitingUser);

        for stored in [SessionStatus::Working, SessionStatus::Idle] {
            let (state, _dir, record) = showing("status-other-dialog", stored, RESUME_IDLE);
            assert_eq!(state.shown_status(&record), SessionStatus::WaitingUser);
        }

        let (state, _dir, mut record) =
            showing("status-view-ended", SessionStatus::Working, SUBAGENT_VIEW);
        record.status = SessionStatus::Interrupted;
        assert_eq!(state.shown_status(&record), SessionStatus::Interrupted);
        record.status = SessionStatus::Starting;
        assert_eq!(state.shown_status(&record), SessionStatus::Starting);
    }

    /// The flag is shown only while the status shown is idle, and `set_paused` publishes it when
    /// the session is idle already, where the status write that follows would publish nothing.
    #[test]
    fn paused_is_shown_only_while_idle_and_set_paused_publishes_for_an_idle_session() {
        let (state, dir) = app_state("status-paused");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let mut events = state.subscribe();
        let shown = |state: &AppState| state.wire_session(state.session_record("s").unwrap());
        assert!(!shown(&state).paused);

        state.set_paused("s", true);
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("an idle session being paused must be published")
        };
        assert!(session.paused);
        assert!(shown(&state).paused);
        state.set_paused("s", true);
        assert!(
            events.try_recv().is_err(),
            "an unchanged flag publishes nothing"
        );

        // Any status but idle hides it and drops it, with the write that moves the session.
        state
            .apply_hook_status("s", SessionStatus::Working)
            .unwrap();
        assert!(!state.last_turn_abnormal("s"));
        assert!(!shown(&state).paused);
        state.set_paused("s", true);
        assert!(
            !shown(&state).paused,
            "a working session is not shown paused"
        );
        state.apply_hook_status("s", SessionStatus::Idle).unwrap();
        assert!(shown(&state).paused);

        // A session that is not recorded has nothing to be paused.
        state.set_paused("nobody", true);
    }

    /// The flag is the stored record's, so it outlives the process: a session whose process ended
    /// mid-turn comes back paused once relaunched at its prompt, one whose process ended at its
    /// prompt comes back as its last turn left it, and the next turn clears it.
    #[test]
    fn a_turn_cut_short_by_the_process_ending_leaves_the_session_paused_when_it_comes_back() {
        for (at_end, paused_before, paused_after) in [
            (SessionStatus::Working, false, true),
            (SessionStatus::WaitingUser, false, true),
            (SessionStatus::Idle, false, false),
            (SessionStatus::Idle, true, true),
        ] {
            let label = format!("{at_end:?} {paused_before}");
            let (state, dir) = app_state("status-paused-cut-short");
            insert_record(&state, &dir, "s", SessionStatus::Idle);
            state.set_paused("s", paused_before);
            state.apply_hook_status("s", at_end).unwrap();
            let shown = |state: &AppState| state.wire_session(state.session_record("s").unwrap());

            state.store.record_session_exit("s", 1, None).unwrap();
            let ended = shown(&state);
            assert_eq!(ended.status, SessionStatus::Interrupted, "{label}");
            assert!(!ended.paused, "an interrupted session is not shown paused");
            state
                .store
                .update_session_lifecycle_if(
                    "s",
                    SessionStatus::Interrupted,
                    SessionStatus::Idle,
                    None,
                )
                .unwrap()
                .expect("relaunched");
            assert_eq!(shown(&state).paused, paused_after, "{label}");

            state
                .apply_hook_status("s", SessionStatus::Working)
                .unwrap();
            state.apply_hook_status("s", SessionStatus::Idle).unwrap();
            assert!(!shown(&state).paused, "the next turn clears it: {label}");
        }
    }

    /// A view over an idle session hides the flag with the status.
    #[test]
    fn a_view_over_a_paused_session_shows_it_dormant_and_not_paused() {
        let (state, _dir, record) =
            showing("status-paused-view", SessionStatus::Idle, SUBAGENT_VIEW);
        state.set_paused("s", true);
        let shown = state.wire_session(record);
        assert_eq!(shown.status, SessionStatus::Dormant);
        assert!(!shown.paused);
    }

    /// The flag follows a conditional write only when it moved the session: a pause is not marked
    /// on a session that had moved on, and a stale write to another status does not clear it.
    #[test]
    fn the_paused_flag_changes_only_with_a_conditional_write_that_moved_the_session() {
        let (state, dir) = app_state("status-paused-conditional");
        insert_record(&state, &dir, "s", SessionStatus::Working);

        // Expected `WaitingUser`, found `Working`: nothing moved, nothing marked.
        assert!(!state
            .report_paused_if("s", SessionStatus::WaitingUser)
            .unwrap());
        assert!(!state.last_turn_abnormal("s"));

        let mut events = state.subscribe();
        assert!(state.report_paused_if("s", SessionStatus::Working).unwrap());
        assert!(state.last_turn_abnormal("s"));
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("the move must be published")
        };
        assert!(session.paused, "the published record carries the flag");

        // A write expecting a status the session is not at leaves the flag.
        assert!(!state
            .apply_reported_status_if("s", SessionStatus::Working, SessionStatus::WaitingUser)
            .unwrap());
        assert!(state.last_turn_abnormal("s"));
        assert!(state
            .apply_reported_status_if("s", SessionStatus::Idle, SessionStatus::Working)
            .unwrap());
        assert!(!state.last_turn_abnormal("s"));
    }

    fn published(events: &mut tokio::sync::broadcast::Receiver<Event>) -> usize {
        std::iter::from_fn(|| events.try_recv().ok())
            .filter(|event| matches!(event, Event::SessionUpserted { .. }))
            .count()
    }

    /// Working is reported only for an agent that is waiting on the user, in one step: with no
    /// request's hand, the record is moved and published when it was waiting, and left alone,
    /// with nothing published, when it was at any other status.
    #[test]
    fn working_is_reported_for_a_record_that_is_waiting_on_the_user_alone() {
        let (state, dir) = app_state("status-working-if-waiting");
        insert_record(&state, &dir, "s", SessionStatus::WaitingUser);
        let mut events = state.subscribe();
        assert!(state.report_working_if_waiting("s").unwrap());
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::Working
        );
        assert_eq!(published(&mut events), 1);

        for status in [
            SessionStatus::Working,
            SessionStatus::Idle,
            SessionStatus::Interrupted,
        ] {
            let (state, dir) = app_state("status-working-not-waiting");
            insert_record(&state, &dir, "s", status);
            let mut events = state.subscribe();
            assert!(!state.report_working_if_waiting("s").unwrap(), "{status:?}");
            assert_eq!(state.session_record("s").unwrap().status, status);
            assert_eq!(published(&mut events), 0, "{status:?}");
        }
    }

    /// Under a session request's hand, working replaces the status remembered beneath it when that
    /// was waiting on the user, and the record stays at the request's `WaitingUser`, with nothing
    /// published; withdrawing the request afterwards lowers the record to working. A remembered
    /// working or idle is not waiting: nothing changes.
    #[tokio::test]
    async fn working_is_reported_beneath_a_request_hand_without_touching_the_record() {
        let (state, dir) = app_state("status-working-request-hand");
        insert_record(&state, &dir, "s", SessionStatus::WaitingUser);
        state
            .request_hands
            .lock()
            .unwrap()
            .insert("s".to_string(), SessionStatus::WaitingUser);
        let mut events = state.subscribe();
        assert!(state.report_working_if_waiting("s").unwrap());
        assert_eq!(
            state.request_hands.lock().unwrap().get("s").copied(),
            Some(SessionStatus::Working)
        );
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::WaitingUser,
            "the request's hand stays up"
        );
        assert_eq!(published(&mut events), 0);
        assert_eq!(
            state.agent_status(&state.session_record("s").unwrap()),
            SessionStatus::Working
        );
        state.lower_request_hand("s");
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::Working
        );

        for remembered in [SessionStatus::Working, SessionStatus::Idle] {
            let (state, dir) = app_state("status-working-request-not-waiting");
            insert_record(&state, &dir, "s", SessionStatus::WaitingUser);
            state
                .request_hands
                .lock()
                .unwrap()
                .insert("s".to_string(), remembered);
            let mut events = state.subscribe();
            assert!(
                !state.report_working_if_waiting("s").unwrap(),
                "{remembered:?}"
            );
            assert_eq!(
                state.request_hands.lock().unwrap().get("s").copied(),
                Some(remembered)
            );
            assert_eq!(
                state.session_record("s").unwrap().status,
                SessionStatus::WaitingUser
            );
            assert_eq!(published(&mut events), 0, "{remembered:?}");
        }
    }

    /// Idle is reported only for an agent that is waiting on the user, in one step: with no
    /// request's hand, the record is moved and published when it was waiting, the paused flag
    /// left as it was, and left alone, with nothing published, when it was at any other status.
    #[test]
    fn idle_is_reported_for_a_record_that_is_waiting_on_the_user_alone() {
        for paused in [false, true] {
            let (state, dir) = app_state("status-idle-if-waiting");
            insert_record(&state, &dir, "s", SessionStatus::WaitingUser);
            state.store.set_last_turn_abnormal("s", paused).unwrap();
            let mut events = state.subscribe();
            assert!(state.report_idle_if_waiting("s").unwrap());
            assert_eq!(
                state.session_record("s").unwrap().status,
                SessionStatus::Idle
            );
            assert_eq!(published(&mut events), 1);
            assert_eq!(state.last_turn_abnormal("s"), paused, "the flag is left");
        }

        for status in [
            SessionStatus::Working,
            SessionStatus::Idle,
            SessionStatus::Interrupted,
        ] {
            let (state, dir) = app_state("status-idle-not-waiting");
            insert_record(&state, &dir, "s", status);
            let mut events = state.subscribe();
            assert!(!state.report_idle_if_waiting("s").unwrap(), "{status:?}");
            assert_eq!(state.session_record("s").unwrap().status, status);
            assert_eq!(published(&mut events), 0, "{status:?}");
        }
    }

    /// Under a session request's hand, idle replaces the status remembered beneath it when that
    /// was waiting on the user, and the board's hand stays up: the record keeps the request's
    /// `WaitingUser` with nothing published, and withdrawing the request afterwards lowers the
    /// record to idle, not back to a wait the agent is no longer in. A remembered working or idle
    /// is not waiting: nothing changes.
    #[tokio::test]
    async fn idle_beneath_a_request_hand_leaves_the_boards_hand_up() {
        let (state, dir) = app_state("status-idle-request-hand");
        insert_record(&state, &dir, "s", SessionStatus::WaitingUser);
        state
            .request_hands
            .lock()
            .unwrap()
            .insert("s".to_string(), SessionStatus::WaitingUser);
        let mut events = state.subscribe();
        assert!(state.report_idle_if_waiting("s").unwrap());
        assert_eq!(
            state.request_hands.lock().unwrap().get("s").copied(),
            Some(SessionStatus::Idle)
        );
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::WaitingUser,
            "the request's hand stays up"
        );
        assert_eq!(published(&mut events), 0);
        assert_eq!(
            state.agent_status(&state.session_record("s").unwrap()),
            SessionStatus::Idle
        );
        state.lower_request_hand("s");
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::Idle
        );

        for remembered in [SessionStatus::Working, SessionStatus::Idle] {
            let (state, dir) = app_state("status-idle-request-not-waiting");
            insert_record(&state, &dir, "s", SessionStatus::WaitingUser);
            state
                .request_hands
                .lock()
                .unwrap()
                .insert("s".to_string(), remembered);
            let mut events = state.subscribe();
            assert!(
                !state.report_idle_if_waiting("s").unwrap(),
                "{remembered:?}"
            );
            assert_eq!(
                state.request_hands.lock().unwrap().get("s").copied(),
                Some(remembered)
            );
            assert_eq!(
                state.session_record("s").unwrap().status,
                SessionStatus::WaitingUser
            );
            assert_eq!(published(&mut events), 0, "{remembered:?}");
        }
    }

    /// A session stored at `stored` whose process of `agent` shows `screen`, as a client receives it.
    fn received(
        label: &str,
        agent: AgentId,
        stored: SessionStatus,
        screen: &str,
    ) -> (
        Session,
        std::sync::Arc<AppState>,
        crate::test_support::ScratchDir,
    ) {
        let (state, dir) = app_state(label);
        insert_record(&state, &dir, "s", stored);
        let mut record = state.session_record("s").unwrap();
        record.agent = agent;
        state.save_session(&record).unwrap();
        let live = fake_live_session("s", agent, 80, 24, "sleep 30");
        state.register_live(live.clone());
        live.on_output(screen.as_bytes());
        // The dialog the screen shows is recognised when the screen is looked at, as the watcher does.
        assert_eq!(live.look_for_dialog().current.is_some(), !screen.is_empty());
        let wire = state.wire_session(state.session_record("s").unwrap());
        (wire, state, dir)
    }

    /// A session shown waiting for the user only for the usage-limit screen of its agent (Codex's
    /// prompt, Grok's weekly-limit screen) carries `at_usage_limit`; one waiting for any other reason
    /// or not waiting does not, and the flag is not stored.
    #[test]
    fn a_wait_for_the_users_answer_to_a_usage_limit_is_flagged_on_the_wire() {
        for (agent, screen) in [
            (AgentId::CODEX, CODEX_CREDIT_LIMIT),
            (AgentId::GROK, GROK_USAGE_LIMIT),
        ] {
            let (wire, state, _dir) =
                received("status-usage-limit", agent, SessionStatus::Idle, screen);
            assert_eq!(wire.status, SessionStatus::WaitingUser, "{agent:?}");
            assert!(wire.at_usage_limit, "{agent:?}");
            assert!(!state.session_record("s").unwrap().at_usage_limit);
        }

        // Another dialog is a wait that only the user ends.
        let (wire, _state, _dir) = received(
            "status-other-dialog-flag",
            AgentId::CLAUDE,
            SessionStatus::Idle,
            RESUME_IDLE,
        );
        assert_eq!(wire.status, SessionStatus::WaitingUser);
        assert!(!wire.at_usage_limit);

        // A wait a hook reported, with a usage-limit screen not shown.
        let (wire, _state, _dir) = received(
            "status-hook-wait-flag",
            AgentId::CODEX,
            SessionStatus::WaitingUser,
            "",
        );
        assert_eq!(wire.status, SessionStatus::WaitingUser);
        assert!(!wire.at_usage_limit);

        // Not waiting at all.
        let (wire, _state, _dir) =
            received("status-idle-flag", AgentId::CODEX, SessionStatus::Idle, "");
        assert_eq!(wire.status, SessionStatus::Idle);
        assert!(!wire.at_usage_limit);
    }

    /// A usage-limit dialog over a turn still stored as working is no rest: the flag marks only a
    /// turn that has stopped, whatever the dialog says.
    #[test]
    fn a_usage_limit_dialog_over_a_working_turn_is_not_flagged() {
        for (stored, flagged) in [
            (SessionStatus::Working, false),
            (SessionStatus::Idle, true),
            (SessionStatus::WaitingUser, false),
        ] {
            let (wire, _state, _dir) = received(
                "status-usage-limit-working",
                AgentId::CODEX,
                stored,
                CODEX_CREDIT_LIMIT,
            );
            assert_eq!(wire.status, SessionStatus::WaitingUser, "{stored:?}");
            assert_eq!(wire.at_usage_limit, flagged, "{stored:?}");
        }
    }

    /// Work left running in the background under a usage-limit dialog is still told to the client,
    /// though the status shown is not idle, since a handoff counts it.
    #[test]
    fn work_in_the_background_under_a_usage_limit_dialog_is_served() {
        let (_, state, _dir) = received(
            "status-usage-limit-background",
            AgentId::CODEX,
            SessionStatus::Idle,
            CODEX_CREDIT_LIMIT,
        );
        state.apply_background_tasks_change(
            "s",
            crate::hooks::BackgroundTasksChange::Replace(vec![crate::protocol::BackgroundTask {
                id: "dev-server".to_string(),
                kind: Some("shell".to_string()),
                description: None,
                ..Default::default()
            }]),
        );
        let wire = state.wire_session(state.session_record("s").unwrap());
        assert!(wire.at_usage_limit);
        assert_eq!(wire.background_tasks.len(), 1);

        // Without a dialog an idle turn shows its tasks, a working one none.
        let (_, state, _dir) = received(
            "status-background-no-dialog",
            AgentId::CODEX,
            SessionStatus::Working,
            "",
        );
        state.apply_background_tasks_change(
            "s",
            crate::hooks::BackgroundTasksChange::Replace(vec![crate::protocol::BackgroundTask {
                id: "dev-server".to_string(),
                kind: Some("shell".to_string()),
                description: None,
                ..Default::default()
            }]),
        );
        assert!(state
            .wire_session(state.session_record("s").unwrap())
            .background_tasks
            .is_empty());
    }

    /// A session `s` at `status` with a live stand-in registered, for the lowering of its hand.
    fn lowering(
        label: &str,
        status: SessionStatus,
    ) -> (
        std::sync::Arc<AppState>,
        crate::test_support::StandIn,
        crate::test_support::ScratchDir,
    ) {
        let (state, dir) = app_state(label);
        insert_record(&state, &dir, "s", status);
        let live = crate::test_support::idle_stand_in("s");
        state.register_live(live.clone());
        (state, live, dir)
    }

    /// A prompt leaving puts a session still waiting on the user back to working and notes it; a
    /// record that moved on already is left, and nothing is noted for a hand that nothing lowered.
    #[test]
    fn lowering_the_hand_of_a_left_prompt_notes_it_only_when_the_record_moved() {
        for (before, after, lowered) in [
            (SessionStatus::WaitingUser, SessionStatus::Working, true),
            (SessionStatus::Working, SessionStatus::Working, false),
            (SessionStatus::Idle, SessionStatus::Idle, false),
        ] {
            let (state, live, _dir) = lowering("status-lower-record", before);
            let mut events = state.subscribe();
            state.lower_hand_left_by_prompt("s");
            assert_eq!(
                state.session_record("s").unwrap().status,
                after,
                "{before:?}"
            );
            assert_eq!(live.interaction.lowered(), lowered, "{before:?}");
            let published = std::iter::from_fn(|| events.try_recv().ok())
                .filter(|event| matches!(event, Event::SessionUpserted { .. }))
                .count();
            assert_eq!(published, usize::from(lowered), "{before:?}");
        }
    }

    /// Under a session request's hand only the status remembered beneath it is lowered, and noted
    /// when it was waiting on the user; the record stays at the request's hand.
    #[test]
    fn lowering_the_hand_of_a_left_prompt_under_a_request_notes_only_a_remembered_wait() {
        for (remembered, expected, lowered) in [
            (SessionStatus::WaitingUser, SessionStatus::Working, true),
            (SessionStatus::Working, SessionStatus::Working, false),
            (SessionStatus::Idle, SessionStatus::Idle, false),
        ] {
            let (state, live, _dir) = lowering("status-lower-request", SessionStatus::WaitingUser);
            state
                .request_hands
                .lock()
                .unwrap()
                .insert("s".to_string(), remembered);
            state.lower_hand_left_by_prompt("s");
            assert_eq!(
                state.request_hands.lock().unwrap().get("s").copied(),
                Some(expected),
                "{remembered:?}"
            );
            assert_eq!(
                state.session_record("s").unwrap().status,
                SessionStatus::WaitingUser,
                "the request's hand stays up"
            );
            assert_eq!(live.interaction.lowered(), lowered, "{remembered:?}");
        }
    }

    /// A session whose process is not registered is lowered all the same.
    #[test]
    fn lowering_the_hand_of_a_left_prompt_needs_no_live_session() {
        let (state, dir) = app_state("status-lower-no-live");
        insert_record(&state, &dir, "s", SessionStatus::WaitingUser);
        state.lower_hand_left_by_prompt("s");
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::Working
        );
    }

    /// A session with an unanswered question set is shown `waiting_user` over a status that is
    /// working, idle or dormant, with the status beneath named; a status without a process to ask
    /// from, or one that already waits, is left alone; and what the daemon decides by, the stored
    /// status and the agent's own, never changes.
    #[test]
    fn an_unanswered_question_set_raises_the_hand_over_the_status_beneath() {
        let (state, dir) = app_state("question-hand");
        for (id, stored, shown, beneath) in [
            (
                "w",
                SessionStatus::Working,
                SessionStatus::WaitingUser,
                Some(SessionStatus::Working),
            ),
            (
                "i",
                SessionStatus::Idle,
                SessionStatus::WaitingUser,
                Some(SessionStatus::Idle),
            ),
            (
                "d",
                SessionStatus::Dormant,
                SessionStatus::WaitingUser,
                Some(SessionStatus::Dormant),
            ),
            ("s", SessionStatus::Starting, SessionStatus::Starting, None),
            (
                "x",
                SessionStatus::Interrupted,
                SessionStatus::Interrupted,
                None,
            ),
            (
                "u",
                SessionStatus::WaitingUser,
                SessionStatus::WaitingUser,
                None,
            ),
        ] {
            insert_record(&state, &dir, id, stored);
            let shown_without = state.shown_status(&state.session_record(id).unwrap());
            state
                .store
                .replace_question_set(&crate::test_support::test_question_set(
                    &format!("set-{id}"),
                    id,
                    1,
                ))
                .unwrap();
            let record = state.session_record(id).unwrap();
            let wire = state.wire_session(record.clone());
            assert_eq!(wire.status, shown, "{id}");
            let pending = wire.pending_question_set.clone().expect("the set is named");
            assert_eq!(pending.id, format!("set-{id}"));
            assert_eq!(pending.status_beneath, beneath, "{id}");
            assert_eq!(state.agent_status(&record), stored, "{id}");
            assert_eq!(state.shown_status(&record), shown_without, "{id}");
            assert_eq!(state.session_record(id).unwrap().status, stored, "{id}");
            assert_eq!(
                wire.status_without_questions(),
                beneath.unwrap_or(stored),
                "{id}"
            );
        }
        // Nothing asked, nothing named; and an archived session has no set to show.
        insert_record(&state, &dir, "plain", SessionStatus::Idle);
        let plain = state.wire_session(state.session_record("plain").unwrap());
        assert_eq!(
            (plain.status, plain.pending_question_set),
            (SessionStatus::Idle, None)
        );
        insert_record(&state, &dir, "a", SessionStatus::Idle);
        state
            .store
            .replace_question_set(&crate::test_support::test_question_set("set-a", "a", 1))
            .unwrap();
        let mut archived = state.session_record("a").unwrap();
        archived.status = SessionStatus::Archived;
        let wire = state.wire_session(archived);
        assert_eq!(wire.status, SessionStatus::Archived);
        assert!(wire.pending_question_set.is_none());
    }

    /// What is derived from the status stays that of the status beneath: an idle session's
    /// pause shows through the hand.
    #[test]
    fn the_hand_for_questions_keeps_what_the_status_beneath_derived() {
        let (state, dir) = app_state("question-hand-derived");
        insert_record(&state, &dir, "p", SessionStatus::Idle);
        let mut record = state.session_record("p").unwrap();
        record.paused = true;
        state.save_session(&record).unwrap();
        assert!(state.wire_session(record.clone()).paused);
        state
            .store
            .replace_question_set(&crate::test_support::test_question_set("set-p", "p", 1))
            .unwrap();
        let wire = state.wire_session(record);
        assert_eq!(wire.status, SessionStatus::WaitingUser);
        assert!(wire.paused);
    }
}
