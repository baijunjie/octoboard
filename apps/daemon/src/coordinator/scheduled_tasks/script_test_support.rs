//! What the tests of a task's script step share, on every host: a task holding a script, one run
//! of it, and what the run recorded of the script.

use super::runs::{run_task, Launcher};
use super::*;
use crate::protocol::{
    ScheduledRunOutcome, ScheduledRunTrigger, ScheduledTaskRun, ScriptCondition, ScriptOutcome,
    ScriptSource, DEFAULT_SCRIPT_TIMEOUT_SECONDS,
};

pub(super) const PROMPT: &str = "Check the build";

pub(super) fn inline(text: &str, condition: ScriptCondition) -> ScheduledTaskScript {
    ScheduledTaskScript {
        source: ScriptSource::Inline {
            text: text.to_string(),
        },
        condition,
        timeout_seconds: DEFAULT_SCRIPT_TIMEOUT_SECONDS,
    }
}

pub(super) fn task_with(script: ScheduledTaskScript) -> ScheduledTask {
    ScheduledTask {
        id: "t".to_string(),
        workspace_id: "workspace-1".to_string(),
        project_id: None,
        launch: Default::default(),
        prompt: PROMPT.to_string(),
        schedule: Schedule::Manual,
        enabled: true,
        created_at: 0,
        updated_at: 0,
        next_run_at: None,
        last_run_at: None,
        auto_archive: false,
        catch_up_hours: 0,
        script: Some(script),
        script_running: false,
        run_sessions: vec![],
    }
}

/// Runs `task`, stored in `state` first, for `trigger`, and gives the run recorded.
pub(super) async fn run_once(
    state: &Arc<AppState>,
    task: &ScheduledTask,
    trigger: ScheduledRunTrigger,
    launcher: &Launcher,
) -> ScheduledTaskRun {
    state.store.insert_scheduled_task(task).unwrap();
    run_task(state, task, trigger, None, launcher)
        .await
        .expect("the run was recorded")
}

pub(super) fn script_of(run: &ScheduledTaskRun) -> &ScriptOutcome {
    match &run.outcome {
        ScheduledRunOutcome::Started { script, .. }
        | ScheduledRunOutcome::Failed { script, .. } => script.as_ref().expect("a script outcome"),
        ScheduledRunOutcome::ConditionNotMet { script } => script,
    }
}
