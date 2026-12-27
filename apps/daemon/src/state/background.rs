//! Each session's background tasks and default effort, held in memory (the tasks copied to a file,
//! see `super::background_store`), with the delayed emptying of the task list.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};
use std::time::Duration;

use super::background_store::{Current, SavedWork};
use super::AppState;
use crate::hooks::BackgroundTasksChange;
use crate::processes::ledger::{ServiceShape, ServiceTasks, SCAN_INTERVAL};
use crate::protocol::{AgentId, BackgroundTask, SessionStatus};

/// How long a subagent's stop that leaves no background work stands before the list is emptied.
/// A subagent handing over to the next one stops and starts within the same instant, and the list
/// must not publish empty in between.
pub(crate) const EMPTY_TASKS_DELAY: Duration = Duration::from_secs(2);

/// How many looks in a row (one every [`SCAN_INTERVAL`], so about 6 s) must find a task running a
/// service ([`crate::processes::ledger::ProcessLedger::tasks_listening`]) in the same shape, the
/// same ports held by the same processes, before it stands. A script someone awaits, a test suite
/// say, opens ports and starts and ends processes as it goes; an idle service keeps its own. A task
/// goes back at the first look that does not find it running a service in the shape it stood
/// with.
const STANDING_AFTER_LOOKS: u32 = 4;

/// What marks a task's processes among its agent's children, as the agent's provider says
/// ([`crate::adapter::AgentProvider::task_process_marker`]): given by the caller, since the
/// providers sit in a layer above the state.
pub type TaskMarker = fn(AgentId, &BackgroundTask) -> Option<String>;

/// What is known of one session's background work.
#[derive(Default)]
pub(super) struct BackgroundWork {
    tasks: Vec<BackgroundTask>,
    /// The descriptions seen for each subagent id. A `SubagentStart` carries none, and a subagent
    /// that resumes is listed again without one until its next stop lists it.
    descriptions: HashMap<String, String>,
    /// When each subagent's `SubagentStart` last arrived, kept for [`EMPTY_TASKS_DELAY`]. With
    /// async command hooks the events can arrive out of order, so a `SubagentStop` may list a
    /// registry from before a start that has already been applied.
    started: HashMap<String, tokio::time::Instant>,
    /// The ticket of the emptying of the list that is waiting out [`EMPTY_TASKS_DELAY`]. A
    /// `Stop`, a `StopFailure` and a `SubagentStop` that leaves something running take it back; a
    /// `SubagentStart` applies the emptying at once, before adding itself; a completion
    /// notification does neither.
    pending_empty: Option<u64>,
    /// Set while the work was loaded at start and its session's process has not been found yet;
    /// the work is hidden until then, see [`AppState::restore_background_work`].
    loaded: Option<Loaded>,
    /// How many looks in a row found each task running a service in the same shape, with that
    /// shape, by task id ([`STANDING_AFTER_LOOKS`]).
    listening_looks: HashMap<String, (u32, ServiceShape)>,
}

/// How the work loaded at start stands, until its session's process is found.
enum Loaded {
    /// As loaded, saved for this launch.
    Saved(String),
    /// A full list ([`BackgroundTasksChange::Replace`]) was applied since the work was loaded: the
    /// work is then wholly what the reporting process says, whatever launch it was saved for.
    Replaced,
}

impl BackgroundWork {
    /// Applies one change. Returns the ticket when the change empties the list, which is not done
    /// yet: it takes effect through [`Self::expire`] once the caller has waited out
    /// [`EMPTY_TASKS_DELAY`], unless the ticket was taken back by then.
    fn apply(
        &mut self,
        change: BackgroundTasksChange,
        now: tokio::time::Instant,
        ticket: u64,
    ) -> Option<u64> {
        self.started
            .retain(|_, at| now.duration_since(*at) < EMPTY_TASKS_DELAY);
        match change {
            BackgroundTasksChange::Replace(mut list) => {
                self.pending_empty = None;
                if self.loaded.is_some() {
                    self.loaded = Some(Loaded::Replaced);
                }
                self.started.clear();
                self.remember_descriptions(&list);
                self.carry_standing(&mut list);
                self.tasks = list;
            }
            BackgroundTasksChange::Finished(ids) => {
                self.tasks.retain(|task| !ids.contains(&task.id));
                self.started.retain(|id, _| !ids.contains(id));
            }
            BackgroundTasksChange::SubagentStopped { id, tasks: listed } => {
                self.remember_descriptions(&listed);
                self.started.remove(&id);
                let mut rest: Vec<_> = listed.into_iter().filter(|task| task.id != id).collect();
                self.carry_standing(&mut rest);
                // A start that arrived just before this stop is running even if the registry
                // the stop carries predates it.
                let recent: Vec<_> = self.started.keys().cloned().collect();
                for started in recent {
                    if !rest.iter().any(|task| task.id == started) {
                        rest.push(self.subagent_task(started));
                    }
                }
                if rest.is_empty() {
                    self.pending_empty = Some(ticket);
                    return Some(ticket);
                }
                self.pending_empty = None;
                self.tasks = rest;
            }
            BackgroundTasksChange::SubagentStarted(id) => {
                // The stop it follows left nothing else running, so its deferred emptying takes
                // effect now, before this subagent is added.
                if self.pending_empty.take().is_some() {
                    self.tasks.clear();
                }
                self.started.insert(id.clone(), now);
                if !self.tasks.iter().any(|task| task.id == id) {
                    self.tasks.push(self.subagent_task(id));
                }
            }
            BackgroundTasksChange::Started(started) => {
                // As for a subagent's start: an emptying still waiting takes effect before what
                // starts now is added, so it cannot take these with it later.
                if self.pending_empty.take().is_some() {
                    self.tasks.clear();
                }
                self.remember_descriptions(&started);
                for task in started {
                    if !self.tasks.iter().any(|listed| listed.id == task.id) {
                        self.tasks.push(task);
                    }
                }
            }
        }
        None
    }

    /// Empties the list if `ticket` is still the one waiting. Whether the list changed.
    fn expire(&mut self, ticket: u64) -> bool {
        if self.pending_empty != Some(ticket) {
            return false;
        }
        self.pending_empty = None;
        !std::mem::take(&mut self.tasks).is_empty()
    }

    /// Keeps for each of `list` with a command the standing the current list gave the same task: a
    /// task found to run a service ([`Self::settle_standing`]) stays standing through the next
    /// list the agent gives, which says nothing of ports and would show the session at work until
    /// the next look.
    fn carry_standing(&self, list: &mut [BackgroundTask]) {
        for task in list.iter_mut().filter(|task| task.command.is_some()) {
            task.standing |= self
                .tasks
                .iter()
                .any(|known| known.id == task.id && known.command.is_some() && known.standing);
        }
    }

    /// Counts a look at each of the tasks `looked_at`: one in `listening` in the shape the previous
    /// look found adds to the looks in a row that found it so, and stands once there are
    /// [`STANDING_AFTER_LOOKS`]; one in another shape counts from one again, and one not in
    /// `listening` from none, neither standing. Whether any task changed.
    fn settle_standing(&mut self, looked_at: &[String], listening: &ServiceTasks) -> bool {
        let mut changed = false;
        for task in self
            .tasks
            .iter_mut()
            .filter(|task| looked_at.contains(&task.id))
        {
            let entry = self.listening_looks.entry(task.id.clone());
            let (looks, shape) = entry.or_default();
            let found = listening.get(&task.id);
            // No look since the count began (a restart lost it) has nothing to tell the shape by.
            let same_shape = *looks == 0 || found == Some(&*shape);
            *looks = match found {
                Some(_) if same_shape => looks.saturating_add(1),
                Some(_) => 1,
                None => 0,
            };
            *shape = found.cloned().unwrap_or_default();
            // Only the rise waits for the looks: a task already standing, restored after a restart
            // that lost the count, stays while it is found running a service in the same shape.
            let standing =
                *looks >= STANDING_AFTER_LOOKS || (task.standing && found.is_some() && same_shape);
            changed |= task.standing != standing;
            task.standing = standing;
        }
        let tasks = &self.tasks;
        self.listening_looks
            .retain(|id, _| tasks.iter().any(|task| &task.id == id));
        changed
    }

    /// What is kept of the work across a daemon restart, for the process of `launch`: the tasks and
    /// the descriptions. The rest is about the next two seconds, which a restart does not carry.
    /// The tasks are none while the emptying is waiting out [`EMPTY_TASKS_DELAY`]: a restart in
    /// that time must not give back a subagent that has stopped. `None` when there is neither.
    fn saved(&self, launch: &str) -> Option<SavedWork> {
        let tasks = if self.pending_empty.is_some() {
            Vec::new()
        } else {
            self.tasks.clone()
        };
        (!tasks.is_empty() || !self.descriptions.is_empty()).then(|| SavedWork {
            launch: launch.to_string(),
            tasks,
            descriptions: self.descriptions.clone(),
        })
    }

    /// The work as [`Self::saved`] kept it, not shown until its session's process is found.
    pub(super) fn restored(saved: SavedWork) -> Self {
        Self {
            tasks: saved.tasks,
            descriptions: saved.descriptions,
            loaded: Some(Loaded::Saved(saved.launch)),
            ..Self::default()
        }
    }

    /// Whether there is nothing left at all, descriptions included, to keep a map entry for.
    fn is_empty(&self) -> bool {
        self.tasks.is_empty() && self.pending_empty.is_none() && self.descriptions.is_empty()
    }

    fn subagent_task(&self, id: String) -> BackgroundTask {
        BackgroundTask {
            description: self.descriptions.get(&id).cloned(),
            id,
            kind: Some("subagent".to_string()),
            ..Default::default()
        }
    }

    fn remember_descriptions(&mut self, tasks: &[BackgroundTask]) {
        for task in tasks {
            if let (Some("subagent"), Some(description)) = (task.kind.as_deref(), &task.description)
            {
                self.descriptions
                    .insert(task.id.clone(), description.clone());
            }
        }
    }
}

/// The tasks of one session whose processes may be looked at for a listening port.
struct ServiceCandidate {
    session: String,
    /// The launch of the session's process, whose agent the tasks' processes are children of.
    launch: String,
    /// Each task's id with the marker its processes carry.
    tasks: Vec<(String, String)>,
}

impl AppState {
    /// Applies what a hook event says about the session's background tasks, and tells every client
    /// when the list changed while it is shown. A subagent's stop that leaves the list empty only
    /// takes effect after [`EMPTY_TASKS_DELAY`], unless something else changes the list by then.
    ///
    /// A subagent's start or stop counts only while the session is idle: inside a turn the turn's
    /// own `Stop` lists everything anyway, and a turn cancelled without a `Stop` would leave a
    /// foreground subagent in the list. Tasks a provider reads as started in the background
    /// ([`BackgroundTasksChange::Started`]) count whenever they come: they are listed from their
    /// start, and shown once the session is at its prompt, as the list is.
    pub fn apply_background_tasks_change(
        self: &Arc<Self>,
        id: &str,
        change: BackgroundTasksChange,
    ) {
        if matches!(
            change,
            BackgroundTasksChange::SubagentStarted(_)
                | BackgroundTasksChange::SubagentStopped { .. }
        ) && !self.is_idle(id)
        {
            return;
        }
        let (changed, deferred, saved_changed) = {
            let mut all = self
                .background_tasks
                .lock()
                .expect("background tasks lock poisoned");
            let work = all.entry(id.to_string()).or_default();
            let before = work.tasks.clone();
            let was_pending = work.pending_empty.is_some();
            let ticket = self
                .next_tasks_ticket
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let deferred = work.apply(change, tokio::time::Instant::now(), ticket);
            let changed = work.tasks != before;
            // What is saved differs from the list while an emptying waits, so a change of that
            // alone changes it too.
            let saved_changed = changed || was_pending != work.pending_empty.is_some();
            if work.is_empty() {
                all.remove(id);
            }
            (changed, deferred, saved_changed)
        };
        if let Some(ticket) = deferred {
            let state = self.daemon_state();
            let id = id.to_string();
            tokio::spawn(async move {
                tokio::time::sleep(EMPTY_TASKS_DELAY).await;
                // Writes the file, which blocks.
                let _ = tokio::task::spawn_blocking(move || {
                    state.empty_background_tasks_if_pending(&id, ticket)
                })
                .await;
            });
        }
        if saved_changed {
            self.persist_background_tasks(id);
        }
        if changed {
            self.publish_if_idle(id);
        }
    }

    /// The tasks of every session with a process that its provider can find the processes of: each
    /// with a command, standing or not, with the marker those processes carry (`marker_of`). Reads
    /// no process.
    fn service_candidates(&self, marker_of: TaskMarker) -> Vec<ServiceCandidate> {
        let listed: Vec<(String, Vec<BackgroundTask>)> = self
            .background_tasks
            .lock()
            .expect("background tasks lock poisoned")
            .iter()
            .filter(|(_, work)| work.loaded.is_none())
            .map(|(id, work)| {
                let commanded = work.tasks.iter().filter(|task| task.command.is_some());
                (id.clone(), commanded.cloned().collect::<Vec<_>>())
            })
            .filter(|(_, tasks)| !tasks.is_empty())
            .collect();
        listed
            .into_iter()
            .filter_map(|(session, tasks)| {
                let live = self.live_session(&session)?;
                let tasks: Vec<(String, String)> = tasks
                    .iter()
                    .filter_map(|task| Some((task.id.clone(), marker_of(live.agent, task)?)))
                    .collect();
                (!tasks.is_empty()).then(|| ServiceCandidate {
                    session,
                    launch: live.launch_id.clone(),
                    tasks,
                })
            })
            .collect()
    }

    /// Looks at which of every candidate's tasks run a service, and in which shape
    /// ([`crate::processes::ledger::ProcessLedger::tasks_listening`]), from one read of the process
    /// table and of the sockets, counts the look for each task
    /// ([`BackgroundWork::settle_standing`]), and publishes each session whose list changed. A
    /// session whose processes cannot be told is left as it was. **Blocks** on the process table
    /// and the file.
    fn settle_services(&self, candidates: Vec<ServiceCandidate>) {
        let asked: Vec<_> = candidates
            .iter()
            .map(|candidate| (candidate.launch.clone(), candidate.tasks.clone()))
            .collect();
        let answered = self.process_ledger.tasks_listening(&asked);
        for candidate in candidates {
            let Some(listening) = answered.get(&candidate.launch) else {
                continue;
            };
            let looked_at: Vec<String> = candidate.tasks.into_iter().map(|(id, _)| id).collect();
            self.set_listening(&candidate.session, &looked_at, listening);
        }
    }

    /// Counts a look at the tasks of `id` among `looked_at`, those in `listening` found running a
    /// service in the shape given ([`BackgroundWork::settle_standing`]), and saves and publishes
    /// the list if that changed it. **Blocks** on the file.
    fn set_listening(&self, id: &str, looked_at: &[String], listening: &ServiceTasks) {
        let changed = self
            .background_tasks
            .lock()
            .expect("background tasks lock poisoned")
            .get_mut(id)
            .is_some_and(|work| work.settle_standing(looked_at, listening));
        if changed {
            self.persist_background_tasks(id);
            self.publish_if_idle(id);
        }
    }

    /// Starts the task that looks, every [`SCAN_INTERVAL`], at the tasks of the sessions that have
    /// one with a command, for one that runs a service
    /// ([`crate::processes::ledger::ProcessLedger::tasks_listening`]): such a task is a service
    /// nobody waits on, and stands (`BackgroundTask::standing`) once [`STANDING_AFTER_LOOKS`] looks
    /// in a row have found it running one in the same shape. Nothing is read while no session has
    /// such a task. It holds the state weakly, so a test or a shutdown can release it. `marker_of`
    /// says what marks a task's processes, from the task's agent.
    pub fn spawn_service_check(self: &Arc<Self>, marker_of: TaskMarker) {
        let state: Weak<Self> = Arc::downgrade(&self.daemon_state());
        tokio::spawn(async move {
            let mut ticks = tokio::time::interval(SCAN_INTERVAL);
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticks.tick().await;
                let Some(state) = state.upgrade() else { return };
                let candidates = state.service_candidates(marker_of);
                if candidates.is_empty() {
                    continue;
                }
                let _ =
                    tokio::task::spawn_blocking(move || state.settle_services(candidates)).await;
            }
        });
    }

    /// Copies the session's work to the file, as it is now. The file is written under the saved
    /// copy's own lock and the work is read under that, never the other way round, so the hot
    /// lock on the map is not held across the write, and the last of two changes to get here
    /// writes what is current. The session's process is looked up under that lock too, so the last
    /// writer saves the launch that is current. A session with no process is not copied and its
    /// saved entry is left as it is: the entry is keyed by the launch. **Blocks** on the file.
    fn persist_background_tasks(&self, id: &str) {
        self.saved_background.sync(id, || {
            let Some(live) = self.live_session(id) else {
                return Current::Unchanged;
            };
            Current::Work(
                self.background_tasks
                    .lock()
                    .expect("background tasks lock poisoned")
                    .get(id)
                    .and_then(|work| work.saved(&live.launch_id)),
            )
        });
    }

    /// Removes the saved entry of `id` off the async runtime, as
    /// [`Self::drop_saved_background_unless_live`] does; the caller has dropped the work in memory
    /// already. A change that is persisted after the session's process left finds no process and
    /// leaves the entry alone, so it cannot bring a removed entry back. Where there is no runtime
    /// the entry is removed at once.
    pub(super) fn forget_saved_background(self: &Arc<Self>, id: &str) {
        let state = self.daemon_state();
        let id = id.to_string();
        let remove = move || state.drop_saved_background_unless_live(&id);
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => {
                runtime.spawn_blocking(remove);
            }
            Err(_) => remove(),
        }
    }

    /// Removes the saved entry of `id`, unless the session has a process by the time it is
    /// removed: that one's entry and work are its own. The work in memory is left alone: its
    /// caller has dropped it, and a process launched since may have reported work of its own.
    /// **Blocks** on the file.
    fn drop_saved_background_unless_live(&self, id: &str) {
        self.saved_background.sync(id, || {
            if self.live_session(id).is_some() {
                Current::Unchanged
            } else {
                Current::Work(None)
            }
        });
    }

    /// [`Self::drop_saved_background_unless_live`], and the work held in memory as well, which the
    /// file's entry was loaded into: for a claim released with no process adopted for it, whose
    /// work nothing else drops. **Blocks** on the file.
    pub(super) fn release_saved_background(&self, id: &str) {
        self.saved_background.sync(id, || {
            if self.live_session(id).is_some() {
                return Current::Unchanged;
            }
            self.background_tasks
                .lock()
                .expect("background tasks lock poisoned")
                .remove(id);
            Current::Work(None)
        });
    }

    /// Settles the adopted session `id`'s background work, which [`Self::load_saved_background`]
    /// loaded and the reports since were applied on top of, once the session is found running the
    /// launch `launch`: kept when the work was saved for this launch, was not loaded (it came from
    /// reports alone), or was wholly replaced by a report since it was loaded; cleared when it was
    /// left by another launch, whose process is gone, and only partial reports (a start, a stop, a
    /// completion) were applied on top of it, which say nothing of what that launch left.
    /// The saved copy then follows what memory holds. Called as the session is adopted, before it
    /// is registered live, so that nothing sees the session live with work not confirmed for its
    /// launch. **Blocks** on the file.
    pub(crate) fn restore_background_work(&self, id: &str, launch: &str) {
        {
            let mut all = self
                .background_tasks
                .lock()
                .expect("background tasks lock poisoned");
            match all.get_mut(id) {
                Some(work) if matches!(&work.loaded, Some(Loaded::Saved(saved)) if saved != launch) =>
                {
                    all.remove(id);
                }
                Some(work) => work.loaded = None,
                None => {}
            }
        }
        self.saved_background.sync(id, || {
            Current::Work(
                self.background_tasks
                    .lock()
                    .expect("background tasks lock poisoned")
                    .get(id)
                    .and_then(|work| work.saved(launch)),
            )
        });
    }

    /// Empties the list once a subagent's stop has stood, unless something took its ticket back.
    /// **Blocks** on the file.
    fn empty_background_tasks_if_pending(self: &Arc<Self>, id: &str, ticket: u64) {
        let changed = {
            let mut all = self
                .background_tasks
                .lock()
                .expect("background tasks lock poisoned");
            let changed = all.get_mut(id).is_some_and(|work| work.expire(ticket));
            if all.get(id).is_some_and(BackgroundWork::is_empty) {
                all.remove(id);
            }
            changed
        };
        if changed {
            self.persist_background_tasks(id);
            self.publish_if_idle(id);
        }
    }

    /// Whether the session's agent is idle: the record's status, except that a session request
    /// holds the record at waiting for the user while the agent stays at what it was.
    pub(super) fn is_idle(&self, id: &str) -> bool {
        let Ok(Some(session)) = self.store.get_session(id) else {
            return false;
        };
        let hand = self
            .request_hands
            .lock()
            .expect("request hands lock poisoned")
            .get(id)
            .copied();
        hand.unwrap_or(session.status) == SessionStatus::Idle
    }

    /// Records the effort the session's agent runs it at by itself, and says whether that changed
    /// what a client is shown; the caller publishes the session when it did.
    pub fn set_default_effort(&self, id: &str, effort: Option<String>) -> bool {
        let mut all = self
            .default_efforts
            .lock()
            .expect("default efforts lock poisoned");
        let changed = all.get(id) != effort.as_ref();
        match effort {
            Some(effort) => all.insert(id.to_string(), effort),
            None => all.remove(id),
        };
        changed
    }

    /// The effort the session's agent runs it at by itself, as [`Self::set_default_effort`] last
    /// recorded it.
    pub fn default_effort_of(&self, id: &str) -> Option<String> {
        self.default_efforts
            .lock()
            .expect("default efforts lock poisoned")
            .get(id)
            .cloned()
    }

    /// Forgets the default effort of every session not in `ids`, the sessions that exist.
    pub fn retain_default_efforts(&self, ids: &HashSet<&str>) {
        self.default_efforts
            .lock()
            .expect("default efforts lock poisoned")
            .retain(|id, _| ids.contains(id.as_str()));
    }

    /// The background tasks a client is shown for session `id`, whose status shown is `shown`: its
    /// list while that is idle, where work still running is told apart from nothing left, and none
    /// for any other status.
    pub(crate) fn shown_background_tasks(
        &self,
        id: &str,
        shown: SessionStatus,
    ) -> Vec<BackgroundTask> {
        if shown == SessionStatus::Idle {
            self.background_tasks_of(id)
        } else {
            Vec::new()
        }
    }

    /// The background work the agent last listed for the session; empty when none, when the
    /// session has not been seen to leave any, or while the work is what the previous daemon saved
    /// and the session's adoption has not confirmed it ([`Self::restore_background_work`]).
    /// Whether it is worth showing depends on the status: see [`Self::shown_background_tasks`].
    pub fn background_tasks_of(&self, id: &str) -> Vec<BackgroundTask> {
        self.background_tasks
            .lock()
            .expect("background tasks lock poisoned")
            .get(id)
            .filter(|work| work.loaded.is_none())
            .map(|work| work.tasks.clone())
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hooks::BackgroundTasksChange;
    use crate::protocol::{BackgroundTask, Event, SessionStatus};
    use crate::state::test_support::{insert_record, subagent};
    use crate::test_support::{app_state, idle_stand_in};
    use std::time::Duration;

    fn stopped(id: &str, listed: &[&str]) -> BackgroundTasksChange {
        BackgroundTasksChange::SubagentStopped {
            id: id.to_string(),
            tasks: listed.iter().map(|id| subagent(id)).collect(),
        }
    }

    fn ids(work: &BackgroundWork) -> Vec<&str> {
        work.tasks.iter().map(|task| task.id.as_str()).collect()
    }

    /// A stop that leaves nothing running defers the emptying; a start applies it at once and brings
    /// only the new subagent, where a notification does not touch it.
    #[test]
    fn a_stop_that_leaves_nothing_defers_the_emptying() {
        let now = tokio::time::Instant::now();
        let mut work = BackgroundWork::default();
        work.apply(BackgroundTasksChange::SubagentStarted("a".into()), now, 0);
        work.apply(BackgroundTasksChange::SubagentStarted("b".into()), now, 1);
        assert_eq!(work.apply(stopped("a", &["a", "b"]), now, 2), None);
        assert_eq!(ids(&work), ["b"]);

        assert_eq!(work.apply(stopped("b", &["b"]), now, 3), Some(3));
        assert_eq!(ids(&work), ["b"]);
        // A notification does not take the ticket back.
        work.apply(BackgroundTasksChange::Finished(vec!["x".into()]), now, 4);
        assert_eq!(work.pending_empty, Some(3));
        // A newer ticket replaces it, and the older one then does nothing.
        assert_eq!(work.apply(stopped("b", &["b"]), now, 5), Some(5));
        assert!(!work.expire(3));
        assert!(work.expire(5));
        assert!(work.tasks.is_empty() && work.is_empty());

        work.apply(stopped("b", &["b"]), now, 6);
        work.apply(BackgroundTasksChange::SubagentStarted("a".into()), now, 7);
        assert_eq!(ids(&work), ["a"]);
        assert!(!work.expire(6));
    }

    /// With async command hooks a start can arrive before the stop whose registry predates it:
    /// the subagent that started within the delay survives that stop.
    #[test]
    fn a_start_just_before_a_stop_survives_it() {
        let now = tokio::time::Instant::now();
        let mut work = BackgroundWork::default();
        work.apply(BackgroundTasksChange::SubagentStarted("b".into()), now, 0);
        work.apply(BackgroundTasksChange::SubagentStarted("a".into()), now, 1);
        let later = now + Duration::from_millis(500);
        assert_eq!(work.apply(stopped("b", &["b"]), later, 2), None);
        assert_eq!(ids(&work), ["a"]);
        // The start has aged out by the time of a later stop.
        let much_later = now + EMPTY_TASKS_DELAY * 2;
        assert_eq!(work.apply(stopped("a", &["a"]), much_later, 3), Some(3));
        // A subagent that stopped itself is not brought back by a later stop.
        let mut work = BackgroundWork::default();
        work.apply(BackgroundTasksChange::SubagentStarted("x".into()), now, 0);
        work.apply(stopped("x", &["x"]), now, 1);
        assert_eq!(work.apply(stopped("y", &["y"]), now, 2), Some(2));
    }

    /// Only a subagent's description is remembered for its next start.
    #[test]
    fn a_subagents_description_comes_back_on_its_next_start() {
        let now = tokio::time::Instant::now();
        let mut work = BackgroundWork::default();
        let described = |id: &str, kind: &str| BackgroundTask {
            id: id.to_string(),
            kind: Some(kind.to_string()),
            description: Some("probe".to_string()),
            ..Default::default()
        };
        work.apply(
            BackgroundTasksChange::Replace(vec![
                described("a", "subagent"),
                described("s", "shell"),
            ]),
            now,
            0,
        );
        work.apply(BackgroundTasksChange::Replace(Vec::new()), now, 1);
        work.apply(BackgroundTasksChange::SubagentStarted("a".into()), now, 2);
        assert_eq!(work.tasks[0].description.as_deref(), Some("probe"));
        assert!(!work.descriptions.contains_key("s"));
    }

    /// An idle session shows what it has left running, and only while it is idle: the tasks are
    /// tracked beside the status, so a message still goes in like it does for any idle session.
    #[test]
    fn background_tasks_show_on_an_idle_session_until_they_finish_or_the_session_goes() {
        let (state, dir) = app_state("background-tasks");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let mut events = state.subscribe();

        let both = vec![task("a"), task("b")];
        state.apply_background_tasks_change("s", BackgroundTasksChange::Replace(both.clone()));
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("a new list must be published")
        };
        assert_eq!(session.background_tasks, both);
        // The same list again says nothing new.
        state.apply_background_tasks_change("s", BackgroundTasksChange::Replace(both));
        assert!(events.try_recv().is_err());

        // A hook's idle changes nothing about them.
        state.apply_hook_status("s", SessionStatus::Idle).unwrap();
        let record = state.session_record("s").unwrap();
        assert_eq!(state.wire_session(record).background_tasks.len(), 2);

        state.apply_background_tasks_change(
            "s",
            BackgroundTasksChange::Finished(vec!["a".to_string()]),
        );
        let record = state.session_record("s").unwrap();
        assert_eq!(state.wire_session(record).background_tasks, vec![task("b")]);

        // Working again: the session is not idle, so nothing is shown, but the list is kept for
        // the next idle.
        state
            .apply_hook_status("s", SessionStatus::Working)
            .unwrap();
        let record = state.session_record("s").unwrap();
        assert!(state.wire_session(record).background_tasks.is_empty());
        state.apply_hook_status("s", SessionStatus::Idle).unwrap();
        let record = state.session_record("s").unwrap();
        assert_eq!(state.wire_session(record).background_tasks, vec![task("b")]);

        // An empty list, as a `Stop` with nothing left running brings, clears them.
        state.apply_background_tasks_change("s", BackgroundTasksChange::Replace(Vec::new()));
        let record = state.session_record("s").unwrap();
        assert!(state.wire_session(record).background_tasks.is_empty());

        // The session going away takes them with it.
        state.apply_background_tasks_change("s", BackgroundTasksChange::Replace(vec![task("c")]));
        state.forget_session_bookkeeping("s");
        assert!(state.background_tasks_of("s").is_empty());
    }

    /// Tasks read as started are added beside what is listed, in the order they came, one already
    /// listed under its id left as it is; a later `Finished` takes one off and leaves the rest.
    #[test]
    fn tasks_started_one_by_one_are_added_to_the_list_and_finished_one_by_one() {
        let mut work = BackgroundWork::default();
        let now = tokio::time::Instant::now();
        work.apply(BackgroundTasksChange::Replace(vec![task("a")]), now, 1);
        work.apply(
            BackgroundTasksChange::Started(vec![task("b"), task("a")]),
            now,
            2,
        );
        work.apply(BackgroundTasksChange::Started(vec![task("c")]), now, 3);
        assert_eq!(ids(&work), ["a", "b", "c"]);
        work.apply(
            BackgroundTasksChange::Finished(vec!["b".to_string()]),
            now,
            4,
        );
        assert_eq!(ids(&work), ["a", "c"]);
    }

    /// A task that starts while an emptying of the list waits is not emptied with it: the
    /// emptying takes effect first, and the ticket no longer empties anything.
    #[test]
    fn a_task_started_while_an_emptying_waits_survives_it() {
        let mut work = BackgroundWork::default();
        let now = tokio::time::Instant::now();
        work.tasks = vec![BackgroundTask {
            id: "sub".to_string(),
            kind: Some("subagent".to_string()),
            description: None,
            ..Default::default()
        }];
        assert_eq!(work.apply(stopped("sub", &["sub"]), now, 7), Some(7));
        work.apply(BackgroundTasksChange::Started(vec![task("shell")]), now, 8);
        assert_eq!(ids(&work), ["shell"]);
        assert!(!work.expire(7));
        assert_eq!(ids(&work), ["shell"]);
    }

    /// A task read as started inside a turn is listed at once, where a subagent's start is not
    /// counted, and is what a client is shown once the session is at its prompt.
    #[tokio::test]
    async fn a_task_started_inside_a_turn_is_listed_and_shown_at_the_prompt() {
        let (state, dir) = crate::test_support::app_state("background-started-in-turn");
        crate::state::test_support::insert_record(&state, &dir, "s", SessionStatus::Working);
        state.apply_background_tasks_change(
            "s",
            BackgroundTasksChange::SubagentStarted("sub".to_string()),
        );
        assert!(state.background_tasks_of("s").is_empty());
        state.apply_background_tasks_change("s", BackgroundTasksChange::Started(vec![task("sh")]));
        assert_eq!(state.background_tasks_of("s"), vec![task("sh")]);
        assert!(state
            .shown_background_tasks("s", SessionStatus::Working)
            .is_empty());
        assert_eq!(
            state.shown_background_tasks("s", SessionStatus::Idle),
            vec![task("sh")]
        );
    }

    /// A shell task with the command it runs.
    fn commanded(id: &str, command: &str) -> BackgroundTask {
        BackgroundTask {
            command: Some(command.to_string()),
            ..task(id)
        }
    }

    /// What marks a task's processes, as each agent's provider says.
    fn marker_of(agent: AgentId, task: &BackgroundTask) -> Option<String> {
        crate::adapter::provider(agent).task_process_marker(task)
    }

    fn ids_of(tasks: &[&str]) -> Vec<String> {
        tasks.iter().map(|id| id.to_string()).collect()
    }

    /// A service's shape: the `ports` it holds and its `processes` by pid and start time.
    fn shape(ports: &[u16], processes: &[(u32, u64)]) -> ServiceShape {
        ServiceShape {
            ports: ports.iter().copied().collect(),
            processes: processes.iter().copied().collect(),
        }
    }

    /// What a look finds when each of the tasks `ids` runs a service in `shape`.
    fn service_in(ids: &[&str], shape: &ServiceShape) -> ServiceTasks {
        ids.iter()
            .map(|id| (id.to_string(), shape.clone()))
            .collect()
    }

    /// What a look finds when the tasks `ids` each run a service on `ports`, made of the one
    /// process the tests that do not vary the processes give it.
    fn service(ids: &[&str], ports: &[u16]) -> ServiceTasks {
        service_in(ids, &shape(ports, &[(10, 1)]))
    }

    /// The ports a service holds in the tests that do not vary them.
    const PORT: u16 = 8080;

    /// `looks` looks at the tasks `looked_at` of session `id`, each finding the tasks `listening`
    /// running a service on [`PORT`].
    fn look(state: &AppState, id: &str, looked_at: &[&str], listening: &[&str], looks: u32) {
        for _ in 0..looks {
            state.set_listening(id, &ids_of(looked_at), &service(listening, &[PORT]));
        }
    }

    /// A task stands once enough looks in a row found it listening, one that is not among them
    /// is left as it is, and it goes back at the first look that finds no listener.
    #[test]
    fn a_task_stands_after_enough_looks_and_goes_back_at_the_first_without_a_listener() {
        let mut work = BackgroundWork::default();
        let now = tokio::time::Instant::now();
        let mut passive = commanded("passive", "x");
        passive.standing = true;
        work.apply(
            BackgroundTasksChange::Replace(vec![
                commanded("server", "python3 -m http.server"),
                commanded("wait", "sleep 45"),
                passive,
            ]),
            now,
            1,
        );
        let looked_at = ids_of(&["server", "wait"]);
        let standing = |work: &BackgroundWork| -> Vec<bool> {
            work.tasks.iter().map(|task| task.standing).collect()
        };
        for _ in 1..STANDING_AFTER_LOOKS {
            assert!(!work.settle_standing(&looked_at, &service(&["server"], &[PORT])));
        }
        assert_eq!(standing(&work), [false, false, true]);
        assert!(work.settle_standing(&looked_at, &service(&["server"], &[PORT])));
        assert_eq!(standing(&work), [true, false, true]);
        // The same answer changes nothing.
        assert!(!work.settle_standing(&looked_at, &service(&["server"], &[PORT])));
        // The first look with no listener takes it off, and it counts from the start again.
        assert!(work.settle_standing(&looked_at, &service(&[], &[])));
        assert_eq!(standing(&work), [false, false, true]);
        for _ in 1..STANDING_AFTER_LOOKS {
            assert!(!work.settle_standing(&looked_at, &service(&["server"], &[PORT])));
        }
        assert_eq!(standing(&work), [false, false, true]);
    }

    /// A task restored as standing, whose count of looks a restart lost, stays standing at the
    /// first look that finds it running a service, and goes back at the first that does not.
    #[test]
    fn a_restored_standing_task_stays_while_it_is_found_running_a_service() {
        let mut work = BackgroundWork::default();
        let now = tokio::time::Instant::now();
        let mut server = commanded("server", "serve");
        server.standing = true;
        work.apply(BackgroundTasksChange::Replace(vec![server]), now, 1);
        // Replace carries the standing a list gives it; the count of looks is none.
        assert!(work.listening_looks.is_empty());
        assert!(!work.settle_standing(&ids_of(&["server"]), &service(&["server"], &[PORT])));
        assert!(work.tasks[0].standing);
        assert!(work.settle_standing(&ids_of(&["server"]), &service(&[], &[])));
        assert!(!work.tasks[0].standing);
    }

    /// A port opened briefly, by a script someone awaits, never stands: the looks in a row are
    /// counted again after one that finds nothing.
    #[test]
    fn a_task_that_listens_only_briefly_never_stands() {
        let mut work = BackgroundWork::default();
        let now = tokio::time::Instant::now();
        work.apply(
            BackgroundTasksChange::Replace(vec![commanded("suite", "run tests")]),
            now,
            1,
        );
        let looked_at = ids_of(&["suite"]);
        for _ in 0..3 {
            for _ in 1..STANDING_AFTER_LOOKS {
                work.settle_standing(&looked_at, &service(&["suite"], &[PORT]));
            }
            work.settle_standing(&looked_at, &service(&[], &[]));
        }
        assert!(!work.tasks[0].standing);
    }

    /// A work holding only `task`.
    fn work_with(task: BackgroundTask) -> BackgroundWork {
        let mut work = BackgroundWork::default();
        work.apply(
            BackgroundTasksChange::Replace(vec![task]),
            tokio::time::Instant::now(),
            1,
        );
        work
    }

    /// A long test run opens and closes ports as it goes, so the ports it holds are never the
    /// same for [`STANDING_AFTER_LOOKS`] looks in a row, however long it runs: it never stands. A
    /// look on other ports, a port more included, counts from one again, not from none.
    #[test]
    fn a_task_whose_ports_keep_changing_never_stands() {
        let mut work = work_with(commanded("suite", "run tests"));
        let looked_at = ids_of(&["suite"]);
        for round in 0..3 * STANDING_AFTER_LOOKS as u16 {
            work.settle_standing(&looked_at, &service(&["suite"], &[9000 + round]));
            assert!(!work.tasks[0].standing, "round {round}");
        }
        // The same ports for one look fewer than it takes, then a port more.
        for _ in 1..STANDING_AFTER_LOOKS {
            work.settle_standing(&looked_at, &service(&["suite"], &[80]));
        }
        work.settle_standing(&looked_at, &service(&["suite"], &[80, 81]));
        assert!(!work.tasks[0].standing);
        // That look began a count of its own: it stands after as many more as the rest take.
        for _ in 2..STANDING_AFTER_LOOKS {
            work.settle_standing(&looked_at, &service(&["suite"], &[80, 81]));
            assert!(!work.tasks[0].standing);
        }
        assert!(work.settle_standing(&looked_at, &service(&["suite"], &[80, 81])));
        assert!(work.tasks[0].standing);
    }

    /// A long test run whose servers stay open still starts and ends processes as it goes (the
    /// listener that keeps spawning short-lived children): with the same ports and a different set
    /// of processes at every look, it never stands. A process that ended and one that started in
    /// its place with the same pid count as a different one.
    #[test]
    fn a_task_whose_processes_keep_changing_never_stands() {
        let mut work = work_with(commanded("suite", "run tests"));
        let looked_at = ids_of(&["suite"]);
        for round in 0..3 * STANDING_AFTER_LOOKS {
            let child = (20 + round, 100 + u64::from(round));
            let found = service_in(&["suite"], &shape(&[PORT], &[(10, 1), child]));
            work.settle_standing(&looked_at, &found);
            assert!(!work.tasks[0].standing, "round {round}");
        }
        // The same pid again, started later: not the process the look before saw.
        let mut at = 1;
        for _ in 0..STANDING_AFTER_LOOKS {
            at += 1;
            work.settle_standing(
                &looked_at,
                &service_in(&["suite"], &shape(&[PORT], &[(10, at)])),
            );
            assert!(!work.tasks[0].standing);
        }
    }

    /// A standing task found in another shape, on other ports or made of other processes, goes
    /// back at once, not at some later look, and stands again after the same number of looks in a
    /// row in its new shape as any other.
    #[test]
    fn a_standing_task_whose_shape_changes_goes_back_at_once() {
        let steady = shape(&[3000], &[(10, 1)]);
        let changes = [
            shape(&[3001], &[(10, 1)]),
            shape(&[3000, 3001], &[(10, 1)]),
            shape(&[3000], &[(10, 1), (11, 2)]),
            shape(&[3000], &[(10, 2)]),
        ];
        let looked_at = ids_of(&["server"]);
        for changed in changes {
            let mut work = work_with(commanded("server", "serve"));
            for _ in 0..STANDING_AFTER_LOOKS {
                work.settle_standing(&looked_at, &service_in(&["server"], &steady));
            }
            assert!(work.tasks[0].standing);

            let found = service_in(&["server"], &changed);
            assert!(work.settle_standing(&looked_at, &found), "{changed:?}");
            assert!(!work.tasks[0].standing, "{changed:?}");
            for _ in 2..STANDING_AFTER_LOOKS {
                assert!(!work.settle_standing(&looked_at, &found));
            }
            assert!(work.settle_standing(&looked_at, &found));
            assert!(work.tasks[0].standing);
        }
    }

    /// A task restored as standing, whose count and shape a restart lost, stays standing at the
    /// first look that finds it running a service, in whatever shape; from then on it follows the
    /// rule of any other task, so a look in another shape takes it off.
    #[test]
    fn a_restored_standing_task_stays_at_its_first_look_and_then_follows_its_shape() {
        let restored = || {
            let mut server = commanded("server", "serve");
            server.standing = true;
            work_with(server)
        };
        let looked_at = ids_of(&["server"]);
        let first = service_in(&["server"], &shape(&[3000], &[(10, 1)]));

        let mut work = restored();
        assert!(!work.settle_standing(&looked_at, &first));
        assert!(work.tasks[0].standing, "its first look, in any shape");
        // The same shape keeps it, through and beyond the looks a rise takes.
        for _ in 0..2 * STANDING_AFTER_LOOKS {
            assert!(!work.settle_standing(&looked_at, &first));
            assert!(work.tasks[0].standing);
        }

        for other in [
            shape(&[3001], &[(10, 1)]),
            shape(&[3000], &[(10, 1), (11, 2)]),
        ] {
            let mut work = restored();
            work.settle_standing(&looked_at, &first);
            assert!(work.settle_standing(&looked_at, &service_in(&["server"], &other)));
            assert!(!work.tasks[0].standing, "its second look found {other:?}");
        }
    }

    /// The `Stop` that lists a service again says nothing of ports, so the task keeps standing
    /// through it; a task that had no command, or was not standing, does not start to.
    #[test]
    fn a_standing_task_keeps_standing_through_the_next_list() {
        let mut work = BackgroundWork::default();
        let now = tokio::time::Instant::now();
        work.apply(
            BackgroundTasksChange::Replace(vec![commanded("server", "serve"), task("plain")]),
            now,
            1,
        );
        for _ in 0..STANDING_AFTER_LOOKS {
            work.settle_standing(&ids_of(&["server"]), &service(&["server"], &[PORT]));
        }
        let relisted = BackgroundTasksChange::Replace(vec![
            commanded("server", "serve"),
            commanded("other", "sleep 5"),
            task("plain"),
        ]);
        work.apply(relisted, now, 2);
        let standing: Vec<_> = work
            .tasks
            .iter()
            .map(|task| (task.id.as_str(), task.standing))
            .collect();
        assert_eq!(
            standing,
            [("server", true), ("other", false), ("plain", false)]
        );
        // A subagent's stop lists the registry whole as well.
        work.apply(
            BackgroundTasksChange::SubagentStopped {
                id: "gone".to_string(),
                tasks: vec![commanded("server", "serve"), subagent("gone")],
            },
            now,
            3,
        );
        assert_eq!(ids(&work), ["server"]);
        assert!(work.tasks[0].standing);
        // A task the agent lists with no command has nothing to carry it by.
        work.apply(BackgroundTasksChange::Replace(vec![task("server")]), now, 4);
        assert!(!work.tasks[0].standing);
    }

    /// Only the tasks with a command of a session with a process whose provider names a marker are
    /// looked at, the marker being what the provider says its processes carry.
    #[test]
    fn the_tasks_looked_at_for_a_port_are_those_with_a_command_of_a_live_session() {
        let (state, dir) = app_state("service-candidates");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        insert_record(&state, &dir, "dead", SessionStatus::Idle);
        let both = BackgroundTasksChange::Replace(vec![
            commanded("server", "echo 'hi'; serve"),
            task("plain"),
        ]);
        state.apply_background_tasks_change("s", both.clone());
        state.apply_background_tasks_change("dead", both);
        assert!(
            state.service_candidates(marker_of).is_empty(),
            "no session has a process"
        );
        let live = idle_stand_in("s");
        state.register_live(live.clone());
        let candidates = state.service_candidates(marker_of);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].session, "s");
        assert_eq!(candidates[0].launch, live.launch_id);
        // The marker is the provider's to say, not this test's.
        let server = commanded("server", "echo 'hi'; serve");
        let marker = crate::adapter::provider(live.agent)
            .task_process_marker(&server)
            .expect("the provider marks a task with a command");
        assert_eq!(candidates[0].tasks, [("server".to_string(), marker)]);
    }

    /// A task that already stands is looked at again, so it goes back when its server stops; a
    /// session whose agent names no marker for its tasks is not looked at.
    #[test]
    fn the_tasks_looked_at_include_the_standing_ones_and_leave_out_an_agent_without_a_marker() {
        let (state, dir) = app_state("service-candidates-kinds");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let mut server = commanded("server", "serve");
        server.standing = true;
        state.apply_background_tasks_change(
            "s",
            BackgroundTasksChange::Replace(vec![server, task("plain")]),
        );
        let live = idle_stand_in("s");
        state.register_live(live.clone());
        let candidates = state.service_candidates(marker_of);
        assert_eq!(candidates.len(), 1);
        let ids: Vec<_> = candidates[0]
            .tasks
            .iter()
            .map(|(id, _)| id.as_str())
            .collect();
        assert_eq!(ids, ["server"]);

        // Another agent runs its tasks in a way no child of it tells.
        insert_record(&state, &dir, "other", SessionStatus::Idle);
        state.apply_background_tasks_change(
            "other",
            BackgroundTasksChange::Replace(vec![commanded("server", "serve")]),
        );
        let other = crate::test_support::idle_stand_in_of("other", crate::protocol::AgentId::TEST);
        state.register_live(other.clone());
        let sessions: Vec<_> = state
            .service_candidates(marker_of)
            .into_iter()
            .map(|candidate| candidate.session)
            .collect();
        assert_eq!(sessions, ["s"]);
    }

    /// What a flip of a task's standing saved is what a restarted daemon gives back for the same
    /// launch: the command and the standing both.
    #[test]
    fn a_task_found_to_stand_is_saved_with_its_command() {
        let (state, dir) = app_state("standing-saved");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let launch = idle_stand_in("s");
        state.register_live(launch.clone());
        let path = dir.join("background-tasks.json");
        state.load_saved_background(&path);
        state.apply_background_tasks_change(
            "s",
            BackgroundTasksChange::Replace(vec![commanded("server", "serve")]),
        );
        look(&state, "s", &["server"], &["server"], STANDING_AFTER_LOOKS);

        let (next, next_dir) = app_state("standing-saved-next");
        insert_record(&next, &next_dir, "s", SessionStatus::Idle);
        next.load_saved_background(&path);
        next.restore_background_work("s", &launch.launch_id);
        let restored = next.background_tasks_of("s");
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].command.as_deref(), Some("serve"));
        assert!(restored[0].standing);
    }

    /// A flip of a task's standing is saved and published to the clients once, and the same answer
    /// again says nothing.
    #[test]
    fn a_task_found_to_stand_is_published_once() {
        let (state, dir) = app_state("standing-published");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        state.apply_background_tasks_change(
            "s",
            BackgroundTasksChange::Replace(vec![commanded("server", "serve")]),
        );
        let mut events = state.subscribe();
        look(
            &state,
            "s",
            &["server"],
            &["server"],
            STANDING_AFTER_LOOKS - 1,
        );
        assert!(
            events.try_recv().is_err(),
            "a look that changes nothing says nothing"
        );
        look(&state, "s", &["server"], &["server"], 1);
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("a task that came to stand must be published")
        };
        assert!(session.background_tasks[0].standing);
        look(&state, "s", &["server"], &["server"], 1);
        assert!(events.try_recv().is_err());
        look(&state, "s", &["server"], &[], 1);
        let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
            panic!("a task that stopped standing must be published")
        };
        assert!(!session.background_tasks[0].standing);
    }

    /// The periodic look, over a real server: a task listed before its server listens is not marked
    /// until the server does, the next look after it marks it and tells the clients, and once the
    /// server is gone the look after that takes the mark off.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_periodic_look_follows_a_server_as_it_starts_and_stops_listening() {
        use crate::test_support::{
            assert_stops_running, fake_live_session, perl_task_command, runtime_advanced,
            runtime_settled, wait_for_pid, Background, KillOnDrop,
        };
        let (state, dir) = app_state("service-check-follows");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let (serve_file, go) = (dir.join("serve"), dir.join("go"));
        let serve = perl_task_command(&dir, "listen", &serve_file, true);
        let script = format!(
            "{}exec sleep 300",
            Background::claude_shell_task(&serve).after(&go).line()
        );
        let agent = fake_live_session("s", crate::protocol::AgentId::CLAUDE, 80, 24, &script);
        state.register_live(agent.clone());
        state.apply_background_tasks_change(
            "s",
            BackgroundTasksChange::Replace(vec![commanded("server", &serve)]),
        );
        let standing = || state.background_tasks_of("s")[0].standing;
        let mut events = state.subscribe();
        state.spawn_service_check(marker_of);
        // Its first look finds the task and no process of it.
        runtime_settled().await;
        runtime_advanced(SCAN_INTERVAL).await;
        assert!(!standing(), "nothing runs it yet");

        std::fs::write(&go, "").unwrap();
        let server = wait_for_pid(&serve_file);
        let _guard = KillOnDrop(vec![server]);
        for _ in 1..STANDING_AFTER_LOOKS {
            runtime_advanced(SCAN_INTERVAL).await;
        }
        assert!(!standing(), "not yet seen listening for long enough");
        runtime_advanced(SCAN_INTERVAL).await;
        assert!(standing(), "the server listens");
        let mut told = false;
        while let Ok(event) = events.try_recv() {
            if let Event::SessionUpserted { session } = event {
                told |= session.background_tasks.iter().any(|task| task.standing);
            }
        }
        assert!(told, "the clients were told it stands");

        // SAFETY: signals a process of this test's own fixture.
        assert_eq!(unsafe { libc::kill(server, libc::SIGKILL) }, 0);
        assert_stops_running(server);
        runtime_advanced(SCAN_INTERVAL).await;
        assert!(!standing(), "the server is gone");
    }

    /// The look holds the state weakly: once the state is dropped, the task ends and the state is
    /// freed.
    #[tokio::test]
    async fn the_periodic_look_does_not_keep_the_state_alive() {
        let (state, _dir) = app_state("service-check-weak");
        let weak = Arc::downgrade(&state);
        state.spawn_service_check(marker_of);
        drop(state);
        crate::test_support::runtime_advanced(SCAN_INTERVAL).await;
        assert!(weak.upgrade().is_none());
    }

    /// A session whose only task stands still counts as working for the accounts' sharing: the
    /// change of sharing ends its process, and a server with it.
    #[test]
    fn a_standing_task_still_keeps_a_session_working_for_the_accounts_sharing() {
        let (state, dir) = app_state("standing-activity");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = idle_stand_in("s");
        state.register_live(live.clone());
        let record = state.session_record("s").unwrap();
        state.apply_background_tasks_change(
            "s",
            BackgroundTasksChange::Replace(vec![commanded("server", "serve")]),
        );
        look(&state, "s", &["server"], &["server"], STANDING_AFTER_LOOKS);
        assert!(state.background_tasks_of("s")[0].standing);
        assert_eq!(state.activity_of(&record), Some(true));
    }

    fn task(id: &str) -> BackgroundTask {
        BackgroundTask {
            id: id.to_string(),
            kind: Some("shell".to_string()),
            description: None,
            ..Default::default()
        }
    }
}
