//! A task's script step, run for real: where and with what it runs, what its result starts, how
//! each end of it is recorded, and what a session is handed. Unix only: the inline scripts are
//! POSIX `sh`, which `script::script_shell` pins under test, and the file script is a shell script;
//! Windows's PowerShell and programs are run in `script_windows_tests`.

use super::runs::{run_scheduled_task_now, run_task, Launcher, NotRecorded};
use super::script_test_support::{inline, run_once, script_of, task_with, PROMPT};
use super::*;
use crate::coordinator::test_support::{project_of, state_for_opening};
use crate::protocol::{
    ScheduledRunOutcome, ScheduledRunTrigger, ScriptCondition, ScriptEnd, ScriptOutcome,
    ScriptSource, SessionStatus, DEFAULT_SCRIPT_TIMEOUT_SECONDS,
};
use crate::test_support::{stand_in_launch, Launched, StandIn, PATIENCE};
use std::path::Path;
use std::sync::Mutex;

/// A launcher that starts a stand-in for every launch, keeping the requests.
struct StandIns {
    started: Arc<Mutex<Vec<StandIn>>>,
    launches: Arc<Mutex<Vec<Launched>>>,
}

impl StandIns {
    fn new() -> Self {
        Self {
            started: Default::default(),
            launches: Default::default(),
        }
    }

    fn launcher(&self) -> Launcher {
        let (started, launches) = (self.started.clone(), self.launches.clone());
        Arc::new(move |request| (stand_in_launch(&started, &launches, || {}))(request))
    }

    fn launched(&self) -> Vec<Launched> {
        self.launches.lock().unwrap().clone()
    }
}

/// A script whose condition holds starts the session, which is handed the prompt followed by the
/// script's exit code and both output tails, and the run records the outcome beside the session.
#[tokio::test]
async fn a_script_whose_condition_holds_starts_the_session_with_its_result_appended() {
    let (state, _dir) = state_for_opening("script-holds");
    let stand_ins = StandIns::new();
    let task = task_with(inline(
        "echo found; echo broke >&2; exit 2",
        ScriptCondition::ExitCodeNonzero,
    ));

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::Scheduled,
        &stand_ins.launcher(),
    )
    .await;

    let launched = stand_ins.launched();
    assert_eq!(launched.len(), 1);
    assert_eq!(
        launched[0].2.as_deref(),
        Some(
            "Check the build\n\n\
             --- Result of the script this task ran before starting this session ---\n\
             Exit code: 2\n\
             Standard output:\nfound\n\
             Standard error:\nbroke"
        )
    );
    let ScheduledRunOutcome::Started {
        session,
        started_independent: false,
        script: Some(script),
    } = &run.outcome
    else {
        panic!("{:?}", run.outcome);
    };
    assert_eq!(session, &launched[0].0);
    assert_eq!(
        script,
        &ScriptOutcome {
            end: ScriptEnd::Exited { code: Some(2) },
            stdout_tail: "found\n".to_string(),
            stderr_tail: "broke\n".to_string(),
            stdout_cut: false,
            stderr_cut: false,
            condition_held: true,
        }
    );
    assert_eq!(
        state.session_record(session).unwrap().status,
        SessionStatus::Working
    );
    assert_eq!(state.store.list_scheduled_task_runs("t").unwrap(), [run]);
}

/// A script whose condition does not hold starts nothing, and the run is recorded as such, with the
/// script's outcome and not as a failure; the task still counts as having run.
#[tokio::test]
async fn a_script_whose_condition_does_not_hold_starts_nothing() {
    let (state, _dir) = state_for_opening("script-not-met");
    let stand_ins = StandIns::new();
    let task = task_with(inline("echo fine", ScriptCondition::ExitCodeNonzero));

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    assert!(stand_ins.launched().is_empty());
    let ScheduledRunOutcome::ConditionNotMet { script } = &run.outcome else {
        panic!("{:?}", run.outcome);
    };
    assert_eq!(script.end, ScriptEnd::Exited { code: Some(0) });
    assert_eq!(script.stdout_tail, "fine\n");
    assert!(!script.condition_held);
    assert_eq!(
        state.store.require_scheduled_task("t").unwrap().last_run_at,
        Some(run.ran_at)
    );
    assert_eq!(state.store.list_scheduled_task_runs("t").unwrap(), [run]);
}

const SPACES: &str =
    "i=0; while [ $i -lt 1000 ]; do echo '                                        '; \
                      i=$((i+1)); done";
const SPACES_AFTER_TEXT: &str = "echo text; i=0; while [ $i -lt 1000 ]; do \
                                 echo '                                        '; i=$((i+1)); done";

/// Each condition decides on the exit code and the standard output as it says.
#[tokio::test]
async fn each_condition_decides_on_the_result_it_names() {
    let cases = [
        ("exit 0", ScriptCondition::Always, true),
        ("exit 5", ScriptCondition::Always, true),
        ("exit 0", ScriptCondition::ExitCodeZero, true),
        ("exit 1", ScriptCondition::ExitCodeZero, false),
        ("exit 0", ScriptCondition::ExitCodeNonzero, false),
        ("exit 1", ScriptCondition::ExitCodeNonzero, true),
        ("true", ScriptCondition::StdoutNotEmpty, false),
        ("echo; echo '  '", ScriptCondition::StdoutNotEmpty, false),
        ("echo x >&2", ScriptCondition::StdoutNotEmpty, false),
        ("echo x", ScriptCondition::StdoutNotEmpty, true),
        ("echo x", ScriptCondition::Never, false),
        // Only whitespace, past the 16 KB the run keeps, is still no output; text before that much
        // whitespace is output, though the tail holds none of it.
        (SPACES, ScriptCondition::StdoutNotEmpty, false),
        (SPACES_AFTER_TEXT, ScriptCondition::StdoutNotEmpty, true),
    ];
    for (text, condition, starts) in cases {
        let (state, _dir) = state_for_opening("script-conditions");
        let stand_ins = StandIns::new();
        let task = task_with(inline(text, condition));

        let run = run_once(
            &state,
            &task,
            ScheduledRunTrigger::RunNow,
            &stand_ins.launcher(),
        )
        .await;

        assert_eq!(
            matches!(run.outcome, ScheduledRunOutcome::Started { .. }),
            starts,
            "`{text}` under {condition:?}: {:?}",
            run.outcome
        );
        assert_eq!(
            script_of(&run).condition_held,
            starts,
            "`{text}` under {condition:?}"
        );
        assert_eq!(stand_ins.launched().len(), usize::from(starts));
    }
}

/// A script runs in the console's directory for a console task and in the project's for a project
/// task, with the variables naming the run (the project's directory only for a project task).
#[tokio::test]
async fn a_script_runs_in_the_tasks_directory_with_the_runs_variables() {
    let (state, dir) = state_for_opening("script-environment");
    let report = "pwd; printf '%s\\n' \"$OCTOBOARD_TASK_ID\" \"$OCTOBOARD_TRIGGER\"; \
                  echo \"$OCTOBOARD_RUN_ID\"; env | grep -c '^OCTOBOARD_PROJECT_DIR=' || true; \
                  echo \"$OCTOBOARD_PROJECT_DIR\"";
    let stand_ins = StandIns::new();
    let console_task = ScheduledTask {
        prompt: String::new(),
        ..task_with(inline(report, ScriptCondition::Never))
    };
    let run = run_once(
        &state,
        &console_task,
        ScheduledRunTrigger::CatchUp,
        &stand_ins.launcher(),
    )
    .await;
    let lines: Vec<String> = script_of(&run)
        .stdout_tail
        .lines()
        .map(str::to_string)
        .collect();
    let console_dir = crate::hostfs::canonical(dir.join("workdir")).unwrap();
    assert_eq!(
        lines,
        [
            console_dir.to_string_lossy().as_ref(),
            "t",
            "catch_up",
            run.id.as_str(),
            "0",
            "",
        ]
    );

    let project_dir = dir.join("project");
    std::fs::create_dir(&project_dir).unwrap();
    state
        .store
        .insert_project(&crate::protocol::Project {
            path: project_dir.to_string_lossy().into_owned(),
            ..project_of("console-1", "project-1")
        })
        .unwrap();
    let project_task = ScheduledTask {
        id: "p".to_string(),
        project_id: Some("project-1".to_string()),
        prompt: String::new(),
        ..task_with(inline(report, ScriptCondition::Never))
    };
    let run = run_once(
        &state,
        &project_task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;
    let project_dir = crate::hostfs::canonical(project_dir).unwrap();
    let lines: Vec<String> = script_of(&run)
        .stdout_tail
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(lines[0], project_dir.to_string_lossy());
    assert_eq!(&lines[1..3], ["p", "run_now"]);
    assert_eq!(&lines[4..], ["1", project_dir.to_str().unwrap()]);
}

/// An executable file runs directly with its arguments.
#[cfg(unix)]
#[tokio::test]
async fn a_file_runs_directly_with_its_arguments() {
    use std::os::unix::fs::PermissionsExt;
    let (state, dir) = state_for_opening("script-file");
    let file = dir.join("check.sh");
    std::fs::write(&file, "#!/bin/sh\necho \"$1-$2\"\nexit 4\n").unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    let stand_ins = StandIns::new();
    let task = task_with(ScheduledTaskScript {
        source: ScriptSource::File {
            path: file.to_string_lossy().into_owned(),
            args: vec!["a b".to_string(), "c".to_string()],
        },
        condition: ScriptCondition::ExitCodeNonzero,
        timeout_seconds: DEFAULT_SCRIPT_TIMEOUT_SECONDS,
    });

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    let script = script_of(&run);
    assert_eq!(script.end, ScriptEnd::Exited { code: Some(4) });
    assert_eq!(script.stdout_tail, "a b-c\n");
    assert!(script.condition_held);
}

/// Output past 16 KB is cut to its end on the run, and the session is told so, and given the
/// whole of what the run kept.
#[tokio::test]
async fn long_output_is_cut_to_the_last_16_kb_and_the_session_is_told() {
    let (state, _dir) = state_for_opening("script-long-output");
    let stand_ins = StandIns::new();
    let task = task_with(inline(
        "i=0; while [ $i -lt 3000 ]; do echo 0123456789012345678901234567890123456789; \
         i=$((i+1)); done; echo last-line",
        ScriptCondition::Always,
    ));

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    let script = script_of(&run);
    assert!(script.stdout_cut && !script.stderr_cut);
    assert!(script.stdout_tail.len() <= crate::protocol::SCRIPT_OUTPUT_TAIL_BYTES);
    assert!(script.stdout_tail.len() > crate::protocol::SCRIPT_OUTPUT_TAIL_BYTES - 100);
    assert!(script.stdout_tail.ends_with("last-line\n"));
    let handed = stand_ins.launched()[0].2.clone().unwrap();
    assert!(handed.contains(&format!(
        "Standard output (the last 16 KB; earlier output was cut):\n{}\n",
        script.stdout_tail.trim_end()
    )));
    assert!(handed.contains("Standard error:\n(empty)"));
}

/// A script still running at its timeout is killed and fails the run with `script_timed_out`,
/// recording what it had written; nothing is started.
#[tokio::test]
async fn a_script_that_times_out_fails_the_run() {
    let (state, _dir) = state_for_opening("script-timeout");
    let stand_ins = StandIns::new();
    let task = task_with(ScheduledTaskScript {
        timeout_seconds: 1,
        ..inline("echo begun; sleep 60", ScriptCondition::Always)
    });

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    let ScheduledRunOutcome::Failed {
        code,
        params,
        script: Some(script),
        ..
    } = &run.outcome
    else {
        panic!("{:?}", run.outcome);
    };
    assert_eq!(code, "script_timed_out");
    assert_eq!(params["timeout_seconds"], "1");
    assert_eq!(script.end, ScriptEnd::TimedOut);
    assert_eq!(script.stdout_tail, "begun\n");
    assert!(!script.condition_held);
    assert!(stand_ins.launched().is_empty());
}

/// A script that cannot be started fails the run with `script_could_not_start`, whatever the
/// condition (`always` included).
#[tokio::test]
async fn a_script_that_cannot_start_fails_the_run() {
    let (state, dir) = state_for_opening("script-cannot-start");
    let stand_ins = StandIns::new();
    let task = task_with(ScheduledTaskScript {
        source: ScriptSource::File {
            path: dir.join("missing").to_string_lossy().into_owned(),
            args: vec![],
        },
        condition: ScriptCondition::Always,
        timeout_seconds: DEFAULT_SCRIPT_TIMEOUT_SECONDS,
    });

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    let ScheduledRunOutcome::Failed {
        code,
        params,
        script: Some(script),
        ..
    } = &run.outcome
    else {
        panic!("{:?}", run.outcome);
    };
    assert_eq!(code, "script_could_not_start");
    assert!(!params["detail"].is_empty());
    assert!(
        matches!(&script.end, ScriptEnd::CouldNotStart { message } if message == &params["detail"])
    );
    assert!(stand_ins.launched().is_empty());
}

/// A script a signal ended has no exit code: it counts as a non-zero exit, so `exit_code_nonzero`
/// starts the session (told that a signal ended the script) and `exit_code_zero` does not.
#[cfg(unix)]
#[tokio::test]
async fn a_script_ended_by_a_signal_counts_as_a_nonzero_exit_without_a_code() {
    for (condition, starts) in [
        (ScriptCondition::ExitCodeNonzero, true),
        (ScriptCondition::ExitCodeZero, false),
    ] {
        let (state, _dir) = state_for_opening("script-signal");
        let stand_ins = StandIns::new();
        let task = task_with(inline("exec sh -c 'kill -9 $$'", condition));

        let run = run_once(
            &state,
            &task,
            ScheduledRunTrigger::RunNow,
            &stand_ins.launcher(),
        )
        .await;

        let script = script_of(&run);
        assert_eq!(
            script.end,
            ScriptEnd::Exited { code: None },
            "{condition:?}"
        );
        assert_eq!(script.condition_held, starts, "{condition:?}");
        assert_eq!(stand_ins.launched().len(), usize::from(starts));
        if starts {
            assert!(stand_ins.launched()[0]
                .2
                .as_deref()
                .unwrap()
                .contains("Exit code: none (the script was ended by a signal)"));
        }
    }
}

/// A script whose working directory is gone (the project's or the console's) cannot start.
#[tokio::test]
async fn a_script_whose_directory_is_gone_cannot_start() {
    let (state, dir) = state_for_opening("script-directory-gone");
    state
        .store
        .insert_project(&crate::protocol::Project {
            path: dir.join("gone").to_string_lossy().into_owned(),
            ..project_of("console-1", "project-1")
        })
        .unwrap();
    let project_task = ScheduledTask {
        project_id: Some("project-1".to_string()),
        ..task_with(inline("echo hi", ScriptCondition::Always))
    };
    std::fs::remove_dir_all(dir.join("workdir")).unwrap();
    let console_task = ScheduledTask {
        id: "c".to_string(),
        ..task_with(inline("echo hi", ScriptCondition::Always))
    };
    for task in [project_task, console_task] {
        let stand_ins = StandIns::new();

        let run = run_once(
            &state,
            &task,
            ScheduledRunTrigger::RunNow,
            &stand_ins.launcher(),
        )
        .await;

        let ScheduledRunOutcome::Failed {
            code,
            script: Some(script),
            ..
        } = &run.outcome
        else {
            panic!("{:?}", run.outcome);
        };
        assert_eq!(code, "script_could_not_start", "{}", task.id);
        assert!(matches!(script.end, ScriptEnd::CouldNotStart { .. }));
        assert!(stand_ins.launched().is_empty());
    }
}

/// Output that is not text is replaced, not refused, and the rest is kept.
#[tokio::test]
async fn bytes_that_are_not_text_are_replaced_in_the_kept_output() {
    let (state, _dir) = state_for_opening("script-binary-output");
    let stand_ins = StandIns::new();
    let task = task_with(inline("printf 'a\\377b'", ScriptCondition::StdoutNotEmpty));

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    assert_eq!(script_of(&run).stdout_tail, "a\u{fffd}b");
    assert!(script_of(&run).condition_held);
}

/// A task stored with a prompt that saving now refuses fails its run for the missing prompt, after
/// its script ran, which the run still records.
#[tokio::test]
async fn a_blank_stored_prompt_fails_the_run_after_the_script_with_its_outcome() {
    let (state, _dir) = state_for_opening("script-blank-prompt");
    let stand_ins = StandIns::new();
    let task = ScheduledTask {
        prompt: "\u{1} \u{2068}".to_string(),
        ..task_with(inline("echo hi", ScriptCondition::Always))
    };

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    let ScheduledRunOutcome::Failed {
        code,
        script: Some(script),
        ..
    } = &run.outcome
    else {
        panic!("{:?}", run.outcome);
    };
    assert_eq!(code, crate::protocol::error_code::FIELD_REQUIRED.as_str());
    assert_eq!(script.stdout_tail, "hi\n");
    assert!(stand_ins.launched().is_empty());
}

/// A launch that fails after the script ran its course fails the run with the launch's refusal and
/// still records what the script came to.
#[tokio::test]
async fn a_failed_launch_keeps_the_scripts_outcome() {
    let (state, _dir) = state_for_opening("script-launch-fails");
    let launcher: Launcher = Arc::new(|_| Err(anyhow::anyhow!("no agent")));
    let task = task_with(inline("echo hi", ScriptCondition::Always));

    let run = run_once(&state, &task, ScheduledRunTrigger::RunNow, &launcher).await;

    let ScheduledRunOutcome::Failed {
        script: Some(script),
        ..
    } = &run.outcome
    else {
        panic!("{:?}", run.outcome);
    };
    assert_eq!(script.stdout_tail, "hi\n");
    assert!(script.condition_held);
}

/// A task without a script behaves as before: its session is handed the prompt alone.
#[tokio::test]
async fn a_task_without_a_script_hands_the_prompt_alone() {
    let (state, _dir) = state_for_opening("script-none");
    let stand_ins = StandIns::new();
    let task = ScheduledTask {
        script: None,
        ..task_with(inline("", ScriptCondition::Always))
    };

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    assert_eq!(stand_ins.launched()[0].2.as_deref(), Some(PROMPT));
    assert!(matches!(
        run.outcome,
        ScheduledRunOutcome::Started { script: None, .. }
    ));
}

/// While a run's script executes the task is told to every client as running, and as not running
/// once it ends.
#[tokio::test]
async fn a_task_is_running_while_its_script_executes() {
    let (state, _dir) = state_for_opening("script-running");
    let stand_ins = StandIns::new();
    let task = task_with(inline("sleep 1", ScriptCondition::Never));
    state.store.insert_scheduled_task(&task).unwrap();
    let mut events = state.subscribe();

    run_scheduled_task_now(&state, "t", stand_ins.launcher()).unwrap();
    let mut seen = Vec::new();
    tokio::time::timeout(PATIENCE, async {
        loop {
            match events.recv().await.unwrap() {
                Event::ScheduledTaskUpserted { task } => seen.push(task.script_running),
                Event::ScheduledTaskRunAdded { .. } => return,
                _ => {}
            }
        }
    })
    .await
    .expect("the run was recorded");

    assert_eq!(seen.first(), Some(&true));
    assert_eq!(seen.last(), Some(&false));
    let listed = list_scheduled_tasks(&state, None).unwrap();
    let Some(Event::ScheduledTasksListed { tasks, .. }) = listed else {
        panic!("not listed");
    };
    assert!(!tasks[0].script_running);
}

/// The daemon's stop ends a running script: a scheduled run is not recorded (its occurrence is
/// kept for the next daemon), a Run now is recorded as failed with `daemon_shutting_down`.
#[tokio::test]
async fn a_daemon_stop_ends_the_script_and_refuses_the_run() {
    for (trigger, recorded) in [
        (ScheduledRunTrigger::Scheduled, false),
        (ScheduledRunTrigger::RunNow, true),
    ] {
        let (state, _dir) = state_for_opening("script-stop");
        let stand_ins = StandIns::new();
        let task = task_with(inline("sleep 60", ScriptCondition::Always));
        state.store.insert_scheduled_task(&task).unwrap();
        // The script is running once the task is shown as running.
        let running = state.clone();
        tokio::spawn(async move {
            crate::coordinator::test_support::wait_until(|| {
                running.scripts_running.is_running("t")
            })
            .await;
            running.request_shutdown();
        });

        let result = run_task(&state, &task, trigger, None, &stand_ins.launcher()).await;

        assert!(stand_ins.launched().is_empty());
        match (recorded, result) {
            (false, Err(NotRecorded::Stopping)) => {
                assert!(state
                    .store
                    .list_scheduled_task_runs("t")
                    .unwrap()
                    .is_empty())
            }
            (true, Ok(run)) => assert!(matches!(
                &run.outcome,
                ScheduledRunOutcome::Failed { code, script: None, .. } if code == "daemon_shutting_down"
            )),
            (_, other) => panic!("{trigger:?}: {other:?}"),
        }
    }
}

/// A path with a directory part is taken from the task's working directory, an absolute one is used
/// as it is, and a bare name is looked up on `PATH`.
#[test]
fn a_file_path_is_resolved_against_the_working_directory_unless_bare_or_absolute() {
    let directory = Path::new("/work/project");
    for (path, resolved) in [
        ("./check.sh", "/work/project/./check.sh"),
        ("bin/check", "/work/project/bin/check"),
        ("/usr/bin/check", "/usr/bin/check"),
        ("make", "make"),
        // Only a leading `~/` is home; another user's `~name` is a relative name.
        ("~name/check", "/work/project/~name/check"),
    ] {
        assert_eq!(script::file_to_run(path, directory), Path::new(resolved));
    }
}

/// A leading `~/` is the home directory, as a shell writes it.
#[test]
fn a_file_path_under_the_home_directory_is_expanded() {
    let home = crate::paths::home_dir();
    assert_eq!(
        script::file_to_run("~/bin/check", Path::new("/work/project")),
        home.join("bin/check")
    );
}

/// A relative file path runs the file of the working directory, whatever directory the daemon is in.
#[tokio::test]
async fn a_relative_file_runs_from_the_working_directory() {
    use std::os::unix::fs::PermissionsExt;
    let (state, dir) = state_for_opening("script-relative");
    let file = dir.join("workdir").join("check.sh");
    std::fs::write(&file, "#!/bin/sh\necho from-workdir\n").unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    let stand_ins = StandIns::new();
    let task = task_with(ScheduledTaskScript {
        source: ScriptSource::File {
            path: "./check.sh".to_string(),
            args: vec![],
        },
        condition: ScriptCondition::Never,
        timeout_seconds: DEFAULT_SCRIPT_TIMEOUT_SECONDS,
    });
    let task = ScheduledTask {
        prompt: String::new(),
        ..task
    };

    let run = run_once(
        &state,
        &task,
        ScheduledRunTrigger::RunNow,
        &stand_ins.launcher(),
    )
    .await;

    assert_eq!(script_of(&run).stdout_tail, "from-workdir\n");
}

/// The task as the run's script left it is what starts the session: an edit made while the script
/// ran is what the session is started with.
#[tokio::test]
async fn a_task_edited_while_its_script_runs_starts_its_session_as_edited() {
    let (state, dir) = state_for_opening("script-edited");
    let go = dir.join("go");
    let text = format!("while [ ! -f '{}' ]; do sleep 0.05; done", go.display());
    let task = task_with(inline(&text, ScriptCondition::Always));
    state.store.insert_scheduled_task(&task).unwrap();
    let stand_ins = StandIns::new();
    let run = {
        let (state, task, launcher) = (state.clone(), task.clone(), stand_ins.launcher());
        tokio::spawn(async move {
            run_task(&state, &task, ScheduledRunTrigger::RunNow, None, &launcher).await
        })
    };
    crate::coordinator::test_support::wait_until(|| state.scripts_running.is_running("t")).await;

    let read = state.store.require_scheduled_task("t").unwrap();
    let edited = ScheduledTask {
        prompt: "Edited prompt".to_string(),
        ..read.clone()
    };
    state
        .store
        .edit_scheduled_task(&edited, &read, |_| None)
        .unwrap();
    std::fs::write(&go, "").unwrap();
    let run = tokio::time::timeout(PATIENCE, run)
        .await
        .expect("the run ended once the script could")
        .unwrap()
        .expect("recorded");

    assert!(matches!(run.outcome, ScheduledRunOutcome::Started { .. }));
    let handed = stand_ins.launched()[0].2.clone().unwrap();
    assert!(
        handed.starts_with("Edited prompt\n\n--- Result of the script"),
        "{handed}"
    );
}

/// A task deleted while its script runs starts no session and records no run.
#[tokio::test]
async fn a_task_deleted_while_its_script_runs_starts_nothing_and_records_no_run() {
    let (state, dir) = state_for_opening("script-deleted");
    let go = dir.join("go");
    let text = format!("while [ ! -f '{}' ]; do sleep 0.05; done", go.display());
    let task = task_with(inline(&text, ScriptCondition::Always));
    state.store.insert_scheduled_task(&task).unwrap();
    let stand_ins = StandIns::new();
    let run = {
        let (state, task, launcher) = (state.clone(), task.clone(), stand_ins.launcher());
        tokio::spawn(async move {
            run_task(&state, &task, ScheduledRunTrigger::RunNow, None, &launcher).await
        })
    };
    crate::coordinator::test_support::wait_until(|| state.scripts_running.is_running("t")).await;

    delete_scheduled_task(&state, "t").unwrap();
    std::fs::write(&go, "").unwrap();

    let ended = tokio::time::timeout(PATIENCE, run)
        .await
        .expect("the run ended once the script could")
        .unwrap();
    assert!(matches!(ended, Err(NotRecorded::TaskGone)));
    assert!(stand_ins.launched().is_empty());
    assert!(!state.scripts_running.is_running("t"));
}
