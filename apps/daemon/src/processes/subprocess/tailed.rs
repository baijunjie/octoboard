//! Running a program whose output may be long and is wanted only at its end: [`run_tailed`] keeps
//! the last bytes of each stream, and ends the program, with everything it started in its process
//! group, once it runs past its timeout or is cancelled. For a program the user wrote (a scheduled
//! task's script), where [`super::run_bounded`] would fail a run at the first byte over its
//! ceiling.

use std::io::Read;
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::Result;

use super::{spawn_leader, BOUNDED_POLL};
use crate::platform::proc::{Reach, REAP_GRACE};

/// How long a stop leaves the program to exit after `SIGTERM` to its group before the kill: time
/// for a script to remove what it made.
const TAILED_TERM_GRACE: Duration = Duration::from_secs(2);

/// The end of a stream: at most the limit's last bytes of it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Tail {
    pub bytes: Vec<u8>,
    /// Whether the stream held more than `bytes`.
    pub cut: bool,
    /// Whether any byte of the whole stream, the cut part included, was something other than ASCII
    /// whitespace.
    pub saw_text: bool,
}

/// How a [`run_tailed`] program ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TailedEnd {
    Exited(ExitStatus),
    /// Still running when its timeout passed; it was killed.
    TimedOut,
    /// The cancel flag was set; it was killed.
    Cancelled,
}

/// What [`run_tailed`] gathered, the tails of whatever the program wrote before it ended.
#[derive(Debug, Clone)]
pub struct Tailed {
    pub end: TailedEnd,
    pub stdout: Tail,
    pub stderr: Tail,
}

/// The rolling end of a stream read on a thread of its own.
#[derive(Default)]
struct TailBuffer {
    bytes: Vec<u8>,
    cut: bool,
    saw_text: bool,
}

impl TailBuffer {
    /// Appends `chunk`, keeping at most twice `limit` bytes so that the copying stays amortised.
    fn push(&mut self, chunk: &[u8], limit: usize) {
        self.saw_text |= chunk.iter().any(|byte| !byte.is_ascii_whitespace());
        self.bytes.extend_from_slice(chunk);
        if self.bytes.len() > limit.saturating_mul(2) {
            let drop = self.bytes.len() - limit;
            self.bytes.drain(..drop);
            self.cut = true;
        }
    }

    fn finish(&self, limit: usize) -> Tail {
        let mut bytes = self.bytes.clone();
        let mut cut = self.cut;
        if bytes.len() > limit {
            bytes.drain(..bytes.len() - limit);
            cut = true;
        }
        Tail {
            bytes,
            cut,
            saw_text: self.saw_text,
        }
    }
}

struct TailReader {
    buffer: Arc<Mutex<TailBuffer>>,
    thread: thread::JoinHandle<()>,
}

impl TailReader {
    fn start(mut pipe: impl Read + Send + 'static, limit: usize) -> Self {
        let buffer = Arc::new(Mutex::new(TailBuffer::default()));
        let shared = buffer.clone();
        let thread = thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            loop {
                match pipe.read(&mut chunk) {
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {}
                    Ok(0) | Err(_) => return,
                    Ok(read) => shared
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .push(&chunk[..read], limit),
                }
            }
        });
        Self { buffer, thread }
    }

    fn tail(&self, limit: usize) -> Tail {
        self.buffer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .finish(limit)
    }
}

/// Runs an already-configured `command`, with no stdin, leading its own process group, until it
/// exits, runs past `timeout`, or `cancel` is set (looked at every [`BOUNDED_POLL`]); in the last
/// two the group is stopped, `SIGTERM` first and then the kill. Gives the last `limit` bytes of
/// its stdout and of its stderr. What the program left running in its group after it exited, and
/// that still holds a pipe, is killed once `REAP_GRACE` has passed, so that its output ends.
/// `Err` when the command could not be started, and when the program's state could not be read
/// once it had (it is stopped first, and what it wrote is dropped): either way the caller has no
/// end of the program to report, so it reports the failure.
pub fn run_tailed(
    command: &mut Command,
    limit: usize,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<Tailed> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut leader = spawn_leader(command, Reach::Group, TAILED_TERM_GRACE)?;
    let stdout = TailReader::start(leader.child.stdout.take().expect("stdout was piped"), limit);
    let stderr = TailReader::start(leader.child.stderr.take().expect("stderr was piped"), limit);
    let deadline = Instant::now() + timeout;
    let end = loop {
        match leader.try_reap() {
            Ok(Some(status)) => break TailedEnd::Exited(status),
            Ok(None) => {}
            Err(err) => {
                leader.stop(cancel);
                return Err(err.into());
            }
        }
        if cancel.load(Ordering::Relaxed) {
            leader.stop(cancel);
            break TailedEnd::Cancelled;
        }
        if Instant::now() >= deadline {
            leader.stop(cancel);
            break TailedEnd::TimedOut;
        }
        thread::sleep(BOUNDED_POLL);
    };
    settle(
        &mut leader,
        &[&stdout, &stderr],
        matches!(end, TailedEnd::Exited(_)),
    );
    Ok(Tailed {
        end,
        stdout: stdout.tail(limit),
        stderr: stderr.tail(limit),
    })
}

/// Waits up to `REAP_GRACE` for the readers to reach the end of their pipes; for a program that
/// exited by itself, whatever of its group still holds one is killed then, and the readers are
/// given the same again. A reader that still has not finished is left to end by itself.
fn settle(leader: &mut super::Leader, readers: &[&TailReader], exited: bool) {
    let all_done =
        |readers: &[&TailReader]| readers.iter().all(|reader| reader.thread.is_finished());
    for killed in [false, true] {
        let until = Instant::now() + REAP_GRACE;
        while !all_done(readers) && Instant::now() < until {
            thread::sleep(BOUNDED_POLL);
        }
        if all_done(readers) || killed || !exited {
            return;
        }
        if leader.handle.group_has_members() == Some(true) {
            leader.handle.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        assert_stops_running, bash, read_pid_file, until_the_shell_ran, ScratchFile, PATIENCE,
        SHELL_PID,
    };

    fn bash_script(script: &str) -> Command {
        let mut command = Command::new(bash());
        command.args(["-c", script]);
        command
    }

    /// A program that ends by itself is given its exit status and everything it wrote, in each
    /// stream, whole when it fits the tail.
    #[test]
    fn a_program_that_ends_gives_its_status_and_both_streams() {
        let run = run_tailed(
            &mut bash_script("echo out; echo err >&2; exit 3"),
            1024,
            PATIENCE,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(matches!(run.end, TailedEnd::Exited(status) if status.code() == Some(3)));
        assert_eq!(run.stdout.bytes, b"out\n");
        assert_eq!(run.stderr.bytes, b"err\n");
        assert!(!run.stdout.cut && !run.stderr.cut);
    }

    /// Output past the limit is not a failure: the run keeps the end of each stream, marks it cut,
    /// and the program is not held up by a reader that lets its pipe fill.
    #[test]
    fn output_past_the_limit_is_cut_to_its_end() {
        let run = run_tailed(
            &mut bash_script(
                "head -c 200000 /dev/zero | tr '\\0' x; printf END; \
                 head -c 100 /dev/zero | tr '\\0' y >&2",
            ),
            1000,
            PATIENCE,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(matches!(run.end, TailedEnd::Exited(status) if status.success()));
        assert_eq!(run.stdout.bytes.len(), 1000);
        assert!(run.stdout.bytes.ends_with(b"xxxEND"));
        assert!(run.stdout.cut);
        assert_eq!(run.stderr.bytes.len(), 100);
        assert!(!run.stderr.cut);
    }

    /// A program still running at its timeout is killed, with what it had written kept, and nothing
    /// of it is left running.
    #[test]
    fn a_program_past_its_timeout_is_killed() {
        let pid_file = ScratchFile::new("tailed-timeout", "pid");
        let (run, pid) = until_the_shell_ran(|| {
            let script = format!(
                "echo before; echo {SHELL_PID} > '{}'; exec sleep 300",
                pid_file.display()
            );
            let run = run_tailed(
                &mut bash_script(&script),
                1024,
                Duration::from_millis(500),
                &AtomicBool::new(false),
            )
            .unwrap();
            Some((run, read_pid_file(&pid_file)?))
        });
        assert!(matches!(run.end, TailedEnd::TimedOut));
        assert_eq!(run.stdout.bytes, b"before\n");
        assert_stops_running(pid);
    }

    /// Setting the cancel flag ends the program the same way, and says it was cancelled.
    #[test]
    fn a_cancelled_program_is_killed() {
        let pid_file = ScratchFile::new("tailed-cancel", "pid");
        let (run, pid) = until_the_shell_ran(|| {
            let cancel = Arc::new(AtomicBool::new(false));
            let waiter = {
                let (cancel, pid_file) = (cancel.clone(), pid_file.to_path_buf());
                thread::spawn(move || {
                    crate::session::wait::wait_for(PATIENCE, || read_pid_file(&pid_file).is_some());
                    cancel.store(true, Ordering::Relaxed);
                })
            };
            let script = format!(
                "echo {SHELL_PID} > '{}'; exec sleep 300",
                pid_file.display()
            );
            let run = run_tailed(&mut bash_script(&script), 1024, PATIENCE, &cancel).unwrap();
            waiter.join().unwrap();
            Some((run, read_pid_file(&pid_file)?))
        });
        assert!(matches!(run.end, TailedEnd::Cancelled));
        assert_stops_running(pid);
    }

    /// What a program that exited left running in its group while holding its output is killed,
    /// so the run ends rather than waiting for it.
    #[test]
    fn a_leftover_holding_the_output_is_killed_once_the_program_exits() {
        let pid_file = ScratchFile::new("tailed-leftover", "pid");
        let (run, pid) = until_the_shell_ran(|| {
            let script = format!("sleep 300 & echo $! > '{}'; echo done", pid_file.display());
            let run = run_tailed(
                &mut bash_script(&script),
                1024,
                PATIENCE,
                &AtomicBool::new(false),
            )
            .unwrap();
            Some((run, read_pid_file(&pid_file)?))
        });
        assert!(matches!(run.end, TailedEnd::Exited(status) if status.success()));
        assert_eq!(run.stdout.bytes, b"done\n");
        assert_stops_running(pid);
    }

    /// What a program started in its group and left running is killed with it at its timeout, not
    /// only the program itself.
    #[test]
    fn what_a_program_started_is_killed_with_it_at_its_timeout() {
        let pid_file = ScratchFile::new("tailed-timeout-group", "pid");
        let (run, pid) = until_the_shell_ran(|| {
            let script = format!("sleep 300 & echo $! > '{}'; wait", pid_file.display());
            let run = run_tailed(
                &mut bash_script(&script),
                1024,
                Duration::from_millis(500),
                &AtomicBool::new(false),
            )
            .unwrap();
            Some((run, read_pid_file(&pid_file)?))
        });
        assert!(matches!(run.end, TailedEnd::TimedOut));
        assert_stops_running(pid);
    }

    /// A program is given no input: reading it finds the end of the input at once.
    #[test]
    fn a_program_is_given_no_input() {
        let run = run_tailed(
            &mut bash_script("read line; echo \"read=$?\""),
            1024,
            PATIENCE,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(matches!(run.end, TailedEnd::Exited(status) if status.success()));
        assert_eq!(run.stdout.bytes, b"read=1\n");
    }

    /// A program a signal ended has no exit code.
    #[cfg(unix)]
    #[test]
    fn a_program_ended_by_a_signal_has_no_exit_code() {
        let run = run_tailed(
            &mut bash_script("kill -9 $$"),
            1024,
            PATIENCE,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(matches!(run.end, TailedEnd::Exited(status) if status.code().is_none()));
    }

    /// Whether text was ever written is told of the whole stream, not of its tail: whitespace that
    /// pushed the text out of the tail still leaves it seen, and a stream of only whitespace, however
    /// long, leaves it unseen.
    #[test]
    fn whether_text_was_seen_covers_the_whole_stream() {
        let run = |script: &str| {
            run_tailed(
                &mut bash_script(script),
                100,
                PATIENCE,
                &AtomicBool::new(false),
            )
            .unwrap()
        };
        let spaces = run("printf 'text'; head -c 5000 /dev/zero | tr '\\0' ' '; echo >&2 '  '");
        assert!(spaces.stdout.cut && spaces.stdout.saw_text);
        assert!(spaces.stdout.bytes.iter().all(u8::is_ascii_whitespace));
        assert!(!spaces.stderr.saw_text);
        let blank = run("head -c 5000 /dev/zero | tr '\\0' '\\n'");
        assert!(blank.stdout.cut && !blank.stdout.saw_text);
    }

    #[test]
    fn a_program_that_cannot_start_is_an_error() {
        let err = run_tailed(
            &mut Command::new("/octoboard/no/such/program"),
            1024,
            PATIENCE,
            &AtomicBool::new(false),
        )
        .expect_err("not started");
        assert!(
            format!("{err:#}").contains("spawning the command"),
            "{err:#}"
        );
    }
}
