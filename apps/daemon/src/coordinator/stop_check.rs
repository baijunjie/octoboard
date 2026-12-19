//! `stop_impact`: what an `octoboardd stop` would interrupt, which is what the application's quit
//! confirmation asks the user about: a session at work (starting, working or dormant, or idle with
//! a task left running in the background), a session waiting for the user, and a shell terminal
//! that is running and busy. A task that only stands, a server nobody waits on, counts too, since
//! the quit stops it; so does a paused session with such work. Mirrors the UI's `quitHolders`
//! (`packages/ui/src/lifecycle/useAppExit.ts`), and the two must stay in step: a test of each runs
//! the cases in `apps/daemon/testdata/quit_holders_cases.json`.

use serde::{Deserialize, Serialize};

use super::handover_check::{account_names, ImpactSession, ImpactTerminal};
use crate::protocol::{Session, SessionStatus, ShellTerminal, ShellTerminalState};
use crate::state::AppState;

/// The work a stop would interrupt; empty when it would interrupt none.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StopImpact {
    pub sessions: Vec<ImpactSession>,
    pub shell_terminals: Vec<ImpactTerminal>,
}

impl StopImpact {
    pub fn is_empty(&self) -> bool {
        self.sessions.is_empty() && self.shell_terminals.is_empty()
    }
}

/// Whether `session`, as a client is shown it, holds a quit up. The cases in
/// `apps/daemon/testdata/quit_holders_cases.json` pin this rule and the UI's together.
fn holds_quit(session: &Session) -> bool {
    match session.status {
        SessionStatus::Starting
        | SessionStatus::Working
        | SessionStatus::Dormant
        | SessionStatus::WaitingUser => true,
        // Any task counts, a standing one too: the quit ends its process, and a server with it.
        SessionStatus::Idle => !session.background_tasks.is_empty(),
        SessionStatus::Interrupted | SessionStatus::Archived => false,
    }
}

/// Whether `terminal` holds a quit up: it runs something. Pinned with [`holds_quit`].
fn terminal_holds_quit(terminal: &ShellTerminal) -> bool {
    terminal.state == ShellTerminalState::Running && terminal.busy
}

/// What a stop would interrupt now; an error where the sessions cannot be read, since an answer
/// with none listed would let a stop interrupt them unasked. **Blocks** briefly on the state's
/// locks, the store, and a fresh look at each running shell terminal's processes.
pub fn stop_impact(state: &AppState) -> crate::store::Result<StopImpact> {
    let (accounts, default_names) = account_names(state);
    let sessions = state
        .store
        .list_sessions()?
        .into_iter()
        .map(|session| state.wire_session(session))
        .filter(holds_quit)
        .map(|session| {
            let status = serde_json::to_value(session.status)
                .ok()
                .and_then(|value| value.as_str().map(str::to_owned))
                .unwrap_or_default();
            ImpactSession::of(session, status, accounts.as_deref(), &default_names)
        })
        .collect();
    // Read now: the watcher's last look may predate a command just started.
    let shell_terminals = crate::terminal::shell::list_busy_now(state)
        .into_iter()
        .filter(terminal_holds_quit)
        .map(|terminal| ImpactTerminal {
            id: terminal.id,
            title: terminal.title,
        })
        .collect();
    Ok(StopImpact {
        sessions,
        shell_terminals,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{AgentId, BackgroundTask};
    use crate::test_support::project_session;

    fn session(status: SessionStatus, background: bool, standing: bool) -> Session {
        let mut session = project_session("s", AgentId::CLAUDE, status);
        if background || standing {
            session.background_tasks = vec![BackgroundTask {
                id: "t".to_owned(),
                standing,
                ..Default::default()
            }];
        }
        session
    }

    /// What a stop would interrupt names an idle session whose only task stands, since the stop ends
    /// the agent's process and a server with it, and leaves out one with nothing listed.
    #[test]
    fn the_stop_impact_names_an_idle_session_whose_only_task_stands() {
        let (state, dir) = crate::test_support::app_state("stop-impact-standing");
        state
            .store
            .insert_console(&crate::test_support::console(&dir))
            .unwrap();
        for id in ["quiet", "serving"] {
            state
                .store
                .insert_session(&crate::test_support::console_session(
                    id,
                    SessionStatus::Idle,
                ))
                .unwrap();
        }
        state.apply_background_tasks_change(
            "serving",
            crate::hooks::BackgroundTasksChange::Replace(vec![BackgroundTask {
                id: "srv".to_owned(),
                command: Some("python3 -m http.server".to_owned()),
                standing: true,
                ..Default::default()
            }]),
        );

        let impact = stop_impact(&state).unwrap();

        let ids: Vec<_> = impact
            .sessions
            .iter()
            .map(|held| held.id.as_str())
            .collect();
        assert_eq!(ids, ["serving"]);
    }

    /// The rule the application's quit confirmation applies, in the cases both sides run.
    #[test]
    fn the_shared_quit_holder_cases_hold() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Case {
            name: String,
            sessions: Vec<SessionCase>,
            shell_terminals: Vec<TerminalCase>,
            holding_sessions: Vec<String>,
            holding_shell_terminals: Vec<String>,
        }
        #[derive(serde::Deserialize)]
        struct SessionCase {
            id: String,
            status: SessionStatus,
            #[serde(default)]
            background: bool,
            #[serde(default)]
            standing: bool,
            #[serde(default)]
            beneath: Option<SessionStatus>,
        }
        #[derive(serde::Deserialize)]
        struct TerminalCase {
            id: String,
            state: String,
            busy: bool,
        }
        #[derive(serde::Deserialize)]
        struct Cases {
            cases: Vec<Case>,
        }
        let cases: Cases =
            serde_json::from_str(include_str!("../../testdata/quit_holders_cases.json")).unwrap();
        assert!(!cases.cases.is_empty());
        for case in cases.cases {
            let holding_sessions: Vec<String> = case
                .sessions
                .iter()
                .filter(|held| {
                    let mut record = session(held.status, held.background, held.standing);
                    record.id = held.id.clone();
                    record.pending_question_set =
                        held.beneath
                            .map(|status_beneath| crate::protocol::PendingQuestionSet {
                                id: "set".to_owned(),
                                status_beneath: Some(status_beneath),
                                supersedes: None,
                            });
                    holds_quit(&record)
                })
                .map(|held| held.id.clone())
                .collect();
            assert_eq!(holding_sessions, case.holding_sessions, "{}", case.name);
            let holding_terminals: Vec<String> = case
                .shell_terminals
                .iter()
                .filter(|held| {
                    terminal_holds_quit(&ShellTerminal {
                        id: held.id.clone(),
                        project_id: Some("p".to_owned()),
                        console_id: None,
                        worktree: None,
                        cwd: "/".to_owned(),
                        title: "zsh".to_owned(),
                        renamed: false,
                        state: match held.state.as_str() {
                            "running" => ShellTerminalState::Running,
                            "exited" => ShellTerminalState::Exited,
                            other => panic!("{}: unknown state {other}", case.name),
                        },
                        busy: held.busy,
                        created_at: 0,
                        screen_inexact: false,
                        holder_link: None,
                    })
                })
                .map(|held| held.id.clone())
                .collect();
            assert_eq!(
                holding_terminals, case.holding_shell_terminals,
                "{}",
                case.name
            );
        }
    }
}
