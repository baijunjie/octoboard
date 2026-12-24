use std::io;
use std::os::fd::RawFd;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::{Arc, OnceLock};

use super::cgroup::{Group, Subtree};
pub(crate) use super::systemd::{
    in_systemd_service, start_in_user_unit, unit_state, user_service_unit,
};

use super::{
    tag_value, Parent, PendingSweep, Polite, ProcessId, ProcessIdentity, Sent, SetEnv, Signal,
    Swept, Unreaped, TAG_VARIABLE,
};
use crate::platform::descriptors;
use crate::platform::proc_table::{self, pids};

/// What tells one launch's processes from any other's: the tag every one of them carries in its
/// environment, which a process inherits from its parent, and on Linux, for an agent launch where
/// the host lets the daemon make one, a cgroup v2 group they are all in ([`Self::for_launch`],
/// [`Self::for_held_launch`]). Without a group the host lists no members, so what carries the tag
/// is found by reading the environments of the processes it lists.
#[derive(Debug, Clone)]
pub struct Containment {
    tag: String,
    /// The launch's group: set when the containment is made, except for a held launch's, which is
    /// set once the process that is to start it is known ([`Self::place_with_host`]). Shared by
    /// the clones, so that they all see it once it is set; set to `None` where there is none.
    group: Arc<OnceLock<Option<Arc<Group>>>>,
}

impl Containment {
    /// A containment with the tag of `launch` of `instance` and the group `group`, already
    /// settled.
    fn settled(instance: &str, launch: &str, group: Option<Group>) -> Self {
        Self {
            tag: tag_value(instance, launch),
            group: Arc::new(OnceLock::from(group.map(Arc::new))),
        }
    }

    /// The launch's group, once it is settled and where there is one.
    fn group(&self) -> Option<&Arc<Group>> {
        self.group.get().and_then(Option::as_ref)
    }

    /// The containment of the launch `launch` of the daemon instance `instance`: its tag alone.
    pub fn create(instance: &str, launch: &str) -> io::Result<Self> {
        Ok(Self::settled(instance, launch, None))
    }

    /// The containment of the agent launch `launch` of the daemon instance `instance`: as
    /// [`Self::create`], and on Linux, where the cgroup the calling process is in lets it make
    /// one, a group of its own below that cgroup, which [`Self::end`] kills and removes. Where it
    /// does not, the launch goes without, which is not an error.
    pub fn for_launch(instance: &str, launch: &str) -> io::Result<Self> {
        let group = Subtree::below_own().and_then(|base| Group::create(&base, instance, launch));
        Ok(Self::settled(instance, launch, group))
    }

    /// The containment of the agent launch `launch` of the daemon instance `instance` that another
    /// process of the user's (a holder) is to start: as [`Self::for_launch`], except that on Linux
    /// its group is made below the cgroup of that process, once it is known
    /// ([`Self::place_with_host`]), since that process may run in a cgroup of its own (a systemd
    /// user unit) that outlives the daemon's. Until then it has no group and lists no members.
    pub fn for_held_launch(instance: &str, launch: &str) -> io::Result<Self> {
        Ok(Self {
            tag: tag_value(instance, launch),
            group: Arc::new(OnceLock::new()),
        })
    }

    /// Settles the group of a containment made by [`Self::for_held_launch`]: on Linux, made below
    /// the cgroup of `host`, the process that is to start the launch's program, where that cgroup
    /// lets this process make one, else none. Does nothing to a containment already settled, and
    /// leaves none when `host` is no longer running.
    pub fn place_with_host(&self, host: &ProcessIdentity) {
        self.group.get_or_init(|| {
            let base = Subtree::of_process(host)?;
            base.remember();
            let (instance, launch) = super::split_tag(&self.tag)?;
            Group::create(&base, instance, launch).map(Arc::new)
        });
    }

    /// Has [`Self::reopen`] and [`Self::leftovers`] look below the cgroup of `host` too, a
    /// process of the user's that starts launches' programs (a holder), where its groups are made
    /// ([`Self::place_with_host`]). Nothing is done where there are no groups.
    pub fn note_host(host: &ProcessIdentity) {
        Subtree::note(host);
    }

    /// Puts what makes the processes started with `environment` the launch's into it.
    pub fn prepare(&self, environment: &mut impl SetEnv) {
        environment.set_env(TAG_VARIABLE, &self.tag);
    }

    /// Makes `command`'s process start inside the launch's group, by a hook that runs before its
    /// program does, as nothing it starts can then be left outside; does nothing where there is
    /// no group. Hooks run in the order they were registered, so one registered before this runs
    /// first. [`ChildHandle::started`] still moves the process in, in case the hook could not.
    pub fn enter_before_exec(&self, command: &mut Command) {
        let Some(procs) = self.group().and_then(|group| group.procs_path()) else {
            return;
        };
        // SAFETY: the hook only calls `Group::enter_from_child`, which makes raw system calls and
        // nothing else, as is safe between a fork and an exec; `procs` was made before the fork.
        unsafe {
            command.pre_exec(move || {
                Group::enter_from_child(&procs);
                Ok(())
            });
        }
    }

    /// The processes the host says are in the containment, or `None` when it cannot say, and the
    /// callers find them by their environment.
    pub fn members(&self) -> Option<Vec<ProcessId>> {
        self.group()?.members()
    }

    /// Whether processes can be moved out of the containment, as [`Self::release`] does: where it
    /// has a group, and not for a tag alone.
    pub fn releases_members(&self) -> bool {
        self.group().is_some()
    }

    /// The containment of the launch `launch` of the daemon instance `instance`, which another
    /// process made, for a process that starts the launch's program on its behalf (a holder): its
    /// tag, and the group that process made for it where this process sees it below its own
    /// cgroup, as one started from that process does. The group is left to its maker to end and
    /// remove; without it, the launch's processes started here are told by their tag alone.
    pub fn join_launch(instance: &str, launch: &str) -> io::Result<Self> {
        let group = Subtree::below_own().and_then(|base| Group::join(&base, instance, launch));
        Ok(Self::settled(instance, launch, group))
    }

    /// The containment of a launch of an earlier run of the daemon, found again by its name, with
    /// its group while that has not been removed: below the calling process's own cgroup or below
    /// that of a host it was told of ([`Self::note_host`]).
    pub fn reopen(instance: &str, launch: &str) -> Option<Self> {
        let group = Subtree::all()
            .iter()
            .find_map(|base| Group::open(base, instance, launch));
        Some(Self::settled(instance, launch, group))
    }

    /// The launches of the daemon instance `instance` whose containments are still there from an
    /// earlier run, where the host can list them: the groups left below the calling process's own
    /// cgroup and below those of the hosts it was told of ([`Self::note_host`]).
    pub fn leftovers(instance: &str) -> Vec<String> {
        let mut launches: Vec<String> = Subtree::all()
            .iter()
            .flat_map(|base| Group::leftovers(base, instance))
            .collect();
        launches.sort_unstable();
        launches.dedup();
        launches
    }

    /// Moves the processes `ids` names that are still running into the containment's group, from
    /// wherever they are; without a group, nothing is done. A process that cannot be moved is
    /// left where it is.
    pub fn adopt(&self, ids: &[ProcessIdentity]) {
        if let Some(group) = self.group() {
            group.adopt_running(ids);
        }
    }

    /// Moves those of the processes `ids` names that are in the containment's group out of it, so
    /// that its end does not reach them: into `into`'s group, or without one into the cgroup the
    /// containment's group is in. Answers whether none of them is left in the group.
    pub fn release(&self, ids: &[ProcessIdentity], into: Option<&Containment>) -> bool {
        self.group().is_none_or(|group| {
            group.release(
                ids,
                into.and_then(|into| into.group().map(|group| &**group)),
            )
        })
    }

    /// Kills whatever is still in the containment's group and removes the group, other than the
    /// processes `spared` names, which are moved first, each into the group of the containment it
    /// names or into the cgroup its group is in, with the children they started that are still in
    /// the group; when one of them cannot be moved, nothing is killed. Without a group,
    /// nothing is done. Answers whether no group is left. **Blocks**, for a moment.
    pub fn end(&self, spared: &[(ProcessIdentity, Option<&Containment>)]) -> bool {
        let Some(group) = self.group() else {
            return true;
        };
        let spared: Vec<(ProcessIdentity, Option<&Group>)> = spared
            .iter()
            .map(|(id, into)| {
                (
                    *id,
                    into.and_then(|into| into.group().map(|group| &**group)),
                )
            })
            .collect();
        group.end(&spared)
    }
}

/// A child process the caller holds unreaped, so that its pid, and with it its process group and
/// its session, are still its own. Made for such a child and dropped once it is reaped.
#[derive(Debug)]
pub struct ChildHandle {
    pid: ProcessId,
}

impl ChildHandle {
    /// A handle on the child `pid`, just started leading what `_reach` names ([`lead_group`],
    /// [`lead_session`]), which the caller holds unreaped. A containment's tag is in the
    /// environment the child was started with; where the containment has a group, the child is
    /// moved into it now, with what it has started already. A child started with
    /// [`Containment::enter_before_exec`] is in it from before its program ran, so this move only
    /// covers a hook that could not; one started without may have had a process forked and moved
    /// on before this, which is the ledger's to find. A move that fails is logged and leaves the
    /// child to the tag, never failing the start.
    pub fn started(
        pid: ProcessId,
        _reach: super::Reach,
        containment: Option<&Containment>,
    ) -> io::Result<Self> {
        if let Some(group) = containment.and_then(Containment::group) {
            if let Err(err) = group.adopt_child(pid) {
                tracing::warn!(pid = pid.0, %err, "moving a process into its launch's group failed; it is followed by its tag");
            }
        }
        Ok(Self { pid })
    }

    pub fn pid(&self) -> ProcessId {
        self.pid
    }

    /// Whether the child has exited, found out without reaping it, or `None` when the host cannot
    /// say, as for a child already reaped.
    pub fn exited_unreaped(&self) -> Option<bool> {
        unreaped_state(self.pid).map(|state| state != Unreaped::Running)
    }

    /// Whether the child, exited and not yet reaped, ended with status 0, found out without
    /// reaping it; `None` while it runs, once it is reaped, and when the host cannot say.
    pub fn exited_successfully(&self) -> Option<bool> {
        match unreaped_state(self.pid)? {
            Unreaped::Exited { success } => Some(success),
            Unreaped::Running => None,
        }
    }

    /// Asks the child itself to end as `how` says, leaving what it started alone.
    pub fn stop(&self, how: Polite) -> Sent {
        signal_process(self.pid, Signal::Polite(how))
    }

    /// Kills the child and what it started without moving it elsewhere.
    pub fn kill(&self) -> Sent {
        signal_group(self.pid, Signal::Kill)
    }

    /// Kills what the child started, wherever it went, other than the child itself and the
    /// processes `keep` names. Best made once the child has exited, since what it starts after
    /// the sweep is missed.
    pub fn kill_leftovers(&self, keep: &[ProcessIdentity]) -> Swept {
        self.start_kill_leftovers(keep).wait()
    }

    /// [`Self::kill_leftovers`], leaving the wait for what it killed to [`PendingSweep::wait`];
    /// nothing is waited for on Unix.
    pub fn start_kill_leftovers(&self, keep: &[ProcessIdentity]) -> PendingSweep {
        PendingSweep {
            swept: kill_members(self.pid, keep),
            waiter: Waiter,
        }
    }

    /// Whether the process group the child leads has a member other than the child, or `None`
    /// when the system cannot list its processes; see [`group_has_members`].
    pub fn group_has_members(&self) -> Option<bool> {
        group_has_members(self.pid)
    }

    /// Reaps the child if it has exited, and says whether it did. For a child nothing else
    /// reaps, such as one started on a terminal; once it is reaped its pid is free to pass to
    /// another process, so nothing is sent through this handle any more.
    pub fn reap_if_exited(&self) -> io::Result<bool> {
        let mut status = 0;
        // SAFETY: `status` is a valid place for the status, and `WNOHANG` never blocks.
        match unsafe { libc::waitpid(raw(self.pid), &mut status, libc::WNOHANG) } {
            0 => Ok(false),
            -1 => Err(io::Error::last_os_error()),
            _ => Ok(true),
        }
    }
}

/// The system's own `pid_t` for `pid`.
fn raw(pid: ProcessId) -> libc::pid_t {
    pid.0 as libc::pid_t
}

fn number(signal: Signal) -> libc::c_int {
    match signal {
        Signal::Polite(Polite::Terminate) => libc::SIGTERM,
        Signal::Polite(Polite::HangUp) => libc::SIGHUP,
        Signal::Kill => libc::SIGKILL,
    }
}

/// Has `command` start in a session of its own (`setsid()`), which it leads, and so in a process
/// group of its own too. Not to be combined with [`lead_group`]: a process that already leads a
/// group cannot start a session.
pub(crate) fn lead_session(command: &mut Command) {
    // SAFETY: `setsid` takes no arguments and only affects this child, which has not returned
    // from `exec` yet. If it fails, the closure returns that error, `spawn` ends the child before
    // `exec` and returns the error, and nothing is started.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

/// Has `command` start in a process group of its own, which it leads (`setpgid(0, 0)`).
pub(crate) fn lead_group(command: &mut Command) {
    command.process_group(0);
}

/// Whether a failure to run a program was the file being busy (`ETXTBSY`): it is still open for
/// writing, as a file just written is until the writer's descriptor is closed.
pub(crate) fn is_text_busy(err: &anyhow::Error) -> bool {
    err.chain()
        .filter_map(|cause| cause.downcast_ref::<io::Error>())
        .any(|io| io.raw_os_error() == Some(libc::ETXTBSY))
}

/// Has `command` start apart from the daemon, for an application that outlives it, which nothing
/// waits on or ends: in a session of its own, as [`lead_session`].
pub(crate) fn detach(command: &mut Command) {
    lead_session(command);
}

/// Starts `command` as a process that outlives the daemon, with no stdio, in a session of its own
/// (so a signal to the daemon's process group never reaches it), and reaps it on another thread
/// while the daemon runs. `application` is the desktop application's pid, which Windows may need
/// to name; there is nothing to do with it here. Returns the process started, read before it can
/// be reaped, or `None` when its identity cannot be read (it ended at once, on Linux).
pub(crate) fn start_detached(
    mut command: Command,
    _application: Option<u32>,
) -> io::Result<Option<ProcessIdentity>> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    lead_session(&mut command);
    let mut child = command.spawn()?;
    let pid = child.id();
    let identity = proc_table::start_of(pid as i32).map(|start_micros| ProcessIdentity {
        pid: ProcessId(pid),
        start_micros,
    });
    std::thread::spawn(move || {
        child.wait().ok();
    });
    Ok(identity)
}

/// The daemon [`spawn_in_background`] started.
pub(crate) type BackgroundChild = std::process::Child;

/// Spawns `command` as the daemon the command line runs in the background: in a session of its own
/// with no controlling terminal, to keep running after the login that started it has closed. Its
/// stdout and stderr are pipes to the caller, and so is its stdin when `pipe_stdin`, null
/// otherwise, and those are the only descriptors it inherits, besides `listener`, when given, as
/// descriptor [`HANDED_FD`](crate::platform::listener_handover::HANDED_FD), which the caller
/// announces on the command line. The answer says whether the process stays in the job of whoever
/// started it, which no process on Unix does.
pub(crate) fn spawn_in_background(
    command: &mut Command,
    pipe_stdin: bool,
    listener: Option<&crate::platform::listener_handover::Kept>,
) -> io::Result<(BackgroundChild, bool)> {
    let stdin = if pipe_stdin {
        Stdio::piped()
    } else {
        Stdio::null()
    };
    command
        .stdin(stdin)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    lead_session(command);
    // Worked out here: the child may not look it up.
    let bound = descriptors::open_bound();
    // SAFETY: the hook only calls async-signal-safe functions and allocates nothing.
    unsafe { command.pre_exec(move || mark_inherited_descriptors_close_on_exec(bound)) };
    if let Some(listener) = listener {
        use crate::platform::listener_handover::{hand_over_in_child, raw, HANDED_FD};
        // Read here; `listener` outlives the spawn, so the descriptor is open in the child.
        let fd = raw(listener);
        // SAFETY: the hook only calls async-signal-safe functions and allocates nothing. It runs
        // after the one above, so the descriptor it opens is not marked close-on-exec again.
        unsafe { command.pre_exec(move || hand_over_in_child(fd, HANDED_FD)) };
    }
    command.spawn().map(|child| (child, false))
}

/// Makes every descriptor from 3 up close on `exec`, in the child between `fork` and `exec`, with
/// `bound` the number to walk below where there is no `close_range`
/// ([`descriptors::open_bound`]). `std` closes none of the starter's inheritable descriptors beyond
/// the standard three, and one that is a pipe a reader of the starter's output waits on
/// (`start 3>&1 | cat`) would be held open by the daemon for as long as it runs. Marking them
/// close-on-exec rather than closing them leaves the pipe `std` reports an `exec` failure through,
/// which is close-on-exec itself and has to stay open until then, in place. Async-signal-safe:
/// system calls only.
fn mark_inherited_descriptors_close_on_exec(bound: RawFd) -> io::Result<()> {
    // SAFETY: only this child's own descriptor flags change, and nothing in it needs a descriptor
    // beyond the standard three after the `exec`.
    unsafe { descriptors::mark_close_on_exec_from(3, bound) };
    Ok(())
}

/// Whether a service manager restarts this daemon on the status a planned restart ends it with:
/// `asked` (`--service-managed`, which a unit that restarts the daemon on that status passes), or
/// the environment showing this process to be the main process of a systemd service.
pub(crate) fn restarted_by_service_manager(asked: bool) -> bool {
    let invocation = std::env::var("INVOCATION_ID").ok();
    let exec_pid = std::env::var("SYSTEMD_EXEC_PID").ok();
    restart_is_managed(
        asked,
        invocation.as_deref(),
        exec_pid.as_deref(),
        std::process::id(),
    )
}

/// [`restarted_by_service_manager`] over the values it reads: `INVOCATION_ID`, `SYSTEMD_EXEC_PID`
/// and the process's own pid. systemd gives every process it starts for a unit `INVOCATION_ID` and,
/// from version 248, `SYSTEMD_EXEC_PID`, the pid of the process it started. A process that only
/// inherited them, such as a daemon started by hand from a shell a terminal emulator's service
/// runs, has another pid than the one named, so it is not the service; where systemd names no pid
/// there is no evidence either way. Both have to be present and well formed, the pid equal to
/// `own_pid`.
fn restart_is_managed(
    asked: bool,
    invocation: Option<&str>,
    exec_pid: Option<&str>,
    own_pid: u32,
) -> bool {
    let well_formed = invocation.is_some_and(|id| {
        !id.is_empty()
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    });
    asked
        || (well_formed && exec_pid.and_then(|pid| pid.trim().parse::<u32>().ok()) == Some(own_pid))
}

/// Has the calling process leave its session and its process group for new ones of its own, so
/// that a signal to the group it was started in, which whatever started it may send as soon as it
/// returns, does not reach it. For a process that outlives the command that started it.
pub(crate) fn leave_session() {
    // SAFETY: no arguments, and it only changes this process's own session.
    unsafe {
        libc::setsid();
    }
}

/// How the child `pid` stands, found out without reaping it (`WNOWAIT`), or `None` when `waitid`
/// cannot say — as when the child has already been reaped, its pid then free to pass to another
/// process, so `None` never allows a sweep.
pub(crate) fn unreaped_state(pid: ProcessId) -> Option<Unreaped> {
    // SAFETY: a zeroed `siginfo_t` is a valid buffer for `waitid` to fill in, and it is only read
    // once `waitid` has succeeded.
    unsafe {
        let mut info: libc::siginfo_t = std::mem::zeroed();
        let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
        if libc::waitid(libc::P_PID, pid.0 as libc::id_t, &mut info, flags) != 0 {
            return None;
        }
        // macOS can report a stop even with only WEXITED requested. A stopped child still owns
        // its live processes, so only an explicit exit permits their cleanup.
        if info.si_pid() == 0
            || !matches!(
                info.si_code,
                libc::CLD_EXITED | libc::CLD_KILLED | libc::CLD_DUMPED
            )
        {
            return Some(Unreaped::Running);
        }
        let success = info.si_code == libc::CLD_EXITED && info.si_status() == 0;
        Some(Unreaped::Exited { success })
    }
}

fn send(target: libc::pid_t, signal: Signal) -> Sent {
    send_number(target, number(signal))
}

fn send_number(target: libc::pid_t, number: libc::c_int) -> Sent {
    // SAFETY: a plain signal; what makes `target` still the process or group meant is the
    // caller's, as the callers of the public functions state.
    if unsafe { libc::kill(target, number) } == 0 {
        return Sent::Delivered;
    }
    let err = std::io::Error::last_os_error();
    if err.raw_os_error() == Some(libc::ESRCH) {
        Sent::Gone
    } else {
        Sent::Failed(err)
    }
}

/// Sends `signal` to the process `pid`. The caller holds it unreaped, or knows by its start time
/// that the pid is still its own, so the pid has not passed to another process.
pub(crate) fn signal_process(pid: ProcessId, signal: Signal) -> Sent {
    send(raw(pid), signal)
}

/// Sends `signal` to the process `id` names, if it still runs: the start time is read right
/// before the signal, which goes by pid alone, so a pid passed to another process is not signalled
/// but for the moment between the read and the signal.
pub(crate) fn signal_identified(id: &ProcessIdentity, signal: Signal) -> Sent {
    if !id.is_running() {
        return Sent::Gone;
    }
    signal_process(id.pid, signal)
}

/// Asks the daemon `id` names for a planned restart, if it still runs: `SIGUSR1`, which
/// [`restart_requested`] waits for. Its start time is read right before the signal, as for
/// [`signal_identified`]. A process that installed no handler for it is ended by it, so the caller
/// sends it only to a daemon whose owner record says it takes the request.
pub(crate) fn request_restart(id: &ProcessIdentity) -> Sent {
    if !id.is_running() {
        return Sent::Gone;
    }
    send_number(raw(id.pid), libc::SIGUSR1)
}

/// Asks the desktop application `id` names to quit without asking the user, if it still runs:
/// `SIGUSR1`, which the application installs a handler for (see "The application's copy of
/// `octoboardd`" in docs/product/daemon-command-line.md). Its start time is read right before the
/// signal, as for [`signal_identified`]. A process that installed no handler for it is ended by
/// it, so the caller sends it only to an application it has confirmed runs the bundle of this
/// executable (`platform::application::runs_bundle_of`), which handles it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn request_application_quit(id: &ProcessIdentity) -> Sent {
    if !id.is_running() {
        return Sent::Gone;
    }
    send_number(raw(id.pid), libc::SIGUSR1)
}

/// Sends `signal` to the process group `leader` leads, which a session leader does too. The
/// caller holds `leader` unreaped, or knows the group still has a member, so the group id is still
/// its own.
pub(crate) fn signal_group(leader: ProcessId, signal: Signal) -> Sent {
    send(-raw(leader), signal)
}

/// Whether the process group `leader` leads has a member other than the leader, or `None` when
/// the system cannot list its processes. A process found in that group is the leader's when the
/// caller holds `leader` unreaped, or knows the group has kept a member ever since the leader was
/// reaped; a caller asking only after the reap accepts that an emptied group whose id was taken
/// over within that gap answers for the newcomer.
pub(crate) fn group_has_members(leader: ProcessId) -> Option<bool> {
    let leader = raw(leader);
    // SAFETY: `getpgid` only reads; a pid that is gone in the meantime reports an error.
    Some(
        pids::all()?
            .into_iter()
            .any(|pid| pid != leader && unsafe { libc::getpgid(pid) } == leader),
    )
}

/// Kills every process in the session `leader` leads, other than the leader and the processes
/// `keep` names. The caller holds `leader` unreaped, so a process found in that session is the leader's; it may still be
/// running, but then a process it forks after the sweep is missed, so a leader is best swept
/// once it has exited.
fn kill_members(leader: ProcessId, keep: &[ProcessIdentity]) -> Swept {
    let leader = raw(leader);
    // A process killed in one pass may have forked just before it died, so passes repeat until
    // one signals no process it had not already signalled. A killed process can stay in the list
    // as a zombie, which is why those are remembered.
    const MAX_PASSES: usize = 3;
    let mut signalled = std::collections::HashSet::new();
    for _ in 0..MAX_PASSES {
        let Some(candidates) = pids::all() else {
            return Swept {
                killed: signalled.len(),
                complete: false,
                stuck: 0,
            };
        };
        let before = signalled.len();
        for pid in candidates {
            if pid == leader || signalled.contains(&pid) {
                continue;
            }
            if keep.iter().any(|kept| {
                kept.pid.0 as libc::pid_t == pid
                    && proc_table::start_of(pid) == Some(kept.start_micros)
            }) {
                continue;
            }
            // SAFETY: `getsid` only reads; a pid that is gone in the meantime reports an error.
            if unsafe { libc::getsid(pid) } != leader {
                continue;
            }
            // SAFETY: the pid was in the session of the unreaped leader a moment ago. It may have
            // exited since, which is the `ESRCH` that is ignored.
            if unsafe { libc::kill(pid, libc::SIGKILL) } == 0 {
                signalled.insert(pid);
            }
        }
        if signalled.len() == before {
            break;
        }
    }
    Swept {
        killed: signalled.len(),
        complete: true,
        stuck: 0,
    }
}

/// What [`PendingSweep::wait`] waits on: nothing on Unix, where a sweep's `SIGKILL` is not waited
/// for.
pub(crate) struct Waiter;

impl Waiter {
    pub(super) fn needs_wait(&self) -> bool {
        false
    }

    pub(super) fn wait(self) -> usize {
        0
    }
}

/// How many bytes of arguments a caller hands one program it starts, with room to spare below
/// the system's limit on what an `exec` carries (arguments and environment together, 256 KiB on
/// macOS and more on Linux).
pub(crate) const ARGUMENT_BYTES: usize = 96 * 1024;

/// The most bytes of arguments given to one program at all: [`ARGUMENT_BYTES`], as what an `exec`
/// carries holds the environment too, whose size is not known here.
pub(crate) const COMMAND_LINE_LIMIT: usize = ARGUMENT_BYTES;

/// The most the arguments may take where the host itself refuses a longer command line: none here,
/// where [`COMMAND_LINE_LIMIT`] is a budget of the daemon's own, far below what an `exec` carries.
pub(crate) const HOST_ARGUMENT_LIMIT: Option<usize> = None;

/// Whether `pid` is a process the host runs to give others a console: none on Unix, where a
/// terminal is the kernel's.
pub(crate) fn is_console_host(_pid: ProcessId) -> bool {
    false
}

/// Whether the process `id` is attached to a console that ends with the process `leader`: never on
/// Unix, where a terminal outlives the process that leads its session, and what sits in an agent's
/// own terminal session is never listed to be kept.
pub(crate) fn shares_console(_leader: &ProcessIdentity, _id: &ProcessIdentity) -> Option<bool> {
    Some(false)
}

/// How often [`watch_parent`] looks for its process.
pub(crate) const PARENT_POLL: std::time::Duration = std::time::Duration::from_secs(1);

/// Calls `on_gone` once the process `parent` is gone, polling for it. The process is followed by
/// its identity as the daemon started ([`Parent::read`], [`ProcessIdentity::is_running`], as a
/// clean-up run follows the command that started it), so a process given the pid once it has
/// ended is not taken for it; one that was gone, or could not be told, by then is gone at the first
/// poll. The caller is in the runtime: the watch is a task of it.
pub(crate) fn watch_parent(parent: Parent, on_gone: impl FnOnce() + Send + 'static) {
    watch_identity(parent.identity, on_gone);
}

/// [`watch_parent`] of the process `parent`, `None` being one already gone.
fn watch_identity(parent: Option<ProcessIdentity>, on_gone: impl FnOnce() + Send + 'static) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(PARENT_POLL).await;
            if !parent.is_some_and(|parent| parent.is_running()) {
                on_gone();
                break;
            }
        }
    });
}

/// Resolves when the host asks the daemon to end: Ctrl-C, SIGTERM, or SIGHUP, which a closing
/// terminal sends it. The handlers are installed by this call, not by the first poll of what it
/// returns, so a request made after it returns is not lost to the default action. Where the process
/// was started with SIGHUP ignored (`nohup`), a hang-up is not a request to end: the end of the SSH
/// session the daemon was started from leaves it running. Its handler is installed all the same,
/// so that the processes the daemon starts get SIGHUP's default action, as a handler is reset at
/// `exec` where an ignored signal stays ignored, and a hang-up the daemon sends them still ends
/// them.
pub(crate) fn shutdown_requested() -> impl std::future::Future<Output = ()> {
    use tokio::signal::unix::{signal, SignalKind};

    // A signal whose handler cannot be installed never arrives, so the others still end the daemon.
    let install = |kind: SignalKind, name: &str| match signal(kind) {
        Ok(stream) => Some(stream),
        Err(err) => {
            tracing::warn!(%err, "installing the {name} handler failed");
            None
        }
    };
    let mut sigint = install(SignalKind::interrupt(), "SIGINT");
    let mut sigterm = install(SignalKind::terminate(), "SIGTERM");
    let hang_up_ends = !is_ignored(libc::SIGHUP);
    if !hang_up_ends {
        tracing::info!(
            "SIGHUP was ignored when this process started (as nohup leaves it); a hang-up does not end it"
        );
    }
    let mut sighup = install(SignalKind::hangup(), "SIGHUP");
    async fn arrival(stream: &mut Option<tokio::signal::unix::Signal>) {
        match stream {
            Some(stream) => {
                stream.recv().await;
            }
            None => std::future::pending().await,
        }
    }
    async move {
        tokio::select! {
            _ = arrival(&mut sigint) => {}
            _ = arrival(&mut sigterm) => {}
            _ = async {
                if hang_up_ends {
                    arrival(&mut sighup).await;
                } else {
                    // Each hang-up is taken and dropped; a stream that has closed takes none.
                    if let Some(stream) = &mut sighup {
                        while stream.recv().await.is_some() {}
                    }
                    std::future::pending::<()>().await;
                }
            } => {}
        }
    }
}

/// Whether `signal`'s disposition is to be ignored (`SIG_IGN`), as `nohup` leaves `SIGHUP` for the
/// program it starts. Read without changing it; false where it cannot be read.
fn is_ignored(signal: libc::c_int) -> bool {
    // SAFETY: a zeroed `sigaction` is a valid buffer for the call to fill in; a null new action
    // only reads the current one, which is read once the call has succeeded.
    unsafe {
        let mut current: libc::sigaction = std::mem::zeroed();
        libc::sigaction(signal, std::ptr::null(), &mut current) == 0
            && current.sa_sigaction == libc::SIG_IGN
    }
}

/// Whether ordinary parting also ends the holder itself: terminal releases govern its exit.
pub(crate) fn holder_ends_at_ordinary_parting() -> bool {
    false
}

/// The planned-restart requests the host delivers to the daemon: `SIGUSR1`, which
/// [`request_restart`] sends.
pub(crate) struct RestartRequests(Option<tokio::signal::unix::Signal>);

impl RestartRequests {
    /// Whether the handler is installed, so that a request is taken rather than ending the daemon.
    pub(crate) fn installed(&self) -> bool {
        self.0.is_some()
    }

    /// Resolves at the next request; never, when the handler could not be installed.
    pub(crate) async fn next(&mut self) {
        match &mut self.0 {
            Some(stream) => {
                if stream.recv().await.is_none() {
                    std::future::pending::<()>().await;
                }
            }
            None => std::future::pending().await,
        }
    }
}

/// Installs the handler of the planned-restart request, so that from this call on the request is
/// taken rather than ending the daemon, which is what `SIGUSR1` does by default. Called before the
/// owner record that tells a `restart` the daemon takes it is written.
pub(crate) fn restart_requested() -> RestartRequests {
    use tokio::signal::unix::{signal, SignalKind};

    match signal(SignalKind::user_defined1()) {
        Ok(stream) => RestartRequests(Some(stream)),
        Err(err) => {
            tracing::warn!(%err, "installing the SIGUSR1 handler failed");
            RestartRequests(None)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::process::{Command, Stdio};

    use super::{is_ignored, restart_is_managed, shutdown_requested};
    use crate::platform::test_helper::{self, ROLE};
    use crate::test_support::PATIENCE;

    fn by_environment(invocation: Option<&str>, exec_pid: Option<&str>, own_pid: u32) -> bool {
        restart_is_managed(false, invocation, exec_pid, own_pid)
    }

    /// The parent watch follows the process it read as it began, not its pid: a process that has
    /// the pid with another start time (one given the pid once the parent ended) is no parent, and
    /// neither is a pid that had no process when the watch began. The process that does run under
    /// the identity keeps the watch quiet.
    #[tokio::test]
    async fn the_parent_watch_follows_the_parent_s_identity_not_its_pid() {
        use super::super::{ProcessId, ProcessIdentity};

        let own = ProcessIdentity {
            pid: ProcessId(std::process::id()),
            start_micros: super::proc_table::start_of(std::process::id() as i32)
                .expect("this process's start"),
        };
        let reused = ProcessIdentity {
            start_micros: own.start_micros + 1,
            ..own
        };
        let watched = |parent: Option<ProcessIdentity>| {
            let (gone, gone_rx) = tokio::sync::oneshot::channel();
            super::watch_identity(parent, move || {
                gone.send(()).ok();
            });
            gone_rx
        };
        let (mut running, reused, never) =
            (watched(Some(own)), watched(Some(reused)), watched(None));
        // As `main` reads it: the process the pid names as the daemon starts.
        let (gone, mut read) = tokio::sync::oneshot::channel();
        super::watch_parent(super::super::Parent::read(own.pid.0), move || {
            gone.send(()).ok();
        });
        // Several polls, each run to its end on the paused clock before the next.
        crate::test_support::runtime_advanced(super::PARENT_POLL.saturating_mul(3)).await;
        assert!(running.try_recv().is_err(), "the parent still runs");
        assert!(
            read.try_recv().is_err(),
            "the parent read at the start still runs"
        );
        for (gone, what) in [(reused, "another start time"), (never, "no process at all")] {
            tokio::time::timeout(PATIENCE, gone)
                .await
                .unwrap_or_else(|_| panic!("{what}: not taken for gone"))
                .expect("the callback ran");
        }
    }

    #[test]
    fn no_invocation_id_is_no_service() {
        assert!(!by_environment(None, None, 7));
        assert!(!by_environment(None, Some("7"), 7));
        assert!(!by_environment(Some(""), Some("7"), 7));
    }

    #[test]
    fn the_process_systemd_started_is_the_service() {
        assert!(by_environment(Some("abc"), Some("7"), 7));
        assert!(by_environment(Some("abc"), Some(" 7\n"), 7));
    }

    /// A daemon started by hand from a shell a service runs inherits both variables, with the pid
    /// of that shell.
    #[test]
    fn a_process_that_only_inherited_the_variables_is_not() {
        assert!(!by_environment(Some("abc"), Some("8"), 7));
        assert!(!by_environment(Some("abc"), Some("not a pid"), 7));
        assert!(!by_environment(Some("abc"), Some(""), 7));
    }

    /// Without the pid there is no evidence that this process is the one the unit started, so an
    /// inherited `INVOCATION_ID` alone does not make it a service.
    #[test]
    fn an_invocation_id_without_a_pid_is_not_enough() {
        assert!(!by_environment(Some("abc"), None, 7));
    }

    #[test]
    fn a_malformed_invocation_id_is_no_service() {
        assert!(!by_environment(Some("a b"), Some("7"), 7));
        assert!(!by_environment(Some("abc\n"), Some("7"), 7));
    }

    /// The explicit mode needs no evidence, and no environment withdraws it.
    #[test]
    fn the_explicit_mode_is_managed_whatever_the_environment_says() {
        assert!(restart_is_managed(true, None, None, 7));
        assert!(restart_is_managed(true, Some("abc"), Some("8"), 7));
        assert!(!restart_is_managed(false, None, None, 7));
    }

    /// Signal dispositions belong to the whole process, and tokio's handlers cannot be removed, so
    /// each case runs in a child: this test binary run again with only [`a_signal_helper`]
    /// selected, as `ROLE` says. Whatever the child asserts, its exit status carries.
    fn run_helper(role: &str) {
        let output = Command::new(test_helper::program())
            .args(test_helper::args(
                "platform::proc::unix::tests::a_signal_helper",
            ))
            .env(ROLE, role)
            .stdin(Stdio::null())
            .output()
            .expect("the test binary starts");
        assert!(
            output.status.success(),
            "the helper `{role}` ended with {}:\n{}\n{}",
            output.status,
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr),
        );
    }

    /// The disposition of `signal`, read without changing it.
    fn disposition(signal: libc::c_int) -> libc::sighandler_t {
        // SAFETY: a zeroed `sigaction` is a valid buffer for the call to fill in, and a null new
        // action only reads the current one.
        unsafe {
            let mut current: libc::sigaction = std::mem::zeroed();
            assert_eq!(libc::sigaction(signal, std::ptr::null(), &mut current), 0);
            current.sa_sigaction
        }
    }

    fn set_disposition(signal: libc::c_int, handler: libc::sighandler_t) {
        // SAFETY: only changes the disposition of a signal of this helper process.
        assert_ne!(unsafe { libc::signal(signal, handler) }, libc::SIG_ERR);
    }

    extern "C" fn nothing(_: libc::c_int) {}

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("the runtime")
    }

    /// The helper: does what `ROLE` names and panics where the behavior is not the expected one.
    /// A no-op in an ordinary run.
    #[test]
    fn a_signal_helper() {
        let Ok(role) = std::env::var(ROLE) else {
            return;
        };
        match role.as_str() {
            "hang-up-ignored" => {
                // What `nohup` leaves.
                set_disposition(libc::SIGHUP, libc::SIG_IGN);
                runtime().block_on(async {
                    use futures_util::FutureExt as _;
                    use tokio::signal::unix::{signal, SignalKind};

                    let mut requested = std::pin::pin!(shutdown_requested());
                    // A handler, not the ignore, so that the processes the daemon starts get the
                    // default action.
                    assert_ne!(
                        disposition(libc::SIGHUP),
                        libc::SIG_IGN,
                        "processes the daemon starts would inherit the ignored hang-up"
                    );
                    // A marker raised after the hang-up: once it has arrived, the hang-up has
                    // been delivered to every stream that listens for it.
                    let mut marker = signal(SignalKind::user_defined2()).expect("the marker");
                    // SAFETY: raising signals in this process, which has handlers for them.
                    assert_eq!(unsafe { libc::raise(libc::SIGHUP) }, 0);
                    assert_eq!(unsafe { libc::raise(libc::SIGUSR2) }, 0);
                    tokio::time::timeout(PATIENCE, marker.recv())
                        .await
                        .expect("the marker arrived");
                    assert!(
                        requested.as_mut().now_or_never().is_none(),
                        "a hang-up ended the wait for a shutdown request"
                    );
                    // SAFETY: as above; SIGTERM has a handler installed by `shutdown_requested`.
                    assert_eq!(unsafe { libc::raise(libc::SIGTERM) }, 0);
                    assert!(
                        tokio::time::timeout(PATIENCE, &mut requested).await.is_ok(),
                        "SIGTERM did not end the wait for a shutdown request"
                    );
                });
            }
            "hang-up-default" => {
                set_disposition(libc::SIGHUP, libc::SIG_DFL);
                runtime().block_on(async {
                    let requested = shutdown_requested();
                    // SAFETY: raising a signal in this process, which has a handler for it by now.
                    assert_eq!(unsafe { libc::raise(libc::SIGHUP) }, 0);
                    assert!(
                        tokio::time::timeout(PATIENCE, requested).await.is_ok(),
                        "a hang-up did not end the wait for a shutdown request"
                    );
                });
            }
            "dispositions" => {
                set_disposition(libc::SIGUSR1, libc::SIG_IGN);
                set_disposition(libc::SIGUSR2, libc::SIG_DFL);
                set_disposition(
                    libc::SIGALRM,
                    nothing as extern "C" fn(libc::c_int) as libc::sighandler_t,
                );
                assert!(is_ignored(libc::SIGUSR1), "an ignored signal");
                assert!(
                    !is_ignored(libc::SIGUSR2),
                    "a signal with its default action"
                );
                assert!(!is_ignored(libc::SIGALRM), "a signal with a handler");
                assert!(!is_ignored(10_000), "a signal number that cannot be read");
                // Reading changed nothing.
                assert_eq!(disposition(libc::SIGUSR1), libc::SIG_IGN);
                assert_eq!(disposition(libc::SIGUSR2), libc::SIG_DFL);
                assert_eq!(
                    disposition(libc::SIGALRM),
                    nothing as extern "C" fn(libc::c_int) as libc::sighandler_t
                );
            }
            other => panic!("no helper role `{other}`"),
        }
    }

    /// A daemon started by `nohup` has SIGHUP ignored: a hang-up must not end it, while SIGTERM
    /// still does.
    #[test]
    fn a_hang_up_does_not_end_the_wait_for_a_shutdown_request_where_it_was_ignored_at_start() {
        run_helper("hang-up-ignored");
    }

    #[test]
    fn a_hang_up_ends_the_wait_for_a_shutdown_request_where_it_has_its_default_action() {
        run_helper("hang-up-default");
    }

    #[test]
    fn a_signal_is_ignored_only_where_its_disposition_is_to_ignore_it() {
        run_helper("dispositions");
    }
}

/// The listener a background start hands to the process it starts: what the process finds as
/// descriptor 3, and that without one it finds none. The processes are this test binary run again
/// with only [`a_listener_helper`] selected, as `ROLE` says, so that what is asserted about the
/// descriptors is asserted in the process that inherited them, whose exit status carries it.
#[cfg(test)]
mod handed_listener_tests {
    use std::io::Read;
    use std::os::fd::AsRawFd;
    use std::process::{Command, ExitStatus};
    use std::sync::mpsc;

    use super::spawn_in_background;
    use crate::platform::listener_handover::{self, Kept, HANDED_FD};
    use crate::platform::test_helper::{self, ROLE};
    use crate::test_support::{KillOnDrop, PATIENCE};

    /// The variable that gives [`a_listener_helper`] the port its listener is on.
    const PORT: &str = "OCTOBOARD_TEST_HANDED_PORT";

    /// Whether `fd` is a socket that listens.
    fn is_listening(fd: libc::c_int) -> bool {
        crate::platform::listener_handover::is_listening(fd).unwrap_or(false)
    }

    /// The flags of `fd`, close-on-exec among them.
    fn flags_of(fd: libc::c_int) -> libc::c_int {
        // SAFETY: only reads the flags of a descriptor of this process.
        unsafe { libc::fcntl(fd, libc::F_GETFD) }
    }

    /// The helper process: does what `ROLE` names and panics where what it finds is not what is
    /// expected. A no-op in an ordinary run.
    ///
    /// - `adopt-and-accept`: takes the descriptor over as the daemon's successor does, on the
    ///   port `PORT` names, accepts the connection already waiting on it and reads `hello` from it.
    /// - `no-listener`: finds no listening socket as descriptor 3.
    /// - `hand-over`: puts a listener at descriptor 3 as the hook between `fork` and `exec` does,
    ///   from another descriptor and from descriptor 3 itself.
    #[test]
    fn a_listener_helper() {
        let Ok(role) = std::env::var(ROLE) else {
            return;
        };
        match role.as_str() {
            "adopt-and-accept" => {
                let port: u16 = std::env::var(PORT).unwrap().parse().unwrap();
                let listener = listener_handover::adopt(HANDED_FD, port).expect("taken over");
                // The connection that waited in the backlog; a port probe can wait there too.
                let mut stream = crate::test_support::accept_past_probes(&listener);
                // The accepted stream may inherit the listener's non-blocking mode.
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(PATIENCE)).unwrap();
                let mut said = [0u8; 5];
                stream.read_exact(&mut said).expect("what the client sent");
                assert_eq!(&said, b"hello");
            }
            "no-listener" => {
                assert!(
                    !is_listening(HANDED_FD),
                    "a listener was inherited as descriptor {HANDED_FD}"
                );
            }
            "hand-over" => {
                let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
                // A close-on-exec copy well above the standard descriptors, as the kept duplicate
                // is.
                // SAFETY: duplicates a descriptor this process owns, to a number not in use above
                // 10; the copy is closed with the process.
                let kept = unsafe { libc::fcntl(listener.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 10) };
                assert!(kept >= 10);
                assert_ne!(flags_of(kept) & libc::FD_CLOEXEC, 0);
                listener_handover::hand_over_in_child(kept, HANDED_FD).unwrap();
                assert!(is_listening(HANDED_FD));
                assert_eq!(
                    flags_of(HANDED_FD) & libc::FD_CLOEXEC,
                    0,
                    "open across exec"
                );

                // Where the descriptor is already the target, it only has to be made inheritable.
                // SAFETY: only sets the flags of a descriptor of this process.
                assert_ne!(
                    unsafe { libc::fcntl(HANDED_FD, libc::F_SETFD, libc::FD_CLOEXEC) },
                    -1
                );
                listener_handover::hand_over_in_child(HANDED_FD, HANDED_FD).unwrap();
                assert!(is_listening(HANDED_FD));
                assert_eq!(
                    flags_of(HANDED_FD) & libc::FD_CLOEXEC,
                    0,
                    "open across exec"
                );

                // A descriptor that is not open is an error, not a silent success.
                assert!(listener_handover::hand_over_in_child(1000, HANDED_FD).is_err());
            }
            other => panic!("no helper role `{other}`"),
        }
    }

    /// Starts the helper `role` in the background, handing it `listener`, and waits for it to end
    /// within [`PATIENCE`]: its exit status and what it wrote.
    fn run_in_background(role: &str, port: u16, listener: Option<&Kept>) -> (ExitStatus, String) {
        let mut command = Command::new(test_helper::program());
        command
            .args(test_helper::args(
                "platform::proc::unix::handed_listener_tests::a_listener_helper",
            ))
            .env(ROLE, role)
            .env(PORT, port.to_string());
        let (mut child, _in_starter_job) =
            spawn_in_background(&mut command, false, listener).expect("the background start");
        let mut guard = KillOnDrop(vec![child.id() as i32]);
        let mut stdout = child.stdout.take().expect("stdout was piped");
        let mut stderr = child.stderr.take().expect("stderr was piped");
        let (done, ended) = mpsc::channel();
        std::thread::spawn(move || {
            let mut said = String::new();
            stdout.read_to_string(&mut said).ok();
            stderr.read_to_string(&mut said).ok();
            let _ = done.send((child.wait().expect("the helper is reaped"), said));
        });
        let outcome = ended
            .recv_timeout(PATIENCE)
            .expect("the helper ended within the patience");
        guard.0.clear();
        outcome
    }

    /// A duplicate of a loopback listener, kept as the daemon keeps it, and the port.
    async fn kept_listener() -> (Kept, u16) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let kept = Kept::of(&listener).expect("a duplicate");
        // The daemon stops serving before it starts the successor.
        drop(listener);
        (kept, port)
    }

    /// The listener handed to a background start is descriptor 3 of the process it starts: it
    /// adopts it on the port, and a connection made while nobody served the port, queued in the
    /// backlog, is accepted from it with what the client sent.
    #[tokio::test]
    async fn a_listener_handed_to_a_background_start_is_taken_over_as_descriptor_three() {
        use std::io::Write;

        let (kept, port) = kept_listener().await;
        let mut client =
            std::net::TcpStream::connect(("127.0.0.1", port)).expect("queued, not refused");
        client.write_all(b"hello").unwrap();
        let (status, said) = run_in_background("adopt-and-accept", port, Some(&kept));
        assert!(status.success(), "the helper ended with {status}:\n{said}");
        // The helper is gone and the starter still holds its duplicate: the port is bound
        // though nothing serves it.
        assert!(
            std::net::TcpListener::bind(("127.0.0.1", port)).is_err(),
            "the port stayed bound"
        );
    }

    /// Without a listener to hand over the process inherits none, though the starter holds one:
    /// the kept duplicate is close-on-exec, and nothing else is passed on.
    #[tokio::test]
    async fn a_background_start_without_a_listener_inherits_none() {
        let (_kept, port) = kept_listener().await;
        let (status, said) = run_in_background("no-listener", port, None);
        assert!(status.success(), "the helper ended with {status}:\n{said}");
    }

    /// The hook that puts the listener at descriptor 3 does it from another descriptor and from
    /// descriptor 3 itself, leaving it open across `exec`, and refuses one that is not open.
    #[test]
    fn the_hook_puts_the_listener_at_descriptor_three_open_across_exec() {
        let (status, said) = run_in_background("hand-over", 0, None);
        assert!(status.success(), "the helper ended with {status}:\n{said}");
    }
}

/// Points this process's standard output at its error output, so that what it says from then on
/// goes there, and returns the original standard output, for a command that prints one answer for
/// a program on it (`octoboardd update --json`); `None` where that could not be done, standard
/// output then left as it was.
pub(crate) fn divert_stdout_to_stderr() -> Option<std::fs::File> {
    use std::io::Write as _;
    use std::os::fd::FromRawFd as _;
    std::io::stdout().flush().ok();
    // SAFETY: `fcntl` and `dup2` act on this process's own standard descriptors; the duplicate is
    // owned by the file made of it, and closed here where the second step fails. It is made
    // close-on-exec, so that no child (the next daemon a restart starts, say) inherits the
    // original standard output, which may be an SSH channel the caller waits on to close.
    unsafe {
        let saved = libc::fcntl(libc::STDOUT_FILENO, libc::F_DUPFD_CLOEXEC, 3);
        if saved < 0 {
            return None;
        }
        if libc::dup2(libc::STDERR_FILENO, libc::STDOUT_FILENO) < 0 {
            libc::close(saved);
            return None;
        }
        Some(std::fs::File::from_raw_fd(saved))
    }
}
