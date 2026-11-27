//! The scheduled tasks whose scripts are executing now, each with how many runs: the data behind
//! `ScheduledTask::script_running`. Which runs begin and end here, and the telling of clients, are
//! `coordinator::scheduled_tasks::script`'s.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

/// Held in memory only; a plain mutex, never held across an `.await`.
#[derive(Default)]
pub struct ScriptsRunning(Mutex<HashMap<String, usize>>);

impl ScriptsRunning {
    /// Counts one more run of the task `task_id` executing its script.
    pub fn begin(&self, task_id: &str) {
        *self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(task_id.to_string())
            .or_default() += 1;
    }

    /// Counts one run of `task_id` fewer; the task is no longer running when none is left.
    pub fn end(&self, task_id: &str) {
        let mut running = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = running.get_mut(task_id) {
            *count -= 1;
            if *count == 0 {
                running.remove(task_id);
            }
        }
    }

    /// Whether a run of `task_id` is executing its script.
    pub fn is_running(&self, task_id: &str) -> bool {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains_key(task_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
