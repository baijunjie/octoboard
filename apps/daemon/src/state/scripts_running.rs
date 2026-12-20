//! The scheduled tasks whose scripts are executing now, each with how many runs: the data behind
//! `ScheduledTask::script_running`. Which runs begin and end here, and the telling of clients, are
//! `coordinator::scheduled_tasks::script`'s.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tokio::sync::watch;

use super::AppState;

/// Held in memory only; a plain mutex, never held across an `.await`.
#[derive(Default)]
pub struct ScriptsRunning {
    executing: Mutex<HashMap<String, usize>>,
    // Each receiver covers a whole run, including the gap before its script begins and the
    // recording or return of its occurrence after the script is no longer shown as running.
    runs: watch::Sender<()>,
}

impl AppState {
    /// Subscribe before checking for a stop. Once a stop sees no receivers, no run can still
    /// be accepted, even if a request or a scheduler pass is already in progress.
    pub(crate) fn admit_scheduled_run(&self) -> anyhow::Result<watch::Receiver<()>> {
        let run = self.scripts_running.runs.subscribe();
        if self.stop_asked() {
            return Err(super::shutting_down_refusal());
        }
        Ok(run)
    }
}

impl ScriptsRunning {
    /// Allow time for the group to terminate, its pipes to close and the store to settle.
    /// A stuck launch or disk must not hold up the daemon indefinitely.
    pub async fn wait_for_runs(&self) {
        const WAIT: Duration = Duration::from_secs(5);
        if tokio::time::timeout(WAIT, self.runs.closed())
            .await
            .is_err()
        {
            tracing::warn!("scheduled runs did not finish before the shutdown deadline");
        }
    }

    /// Counts one more run of the task `task_id` executing its script.
    pub fn begin(&self, task_id: &str) {
        *self
            .executing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(task_id.to_string())
            .or_default() += 1;
    }

    /// Counts one run of `task_id` fewer; the task is no longer running when none is left.
    pub fn end(&self, task_id: &str) {
        let mut running = self
            .executing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = running.get_mut(task_id) {
            *count -= 1;
            if *count == 0 {
                running.remove(task_id);
            }
        }
    }

    /// Whether a run of `task_id` is executing its script.
    pub fn is_running(&self, task_id: &str) -> bool {
        self.executing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains_key(task_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn shutdown_refuses_new_runs_and_waits_for_every_admitted_run() {
        use crate::protocol::{error_code, CodedError};
        use crate::test_support::app_state;
        use futures_util::FutureExt as _;

        for planned in [false, true] {
            let (state, _dir) = app_state("scheduled-run-admission");
            let first = state.admit_scheduled_run().unwrap();
            let second = state.admit_scheduled_run().unwrap();
            if planned {
                state.request_planned_stop();
            } else {
                state.request_shutdown();
            }
            let refusal = state.admit_scheduled_run().unwrap_err();
            assert_eq!(
                CodedError::of(&refusal).code,
                error_code::DAEMON_SHUTTING_DOWN
            );

            // Neither run has begun its script. Both still owe the store a decision.
            let mut waiting = std::pin::pin!(state.scripts_running.wait_for_runs());
            assert!(waiting.as_mut().now_or_never().is_none());
            drop(first);
            assert!(waiting.as_mut().now_or_never().is_none());
            drop(second);
            assert!(waiting.as_mut().now_or_never().is_some());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_stalled_run_cannot_hold_shutdown_indefinitely() {
        let (state, _dir) = crate::test_support::app_state("scheduled-run-stalled");
        let stalled = state.admit_scheduled_run().unwrap();
        state.request_shutdown();
        tokio::time::timeout(
            crate::test_support::PATIENCE,
            state.scripts_running.wait_for_runs(),
        )
        .await
        .expect("shutdown gave up on the stalled run");
        drop(stalled);
    }

    /// A task is running from its first run's start to its last run's end, however the runs overlap.
    #[test]
    fn a_task_runs_until_its_last_run_ends() {
        let running = ScriptsRunning::default();
        assert!(!running.is_running("t"));
        running.begin("t");
        running.begin("t");
        running.begin("other");
        running.end("t");
        assert!(running.is_running("t"));
        running.end("t");
        assert!(!running.is_running("t"));
        assert!(running.is_running("other"));
        // An end with nothing begun changes nothing.
        running.end("t");
        assert!(!running.is_running("t"));
    }
}
