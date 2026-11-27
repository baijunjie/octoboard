//! A task's script step: executing it for a run, what its result means, and what a started session
//! is told of it. The script runs in the directory the task's session would (the project's, or the
//! console's), with the environment the agents are launched with plus the variables that name the
//! run, and is ended, with everything it started, once its timeout passes or the daemon stops.
//! Which shell runs an inline script, and how a process group is ended, are the platform's
//! (`platform::shell`, `processes::subprocess`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use crate::platform::shell;
use crate::processes::subprocess::{run_tailed, Tail, TailedEnd};
use crate::protocol::{
    ScheduledRunTrigger, ScheduledTask, ScheduledTaskScript, ScriptEnd, ScriptOutcome,
    ScriptSource, SCRIPT_OUTPUT_TAIL_BYTES,
};
use crate::state::AppState;

/// The variables a script's environment gets over the launch environment, naming the run.
pub(crate) const TASK_ID_VARIABLE: &str = "OCTOBOARD_TASK_ID";
pub(crate) const RUN_ID_VARIABLE: &str = "OCTOBOARD_RUN_ID";
/// `scheduled`, `catch_up` or `run_now`.
pub(crate) const TRIGGER_VARIABLE: &str = "OCTOBOARD_TRIGGER";
/// The project's directory; not set for a console task.
pub(crate) const PROJECT_DIR_VARIABLE: &str = "OCTOBOARD_PROJECT_DIR";

/// One run of a task executing its script, counted in [`AppState::scripts_running`] for as long as
/// it is held: dropping it, whatever ends the execution (a panic and a dropped future included),
/// counts the run out and tells every client the task as it then is.
struct Running {
    state: Arc<AppState>,
    task_id: String,
}

impl Running {
    /// Counts a run of `task_id` in and tells every client the task is running.
    fn begin(state: &Arc<AppState>, task_id: &str) -> Self {
        state.scripts_running.begin(task_id);
        let running = Self {
            state: state.clone(),
            task_id: task_id.to_string(),
        };
        running.announce();
        running
    }

    /// Tells every client of the task as it is now, when it is still there.
    fn announce(&self) {
        if let Ok(Some(task)) = self.state.store.get_scheduled_task(&self.task_id) {
            super::broadcast_task(&self.state, task);
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.state.scripts_running.end(&self.task_id);
        self.announce();
    }
}

/// How an execution ended.
pub(super) enum Executed {
    /// The script ran its course (or timed out, or could not start): its outcome.
    Ended(ScriptOutcome),
    /// The daemon's stop ended the script.
    Stopped,
}

/// Executes `task`'s `script` for the run `run_id`, and waits for it. Every client is told of the
/// task running when it starts and not running when it is over.
pub(super) async fn execute(
    state: &Arc<AppState>,
    task: &ScheduledTask,
    script: &ScheduledTaskScript,
    trigger: ScheduledRunTrigger,
    run_id: &str,
) -> Executed {
    let running = Running::begin(state, &task.id);
    let cancel = Arc::new(AtomicBool::new(false));
    let (done, mut result) = tokio::sync::oneshot::channel();
    let directory = working_directory(state, task);
    let job = Job {
        script: script.clone(),
        variables: variables(task, trigger, run_id, directory.as_deref()),
        directory,
    };
    let flag = cancel.clone();
    // A script can run for minutes, which a stop does not wait for: a thread of its own, not the
    // blocking pool.
    std::thread::spawn(move || {
        let _ = done.send(job.run(&flag));
    });
    let tailed = tokio::select! {
        tailed = &mut result => tailed,
        _ = state.await_stop() => {
            cancel.store(true, Ordering::Relaxed);
            result.await
        }
    };
    drop(running);
    match tailed {
        Ok(Ok(tailed)) => match tailed.end {
            TailedEnd::Cancelled => Executed::Stopped,
            _ => Executed::Ended(outcome_of(script, tailed)),
        },
        Ok(Err(err)) => Executed::Ended(could_not_start(&err)),
        // The thread panicked: the script is not running either way.
        Err(_) => Executed::Ended(could_not_start(&anyhow::anyhow!(
            "the script's runner failed"
        ))),
    }
}

/// The directory a task's session starts in: the project's, or the console's. A directory that is
/// not there is the script's failure to start, as it is a session's.
fn working_directory(state: &Arc<AppState>, task: &ScheduledTask) -> Option<PathBuf> {
    match &task.project_id {
        Some(project) => state
            .store
            .require_project(project)
            .ok()
            .map(|project| PathBuf::from(project.path)),
        None => state
            .store
            .require_console(&task.console_id)
            .ok()
            .map(|console| PathBuf::from(console.workdir)),
    }
}

/// What the environment gets for a run, over the launch environment.
fn variables(
    task: &ScheduledTask,
    trigger: ScheduledRunTrigger,
    run_id: &str,
    directory: Option<&Path>,
) -> Vec<(&'static str, String)> {
    let trigger = match trigger {
        ScheduledRunTrigger::Scheduled => "scheduled",
        ScheduledRunTrigger::CatchUp => "catch_up",
        ScheduledRunTrigger::RunNow => "run_now",
    };
    let mut variables = vec![
        (TASK_ID_VARIABLE, task.id.clone()),
        (RUN_ID_VARIABLE, run_id.to_string()),
        (TRIGGER_VARIABLE, trigger.to_string()),
    ];
    if let (Some(_), Some(directory)) = (&task.project_id, directory) {
        variables.push((
            PROJECT_DIR_VARIABLE,
            directory.to_string_lossy().into_owned(),
        ));
    }
    variables
}

/// What the thread of an execution runs.
struct Job {
    script: ScheduledTaskScript,
    /// Where it works; `None` where the project or console is gone.
    directory: Option<PathBuf>,
    variables: Vec<(&'static str, String)>,
}

impl Job {
    fn run(self, cancel: &AtomicBool) -> anyhow::Result<crate::processes::subprocess::Tailed> {
        let directory = self
            .directory
            .ok_or_else(|| anyhow::anyhow!("the task's project or console is gone"))?;
        let mut command = command_for(&self.script.source, &directory, base_environment());
        command.envs(self.variables);
        run_tailed(
            &mut command,
            SCRIPT_OUTPUT_TAIL_BYTES,
            Duration::from_secs(u64::from(self.script.timeout_seconds)),
            cancel,
        )
    }
}

/// The environment a script runs over: the one agents are launched with (the user's login shell's).
/// A test takes the process's own, which a login shell would only slow down and make vary.
fn base_environment() -> HashMap<String, String> {
    #[cfg(not(test))]
    {
        crate::env_shell::launch_env().vars
    }
    #[cfg(test)]
    {
        crate::env_shell::outside_session(std::env::vars().collect())
    }
}

/// The shell that runs script text. A test takes the platform's pinned one
/// (`shell::test_script_shell`), as [`base_environment`] pins the environment: the user's login
/// shell would make a test depend on the machine.
fn script_shell() -> shell::ShellCommand {
    #[cfg(test)]
    {
        shell::test_script_shell()
    }
    #[cfg(not(test))]
    {
        shell::script_shell()
    }
}

/// The command that runs `source` in `directory` with exactly `environment`: script text through
/// the host's script shell, a file directly.
fn command_for(
    source: &ScriptSource,
    directory: &Path,
    environment: HashMap<String, String>,
) -> Command {
    let mut command = match source {
        ScriptSource::Inline { text } => {
            let shell = script_shell();
            let mut command = Command::new(&shell.program);
            command.args(&shell.args).arg(text);
            command
        }
        ScriptSource::File { path, args } => {
            let mut command = Command::new(file_to_run(path, directory));
            command.args(args);
            command
        }
    };
    command.current_dir(directory).env_clear().envs(environment);
    command
}

/// What a file script's `path` starts: a path with a directory part (`./check.sh`, `bin/check`)
/// that is relative is taken from the task's working directory, which is where the script runs and
/// what the user means by it, whatever directory the daemon itself is in; a leading `~/` is the
/// home directory; an absolute path is as it is; a bare name (`make`) is looked up on the
/// environment's `PATH`, as a shell would.
pub(super) fn file_to_run(path: &str, directory: &Path) -> PathBuf {
    if let Some(rest) = crate::platform::names::home_relative(path).filter(|rest| !rest.is_empty())
    {
        return crate::paths::home_dir().join(rest);
    }
    let path = Path::new(path);
    if path.is_relative() && path.components().count() > 1 {
        directory.join(path)
    } else {
        path.to_path_buf()
    }
}

fn outcome_of(
    script: &ScheduledTaskScript,
    tailed: crate::processes::subprocess::Tailed,
) -> ScriptOutcome {
    let crate::processes::subprocess::Tailed {
        end,
        stdout,
        stderr,
    } = tailed;
    let (end, condition_held) = match end {
        TailedEnd::Exited(status) => {
            let code = status.code();
            (
                ScriptEnd::Exited { code },
                script.condition.holds(code, stdout.saw_text),
            )
        }
        // A cancelled run is answered with `Executed::Stopped` before this is reached.
        TailedEnd::TimedOut | TailedEnd::Cancelled => (ScriptEnd::TimedOut, false),
    };
    ScriptOutcome {
        end,
        stdout_tail: tail_text(&stdout),
        stderr_tail: tail_text(&stderr),
        stdout_cut: stdout.cut,
        stderr_cut: stderr.cut,
        condition_held,
    }
}

fn could_not_start(err: &anyhow::Error) -> ScriptOutcome {
    ScriptOutcome {
        end: ScriptEnd::CouldNotStart {
            message: format!("{err:#}"),
        },
        stdout_tail: String::new(),
        stderr_tail: String::new(),
        stdout_cut: false,
        stderr_cut: false,
        condition_held: false,
    }
}

/// A tail as text: a tail that was cut starts at a character boundary, and bytes that are not
/// UTF-8 are replaced.
fn tail_text(tail: &Tail) -> String {
    let mut bytes = tail.bytes.as_slice();
    if tail.cut {
        while let [first, rest @ ..] = bytes {
            if first & 0xC0 != 0x80 {
                break;
            }
            bytes = rest;
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}
