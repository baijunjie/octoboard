//! What a call would reach: the sessions, processes, branches and worktrees that go along, as the
//! caller is shown them and as facts two reviews are compared by.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{bail, Result};
use serde_json::{json, Map, Value};

use crate::branch_cleanup;
use crate::branch_origin::transfer::branch_name;
use crate::coordinator;
use crate::mcp::views::without_credentials_in;
use crate::protocol::{
    BackgroundTask, Event, ProcessTree, RequestBody, Session, SessionBranchItem, SessionBranchKind,
    SessionBranchState, SessionBranchTarget, SessionStatus,
};
use crate::state::AppState;

/// The parts of a review that come from looking around.
#[derive(Default)]
pub(super) struct Survey {
    pub details: Map<String, Value>,
    pub facts: BTreeSet<String>,
    /// Whether anything found would be cut short or lost.
    pub at_stake: bool,
}

/// Whether a session is in the middle of something its end would cut short.
fn busy(state: &AppState, session: &Session) -> bool {
    !matches!(
        session.status,
        SessionStatus::Idle | SessionStatus::Interrupted | SessionStatus::Archived
    ) || state.is_launching(&session.id)
        || state.is_switching_account(&session.id)
}

/// Whether git would not remove the item on its own, so that only a choice can take it along.
fn held_back(item: &SessionBranchItem) -> bool {
    matches!(
        item.state,
        SessionBranchState::UncommittedChanges
            | SessionBranchState::Submodules
            | SessionBranchState::Unmerged
    ) || (item.kind == SessionBranchKind::Worktree && item.state == SessionBranchState::Locked)
}

fn identity(session: &Session) -> Value {
    json!({
        "session": session.id,
        "title": session.title,
        "kind": session.kind,
        "status": session.status,
    })
}

fn shown_tasks(tasks: &[BackgroundTask]) -> Value {
    tasks
        .iter()
        .map(|task| {
            json!({
                "description": task.description,
                "command": task.command.as_deref().map(without_credentials_in),
            })
        })
        .collect()
}

fn process(tree: &ProcessTree) -> Value {
    json!({
        "process": tree.id,
        "session": tree.session_id,
        "command": without_credentials_in(&tree.command),
        "directory": tree.cwd,
        "started_at": tree.started_at,
        "ports": tree.ports,
    })
}

/// What becomes of the queued messages and processes of a session that goes on under another
/// process.
pub(super) enum GoesOn {
    /// The same session, relaunched.
    Relaunched,
    /// A new session that takes its place.
    Replaced,
}

impl Survey {
    pub(super) fn show(&mut self, key: &str, value: Value) {
        self.details.insert(key.to_owned(), value);
    }

    /// The sessions a call ends or removes, with what each is in the middle of.
    pub(super) fn sessions(&mut self, state: &AppState, sessions: &[Session]) -> Result<()> {
        let mut shown = Vec::new();
        for session in sessions {
            let session = state.wire_session(session.clone());
            let (queued, held, tasks) = self.look_at(state, &session)?;
            let busy = busy(state, &session);
            let lost = queued + held;
            self.at_stake |= busy || !tasks.is_empty() || lost > 0;
            let mut entry = identity(&session);
            entry["busy"] = json!(busy);
            entry["background_tasks"] = shown_tasks(&tasks);
            entry["queued_messages_lost"] = json!(lost);
            shown.push(entry);
        }
        self.show("sessions", json!(shown));
        Ok(())
    }

    /// Records what `session` is in the middle of, and returns how many messages wait on its
    /// composer queue, how many delivery holds for it apart from those, and the background tasks
    /// it has, the ones its status does not show included.
    fn look_at(
        &mut self,
        state: &AppState,
        session: &Session,
    ) -> Result<(usize, usize, Vec<BackgroundTask>)> {
        let queued = state.queued_messages(&session.id)?;
        self.facts.insert(format!("session:{}", session.id));
        if busy(state, session) {
            self.facts.insert(format!("busy:{}", session.id));
        }
        let tasks = state.background_tasks_of(&session.id);
        for task in &tasks {
            self.facts
                .insert(format!("task:{}:{}", session.id, task.id));
        }
        for message in &queued {
            self.facts
                .insert(format!("queued:{}:{}", session.id, message.id));
        }
        let held = coordinator::handoff::held_by_delivery(state, &session.id, false)?;
        for message in &held {
            self.facts.insert(format!("held:{}:{message}", session.id));
        }
        Ok((queued.len(), held.len(), tasks))
    }

    /// A session a call changes without ending anything of it.
    pub(super) fn standing(&mut self, session: &Session) {
        self.facts.insert(format!("session:{}", session.id));
        self.show("session", identity(session));
    }

    /// A session whose process a call ends to carry on under another, with what ends along with
    /// that process and what goes on. Returns the branches it is responsible for, by name.
    pub(super) async fn goes_on(
        &mut self,
        state: &Arc<AppState>,
        session: &Session,
        how: GoesOn,
    ) -> Result<Vec<String>> {
        let session = state.wire_session(session.clone());
        let (queued, held, tasks) = self.look_at(state, &session)?;
        let mut entry = identity(&session);
        entry["busy"] = json!(busy(state, &session));
        self.show("session", entry);
        if let Some(interaction) = &session.interaction {
            self.facts
                .insert(format!("prompt:{}:{}", session.id, interaction.id));
            self.show("prompt_ending", json!(true));
        }
        self.show("background_tasks_ending", shown_tasks(&tasks));
        let processes_as = match how {
            GoesOn::Replaced => {
                // The archive drops the composer queue; of what delivery holds, only what can be
                // written as text goes on.
                let moving =
                    coordinator::handoff::held_by_delivery(state, &session.id, true)?.len();
                self.show("queued_messages_discarded", json!(queued + held - moving));
                self.show("queued_messages_moving", json!(moving));
                "processes_moving"
            }
            GoesOn::Relaunched => {
                self.show("queued_messages_staying", json!(queued + held));
                "processes_carried_over"
            }
        };
        let mut branches = BTreeSet::new();
        match inspect(state, std::slice::from_ref(&session)).await {
            Ok((items, processes)) => {
                branches.extend(
                    items
                        .iter()
                        .filter_map(|item| item.branch.as_deref())
                        .map(branch_name),
                );
                for tree in &processes {
                    self.facts.insert(format!("process:{}", tree.id));
                }
                self.show(processes_as, processes.iter().map(process).collect());
            }
            Err(err) => self.not_inspected(err),
        }
        Ok(branches.into_iter().collect())
    }

    /// The processes that end, except the ones `kept` answers for.
    pub(super) fn processes(
        &mut self,
        processes: &[ProcessTree],
        kept: impl Fn(&ProcessTree) -> bool,
    ) {
        if processes.is_empty() {
            return;
        }
        let shown = processes
            .iter()
            .map(|tree| {
                let kept = kept(tree);
                self.facts.insert(format!("process:{}:{kept}", tree.id));
                self.at_stake = true;
                let mut shown = process(tree);
                shown["can_be_kept"] = json!(tree.keepable);
                shown["stops"] = json!(!kept);
                shown
            })
            .collect::<Vec<_>>();
        self.show("processes", json!(shown));
    }

    /// The branches and worktrees an archive or deletion forcing `force` looks at.
    pub(super) fn branches(&mut self, items: &[SessionBranchItem], force: &[SessionBranchTarget]) {
        let goes = branch_cleanup::remove::goes(items, force);
        self.show_branches(items, goes, held_back);
    }

    /// The branches and worktrees the removal of a project with its folder, forcing `force`,
    /// looks at. A worktree goes whatever it holds unless it is locked.
    pub(super) fn removal_branches(
        &mut self,
        items: &[SessionBranchItem],
        force: &[SessionBranchTarget],
    ) {
        let goes = branch_cleanup::project::goes(items, force);
        self.show_branches(items, goes, |item| {
            matches!(
                item.state,
                SessionBranchState::Locked | SessionBranchState::Unmerged
            )
        });
    }

    /// `items`, each with whether it goes and, where it stays, whether naming it in
    /// `force_remove` would take it, as `forceable` says.
    fn show_branches(
        &mut self,
        items: &[SessionBranchItem],
        goes: Vec<bool>,
        forceable: impl Fn(&SessionBranchItem) -> bool,
    ) {
        if items.is_empty() {
            return;
        }
        let shown = items
            .iter()
            .zip(goes)
            .map(|(item, goes)| {
                self.at_stake |= held_back(item);
                let mut shown = json!(item);
                self.facts.insert(format!("branch:{goes}:{shown}"));
                shown["removed"] = json!(goes);
                shown["needs_force_remove"] = json!(!goes && forceable(item));
                shown
            })
            .collect::<Vec<_>>();
        self.show("branches", json!(shown));
    }

    /// Says that what a call reaches could not be looked at, which is never passed over.
    fn not_inspected(&mut self, err: anyhow::Error) {
        tracing::warn!(%err, "inspecting what a confirmation covers failed");
        self.at_stake = true;
        self.facts.insert("uninspected".to_owned());
        self.show(
            "not_inspected",
            json!("The branches, worktrees and processes could not be read."),
        );
    }

    /// The branches, worktrees and long-running processes of `sessions`, as an archive of them
    /// keeping the processes `keep` would find them.
    pub(super) async fn work(
        &mut self,
        state: &Arc<AppState>,
        sessions: &[Session],
        force: &[SessionBranchTarget],
        keep: &[String],
    ) {
        match inspect(state, sessions).await {
            Ok((items, processes)) => {
                self.branches(&items, force);
                self.processes(&processes, |tree| {
                    // A hub session's archive keeps nothing.
                    keep.contains(&tree.id)
                        && tree.keepable
                        && sessions.iter().any(|session| {
                            session.project_id.is_some()
                                && tree.session_id.as_deref() == Some(&session.id)
                        })
                });
            }
            Err(err) => self.not_inspected(err),
        }
    }
}

/// Refuses a `keep` naming no process of `sessions`, or one that ends with its session whatever
/// keeps it, as the archive would.
pub(super) async fn check_keep(
    state: &Arc<AppState>,
    sessions: &[Session],
    keep: &[String],
) -> Result<()> {
    if keep.is_empty() {
        return Ok(());
    }
    let ids = sessions.iter().map(|session| session.id.clone()).collect();
    let trees = coordinator::processes::long_running(state, ids, Duration::ZERO).await?;
    for id in keep {
        let Some(tree) = trees.iter().find(|tree| tree.id == *id) else {
            bail!("`keep_processes` names `{id}`, which is no process of the sessions archived");
        };
        if let Some(reason) = tree.unkeepable_reason {
            let pid = tree.id.split(':').next().unwrap_or_default();
            return Err(coordinator::processes::unkeepable(
                reason,
                pid,
                &without_credentials_in(&tree.command),
            ));
        }
    }
    Ok(())
}

pub(super) async fn inspect(
    state: &Arc<AppState>,
    sessions: &[Session],
) -> Result<(Vec<SessionBranchItem>, Vec<ProcessTree>)> {
    if sessions.is_empty() {
        return Ok(Default::default());
    }
    let body = RequestBody::InspectSessionBranches {
        sessions: sessions.iter().map(|session| session.id.clone()).collect(),
        processes: true,
    };
    match Box::pin(coordinator::handle_for_connector(state, body)).await? {
        Some(Event::SessionBranchesInspected {
            items, processes, ..
        }) => Ok((items, processes)),
        _ => bail!("the inspection gave no answer"),
    }
}
