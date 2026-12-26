//! A task's script step on Windows, run for real: script text through PowerShell (the host's
//! script shell, which a test does not pin), a file that is a program started directly, and a
//! script past its timeout ended with the whole tree of processes it started. What does not
//! differ between hosts is covered by `script_tests`.

use super::runs::Launcher;
use super::script_test_support::{inline, run_once, script_of, task_with};
use super::*;
use crate::coordinator::test_support::{project_of, state_for_opening};
use crate::protocol::{
    AgentId, ScheduledRunOutcome, ScheduledRunTrigger, ScriptCondition, ScriptEnd, ScriptSource,
    DEFAULT_SCRIPT_TIMEOUT_SECONDS,
};
use crate::test_support::{assert_stops_running, KillOnDrop, PATIENCE};
use std::path::Path;
use std::time::Instant;

/// A launcher for runs whose script decides that no session starts, or fails first.
fn no_launch() -> Launcher {
    Arc::new(|_| Err(anyhow::anyhow!("this test starts no session")))
}

fn canonical(path: impl AsRef<Path>) -> std::path::PathBuf {
    crate::hostfs::canonical(path.as_ref()).unwrap()
}

/// Script text of several lines runs through PowerShell in the workspace's directory for a workspace
/// task and in the project's for a project task, with the variables naming the run (the project's
/// directory only for a project task); its exit code and both output tails are recorded.
#[tokio::test]
async fn script_text_runs_through_powershell_in_the_tasks_directory_with_the_runs_variables() {
    let (state, dir) = state_for_opening("script-windows-environment");
    let report = "Write-Output (Get-Location).ProviderPath\n\
                  Write-Output \"task=$env:OCTOBOARD_TASK_ID\"\n\
                  Write-Output \"trigger=$env:OCTOBOARD_TRIGGER\"\n\
                  Write-Output \"run=$env:OCTOBOARD_RUN_ID\"\n\
                  Write-Output \"project=$([int](Test-Path Env:OCTOBOARD_PROJECT_DIR))\"\n\
                  Write-Output \"project_dir=$env:OCTOBOARD_PROJECT_DIR\"\n\
                  [Console]::Error.WriteLine('broke')\n\
                  exit 3";
    let workspace_task = ScheduledTask {
        prompt: String::new(),
        ..task_with(inline(report, ScriptCondition::Never))
    };

    let run = run_once(
        &state,
        &workspace_task,
        ScheduledRunTrigger::CatchUp,
        &no_launch(),
    )
    .await;

    let script = script_of(&run);
    assert_eq!(
        script.end,
        ScriptEnd::Exited { code: Some(3) },
        "{script:?}"
    );
    assert_eq!(script.stderr_tail.trim_end(), "broke");
    let lines: Vec<&str> = script.stdout_tail.lines().collect();
    assert_eq!(lines.len(), 6, "{lines:?}");
    assert_eq!(canonical(lines[0]), canonical(dir.join("workdir")));
    assert_eq!(
        lines[1..],
        [
            "task=t",
            "trigger=catch_up",
            format!("run={}", run.id).as_str(),
            "project=0",
            "project_dir=",
        ]
    );

    let project_dir = dir.join("project");
    std::fs::create_dir(&project_dir).unwrap();
    state
        .store
        .insert_project(&crate::protocol::Project {
            path: project_dir.to_string_lossy().into_owned(),
            ..project_of("workspace-1", "project-1")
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
        &no_launch(),
    )
    .await;

    let lines: Vec<&str> = script_of(&run).stdout_tail.lines().collect();
    assert_eq!(lines.len(), 6, "{lines:?}");
    assert_eq!(canonical(lines[0]), canonical(&project_dir));
    assert_eq!(&lines[1..3], ["task=p", "trigger=run_now"]);
    assert_eq!(lines[4], "project=1");
    let named = lines[5]
        .strip_prefix("project_dir=")
        .expect("the project's directory");
    assert_eq!(canonical(named), canonical(&project_dir));
}

/// Double quotes in script text, backslashes before them included, reach PowerShell as written.
#[tokio::test]
async fn double_quotes_in_script_text_reach_powershell_intact() {
    let (state, _dir) = state_for_opening("script-windows-quotes");
    let task = task_with(inline(
        r#"$a = "x ""y"" z"; Write-Output $a; Write-Output '"quoted" word'; Write-Output 'back\"slash'"#,
        ScriptCondition::Never,
    ));

    let run = run_once(&state, &task, ScheduledRunTrigger::RunNow, &no_launch()).await;

    let script = script_of(&run);
    assert_eq!(
        script.end,
        ScriptEnd::Exited { code: Some(0) },
        "{script:?}"
    );
    assert_eq!(
        script.stdout_tail.lines().collect::<Vec<_>>(),
        [r#"x "y" z"#, r#""quoted" word"#, r#"back\"slash"#]
    );
}

/// A script still running at its timeout is ended with the program it started, which held its
/// output, and fails the run with `script_timed_out`, recording what it had written.
#[tokio::test]
async fn a_script_past_its_timeout_is_ended_with_the_processes_it_started() {
    // A timeout long enough for PowerShell to start the child and record the pids, short enough to
    // run out; a run killed before it recorded them tested nothing, and is run again.
    const TIMEOUT_SECONDS: u32 = 3;
    let deadline = Instant::now() + PATIENCE;
    let (run, pids) = loop {
        let (state, dir) = state_for_opening("script-windows-timeout");
        let (staging, pid_file) = (dir.join("pids.tmp"), dir.join("pids"));
        let text = format!(
            "Write-Output begun\n\
             $child = Start-Process -FilePath ping.exe -ArgumentList '-n','300','127.0.0.1' \
             -NoNewWindow -PassThru\n\
             Set-Content -LiteralPath '{staging}' -Value \"$PID,$($child.Id)\"\n\
             Move-Item -LiteralPath '{staging}' -Destination '{pid_file}'\n\
             Start-Sleep -Seconds 300",
            staging = staging.display(),
            pid_file = pid_file.display(),
        );
        let task = task_with(ScheduledTaskScript {
            timeout_seconds: TIMEOUT_SECONDS,
            ..inline(&text, ScriptCondition::Always)
        });

        let run = run_once(&state, &task, ScheduledRunTrigger::RunNow, &no_launch()).await;

        if let Ok(recorded) = std::fs::read_to_string(&pid_file) {
            let pids: Vec<i32> = recorded
                .trim()
                .split(',')
                .map(|pid| pid.parse().expect("a pid"))
                .collect();
            break (run, pids);
        }
        assert!(
            Instant::now() < deadline,
            "the script was ended before it recorded its pids, again and again"
        );
    };
    let mut guard = KillOnDrop(pids.clone());

    let ScheduledRunOutcome::Failed {
        code,
        script: Some(script),
        ..
    } = &run.outcome
    else {
        panic!("{:?}", run.outcome);
    };
    assert_eq!(code, "script_timed_out");
    assert_eq!(script.end, ScriptEnd::TimedOut);
    assert!(script.stdout_tail.starts_with("begun"), "{script:?}");
    for &pid in &pids {
        assert_stops_running(pid);
    }
    guard.0.clear();
}

/// A file that is a program runs directly with its arguments, an argument holding a space kept
/// whole; a bare name is found on the environment's `PATH`.
#[tokio::test]
async fn a_program_file_runs_directly_with_its_arguments() {
    let (state, dir) = state_for_opening("script-windows-program");
    crate::test_support::fake_agent(&dir, "check", "echo \"$1-$2\"\nexit 4\n");
    let file = |path: String, args: &[&str]| {
        task_with(ScheduledTaskScript {
            source: ScriptSource::File {
                path,
                args: args.iter().map(|arg| arg.to_string()).collect(),
            },
            condition: ScriptCondition::Never,
            timeout_seconds: DEFAULT_SCRIPT_TIMEOUT_SECONDS,
        })
    };

    let program = file(
        dir.join("check.exe").to_string_lossy().into_owned(),
        &["a b", "c"],
    );
    let run = run_once(&state, &program, ScheduledRunTrigger::RunNow, &no_launch()).await;
    let script = script_of(&run);
    assert_eq!(
        script.end,
        ScriptEnd::Exited { code: Some(4) },
        "{script:?}"
    );
    assert_eq!(script.stdout_tail, "a b-c\n");

    let bare = ScheduledTask {
        id: "bare".to_string(),
        ..file(
            "cmd.exe".to_string(),
            &["/d", "/c", "echo", "hello&", "exit", "5"],
        )
    };
    let run = run_once(&state, &bare, ScheduledRunTrigger::RunNow, &no_launch()).await;
    let script = script_of(&run);
    assert_eq!(
        script.end,
        ScriptEnd::Exited { code: Some(5) },
        "{script:?}"
    );
    assert_eq!(script.stdout_tail.trim_end(), "hello");
}

/// A PowerShell script file is not a program: the run fails with `script_could_not_start`.
#[tokio::test]
async fn a_powershell_file_cannot_start() {
    let (state, dir) = state_for_opening("script-windows-ps1");
    let file = dir.join("check.ps1");
    std::fs::write(&file, "Write-Output hi\n").unwrap();
    let task = task_with(ScheduledTaskScript {
        source: ScriptSource::File {
            path: file.to_string_lossy().into_owned(),
            args: vec![],
        },
        condition: ScriptCondition::Always,
        timeout_seconds: DEFAULT_SCRIPT_TIMEOUT_SECONDS,
    });

    let run = run_once(&state, &task, ScheduledRunTrigger::RunNow, &no_launch()).await;

    let ScheduledRunOutcome::Failed {
        code,
        script: Some(script),
        ..
    } = &run.outcome
    else {
        panic!("{:?}", run.outcome);
    };
    assert_eq!(code, "script_could_not_start");
    assert!(
        matches!(script.end, ScriptEnd::CouldNotStart { .. }),
        "{script:?}"
    );
}

/// An agent whose `PATH` entry is a batch shim, as GitHub Copilot CLI's npm install is
/// (`copilot.cmd`), is started through it for a run whose script hands its session the result
/// block, a prompt longer than `cmd` takes on one command line included; and that first task,
/// lines and all, reaches the agent whole, as the session's first message.
#[tokio::test(flavor = "multi_thread")]
async fn a_run_through_a_batch_shim_hands_its_session_the_whole_result_block() {
    use crate::test_support::fixture::Steps;
    let (state, dir) = state_for_opening("script-windows-batch-shim");
    let bin = dir.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let heard = dir.join("heard");
    let binary = AgentId::TEST.descriptor().binary;
    let program = format!("{binary}-program");
    let env = crate::test_support::fake_native_agent(
        &bin,
        &program,
        Steps::new().raw_input().record_input(&heard),
    );
    std::fs::write(
        bin.join(format!("{binary}.cmd")),
        format!("@\"%~dp0{program}.exe\" %*\r\n"),
    )
    .unwrap();
    let launcher: Launcher = Arc::new(move |mut request: crate::session::term::LaunchRequest| {
        request.preresolved_shell_env = Some(crate::env_shell::LaunchEnv::captured(env.clone()));
        crate::session::term::launch(request)
    });
    let prompt = format!("Check the build {}", "x".repeat(9_000));
    let mut task = ScheduledTask {
        prompt: prompt.clone(),
        ..task_with(inline("Write-Output hello", ScriptCondition::Always))
    };
    task.launch.agent = Some(AgentId::TEST);

    let run = run_once(&state, &task, ScheduledRunTrigger::RunNow, &launcher).await;

    let ScheduledRunOutcome::Started {
        session,
        script: Some(script),
        ..
    } = &run.outcome
    else {
        panic!("{:?}", run.outcome);
    };
    let expected = crate::messaging::script_result::prompt_with_result(&prompt, script);
    let lines: Vec<String> = expected
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect();
    assert!(lines.len() > 1, "{expected}");
    // The stand-in runs no hook, so its messages are held until the hook fallback lets them
    // through.
    let record = heard.clone();
    let whole =
        crate::test_support::within(crate::session::trust::HOOK_FALLBACK + PATIENCE, move || {
            let text =
                String::from_utf8_lossy(&std::fs::read(&record).unwrap_or_default()).into_owned();
            lines.iter().all(|line| text.contains(line.as_str()))
        })
        .await;
    let text = String::from_utf8_lossy(&std::fs::read(&heard).unwrap_or_default()).into_owned();
    crate::coordinator::lifecycle::archive_session(&state, session).ok();
    assert!(whole, "expected:\n{expected}\nheard:\n{text}");
}
