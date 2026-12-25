//! The scheduler: one daemon task that runs each enabled scheduled task when it comes due. Its
//! first pass, at the daemon's start, catches up what was missed while the daemon was not running;
//! every later pass runs what has come due since. The first is held back for a moment, until the
//! accounts a run chooses among are known ([`accounts_known`]). Between passes it waits until the
//! earliest next run, at most [`CHECK_EVERY`] at a time, since the clock that counts is the wall
//! clock and a timer does not advance while the machine sleeps, and it is woken early when a task
//! is created, changed, turned on or off or deleted ([`wake`]).

use std::future::Future;
use std::sync::{Arc, Weak};
use std::time::Duration;

use jiff::tz::TimeZone;
use tokio::sync::Notify;
use tokio::task::JoinHandle;

use crate::protocol::{Schedule, ScheduledRunTrigger, ScheduledTask};
use crate::state::AppState;
use crate::time::now_millis;

use super::runs::{agent_launcher, run_task, Launcher, NotRecorded};
use super::{local_zone, next_run};

/// The longest the scheduler waits between two looks at the wall clock.
const CHECK_EVERY: Duration = Duration::from_secs(60);

/// The longest the first pass waits for what it chooses accounts by (see [`accounts_known`]). A
/// reading that hangs is given up at about this too, and what comes due meanwhile is still well
/// within [`ON_TIME_MILLIS`].
const START_WAIT: Duration = Duration::from_secs(60);

/// How late past its occurrence a run still counts as on schedule rather than as a catch-up: a pass
/// that wakes somewhat late (a busy machine, the wait's own granularity) is still the schedule;
/// one that wakes later than this was held up by the machine sleeping.
pub(crate) const ON_TIME_MILLIS: i64 = 2 * CHECK_EVERY.as_millis() as i64;

/// The catch-up window of `task`, in milliseconds.
fn catch_up_millis(task: &ScheduledTask) -> i64 {
    i64::from(task.catch_up_hours) * 60 * 60 * 1000
}

/// What wakes the scheduler early; held by [`AppState`] so the request handlers can reach it.
#[derive(Default)]
pub struct SchedulerWake(Arc<Notify>);

impl SchedulerWake {
    /// Wakes the scheduler for a look at the tasks now. A wake while it is not waiting is kept for
    /// its next wait, so a change made during a pass is not missed.
    pub fn wake(&self) {
        self.0.notify_one();
    }
}

/// Which pass the scheduler is making.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Pass {
    /// The first: every occurrence that had passed at `since`, when the scheduler started, was
    /// missed; one that came due while the pass was held back was not.
    Start { since: i64 },
    /// A later one.
    Running,
}

/// Starts the scheduler. Started once the store is open and the sessions are adopted, so that a
/// catch-up launch does not race the start-up. It holds the state weakly and ends once the daemon
/// is asked to stop, of either kind: a run due then is left for the daemon that starts next.
pub fn spawn(state: &Arc<AppState>) {
    let accounts_known = accounts_known(Arc::downgrade(state), START_WAIT);
    spawn_with(state, CHECK_EVERY, agent_launcher(), accounts_known);
}

/// Waits until a run can choose its account by more than the lack of a reading: the installed
/// agents are determined and every account has been read once. At most `limit`, so that an agent
/// that does not answer holds no task back for good.
pub(super) async fn accounts_known(state: Weak<AppState>, limit: Duration) {
    let known = crate::accounts::quotas::first_readings_taken(state);
    if tokio::time::timeout(limit, known).await.is_err() {
        tracing::info!("not every account was read in time; the scheduled tasks start without");
    }
}

/// [`spawn`] with the first pass made once `ready` ends.
pub(super) fn spawn_with(
    state: &Arc<AppState>,
    check_every: Duration,
    launch: Launcher,
    ready: impl Future<Output = ()> + Send + 'static,
) -> JoinHandle<()> {
    let weak = Arc::downgrade(state);
    let wake = state.scheduler_wake.0.clone();
    let mut pass = Pass::Start {
        since: now_millis(),
    };
    tokio::spawn(async move {
        ready.await;
        loop {
            let wait = {
                let Some(state) = weak.upgrade() else { return };
                if state.stop_asked() {
                    return;
                }
                let now = now_millis();
                let earliest = run_due(&state, now, &local_zone(), pass, &launch);
                pass = Pass::Running;
                earliest.map_or(check_every, |at| {
                    Duration::from_millis((at - now).max(0) as u64).min(check_every)
                })
            };
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = wake.notified() => {}
            }
        }
    })
}

/// One pass at `now`: for each enabled task whose next run has passed, takes the occurrence (moves
/// its next run past `now`, telling every client) and runs it in the background, or skips it when
/// it is too old to make up. Returns the earliest next run among the enabled tasks.
///
/// Several missed occurrences of a task make one run, of the most recent no older than the task's
/// catch-up window (`catch_up_hours`; with 0 none is made up). It counts as on schedule only for
/// the occurrence the task was waiting for, come due since the scheduler started and at most
/// [`ON_TIME_MILLIS`] late, which the window does not hold; otherwise it is a catch-up.
pub(super) fn run_due(
    state: &Arc<AppState>,
    now: i64,
    zone: &TimeZone,
    pass: Pass,
    launch: &Launcher,
) -> Option<i64> {
    let tasks = match state.store.list_scheduled_tasks() {
        Ok(tasks) => tasks,
        Err(err) => {
            tracing::warn!(%err, "reading the scheduled tasks failed");
            return None;
        }
    };
    let mut earliest: Option<i64> = None;
    let mut note = |at: Option<i64>| {
        if let Some(at) = at {
            earliest = Some(earliest.map_or(at, |known| known.min(at)));
        }
    };
    for task in tasks {
        let Some(stored) = task.next_run_at.filter(|_| task.enabled) else {
            continue;
        };
        if stored > now {
            note(Some(stored));
            continue;
        }
        let Ok(admission) = state.admit_scheduled_run() else {
            break;
        };
        let next = next_run(&task.schedule, now, zone);
        let missed = matches!(pass, Pass::Start { since } if stored < since);
        let on_time_wait = !missed && now - stored <= ON_TIME_MILLIS;
        // The occurrence the task was waiting for, on time, is never held to the catch-up window.
        let latest = latest_occurrence(&task.schedule, stored, now, catch_up_millis(&task), zone)
            .or(on_time_wait.then_some(stored));
        let run = latest.map(|due| {
            let on_time = on_time_wait && due == stored;
            let trigger = if on_time {
                ScheduledRunTrigger::Scheduled
            } else {
                ScheduledRunTrigger::CatchUp
            };
            (trigger, due)
        });
        let taken = match state
            .store
            .take_scheduled_occurrence(&task.id, stored, next)
        {
            Ok(Some(taken)) => taken,
            // Changed since it was read: the change woke the scheduler, which reads it again.
            Ok(None) => continue,
            Err(err) => {
                tracing::warn!(task = %task.id, %err, "moving a scheduled task's next run failed");
                continue;
            }
        };
        note(next);
        super::broadcast_task(state, taken.clone());
        match run {
            Some((trigger, due)) => spawn_run(
                state,
                taken,
                trigger,
                due,
                stored,
                launch.clone(),
                admission,
            ),
            None => tracing::info!(
                task = %task.id,
                missed = stored,
                "a scheduled task's missed run is too old to make up; skipped"
            ),
        }
    }
    earliest
}

/// Runs `task` for the occurrence `due` in the background. When the daemon's stop refuses the
/// launch, the occurrence the task was waiting for (`stored`) is given back, so the daemon that
/// starts next makes it up, within the task's catch-up window.
fn spawn_run(
    state: &Arc<AppState>,
    task: ScheduledTask,
    trigger: ScheduledRunTrigger,
    due: i64,
    stored: i64,
    launch: Launcher,
    admission: tokio::sync::watch::Receiver<()>,
) {
    let state = state.clone();
    tokio::spawn(async move {
        let _admission = admission;
        if run_task(&state, &task, trigger, Some(due), &launch).await != Err(NotRecorded::Stopping)
        {
            return;
        }
        match state
            .store
            .give_back_scheduled_occurrence(&task.id, stored, task.next_run_at)
        {
            Ok(Some(restored)) => super::broadcast_task(&state, restored),
            Ok(None) => {}
            Err(err) => {
                tracing::warn!(task = %task.id, %err, "giving back a scheduled task's run failed")
            }
        }
    });
}

/// The most recent occurrence of `schedule` from `first` (the occurrence the task was waiting for)
/// to `now`, both included, no older than `window_millis` (the task's catch-up window); `None` when
/// there is none, which a window of 0 always gives.
pub(super) fn latest_occurrence(
    schedule: &Schedule,
    first: i64,
    now: i64,
    window_millis: i64,
    zone: &TimeZone,
) -> Option<i64> {
    let oldest = now - window_millis;
    if window_millis == 0 || first > now {
        return None;
    }
    let mut latest = (first >= oldest).then_some(first);
    let mut after = first.max(oldest - 1);
    while let Some(at) = next_run(schedule, after, zone).filter(|at| *at <= now) {
        latest = Some(at);
        after = at;
    }
    latest
}
