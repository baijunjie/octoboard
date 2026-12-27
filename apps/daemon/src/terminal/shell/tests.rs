use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use tokio::sync::broadcast;

use super::{
    close, close_all, close_all_ending, create, rename, shell_environment, start_size, Owner,
    ShellMeta, ShellProcess, Target,
};
use crate::protocol::{error_code, Event, Request, ShellTerminal, ShellTerminalState};
use crate::state::AppState;
use crate::terminal::display::{DisplayFacts, DisplaySeed};
use crate::terminal::pty::{self, PtyCore};
use crate::test_support::code_of;
use crate::test_support::{
    app_state, assert_gone_by, git, insert_project, is_running, repo_with, typed, within,
    workspace, ScratchDir, PATIENCE,
};

/// Makes `state` run no `git`: no test here reads a worktree but the one that names one.
fn without_git(state: &AppState) {
    state.host_tools.replace(crate::host_tools::Tools {
        git: || anyhow::bail!("this test runs no git"),
        ..state.host_tools.get()
    });
}

/// A state holding project `p1` of workspace `workspace-1`, at a directory of its own.
fn with_project(label: &str) -> (Arc<AppState>, ScratchDir, ScratchDir) {
    let (state, dir) = app_state(label);
    without_git(&state);
    state.store.insert_workspace(&workspace(&dir)).unwrap();
    let project = ScratchDir::new(&format!("{label}-project"));
    insert_project(&state, &project);
    (state, dir, project)
}

/// Adds project `id` at `path` to workspace `workspace_id`.
fn add_project(state: &AppState, id: &str, workspace_id: &str, path: &std::path::Path) {
    let project = serde_json::from_value(serde_json::json!({
        "id": id, "workspace_id": workspace_id, "host_id": crate::store::LOCAL_HOST_ID,
        "name": id, "path": path, "source": "local",
        "trust_consent": false, "pinned": false, "tags": [],
    }))
    .unwrap();
    state.store.insert_project(&project).unwrap();
}

async fn request(state: &Arc<AppState>, json: &str) -> anyhow::Result<Option<Event>> {
    let request: Request = serde_json::from_str(json).expect(json);
    crate::coordinator::handle(state, request.id, request.body).await
}

/// Starts a terminal for `project` in its directory, at the size every terminal starts at without a grid asked for.
async fn start(state: &Arc<AppState>, project: &str) -> anyhow::Result<ShellTerminal> {
    start_in(state, project, None, "").await
}

/// [`start`] in `worktree`'s place of the project, below it in the wire `path` when that is not empty.
async fn start_in(
    state: &Arc<AppState>,
    project: &str,
    worktree: Option<String>,
    path: &str,
) -> anyhow::Result<ShellTerminal> {
    create(
        state,
        Target::Project {
            project: project.to_string(),
            worktree,
            path: path.to_string(),
        },
        pty::INITIAL_SIZE,
    )
    .await
}

/// [`start`] for `workspace`, in the home directory.
async fn start_workspace(state: &Arc<AppState>, workspace: &str) -> anyhow::Result<ShellTerminal> {
    create(
        state,
        Target::Workspace(workspace.to_string()),
        pty::INITIAL_SIZE,
    )
    .await
}

fn process(state: &AppState, terminal: &ShellTerminal) -> Arc<ShellProcess> {
    state
        .shell_terminals
        .process(&terminal.id)
        .expect("the terminal is held")
}

/// Waits for the terminal's output to hold `needle`, and returns it as it then stands.
async fn output_containing(process: &Arc<ShellProcess>, needle: &str) -> String {
    let (process, needle) = (process.clone(), needle.to_string());
    let found = {
        let (process, needle) = (process.clone(), needle.clone());
        within(PATIENCE, move || screen(&process).contains(&needle)).await
    };
    let output = screen(&process);
    assert!(found, "{needle:?} never appeared in {output:?}");
    output
}

fn screen(pty: &PtyCore) -> String {
    String::from_utf8_lossy(&pty.recent_output(64 * 1024)).into_owned()
}

/// Waits for terminal `id`'s record to satisfy `holds`, and returns it.
async fn record_where(
    state: &Arc<AppState>,
    id: &str,
    holds: impl Fn(&ShellTerminal) -> bool + Send + 'static,
) -> ShellTerminal {
    let current = {
        let (state, id) = (state.clone(), id.to_string());
        move || {
            state
                .shell_terminals
                .list()
                .into_iter()
                .find(|record| record.id == id)
        }
    };
    let met = {
        let current = current.clone();
        within(PATIENCE, move || {
            current().is_some_and(|record| holds(&record))
        })
        .await
    };
    let record = current();
    assert!(met, "the record never got there: {record:?}");
    record.unwrap()
}

/// A command that runs a program in the foreground for about `seconds`: `sleep`, or in PowerShell
/// `ping` (`Start-Sleep` is the shell's own and starts no process), started on the shell's console
/// and waited for, where `&` can give it a console of its own and not wait: Windows PowerShell
/// does when its console's window is hidden, as a pseudoconsole's is to it.
fn sleeping(seconds: u32) -> String {
    if cfg!(windows) {
        format!(
            "Start-Process -NoNewWindow -Wait -FilePath \
             \"$([Environment]::SystemDirectory)\\PING.EXE\" -ArgumentList '-n','{}','127.0.0.1'",
            seconds + 1
        )
    } else {
        format!("sleep {seconds}")
    }
}

/// The name a shell terminal shows before its shell sets a title: its shell's file name.
fn shell_name() -> String {
    if cfg!(windows) {
        let program = (crate::test_support::host_tools().shell)().program;
        program.file_name().unwrap().to_string_lossy().into_owned()
    } else {
        "bash".to_string()
    }
}

/// `path` as the daemon names a folder it resolved: the real path, in the plain form on Windows.
fn canonical(path: &std::path::Path) -> std::path::PathBuf {
    crate::platform::names::canonical(path).unwrap()
}

/// The shell-terminal events broadcast so far, in order.
fn shell_events(events: &mut broadcast::Receiver<Event>) -> Vec<Event> {
    let mut seen = Vec::new();
    while let Ok(event) = events.try_recv() {
        if matches!(
            event,
            Event::ShellTerminalUpserted { .. } | Event::ShellTerminalDeleted { .. }
        ) {
            seen.push(event);
        }
    }
    seen
}

#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_runs_a_shell_in_its_project_that_takes_input_and_ends_when_closed() {
    let (state, _dir, project) = with_project("shell-lifecycle");
    let mut events = state.subscribe();

    let created = start(&state, "p1").await.unwrap();
    let canonical = canonical(&project);
    assert_eq!(created.project_id.as_deref(), Some("p1"));
    assert_eq!(created.workspace_id, None);
    assert_eq!(created.worktree, None);
    assert_eq!(created.cwd, canonical.to_string_lossy());
    assert_eq!(
        created.title,
        shell_name(),
        "before the shell sets one, its name"
    );
    assert_eq!(created.state, ShellTerminalState::Running);
    assert!(matches!(
        shell_events(&mut events).first(),
        Some(Event::ShellTerminalUpserted { shell_terminal }) if shell_terminal.id == created.id
    ));
    let shell = process(&state, &created);
    let pid = shell.pid;
    assert!(crate::platform::proc::crash::is_registered(
        crate::platform::proc::ProcessId(pid)
    ));

    shell
        .write(&typed("pwd; echo $((6*7))", "(Get-Location).Path; 6*7"))
        .unwrap();
    let output = output_containing(&shell, "42").await;
    assert!(output.contains(&*canonical.to_string_lossy()), "{output}");

    shell.resize(100, 40).unwrap();
    shell
        .write(&typed(
            "stty size",
            "\"$($Host.UI.RawUI.WindowSize.Height) $($Host.UI.RawUI.WindowSize.Width)\"",
        ))
        .unwrap();
    output_containing(&shell, "40 100").await;

    // A client attaching again is given what scrolled past before it came.
    let replay = shell.attach(10_000).opening;
    let replay = String::from_utf8_lossy(&replay);
    assert!(
        replay.contains("42") && replay.contains("40 100"),
        "{replay}"
    );

    close(&state, &created.id).await.unwrap();
    assert!(state.shell_terminals.list().is_empty());
    assert!(shell_events(&mut events).iter().any(
        |event| matches!(event, Event::ShellTerminalDeleted { shell_terminal } if *shell_terminal == created.id)
    ));
    assert_gone_by(pid as i32, Instant::now() + PATIENCE);
    assert!(!crate::platform::proc::crash::is_registered(
        crate::platform::proc::ProcessId(pid)
    ));
    let again = close(&state, &created.id).await.unwrap_err();
    assert_eq!(code_of(&again), error_code::UNKNOWN_SHELL_TERMINAL);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_display_a_client_reports_on_a_shell_becomes_the_daemons_fallback_for_every_terminal() {
    let (state, _dir, _project) = with_project("shell-display-fallback");
    let before = DisplaySeed::new(state.display_fallback.clone(), None).fallback();
    assert!(before.dark(), "no report yet: the dark theme");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);
    let attached = shell.attach(0);
    let client = attached.answering.as_ref().expect("a live client").client;
    let light = DisplayFacts::reported("#383a42", "#fafafa", "#808080", Some((9, 20))).unwrap();
    shell.report_display(client, light);

    let after = DisplaySeed::new(state.display_fallback.clone(), None).fallback();
    assert!(!after.dark(), "the reported colours are the daemon's last");
    assert_eq!(after.background, light.background);
    assert_eq!(after.cell, DisplayFacts::default().cell, "never the cell");
    close(&state, &created.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_title_follows_the_shell_until_the_terminal_is_renamed() {
    let (state, _dir, _project) = with_project("shell-title");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);

    shell
        .write(&typed(
            "printf '\\033]2;from the shell\\007'",
            "[Console]::Write([char]27 + ']2;from the shell' + [char]7)",
        ))
        .unwrap();
    record_where(&state, &created.id, |record| {
        record.title == "from the shell"
    })
    .await;

    let blank = request(
        &state,
        &format!(
            r#"{{"type":"rename_shell_terminal","shell_terminal":"{}","title":"  "}}"#,
            created.id
        ),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&blank), error_code::FIELD_REQUIRED);
    request(
        &state,
        &format!(
            r#"{{"type":"rename_shell_terminal","shell_terminal":"{}","title":" Mine "}}"#,
            created.id
        ),
    )
    .await
    .unwrap();
    let renamed = record_where(&state, &created.id, |record| record.renamed).await;
    assert_eq!(renamed.title, "Mine");

    shell
        .write(&typed(
            "printf '\\033]2;later\\007'; echo after-the-title",
            "[Console]::Write([char]27 + ']2;later' + [char]7); 'after-the-title'",
        ))
        .unwrap();
    output_containing(&shell, "after-the-title\r\n").await;
    let kept = record_where(&state, &created.id, |_| true).await;
    assert_eq!(kept.title, "Mine");

    let unknown = rename(&state, "no-such-terminal", "x".to_string()).unwrap_err();
    assert_eq!(code_of(&unknown), error_code::UNKNOWN_SHELL_TERMINAL);
    close(&state, &created.id).await.unwrap();
}

/// A title the console host gives a console of its own accord, as the bundled host passes on the
/// one of the console it was started from (an elevated PowerShell's on a CI runner), is not the
/// shell's: it resets the title to the shell's name, as cmd.exe setting the console's title back
/// once a command ends gives up its own.
#[tokio::test(flavor = "multi_thread")]
async fn a_title_the_console_host_gives_is_not_the_shells() {
    let (state, _dir, _project) = with_project("shell-title-host");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);
    shell
        .write(&typed(
            "printf '\\033]2;from the shell\\007'",
            "[Console]::Write([char]27 + ']2;from the shell' + [char]7)",
        ))
        .unwrap();
    record_where(&state, &created.id, |record| {
        record.title == "from the shell"
    })
    .await;

    shell
        .write(&typed(
            r"printf '\033]2;Administrator: C:\\Windows\\System32\\cmd.exe\007'; echo after-the-host-$((40+2))",
            r#"[Console]::Write([char]27 + ']2;Administrator: C:\Windows\System32\cmd.exe' + [char]7); "after-the-host-$(40+2)""#,
        ))
        .unwrap();
    // Printed only once the command ran: the echo of the command line has the sum unworked.
    output_containing(&shell, "after-the-host-42\r\n").await;
    record_where(&state, &created.id, |record| record.title == shell_name()).await;
    close(&state, &created.id).await.unwrap();
}

/// Read off the parsed screen's titles, as a host that renders what the program draws has them
/// read, the shell's own title still names the terminal.
#[tokio::test(flavor = "multi_thread")]
async fn the_title_follows_the_shell_off_the_parsed_screen() {
    let (state, _dir, _project) = with_project("shell-title-rendered");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);
    shell.read_as_rendered();

    shell
        .write(&typed(
            "printf '\\033]2;from the parsed screen\\007'",
            "[Console]::Write([char]27 + ']2;from the parsed screen' + [char]7)",
        ))
        .unwrap();
    record_where(&state, &created.id, |record| {
        record.title == "from the parsed screen"
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_is_busy_while_it_runs_something_in_the_foreground() {
    let (state, _dir, _project) = with_project("shell-busy");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);

    shell.write(&typed(&sleeping(30), &sleeping(30))).unwrap();
    record_where(&state, &created.id, |record| record.busy).await;
    shell.write(b"\x03").unwrap();
    record_where(&state, &created.id, |record| !record.busy).await;

    close(&state, &created.id).await.unwrap();
}

/// A stop is asked about what a shell runs as it is now, not as the watcher last saw it: a command
/// started since that look holds the stop up, and one ended since holds it up no longer.
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_check_reads_whether_a_shell_is_busy_at_the_moment_it_is_asked() {
    let (state, _dir, _project) = with_project("shell-stop-busy-now");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);
    let stop_holders = |state: &Arc<AppState>| {
        let state = state.clone();
        tokio::task::spawn_blocking(move || {
            crate::coordinator::stop_check::stop_impact(&state)
                .unwrap()
                .shell_terminals
                .into_iter()
                .map(|terminal| terminal.id)
                .collect::<Vec<_>>()
        })
    };
    let busy_now = |shell: &Arc<ShellProcess>, busy: bool| {
        let shell = shell.clone();
        within(PATIENCE, move || super::busy::is_busy(&shell) == busy)
    };

    shell.write(&typed(&sleeping(30), &sleeping(30))).unwrap();
    assert!(busy_now(&shell, true).await, "the command never ran");
    // The record as the watcher saw it before the command started.
    super::update(&state, &created.id, |record| record.busy = false);
    assert_eq!(
        stop_holders(&state).await.unwrap(),
        std::slice::from_ref(&created.id)
    );
    assert!(state.shell_terminals.list()[0].busy, "the reading is kept");

    shell.write(b"\x03").unwrap();
    assert!(busy_now(&shell, false).await, "the command never ended");
    super::update(&state, &created.id, |record| record.busy = true);
    assert!(stop_holders(&state).await.unwrap().is_empty());

    close(&state, &created.id).await.unwrap();
}

// Unix only: where the terminal cannot name its foreground job, as on Windows, the shell is busy
// while its job lists any process besides the shell and the console hosts, wherever that process's
// streams go (`busy`), which `a_background_process_keeps_a_shell_busy_until_it_ends` tests.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_background_child_off_the_terminal_does_not_make_a_shell_busy() {
    let (state, _dir, _project) = with_project("shell-detached-child");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);

    // A helper the prompt keeps (a git status daemon) has its streams off the terminal, so the
    // shell stays idle with it running; a second job that keeps the terminal makes it busy, and
    // idle again once that one is gone while the helper still runs.
    shell
        .write(b"sleep 30 </dev/null >/dev/null 2>&1 &\r")
        .unwrap();
    shell.write(b"sleep 31 &\r").unwrap();
    record_where(&state, &created.id, |record| record.busy).await;
    shell.write(b"kill %2\r").unwrap();
    record_where(&state, &created.id, |record| !record.busy).await;

    shell.write(b"kill %1\r").unwrap();
    close(&state, &created.id).await.unwrap();
}

/// Where the terminal cannot name its foreground job, a process the shell started in the
/// background keeps it busy until it ends, though its streams are off the terminal: the shell's job
/// lists it, beside the shell and the console host of its hidden console.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_background_process_keeps_a_shell_busy_until_it_ends() {
    let (state, _dir, _project) = with_project("shell-background");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);

    shell
        .write(
            b"$job = Start-Process -WindowStyle Hidden -PassThru -FilePath \
              \"$([Environment]::SystemDirectory)\\PING.EXE\" -ArgumentList '-n','31','127.0.0.1'\r",
        )
        .unwrap();
    record_where(&state, &created.id, |record| record.busy).await;
    shell.write(b"Stop-Process -Id $job.Id\r").unwrap();
    record_where(&state, &created.id, |record| !record.busy).await;

    close(&state, &created.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_that_exits_leaves_its_terminal_exited_with_its_output_until_closed() {
    let (state, _dir, _project) = with_project("shell-exit");
    let grant = octoboard_direct::CancellationToken::new();
    let paired = state.for_grant(grant.clone());
    let created = start(&paired, "p1").await.unwrap();
    assert!(paired.owns_job());
    grant.cancel();
    let shell = process(&state, &created);
    let attached = shell.attach(0);
    let client = attached.answering.as_ref().expect("a live client").client;
    let wake = attached.live.clone().expect("a live client");

    shell
        .write(&typed(
            "echo last-words; sleep 30 &",
            "'last-words'; Start-Process -NoNewWindow -FilePath \
             \"$([Environment]::SystemDirectory)\\PING.EXE\" -ArgumentList '-n','31','127.0.0.1'",
        ))
        .unwrap();
    record_where(&state, &created.id, |record| record.busy).await;
    shell.write(b"exit\r").unwrap();
    let exited = record_where(&state, &created.id, |record| {
        record.state == ShellTerminalState::Exited
    })
    .await;
    assert!(!exited.busy, "an exited shell runs nothing");

    // The client attached before the exit is let go once the output has reached it.
    let ended = tokio::time::timeout(PATIENCE, async {
        loop {
            match shell.take_output(client) {
                crate::terminal::fan::Delivery::Send(frames) => {
                    let sent: usize = frames.iter().map(|frame| frame.bytes()).sum();
                    shell.acknowledge(client, sent as u64);
                }
                crate::terminal::fan::Delivery::Wait => wake.notified().await,
                crate::terminal::fan::Delivery::Over => break,
            }
        }
    })
    .await;
    assert!(ended.is_ok(), "the attached client was never let go");

    let crate::terminal::fan::Attached {
        opening: paint,
        live,
        ..
    } = shell.attach(0);
    assert!(paint.starts_with(b"\x1bc"), "an exited shell is painted");
    assert!(String::from_utf8_lossy(&paint).contains("last-words"));
    assert!(live.is_none(), "an exited shell's paint is all there is");

    close(&state, &created.id).await.unwrap();
    assert!(state.shell_terminals.list().is_empty());
}

/// The watcher polls the shell off the async runtime: the poll that finds the shell gone runs its
/// exit cleanup, which the runtime's other tasks must not wait behind. The runtime here has one
/// thread, which the test's own task and the watcher share; a watcher that ran the cleanup on it
/// would leave the hook waiting for a release the test task could never give.
#[tokio::test]
async fn the_exit_cleanup_of_a_shell_runs_off_the_runtime() {
    let (state, dir, _project) = with_project("shell-exit-cleanup-off-runtime");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);
    // Before the watcher's first poll, which comes after this task next yields.
    let hook = crate::test_support::HeldExitHook::install(&shell, &dir);

    shell.write(b"exit\r").unwrap();
    hook.release_once_entered().await;
    record_where(&state, &created.id, |record| {
        record.state == ShellTerminalState::Exited
    })
    .await;
    assert!(hook.was_released(), "the runtime waited on the exit hook");

    close(&state, &created.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_a_project_or_its_workspace_ends_its_terminals_and_no_other() {
    let (state, dir, _project) = with_project("shell-removal");
    let mut second = workspace(&dir);
    second.id = "workspace-2".to_string();
    second.workdir = dir.join("workdir-2").to_string_lossy().into_owned();
    state.store.insert_workspace(&second).unwrap();
    let other = ScratchDir::new("shell-removal-other");
    add_project(&state, "p2", "workspace-2", &other);

    let removed = start(&state, "p1").await.unwrap();
    let kept = start(&state, "p2").await.unwrap();
    let (removed_pid, kept_pid) = (process(&state, &removed).pid, process(&state, &kept).pid);

    request(&state, r#"{"type":"delete_project","project":"p1"}"#)
        .await
        .unwrap();
    let left: Vec<String> = state
        .shell_terminals
        .list()
        .into_iter()
        .map(|record| record.id)
        .collect();
    assert_eq!(left, std::slice::from_ref(&kept.id));
    assert_gone_by(removed_pid as i32, Instant::now() + PATIENCE);

    request(
        &state,
        r#"{"type":"delete_workspace","workspace":"workspace-2"}"#,
    )
    .await
    .unwrap();
    assert!(state.shell_terminals.list().is_empty());
    assert_gone_by(kept_pid as i32, Instant::now() + PATIENCE);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_daemons_exit_ends_every_terminal() {
    let (state, _dir, _project) = with_project("shell-exit-all");
    let mut pids = Vec::new();
    for _ in 0..2 {
        let created = start(&state, "p1").await.unwrap();
        pids.push(process(&state, &created).pid);
    }
    close_all(&state).await;
    assert!(state.shell_terminals.list().is_empty());
    for pid in pids {
        assert_gone_by(pid as i32, Instant::now() + PATIENCE);
    }
}

/// The stop that escalates a planned one forgets every terminal, asks about each whether it is
/// to be ended here, and ends only those it picks: the others end with their holder.
#[tokio::test(flavor = "multi_thread")]
async fn an_escalated_stop_forgets_every_terminal_and_ends_only_those_it_picks() {
    let (state, _dir, _project) = with_project("shell-exit-picked");
    let ended = start(&state, "p1").await.unwrap();
    let left = start(&state, "p1").await.unwrap();
    let (ended_pid, left_pid) = (process(&state, &ended).pid, process(&state, &left).pid);
    let asked = std::sync::Mutex::new(Vec::new());
    close_all_ending(&state, |shell| {
        asked.lock().unwrap().push(shell.id.clone());
        shell.id != left.id
    })
    .await;
    assert!(state.shell_terminals.list().is_empty());
    let mut asked = asked.into_inner().unwrap();
    asked.sort();
    let mut both = vec![ended.id.clone(), left.id.clone()];
    both.sort();
    assert_eq!(asked, both);
    assert_gone_by(ended_pid as i32, Instant::now() + PATIENCE);
    crate::test_support::kill(left_pid as i32);
}

#[test]
fn a_shell_starts_in_the_snapshot_or_else_in_the_daemons_environment_without_agent_markers() {
    let inherited = || {
        [
            ("PATH", "/inherited/bin"),
            ("CLAUDECODE", "1"),
            ("OCTOBOARD_SESSION_ID", "s1"),
            ("OCTOBOARD_DAEMON_PORT", "7"),
            ("OCTOBOARD_DAEMON_KEY", "k"),
            ("OCTOBOARD_DAEMON_KEY_FILE", "/run/s1/key"),
            ("OCTOBOARD_DAEMON_CREDENTIAL_PATH", "/run/s1/key"),
            ("OCTOBOARD_PROCESS_TAG", "instance:launch"),
            ("TERM", "dumb"),
        ]
        .into_iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
    };
    let snapshot = HashMap::from([("PATH".to_string(), "/snapshot/bin".to_string())]);

    let from_snapshot = shell_environment(Some(snapshot), inherited());
    assert_eq!(
        from_snapshot,
        HashMap::from([
            ("PATH".to_string(), "/snapshot/bin".to_string()),
            ("TERM".to_string(), crate::terminal::pty::TERM.to_string()),
        ])
    );

    let inherited_only = shell_environment(None, inherited());
    assert_eq!(
        inherited_only,
        HashMap::from([
            ("PATH".to_string(), "/inherited/bin".to_string()),
            ("TERM".to_string(), crate::terminal::pty::TERM.to_string()),
        ])
    );

    // The daemon's own environment, inherited from a session whose launch set a variable: the
    // shell gets what the user had, not the session's value.
    let user = HashMap::from([("PATH".to_string(), "/inherited/bin".to_string())]);
    let session = crate::env_shell::session_environment(
        &user,
        &[("AGENT_HOME".to_string(), "/accounts/work".to_string())],
    );
    assert_eq!(shell_environment(None, session.into_iter()), inherited_only);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_starts_when_its_environment_cannot_be_read() {
    let (state, _dir, _project) = with_project("shell-no-env");
    state.host_tools.replace(crate::host_tools::Tools {
        shell_env: || anyhow::bail!("the login shell timed out"),
        ..state.host_tools.get()
    });
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);
    shell.write(&typed("echo $((6*7))", "6*7")).unwrap();
    output_containing(&shell, "42").await;
    close(&state, &created.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_starts_only_in_a_worktree_of_its_own_project() {
    let (state, dir) = app_state("shell-worktree");
    state.store.insert_workspace(&workspace(&dir)).unwrap();
    let repo = repo_with("shell-worktree-repo", &[(b"a.txt", b"a")]);
    let linked = ScratchDir::new("shell-worktree-linked");
    std::fs::remove_dir(&*linked).unwrap();
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "other",
            &linked.to_string_lossy(),
        ],
    );
    insert_project(&state, &repo);
    let roots =
        crate::browse::scope::project_live_roots(&state, "p1", &|| state.host_tools.isolated_git())
            .unwrap();
    let worktree = roots
        .iter()
        .find_map(|root| root.worktree.clone())
        .expect("the linked worktree is listed");

    let created = start_in(&state, "p1", Some(worktree.clone()), "")
        .await
        .unwrap();
    assert_eq!(created.worktree, Some(worktree));
    assert_eq!(created.cwd, canonical(&linked).to_string_lossy());
    close(&state, &created.id).await.unwrap();

    let foreign = start_in(&state, "p1", Some("not-a-worktree".to_string()), "")
        .await
        .unwrap_err();
    assert_eq!(code_of(&foreign), error_code::WORKTREE_UNAVAILABLE);
    let unknown = start(&state, "p9").await.unwrap_err();
    assert_eq!(code_of(&unknown), error_code::UNKNOWN_PROJECT);
    assert!(state.shell_terminals.list().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_starts_in_a_folder_below_the_project_and_refuses_what_is_not_one() {
    let (state, _dir, project) = with_project("shell-path");
    std::fs::create_dir_all(project.join("src/a b")).unwrap();
    std::fs::write(project.join("file.txt"), "a").unwrap();

    let created = start_in(&state, "p1", None, "src/a b").await.unwrap();
    assert_eq!(
        created.cwd,
        canonical(&project.join("src/a b")).to_string_lossy()
    );
    close(&state, &created.id).await.unwrap();

    for (path, code) in [
        ("file.txt", error_code::PATH_NOT_A_DIRECTORY),
        ("missing", error_code::FILE_NOT_FOUND),
    ] {
        let refused = start_in(&state, "p1", None, path).await.unwrap_err();
        assert_eq!(code_of(&refused), code, "{path}");
    }
    assert!(state.shell_terminals.list().is_empty());

    crate::test_support::symlink(project.join("src/a b"), project.join("link")).unwrap();
    let linked = start_in(&state, "p1", None, "link").await.unwrap();
    assert_eq!(
        linked.cwd,
        canonical(&project.join("src/a b")).to_string_lossy(),
        "a link is followed to its folder"
    );
    close(&state, &linked.id).await.unwrap();
}

/// A folder whose name is not valid Unicode is named on the wire by its name's bytes (WTF-8 on
/// Windows, the raw bytes on Linux), and the terminal starts in exactly that folder. macOS stores
/// only UTF-8 names, so there is no such folder to start in there.
#[cfg(any(windows, target_os = "linux"))]
#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_starts_in_a_folder_whose_name_is_not_valid_unicode() {
    let (state, _dir, project) = with_project("shell-not-unicode");
    #[cfg(windows)]
    let (name, wire) = {
        use std::os::windows::ffi::OsStringExt;
        let mut units: Vec<u16> = "surrogate-".encode_utf16().collect();
        units.push(0xD800);
        (std::ffi::OsString::from_wide(&units), "surrogate-%ED%A0%80")
    };
    #[cfg(target_os = "linux")]
    let (name, wire) = {
        use std::os::unix::ffi::OsStringExt;
        (std::ffi::OsString::from_vec(b"caf\xff".to_vec()), "caf%FF")
    };
    let folder = project.join(&name);
    std::fs::create_dir(&folder).unwrap();

    let created = start_in(&state, "p1", None, wire).await.unwrap();
    assert_eq!(created.cwd, canonical(&folder).to_string_lossy());
    close(&state, &created.id).await.unwrap();
}

/// Waits for the shell to print a pid after `marker`, the typed command's own echo aside, and
/// returns it.
async fn printed_pid(shell: &Arc<ShellProcess>, marker: &'static str) -> i32 {
    let pid_in = move |output: &str| {
        output
            .split(marker)
            .map(|rest| {
                rest.chars()
                    .take_while(char::is_ascii_digit)
                    .collect::<String>()
            })
            .find_map(|pid| pid.parse::<i32>().ok())
    };
    let printed = {
        let shell = shell.clone();
        within(PATIENCE, move || pid_in(&screen(&shell)).is_some()).await
    };
    let output = screen(shell);
    assert!(printed, "no pid after {marker} in {output:?}");
    pid_in(&output).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_a_terminal_lets_it_go_whatever_still_holds_it_open() {
    let (state, _dir, _project) = with_project("shell-hang-up");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);

    // A job the shell leaves behind, as `huponexit` being off lets it, holding the PTY's other side
    // open: the reader would wait on it for as long as the job runs. On Windows the console is
    // closed once the shell has exited, which ends what is on it; there the job holds on through
    // the close, as long as the host lets it, and the console's output stays open meanwhile.
    #[cfg(unix)]
    let job = b"shopt -u huponexit; sleep 300 & echo job=$!\r".to_vec();
    #[cfg(windows)]
    let job = format!("{}\r", job_holding_the_console()).into_bytes();
    shell.write(&job).unwrap();
    let job = printed_pid(&shell, "job=").await;
    shell.write(b"exit\r").unwrap();
    record_where(&state, &created.id, |record| {
        record.state == ShellTerminalState::Exited
    })
    .await;
    assert!(is_running(job), "the job outlived its shell");

    // Nothing of the terminal is left once it is closed: its PTY is closed, and its reader, its
    // output and the rest go with the last hold on it. On macOS the shell's exit already revoked
    // the terminal, ending the reader; on Linux it does not, and only the hang-up does.
    close(&state, &created.id).await.unwrap();
    assert!(
        shell.is_hung_up(),
        "the closed terminal's PTY is still open"
    );
    assert!(shell.write(b"x").is_err());
    let released = Arc::downgrade(&shell);
    drop(shell);
    let gone = within(PATIENCE, move || released.upgrade().is_none()).await;
    crate::test_support::kill(job);
    assert!(
        gone,
        "the closed terminal is still held, its reader still reading"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_is_busy_while_another_group_holds_its_terminals_foreground() {
    let (state, _dir, _project) = with_project("shell-foreground");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);

    // A process that is not the shell's child (its parent exits at once, leaving the shell with
    // none) takes the terminal's foreground for a group of its own, as a job control program run
    // from elsewhere could, while the shell waits on a FIFO rather than on the terminal: a shell
    // that reads its terminal from the background is told it has gone, and exits. The holder waits
    // past a few polls first, so a poll sees the shell idle in between. Windows has no foreground
    // group: there the holder is on the shell's console, started by a Windows PowerShell that
    // exits at once, while the shell is back at its prompt.
    shell
        .write(&typed(
            "mkfifo hold.fifo; perl -e 'exit if fork; setpgrp(0, 0); $SIG{TTOU} = q(IGNORE); \
              select(undef, undef, undef, 1.5); require POSIX; \
              POSIX::tcsetpgrp(0, getpgrp()) or die; print qq(holder=$$\\n); sleep 30'; \
              read line < hold.fifo",
            &holder_started_elsewhere(),
        ))
        .unwrap();
    let holder = printed_pid(&shell, "holder=").await;
    let busy = {
        let state = state.clone();
        let id = created.id.clone();
        within(PATIENCE, move || {
            state
                .shell_terminals
                .list()
                .iter()
                .any(|record| record.id == id && record.busy)
        })
        .await
    };
    crate::test_support::kill(holder);
    assert!(busy, "the shell read as idle with its foreground held");
    close(&state, &created.id).await.unwrap();
}

/// What PowerShell is typed to start a job on its console that holds on when the console closes
/// (`test_support::fixture`), and print `job=` and its pid.
#[cfg(windows)]
fn job_holding_the_console() -> String {
    let (program, args) = crate::test_support::fixture::Steps::new()
        .hold_on_close()
        .sleep(300)
        .program("job")
        .command_line_args();
    format!(
        "$job = Start-Process -NoNewWindow -PassThru -FilePath '{}' -ArgumentList '{}'; \
         \"job=$($job.Id)\"",
        program.replace('\'', "''"),
        args.replace('\'', "''")
    )
}

/// What PowerShell is typed for a process on its console that is not its child to print
/// `holder=` and its pid: a Windows PowerShell that starts it and exits at once.
fn holder_started_elsewhere() -> String {
    let starter = "$holder = Start-Process -NoNewWindow -PassThru -FilePath \
        \"$([Environment]::SystemDirectory)\\PING.EXE\" -ArgumentList '-n','31','127.0.0.1'; \
        [Console]::Out.Write(\"holder=$($holder.Id)`n\")";
    format!(
        "Start-Process -NoNewWindow -FilePath \
         \"$([Environment]::SystemDirectory)\\WindowsPowerShell\\v1.0\\powershell.exe\" \
         -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','{}'",
        crate::test_support::programs::encoded_powershell(starter)
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn idle_only_close_checks_the_process_even_when_the_record_says_idle() {
    let (state, _dir, _project) = with_project("shell-close-idle-busy");
    let created = start(&state, "p1").await.unwrap();
    let shell = process(&state, &created);
    shell.write(&typed(&sleeping(30), &sleeping(30))).unwrap();
    record_where(&state, &created.id, |record| record.busy).await;
    super::update(&state, &created.id, |record| record.busy = false);
    let body = serde_json::json!({
        "type": "close_shell_terminal", "shell_terminal": created.id, "only_if_idle": true,
    });
    request(&state, &body.to_string()).await.unwrap();
    assert!(state.shell_terminals.process(&created.id).is_some());
    close(&state, &created.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn idle_only_close_removes_idle_and_exited_terminals_and_is_idempotent() {
    let (state, _dir, _project) = with_project("shell-close-idle");
    let idle = start(&state, "p1").await.unwrap();
    let shell = process(&state, &idle);
    shell.write(&typed("printf 'ready\\n'", "'ready'")).unwrap();
    output_containing(&shell, "ready\r\n").await;
    record_where(&state, &idle.id, |record| !record.busy).await;
    super::close_if_idle(&state, &idle.id).await;
    assert!(state.shell_terminals.process(&idle.id).is_none());
    super::close_if_idle(&state, &idle.id).await;

    let exited = start(&state, "p1").await.unwrap();
    process(&state, &exited).write(b"exit\r").unwrap();
    record_where(&state, &exited.id, |record| {
        record.state == ShellTerminalState::Exited
    })
    .await;
    super::close_if_idle(&state, &exited.id).await;
    assert!(state.shell_terminals.process(&exited.id).is_none());
    request(
        &state,
        r#"{"type":"close_shell_terminal","shell_terminal":"already-gone","only_if_idle":true}"#,
    )
    .await
    .unwrap();
}

#[test]
fn a_shell_starts_at_the_grid_the_client_gave_when_both_sides_are_supported() {
    let default = (pty::INITIAL_SIZE.rows, pty::INITIAL_SIZE.cols);
    for (cols, rows, expected, why) in [
        (Some(60), Some(20), (20, 60), "a grid within the range"),
        (Some(2), Some(1), (1, 2), "the smallest supported grid"),
        (
            Some(1000),
            Some(500),
            (500, 1000),
            "the largest supported grid",
        ),
        (None, None, default, "no grid given"),
        (Some(60), None, default, "only the columns given"),
        (None, Some(20), default, "only the rows given"),
        (Some(1), Some(20), default, "one column is below the range"),
        (Some(0), Some(0), default, "an empty grid"),
        (Some(60), Some(0), default, "no rows"),
        (Some(1001), Some(20), default, "too many columns"),
        (Some(60), Some(501), default, "too many rows"),
    ] {
        let size = start_size(cols, rows);
        assert_eq!((size.rows, size.cols), expected, "{why}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_started_with_a_grid_runs_at_it_and_one_without_runs_at_the_default() {
    let (state, _dir, _project) = with_project("shell-start-size");
    let default = format!("{} {}", pty::INITIAL_SIZE.rows, pty::INITIAL_SIZE.cols);
    for (body, expected) in [
        (
            r#"{"type":"create_shell_terminal","project":"p1","cols":91,"rows":37}"#,
            "37 91",
        ),
        (
            r#"{"type":"create_shell_terminal","project":"p1"}"#,
            &default,
        ),
        (
            r#"{"type":"create_shell_terminal","project":"p1","cols":91}"#,
            &default,
        ),
        (
            r#"{"type":"create_shell_terminal","project":"p1","cols":5000,"rows":37}"#,
            &default,
        ),
    ] {
        let Some(Event::ShellTerminalCreated { shell_terminal, .. }) =
            request(&state, body).await.unwrap()
        else {
            panic!("{body} is answered with shell_terminal_created");
        };
        let shell = process(&state, &shell_terminal);
        // Asked of the shell itself, never resized by this test, so what it prints is the size it
        // was started at. The typed command line does not hold the answer, so only the output
        // can satisfy the wait.
        shell
            .write(&typed(
                "echo \"size:$(stty size)\"",
                "\"size:$($Host.UI.RawUI.WindowSize.Height) $($Host.UI.RawUI.WindowSize.Width)\"",
            ))
            .unwrap();
        output_containing(&shell, &format!("size:{expected}")).await;
        close(&state, &shell_terminal.id).await.unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_workspace_terminal_starts_in_the_home_directory_and_carries_its_workspace() {
    let (state, _dir, _project) = with_project("shell-workspace");

    let created = start_workspace(&state, "workspace-1").await.unwrap();
    assert_eq!(created.project_id, None);
    assert_eq!(created.workspace_id.as_deref(), Some("workspace-1"));
    assert_eq!(created.worktree, None);
    let home = canonical(&crate::paths::home_dir());
    assert_eq!(created.cwd, home.to_string_lossy());
    let listed = state.shell_terminals.list();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, created.id);
    assert_eq!(listed[0].cwd, created.cwd);
    assert_eq!(listed[0].project_id, None);
    assert_eq!(listed[0].workspace_id.as_deref(), Some("workspace-1"));
    assert_eq!(listed[0].worktree, None);
    close(&state, &created.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_workspace_terminal_request_names_exactly_one_of_project_and_workspace() {
    let (state, _dir, _project) = with_project("shell-workspace-request");
    // The code, params and message of each refusal.
    let refused = |json: &'static str, code, params: &[(&str, &str)], message: &str| {
        let state = state.clone();
        let expected: crate::protocol::Params = params
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        let message = message.to_string();
        async move {
            let err = request(&state, json).await.unwrap_err();
            assert_eq!(
                crate::protocol::error_parts(&err),
                (code, expected, message),
                "{json}"
            );
        }
    };

    refused(
        r#"{"type":"create_shell_terminal","project":"p1","workspace":"workspace-1"}"#,
        error_code::CONFLICTING_FIELDS,
        &[("first", "project"), ("second", "workspace")],
        "`project` and `workspace` cannot both be given",
    )
    .await;
    refused(
        r#"{"type":"create_shell_terminal"}"#,
        error_code::FIELD_REQUIRED,
        &[("field", "project")],
        "one of `project` and `workspace` is required",
    )
    .await;
    refused(
        r#"{"type":"create_shell_terminal","workspace":"workspace-1","worktree":"w"}"#,
        error_code::CONFLICTING_FIELDS,
        &[("first", "workspace"), ("second", "worktree")],
        "`workspace` and `worktree` cannot both be given",
    )
    .await;
    refused(
        r#"{"type":"create_shell_terminal","workspace":"workspace-1","path":"src"}"#,
        error_code::CONFLICTING_FIELDS,
        &[("first", "workspace"), ("second", "path")],
        "`workspace` and `path` cannot both be given",
    )
    .await;
    refused(
        r#"{"type":"create_shell_terminal","workspace":"workspace-9"}"#,
        error_code::UNKNOWN_WORKSPACE,
        &[("workspace", "workspace-9")],
        "unknown workspace workspace-9",
    )
    .await;
    assert!(state.shell_terminals.list().is_empty());

    let created = request(
        &state,
        r#"{"type":"create_shell_terminal","workspace":"workspace-1"}"#,
    )
    .await
    .unwrap();
    let Some(Event::ShellTerminalCreated { shell_terminal, .. }) = created else {
        panic!("answered with shell_terminal_created");
    };
    assert_eq!(shell_terminal.workspace_id.as_deref(), Some("workspace-1"));
    close(&state, &shell_terminal.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn deleting_a_workspace_ends_its_own_terminals_and_not_another_workspaces() {
    let (state, dir, _project) = with_project("shell-workspace-removal");
    let mut second = workspace(&dir);
    second.id = "workspace-2".to_string();
    second.workdir = dir.join("workdir-2").to_string_lossy().into_owned();
    state.store.insert_workspace(&second).unwrap();

    let removed = start_workspace(&state, "workspace-2").await.unwrap();
    let kept = start_workspace(&state, "workspace-1").await.unwrap();
    let (removed_pid, kept_pid) = (process(&state, &removed).pid, process(&state, &kept).pid);

    request(
        &state,
        r#"{"type":"delete_workspace","workspace":"workspace-2"}"#,
    )
    .await
    .unwrap();
    let left: Vec<String> = state
        .shell_terminals
        .list()
        .into_iter()
        .map(|record| record.id)
        .collect();
    assert_eq!(left, std::slice::from_ref(&kept.id));
    assert_gone_by(removed_pid as i32, Instant::now() + PATIENCE);
    assert!(is_running(kept_pid as i32));
    close(&state, &kept.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn deleting_a_workspace_ends_its_workspace_terminals_and_those_of_its_projects_together() {
    let (state, _dir, _project) = with_project("shell-workspace-both");

    let of_project = start(&state, "p1").await.unwrap();
    let of_workspace = start_workspace(&state, "workspace-1").await.unwrap();
    let pids = [
        process(&state, &of_project).pid,
        process(&state, &of_workspace).pid,
    ];

    request(
        &state,
        r#"{"type":"delete_workspace","workspace":"workspace-1"}"#,
    )
    .await
    .unwrap();
    assert!(state.shell_terminals.list().is_empty());
    for pid in pids {
        assert_gone_by(pid as i32, Instant::now() + PATIENCE);
    }
}

#[test]
fn a_shell_meta_reads_with_or_without_a_workspace_and_names_a_workspace_terminal_by_an_empty_project(
) {
    let read = |json: serde_json::Value| serde_json::from_value::<ShellMeta>(json).unwrap();
    let older = read(serde_json::json!({
        "id": "t1", "project_id": "p1", "cwd": "/w", "kind": "shell_terminal",
    }));
    assert_eq!(
        (older.workspace_id.as_deref(), older.owner()),
        (None, Owner::Project("p1".to_string()))
    );

    let previous = read(serde_json::json!({
        "id": "t2", "project_id": "", "console_id": "c1", "cwd": "/home", "kind": "shell_terminal",
    }));
    assert_eq!(previous.owner(), Owner::Workspace("c1".to_string()));

    let workspace_meta = ShellMeta {
        id: "t2".to_string(),
        project_id: String::new(),
        workspace_id: Some("c1".to_string()),
        worktree: None,
        cwd: "/home".to_string(),
        created_at: 3,
        shell_name: None,
    };
    let value = workspace_meta.to_value();
    assert_eq!(value["project_id"], "");
    assert_eq!(value["workspace_id"], "c1");
    let back = read(value);
    assert_eq!(back.owner(), Owner::Workspace("c1".to_string()));

    let project_meta = ShellMeta {
        project_id: "p1".to_string(),
        workspace_id: None,
        ..back
    };
    assert_eq!(
        project_meta.owner(),
        Owner::Project("p1".to_string()),
        "a project's terminal has no workspace"
    );
}
