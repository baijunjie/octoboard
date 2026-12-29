//! A session's title: recording the one its terminal sets, and the one shown.

use super::AppState;
use crate::protocol::Session;
use crate::session::LiveSession;

impl AppState {
    /// The live lock keeps registration/relaunch from replacing the process between checking its
    /// identity and storing its title. Only this column is written: status and user names may move
    /// concurrently. A deleted record is never recreated. An agent re-sends its title as often as
    /// its spinner turns, so a task title is stored but published only when it changes what
    /// clients are shown. Returns whether a visible action prompt has just been answered, so
    /// the observer can release queued messages without writing on the PTY reader thread.
    pub(crate) fn record_terminal_title(&self, session: &LiveSession, title: Option<&str>) -> bool {
        let live = self.live.read().expect("live sessions lock poisoned");
        if !live
            .sessions
            .get(&session.id)
            .is_some_and(|current| std::ptr::eq(current.as_ref(), session))
        {
            return false;
        }
        let names = std::cell::OnceCell::new();
        let record = match self.store.get_session(&session.id) {
            Ok(Some(record)) => record,
            Ok(None) => return false,
            Err(err) => {
                tracing::warn!(session = %session.id, %err, "reading the session for its terminal title failed");
                return false;
            }
        };
        let before = self.resolved_title(&record, &names);
        let action_changed = session.observe_action_title(title);
        // Observe activity even when the terminal merely echoes a notice as its task.
        let stored = if title.is_some_and(|raw| session.title_echoes_notice(raw)) {
            Ok(action_changed.then_some(record))
        } else {
            self.store.set_terminal_title(&session.id, title)
        };
        drop(live);
        match stored {
            Ok(Some(record))
                if action_changed || self.resolved_title(&record, &names) != before =>
            {
                self.publish_session(&record)
            }
            Ok(_) => {}
            Err(err) => {
                tracing::warn!(session = %session.id, %err, "storing the terminal title failed")
            }
        }
        action_changed && !session.needs_user_action()
    }

    /// The title a client is shown for the session. `names` holds the project's names once asked.
    pub(super) fn resolved_title(
        &self,
        session: &Session,
        names: &std::cell::OnceCell<Vec<String>>,
    ) -> Option<String> {
        crate::titles::resolve(
            session.agent,
            session.terminal_title.as_deref(),
            &session.record_titles,
            || {
                names
                    .get_or_init(|| {
                        let path = match &session.project_id {
                            Some(project) => self
                                .store
                                .get_project(project)
                                .ok()
                                .flatten()
                                .map(|p| p.path),
                            None => self
                                .store
                                .get_workspace(&session.workspace_id)
                                .ok()
                                .flatten()
                                .map(|workspace| workspace.workdir),
                        };
                        path.map(|path| crate::titles::project_names(std::path::Path::new(&path)))
                            .unwrap_or_default()
                    })
                    .clone()
            },
        )
    }

    /// The part before the fixed default, also carried to a handoff without repeating the suffix.
    pub(crate) fn title_prefix(&self, session: &Session) -> Option<String> {
        let suffix = session.default_title.as_ref().unwrap_or(&session.title);
        let custom = (&session.title != suffix).then_some(session.title.as_str());
        let resolved = self.resolved_title(session, &std::cell::OnceCell::new());
        let task = resolved.as_deref().map(str::trim).filter(|task| {
            !task.is_empty() && *task != session.title.trim() && *task != suffix.trim()
        });
        match (custom, task) {
            (Some(name), Some(task)) => Some(format!("{name}｜{task}")),
            (name, task) => name.or(task).map(str::to_owned),
        }
    }

    /// Shares its cases with `sessionTitleParts` in packages/ui/src/sessions/sessionLabel.ts
    /// through apps/daemon/testdata/session_title_cases.json.
    pub(crate) fn display_title(&self, session: &Session) -> String {
        let suffix = session.default_title.as_ref().unwrap_or(&session.title);
        match self.title_prefix(session) {
            Some(prefix) => format!("{prefix}｜{suffix}"),
            None => suffix.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::protocol::{AgentId, Event, SessionStatus};
    use crate::state::test_support::insert_record;
    use crate::test_support::{app_state, fake_live_session};

    /// Shared with the UI's sessionDisplayTitle test in packages/ui/src/sessions/sessionLabel.test.ts.
    #[test]
    fn session_titles_match_the_client() {
        #[derive(serde::Deserialize)]
        struct Case {
            title: String,
            default_title: Option<String>,
            task: Option<String>,
            expected: String,
        }
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../testdata/session_title_cases.json")).unwrap();
        assert!(!cases.is_empty());
        let (state, _dir) = app_state("session-title-cases");
        for case in cases {
            let mut session = crate::test_support::sessions::hub_session("s", SessionStatus::Idle);
            session.title = case.title;
            session.default_title = case.default_title;
            session.record_titles.named = case.task;
            assert_eq!(state.display_title(&session), case.expected);
        }
    }

    #[test]
    fn terminal_titles_reach_unattached_sessions_without_stale_processes_or_records_winning() {
        let (state, dir) = app_state("state-terminal-title");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let original = state.session_record("s").unwrap();
        let first = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        let mut events = state.subscribe();
        let output = b"before\x1b]2;First task\x07after";
        first.on_output(output);
        assert!(
            events.try_recv().is_err(),
            "no record update before registration"
        );
        state.register_live(first.clone());
        assert_eq!(first.recent_output(1024), output, "raw output is unchanged");
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("expected a title update")
        };
        assert_eq!(session.terminal_title.as_deref(), Some("First task"));
        first.on_output(b"\x1b]2;First task\x07");
        assert!(
            events.try_recv().is_err(),
            "equal titles are not announced again"
        );
        state.save_session(&original).unwrap();
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("expected the saved session")
        };
        assert_eq!(
            session.terminal_title.as_deref(),
            Some("First task"),
            "a stale caller cannot blank the title"
        );
        let successor = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(successor.clone());
        first.on_output(b"\x1b]2;Stale task\x07");
        assert!(events.try_recv().is_err());
        assert_eq!(
            state.session_record("s").unwrap().terminal_title.as_deref(),
            Some("First task")
        );
        successor.on_output(
            "before\x1b]2;◐ Message from Octoboard: your account reached its usage limit…\x07after"
                .as_bytes(),
        );
        assert_eq!(
            state.session_record("s").unwrap().terminal_title.as_deref(),
            Some("First task"),
            "an account switch notice preserves the original terminal title"
        );
        assert!(events.try_recv().is_err(), "the notice is not a new title");
        successor.on_output(b"\x1b]2;Next task\x1b\\");
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("expected successor title")
        };
        assert_eq!(session.terminal_title.as_deref(), Some("Next task"));
        let mut archived = state.session_record("s").unwrap();
        archived.status = SessionStatus::Archived;
        state.save_session(&archived).unwrap();
        events.try_recv().unwrap();
        for cleanup in [b"\x1b]2;\x07".as_slice(), b"\x1b]2;octoboard\x07"] {
            successor.on_output(cleanup);
            assert!(
                events.try_recv().is_err(),
                "shutdown titles are not published"
            );
            assert_eq!(
                state.session_record("s").unwrap().terminal_title.as_deref(),
                Some("Next task"),
                "archiving preserves the active title through process cleanup"
            );
        }
        assert!(state.delete_if_archived("s").unwrap());
        assert!(matches!(
            events.try_recv().unwrap(),
            Event::SessionDeleted { .. }
        ));
        successor.on_output(b"\x1b]2;Deleted task\x07");
        assert!(events.try_recv().is_err());
        assert!(state.store.get_session("s").unwrap().is_none());
    }

    #[test]
    fn decorations_that_leave_the_resolved_title_alone_are_not_published() {
        let (state, dir) = app_state("state-title-decoration");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        let mut events = state.subscribe();
        live.on_output(b"\x1b]2;\xe2\x9c\xb3 Claude Code\x07");
        assert!(events.try_recv().is_err(), "the placeholder names nothing");
        live.on_output("\x1b]2;◐ Task\x07".as_bytes());
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("expected a title update")
        };
        assert_eq!(session.terminal_title.as_deref(), Some("Task"));
        live.on_output("\x1b]2;✳ Task\x07".as_bytes());
        assert!(events.try_recv().is_err(), "a new glyph is not a new title");
        assert_eq!(
            state.session_record("s").unwrap().terminal_title.as_deref(),
            Some("Task"),
            "the title is stored without its leading glyph"
        );
    }
}
