//! Processes on Windows, held by their handles and told apart by job objects. A child the daemon
//! starts is placed, before it runs its first instruction, in a job of its own (its reach: the
//! group or session it leads, on Unix) and, for a launch, in the launch's named job inside which
//! that one nests; what it starts lands in the same jobs, so a job lists exactly what descends
//! from its process, wherever it went. Launch jobs are never terminated as a whole: kept processes
//! are ended one by one, by handle, or left. A server's private reach is owner-bound instead:
//! closing its last handle ends every member, including after forced owner termination.
//!
//! A group kill also ends what the reach does not list: a process started by a packaged program
//! (the Microsoft Store's PowerShell) does not join its parent's job, so the kill walks the
//! process table for what descends from the reach's members ([`terminate_descendants`]).
//!
//! A session here is what is attached to its leader's console: what a process starts shares its
//! console unless it is started detached or on a console of its own, which is how a process leaves
//! the session. A session's sweep ([`ChildHandle::kill_leftovers`]) reaches only what is still on
//! the console, so a tree that left it outlives the leader however long it stays in the job, as a
//! tree kept or carried over to another launch must.
//!
//! A child started with `std::process::Command` (or tokio's) is started suspended by [`lead_group`]
//! or [`lead_session`] and let run by [`ChildHandle::started`] once it is in its jobs. A child the
//! platform starts itself, on a pseudoconsole, gets its jobs in its creation attributes from a
//! [`Placement`].

use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::Arc;

use windows_sys::Wdk::System::Threading::{NtQueryInformationProcess, PROCESSINFOCLASS};
use windows_sys::Win32::Foundation::{
    DuplicateHandle, GetLastError, DUPLICATE_SAME_ACCESS, ERROR_ACCESS_DENIED,
    ERROR_INVALID_PARAMETER, ERROR_MORE_DATA, HANDLE, INVALID_HANDLE_VALUE, WAIT_TIMEOUT,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob, JobObjectBasicProcessIdList,
    JobObjectExtendedLimitInformation, OpenJobObjectW, QueryInformationJobObject,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetExitCodeProcess, OpenThread, QueryFullProcessImageNameW, ResumeThread,
    TerminateProcess, WaitForSingleObject, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW,
    CREATE_SUSPENDED, INFINITE, PROCESS_ALL_ACCESS, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, THREAD_SUSPEND_RESUME,
};

mod create;

pub(super) use create::{create_with_std_handles, inherited, output, Attributes};
pub(crate) use create::{spawn_in_background, start_detached, BackgroundChild};

use super::{tag_value, TAG_VARIABLE};
use super::{
    PendingSweep, Polite, ProcessId, ProcessIdentity, Reach, Sent, SetEnv, Signal, Swept,
    UnitState, Unreaped,
};
use crate::platform::proc_table::{is_running, snapshot, start_of_handle, Process};

/// `JOB_OBJECT_ALL_ACCESS` (winnt.h): what a job is opened again with, to list, assign and query.
const JOB_OBJECT_ALL_ACCESS: u32 = 0x001F_001F;

/// `ProcessConsoleHostProcess` (ntpsapi.h), which `windows-sys` does not name: the console host
/// serving a process's console.
const PROCESS_CONSOLE_HOST_PROCESS: PROCESSINFOCLASS = 49;

/// The exit code a process the daemon ends is given: 1, as `kill` gives a process it ends on
/// Unix a status that is not success.
const KILLED: u32 = 1;

/// How long [`PendingSweep::wait`], and the crash cleanup's kill (`crash::kill_all`), wait for the
/// processes they ended to be gone.
/// `TerminateProcess` only starts the end: the process still runs down, still listed and still
/// holding its handles, a port among them, after its exit code says it exited. That takes
/// milliseconds; one still there after this is stuck in the kernel, and is not waited for any
/// longer.
const ENDED_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// [`ENDED_WAIT`], under test widened to [`crate::test_support::PATIENCE`]: the wait ends as soon
/// as the processes are gone, so a passing test pays nothing for it.
pub(super) fn ended_wait() -> std::time::Duration {
    #[cfg(test)]
    return ENDED_WAIT.max(crate::test_support::PATIENCE);
    #[cfg(not(test))]
    ENDED_WAIT
}

/// How many bytes of arguments a caller hands one program it starts, with room to spare below
/// the 32767 UTF-16 units a command line holds: an argument's UTF-8 bytes are never fewer than its
/// UTF-16 units, and the rest is left for the program's path and the quoting.
pub(crate) const ARGUMENT_BYTES: usize = 24 * 1024;

/// The most UTF-16 units a command line holds, the program's path and the closing NUL among them.
pub(crate) const COMMAND_LINE_LIMIT: usize = 32_767;

/// What a program adds to its command line beside its arguments, in UTF-16 units: its path, its
/// two quotes and the closing NUL. A launch is planned before its program is resolved, so the path
/// is taken at `MAX_PATH`, whose 260 units count a NUL of their own.
const PROGRAM_UNITS: usize = 260 + 2;

/// The most the arguments may take of a command line the host itself takes, past which it starts no
/// program.
pub(crate) const HOST_ARGUMENT_LIMIT: Option<usize> = Some(COMMAND_LINE_LIMIT - PROGRAM_UNITS);

fn last_error() -> io::Error {
    io::Error::last_os_error()
}

/// `name` as a NUL-terminated wide string.
fn wide(name: &str) -> Vec<u16> {
    name.encode_utf16().chain(std::iter::once(0)).collect()
}

/// A job object.
#[derive(Debug)]
pub(crate) struct Job(OwnedHandle);

impl Job {
    /// A new job with no name, which nothing else can open.
    fn anonymous() -> io::Result<Self> {
        // SAFETY: null attributes and a null name ask for a plain unnamed job.
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        Self::owned(raw)
    }

    /// The job called `name`: created, or the one that has the name already.
    fn named(name: &str) -> io::Result<Self> {
        let name = wide(name);
        // SAFETY: `name` is NUL-terminated and alive for the call.
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), name.as_ptr()) };
        Self::owned(raw)
    }

    /// The job called `name`, while something holds a handle on it, which keeps its name.
    fn open(name: &str) -> Option<Self> {
        let name = wide(name);
        // SAFETY: `name` is NUL-terminated and alive for the call.
        let raw = unsafe { OpenJobObjectW(JOB_OBJECT_ALL_ACCESS, 0, name.as_ptr()) };
        Self::owned(raw).ok()
    }

    fn owned(raw: HANDLE) -> io::Result<Self> {
        if raw.is_null() {
            return Err(last_error());
        }
        // SAFETY: a valid handle a job call returned, owned from here.
        Ok(Self(unsafe { OwnedHandle::from_raw_handle(raw) }))
    }

    /// The handle, for a process's creation attributes ([`Placement::job_list`]).
    pub(crate) fn raw(&self) -> HANDLE {
        self.0.as_raw_handle()
    }

    fn assign(&self, process: HANDLE) -> io::Result<()> {
        // SAFETY: both handles are open for the call.
        if unsafe { AssignProcessToJobObject(self.raw(), process) } == 0 {
            return Err(last_error());
        }
        Ok(())
    }

    /// Only the owner holds this unnamed job: losing that owner must end its servers even
    /// when no shutdown or crash handler can run. Launch jobs cannot use this policy because
    /// their members can be kept and carry handles on the launch job themselves.
    fn end_with_owner(&self) -> io::Result<()> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the handle is open and `limits` has the layout and size the API requires.
        if unsafe {
            SetInformationJobObject(
                self.raw(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        } == 0
        {
            return Err(last_error());
        }
        Ok(())
    }

    /// Whether the process `process` is a handle on is in the job: what makes a pid listed by
    /// [`Self::pids`] still the member's once it is opened, since the handle then holds the pid.
    fn holds(&self, process: HANDLE) -> bool {
        let mut result = 0;
        // SAFETY: `result` is a valid place for the answer; both handles are open.
        unsafe { IsProcessInJob(process, self.raw(), &mut result) != 0 && result != 0 }
    }

    /// The pids of the processes in the job and in the jobs nested in it. A list that may have
    /// been cut short is not answered.
    fn pids(&self) -> io::Result<Vec<u32>> {
        let mut room = 64usize;
        for _ in 0..6 {
            // Two `u32` counts, then the pids as `usize`s.
            let mut list = vec![0usize; room + 1];
            // SAFETY: the list is writable for the size given.
            let read = unsafe {
                QueryInformationJobObject(
                    self.raw(),
                    JobObjectBasicProcessIdList,
                    list.as_mut_ptr().cast(),
                    (list.len() * size_of::<usize>()) as u32,
                    std::ptr::null_mut(),
                )
            };
            let assigned = list[0] as u32 as usize;
            let listed = (list[0] >> 32) as usize;
            // A list too small for every member fails with `ERROR_MORE_DATA` on some systems and
            // succeeds cut short on others; either way it is taken again with room for all.
            if read == 0 || listed < assigned {
                // SAFETY: a plain call.
                if read == 0 && unsafe { GetLastError() } != ERROR_MORE_DATA {
                    return Err(last_error());
                }
                room = assigned.max(room) * 2;
                continue;
            }
            return Ok(list[1..=listed.min(room)]
                .iter()
                .map(|&pid| pid as u32)
                .collect());
        }
        Err(io::Error::other(
            "the job's members kept outgrowing the list",
        ))
    }
}

/// The name of the job of the launch `launch` of the daemon instance `instance`. `Local\` names
/// live in the user's logon session.
fn job_name(instance: &str, launch: &str) -> String {
    format!(r"Local\octoboard-{instance}-{launch}")
}

/// What tells one launch's processes from any other's: the launch's named job, which every process
/// started into it, and what those start, is in. A job's name lasts only while a handle on it is
/// open, so each process started into it is given one ([`Placement::started`]): the next start of
/// the daemon finds the job by name again while such a process runs. Its members also carry the
/// launch's tag in their environment, though nothing here reads another process's environment.
#[derive(Debug, Clone)]
pub struct Containment {
    tag: String,
    job: Arc<Job>,
}

impl Containment {
    /// The containment of the launch `launch` of the daemon instance `instance`: its job, made
    /// now.
    pub fn create(instance: &str, launch: &str) -> io::Result<Self> {
        Ok(Self {
            tag: tag_value(instance, launch),
            job: Arc::new(Job::named(&job_name(instance, launch))?),
        })
    }

    /// Puts the launch's tag into `environment`. Nothing on Windows reads it back; it keeps the
    /// launch's environment the same on every host.
    pub fn prepare(&self, environment: &mut impl SetEnv) {
        environment.set_env(TAG_VARIABLE, &self.tag);
    }

    /// The processes in the launch's job, and in the jobs nested in it: what the launch started
    /// and what descends from that, the hidden console host a process started without a window
    /// was given included. `None` when the job cannot be read.
    pub fn members(&self) -> Option<Vec<ProcessId>> {
        let pids = self.job.pids().ok()?;
        Some(pids.into_iter().map(ProcessId).collect())
    }

    /// The containment of a launch of an earlier run of the daemon, while one of the processes it
    /// started still holds the job's name.
    pub fn reopen(instance: &str, launch: &str) -> Option<Self> {
        Some(Self {
            tag: tag_value(instance, launch),
            job: Arc::new(Job::open(&job_name(instance, launch))?),
        })
    }

    /// The containment of the launch `launch` of the daemon instance `instance`, which another
    /// process made, for a process that starts the launch's program on its behalf (a holder): on
    /// Windows the same as [`Self::create`], which opens the job by its name while its maker holds
    /// it.
    pub fn join_launch(instance: &str, launch: &str) -> io::Result<Self> {
        Self::create(instance, launch)
    }

    /// The containment of the agent launch `launch` of the daemon instance `instance`: on Windows
    /// the same as [`Self::create`], since a job is never terminated as a whole.
    pub fn for_launch(instance: &str, launch: &str) -> io::Result<Self> {
        Self::create(instance, launch)
    }

    /// The containment of the agent launch `launch` of the daemon instance `instance` that a
    /// holder is to start: on Windows the same as [`Self::create`], the holder opening the job by
    /// its name.
    pub fn for_held_launch(instance: &str, launch: &str) -> io::Result<Self> {
        Self::create(instance, launch)
    }

    /// Nothing to settle on Windows: the job was made with the containment.
    pub fn place_with_host(&self, _host: &ProcessIdentity) {}

    /// Nothing to note on Windows, where a job is found by its name alone.
    pub fn note_host(_host: &ProcessIdentity) {}

    /// The launches whose containments are still there from an earlier run, where the host can
    /// list them: none here, since a job is found only by its name ([`Self::reopen`]).
    pub fn leftovers(_instance: &str) -> Vec<String> {
        Vec::new()
    }

    /// Whether processes can be moved out of the containment: not here, since a process never
    /// leaves a job.
    pub fn releases_members(&self) -> bool {
        false
    }

    /// Moves processes into the containment, where the host can: not here, since a process
    /// never leaves a job.
    pub fn adopt(&self, _ids: &[ProcessIdentity]) {}

    /// Moves processes out of the containment so that its end does not reach them, where the
    /// host can: not here, where its end reaches nothing ([`Self::end`]), so none is left to it.
    pub fn release(&self, _ids: &[ProcessIdentity], _into: Option<&Containment>) -> bool {
        true
    }

    /// Kills what is left in the containment, where the host does that as a whole: not here,
    /// where kept processes stay in the job and the launch's processes are ended one by one.
    pub fn end(&self, _spared: &[(ProcessIdentity, Option<&Containment>)]) -> bool {
        true
    }
}

/// The jobs a child is put in as it starts: the containment's, when it has one, and a job of its
/// own nested in it, its reach. In that order, since a job a process joins after another must be
/// empty or already above it. A child the platform starts itself with `CreateProcessW` takes them
/// in its `PROC_THREAD_ATTRIBUTE_JOB_LIST` ([`Self::job_list`]), which puts it in them before it
/// runs; a child started suspended is put in them by [`Self::assign`] before it is let run, as
/// [`ChildHandle::started`] does.
pub(crate) struct Placement {
    containment: Option<Containment>,
    reach: Job,
    session: bool,
}

impl Placement {
    /// The jobs of a child that leads what `reach` names, in `containment` when given.
    pub(crate) fn new(reach: Reach, containment: Option<&Containment>) -> io::Result<Self> {
        Ok(Self {
            containment: containment.cloned(),
            reach: Job::anonymous()?,
            session: reach == Reach::Session,
        })
    }

    /// A server's private reach ends with its owner. Its jobs must be supplied at creation,
    /// so the server is protected even when its owner dies before creation returns.
    pub(crate) fn server(containment: Option<&Containment>) -> io::Result<Self> {
        let placement = Self::new(Reach::Session, containment)?;
        placement.reach.end_with_owner()?;
        Ok(placement)
    }

    /// The job handles for the child's job list attribute, in the order it must join them.
    pub(crate) fn job_list(&self) -> Vec<HANDLE> {
        self.containment
            .iter()
            .map(|containment| containment.job.raw())
            .chain(std::iter::once(self.reach.raw()))
            .collect()
    }

    /// Puts the child `process` is a handle on into the jobs, for one started suspended.
    pub(crate) fn assign(&self, process: HANDLE) -> io::Result<()> {
        if let Some(containment) = &self.containment {
            containment.job.assign(process)?;
        }
        self.reach.assign(process)
    }

    /// The handle on the child `pid`, already in the jobs, whose `process` handle the caller hands
    /// over. The child is given a handle on the containment's job, which keeps the job's name for
    /// as long as the child runs; the child itself never learns of it.
    pub(crate) fn started(self, pid: ProcessId, process: OwnedHandle) -> io::Result<ChildHandle> {
        if let Some(containment) = &self.containment {
            let mut held: HANDLE = std::ptr::null_mut();
            // SAFETY: every handle is open for the call; the copy is made in the child's handle
            // table and closed when the child exits.
            let duplicated = unsafe {
                DuplicateHandle(
                    GetCurrentProcess(),
                    containment.job.raw(),
                    process.as_raw_handle(),
                    &mut held,
                    0,
                    0,
                    DUPLICATE_SAME_ACCESS,
                )
            };
            if duplicated == 0 {
                return Err(last_error());
            }
        }
        Ok(ChildHandle {
            pid,
            process,
            reach: self.reach,
            session: self.session,
            polite: None,
        })
    }
}

/// What a polite stop of a child does where the platform knows how, as a terminal's process is
/// asked to end through its terminal ([`ChildHandle::with_polite_stop`]).
pub(crate) type PoliteStop = Box<dyn Fn(Polite) -> Sent + Send + Sync>;

/// A child process the caller started, held by a handle on it, which keeps its pid its own, and
/// with the job that holds what it starts.
pub struct ChildHandle {
    pid: ProcessId,
    process: OwnedHandle,
    /// The job only this child and what descends from it are in.
    reach: Job,
    /// The child leads a session: its kill ends it alone, and what it started on its console is
    /// ended by [`Self::kill_leftovers`]. A group's kill ends everything in the reach.
    session: bool,
    polite: Option<PoliteStop>,
}

impl std::fmt::Debug for ChildHandle {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ChildHandle")
            .field("pid", &self.pid)
            .field("session", &self.session)
            .field("polite", &self.polite.is_some())
            .finish()
    }
}

impl ChildHandle {
    /// Takes on the child `pid`, just started suspended through [`lead_group`] or
    /// [`lead_session`] (as `reach` names) and not yet waited on: puts it into its jobs, in
    /// `containment` when given, and lets it run. On an error the child is still suspended, for
    /// the caller to kill.
    pub fn started(
        pid: ProcessId,
        reach: Reach,
        containment: Option<&Containment>,
    ) -> io::Result<Self> {
        let process = Process::open(pid.0, PROCESS_ALL_ACCESS)
            .ok_or_else(last_error)?
            .into_handle();
        let placement = Placement::new(reach, containment)?;
        placement.assign(process.as_raw_handle())?;
        let handle = placement.started(pid, process)?;
        resume(pid)?;
        Ok(handle)
    }

    /// Has a polite stop of the child do `stop`, for a child the platform knows how to ask.
    pub(crate) fn with_polite_stop(mut self, stop: PoliteStop) -> Self {
        self.polite = Some(stop);
        self
    }

    pub fn pid(&self) -> ProcessId {
        self.pid
    }

    /// The handle on the process, for the crash cleanup.
    pub(crate) fn process(&self) -> HANDLE {
        self.process.as_raw_handle()
    }

    /// The child's reach, for the crash cleanup.
    pub(crate) fn reach(&self) -> &Job {
        &self.reach
    }

    /// Whether the child has exited. The handle keeps its pid its own either way, so the host can
    /// always say.
    pub fn exited_unreaped(&self) -> Option<bool> {
        Some(!is_running(self.process()))
    }

    /// Whether the child, having exited, ended with exit code 0; `None` while it runs and when
    /// its exit code cannot be read. The handle keeps the code readable until it is dropped.
    pub fn exited_successfully(&self) -> Option<bool> {
        if is_running(self.process()) {
            return None;
        }
        let mut code = 0;
        // SAFETY: the handle is open for as long as `self` lives, and `code` is writable.
        let read = unsafe { GetExitCodeProcess(self.process(), &mut code) };
        (read != 0).then_some(code == 0)
    }

    /// Asks the child to end as `how` says, where it can be asked: a terminal's process through
    /// its terminal. A process without one has no request it takes, so that is unsupported and
    /// the caller ends it.
    pub fn stop(&self, how: Polite) -> Sent {
        match &self.polite {
            Some(stop) => stop(how),
            None => unsupported(),
        }
    }

    /// Ends the child, and for a group what it started too: every member of the reach, the child
    /// among them, and then it **blocks** until they are gone, the child included where the reach
    /// could be listed, for [`ended_wait`] at most ([`PendingSweep::wait`]).
    pub fn kill(&self) -> Sent {
        if self.session {
            return terminate(self.process());
        }
        // Taken before the members end, while what they started can still be told from a pid that
        // passed to another process.
        let kin = kin_of(&self.reach, self.pid);
        let mut pending = terminate_members(&self.reach, &[], None, None);
        let (killed, held) = terminate_descendants(&kin);
        pending.swept.killed += killed;
        pending.waiter.0.extend(held);
        // Not a repeat of the sweep's end of the child where the reach could not be listed: the
        // sweep then ended nothing, and this ends the child (unwaited). Otherwise it finds the
        // child ended already, and what it answers is used only when the sweep killed nothing.
        let ended = terminate(self.process());
        let swept = pending.wait();
        if swept.stuck > 0 {
            tracing::warn!(
                pid = self.pid.0,
                stuck = swept.stuck,
                "processes of a group the kill waited for had not ended within the wait"
            );
        }
        match ended {
            _ if swept.killed > 0 => Sent::Delivered,
            // Refused while it was on its way out, and gone since.
            Sent::Failed(_) if !is_running(self.process()) => Sent::Gone,
            ended => ended,
        }
    }

    /// Ends what the child started that is still on its console, its session, wherever it went
    /// in the reach, other than the child itself and the processes `keep` names, and **blocks**
    /// until they are gone, for [`ended_wait`] at most. What was started detached or on a console
    /// of its own has left the session and is not reached. The child's console is still known
    /// once it has exited, so the sweep is best made then.
    pub fn kill_leftovers(&self, keep: &[ProcessIdentity]) -> Swept {
        self.start_kill_leftovers(keep).wait()
    }

    /// [`Self::kill_leftovers`], leaving the wait for what it ended to [`PendingSweep::wait`]: for
    /// a caller that holds a lock, or runs on the async runtime, while it ends them.
    pub fn start_kill_leftovers(&self, keep: &[ProcessIdentity]) -> PendingSweep {
        let nothing = |complete| PendingSweep {
            swept: Swept {
                killed: 0,
                complete,
                stuck: 0,
            },
            waiter: Waiter(Vec::new()),
        };
        match console_of(self.process()) {
            Console::Host(host) => terminate_members(&self.reach, keep, Some(self.pid), Some(host)),
            // A child that never connected to a console can have started nothing on one.
            Console::None => nothing(true),
            Console::Unknown => nothing(false),
        }
    }

    /// Whether the child has exited, which is all reaping is here: the handle holds the pid until
    /// it is dropped.
    pub fn reap_if_exited(&self) -> io::Result<bool> {
        Ok(!is_running(self.process()))
    }

    /// Whether the child's reach has a process besides the child, or `None` when it cannot be
    /// read.
    pub fn group_has_members(&self) -> Option<bool> {
        let pids = self.reach.pids().ok()?;
        Some(pids.into_iter().any(|pid| pid != self.pid.0))
    }
}

/// Lets the child `pid`, started suspended, run: resumes its one thread.
fn resume(pid: ProcessId) -> io::Result<()> {
    // SAFETY: a plain call; the handle is owned below.
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if raw == INVALID_HANDLE_VALUE {
        return Err(last_error());
    }
    // SAFETY: a valid handle the call above returned, owned from here.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut entry = THREADENTRY32 {
        dwSize: size_of::<THREADENTRY32>() as u32,
        ..Default::default()
    };
    let mut resumed = false;
    // SAFETY: `entry` is a `THREADENTRY32` with its size set, alive for each call.
    let mut more = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) } != 0;
    while more {
        if entry.th32OwnerProcessID == pid.0 {
            // SAFETY: a plain call; the handle is owned below.
            let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
            if thread.is_null() {
                return Err(last_error());
            }
            // SAFETY: a valid handle the call above returned, owned from here.
            let thread = unsafe { OwnedHandle::from_raw_handle(thread) };
            // SAFETY: the handle is open with the access the call needs.
            if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
                return Err(last_error());
            }
            resumed = true;
        }
        // SAFETY: as above.
        more = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) } != 0;
    }
    if resumed {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::NotFound,
            "the started process has no thread to resume",
        ))
    }
}

/// What a polite request answers where the host has none to send.
fn unsupported() -> Sent {
    Sent::Failed(io::Error::new(
        io::ErrorKind::Unsupported,
        "a process without a terminal takes no polite request to end on Windows",
    ))
}

/// Ends the process `process` is a handle on.
fn terminate(process: HANDLE) -> Sent {
    if !is_running(process) {
        return Sent::Gone;
    }
    // SAFETY: the handle is open; the process it names is still that process.
    if unsafe { TerminateProcess(process, KILLED) } != 0 {
        return Sent::Delivered;
    }
    let err = last_error();
    // Ending a process that is already exiting is refused.
    if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) && !is_running(process) {
        Sent::Gone
    } else {
        Sent::Failed(err)
    }
}

/// Ends the process `process` is a handle on, for a cleanup or a test that needs it gone, and
/// waits until it is, for [`ended_wait`] at most: `TerminateProcess` only starts the end, and a
/// process still running down holds the handles it inherited. A process already on its way out,
/// refused while it is not signalled yet, is waited for all the same. The handle needs
/// `PROCESS_TERMINATE` and `SYNCHRONIZE`. Blocking.
pub(crate) fn end_and_wait(process: HANDLE) {
    match terminate(process) {
        Sent::Delivered | Sent::Gone => {}
        Sent::Failed(err) if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {}
        Sent::Failed(err) => {
            tracing::warn!(%err, "ending a process failed");
            return;
        }
    }
    let millis = u32::try_from(ended_wait().as_millis()).unwrap_or(INFINITE - 1);
    // SAFETY: the handle is open, with `SYNCHRONIZE`, for the call.
    if unsafe { WaitForSingleObject(process, millis) } == WAIT_TIMEOUT {
        tracing::warn!("a process ended is still not gone");
    }
}

/// Ends every process in `job` other than `spared`, the processes `keep` names and console hosts,
/// and, given `on_console`, other than those not attached to the console the host with that pid
/// serves, one by one: a pid the job listed is opened and checked to be in the job still before it
/// is ended, so it is never another process's. A console host serves every process on its console,
/// a kept one among them, and ends by itself once none is left. Passes repeat while one ends a
/// process the last did not, since a process may start another just before it is ended. What it
/// ended, and what it found already on its way out, is left for [`PendingSweep::wait`] to wait on.
fn terminate_members(
    job: &Job,
    keep: &[ProcessIdentity],
    spared: Option<ProcessId>,
    on_console: Option<u32>,
) -> PendingSweep {
    const MAX_PASSES: usize = 3;
    let mut killed = 0;
    // The handles on what was ended or found ending, kept open to wait on (the pid stays theirs
    // meanwhile), and their pids, so a pass finding one again does not take it twice; and the
    // pids that could not be ended, so none is tried and warned about again.
    let mut ending = Vec::new();
    let mut waited = std::collections::HashSet::new();
    let mut refused = std::collections::HashSet::new();
    let mut complete = true;
    for _ in 0..MAX_PASSES {
        let Ok(pids) = job.pids() else {
            complete = false;
            break;
        };
        let before = killed;
        for pid in pids {
            if Some(ProcessId(pid)) == spared || waited.contains(&pid) || refused.contains(&pid) {
                continue;
            }
            let Some(process) = Process::open(
                pid,
                PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            ) else {
                continue;
            };
            if !job.holds(process.raw()) || runs_console_host(process.raw()) {
                continue;
            }
            // Only what is on the leader's console: one detached or on a console of its own has
            // left the session, and one still starting, not connected to a console yet, is left,
            // as which it joins is not known.
            if on_console.is_some_and(|host| console_of(process.raw()) != Console::Host(host)) {
                continue;
            }
            let start = start_of_handle(process.raw());
            if keep
                .iter()
                .any(|kept| kept.pid.0 == pid && Some(kept.start_micros) == start)
            {
                continue;
            }
            match terminate(process.raw()) {
                Sent::Delivered => {
                    killed += 1;
                    waited.insert(pid);
                    ending.push(process);
                }
                Sent::Gone => {}
                // Ending a process already on its way out is refused while it is not signalled
                // yet; it is waited for all the same, as it still holds what it held.
                Sent::Failed(err) if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
                    waited.insert(pid);
                    ending.push(process);
                }
                Sent::Failed(err) => {
                    refused.insert(pid);
                    tracing::warn!(pid, %err, "ending a process left in the reach failed");
                }
            }
        }
        if killed == before {
            break;
        }
    }
    PendingSweep {
        swept: Swept {
            killed,
            complete,
            stuck: 0,
        },
        waiter: Waiter(ending),
    }
}

/// A process held by its handle, which keeps its pid its own, with when it started.
pub(super) struct Kin {
    pid: u32,
    pub(super) start: u64,
    _held: Process,
}

impl Kin {
    /// Takes hold of `pid`, or `None` when there is no such process or it is refused.
    pub(super) fn open(pid: u32) -> Option<Self> {
        let process = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let start = process.start()?;
        Some(Self {
            pid,
            start,
            _held: process,
        })
    }
}

/// The members of `job`, and the leader `leader` where it is not listed, as [`Kin`]: the roots
/// [`terminate_descendants`] looks for what descends from.
fn kin_of(job: &Job, leader: ProcessId) -> Vec<Kin> {
    let mut pids = job.pids().unwrap_or_default();
    if !pids.contains(&leader.0) {
        pids.push(leader.0);
    }
    pids.into_iter().filter_map(Kin::open).collect()
}

/// Ends what `roots` started and a job does not list, which no job's termination reaches: a
/// process started by a packaged program (the Microsoft Store's PowerShell) does not join the job
/// its parent is in. The process table lists every process under the pid that started it, and
/// Windows never reparents, so what descends from a root is found through it, transitively and
/// whether or not the root is still running. A process counts as a descendant only if it started
/// no earlier than its parent: a pid passed to another process, which started earlier than the
/// process it is taken for the parent of, is never ended. The roots themselves, console hosts and
/// the daemon are left. Passes repeat while one ends a process the last did not, since a process
/// may start another just before it is ended. Gives how many were ended, and the handles on every
/// process found (they keep its pid its own), for [`PendingSweep::wait`] to wait on.
pub(super) fn terminate_descendants(roots: &[Kin]) -> (usize, Vec<Process>) {
    const MAX_PASSES: usize = 3;
    let own = std::process::id();
    // The pid and start of everything known to descend from a root, the roots included.
    let mut known: std::collections::HashMap<u32, u64> =
        roots.iter().map(|kin| (kin.pid, kin.start)).collect();
    let mut killed = 0;
    let mut held = Vec::new();
    for _ in 0..MAX_PASSES {
        let Some(listed) = snapshot() else { break };
        let first_new = held.len();
        let before = killed;
        // Each round finds what the last found started, down to the leaves.
        loop {
            let found = held.len();
            for entry in &listed {
                if entry.pid == own || known.contains_key(&entry.pid) {
                    continue;
                }
                let Some(&parent_start) = known.get(&entry.ppid) else {
                    continue;
                };
                let Some(process) = Process::open(
                    entry.pid,
                    PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                ) else {
                    continue;
                };
                let Some(start) = process.start() else {
                    continue;
                };
                if start < parent_start || runs_console_host(process.raw()) {
                    continue;
                }
                known.insert(entry.pid, start);
                held.push((entry.pid, process));
            }
            if held.len() == found {
                break;
            }
        }
        if held.len() == first_new {
            break;
        }
        for (pid, process) in &held[first_new..] {
            match terminate(process.raw()) {
                Sent::Delivered => killed += 1,
                Sent::Gone => {}
                // Ending a process already on its way out is refused while it is not signalled
                // yet; it is waited for all the same.
                Sent::Failed(err) if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {}
                Sent::Failed(err) => {
                    tracing::warn!(pid, %err, "ending a process a member started failed");
                }
            }
        }
        if killed == before {
            break;
        }
    }
    (
        killed,
        held.into_iter().map(|(_, process)| process).collect(),
    )
}

/// What [`PendingSweep::wait`] waits on: handles on the processes a sweep ended, or found already
/// on their way out. `TerminateProcess` only starts the end: an ended process still runs down,
/// still listed and still holding its handles, a port among them, after its exit code says it
/// exited.
pub(crate) struct Waiter(Vec<Process>);

impl Waiter {
    pub(super) fn needs_wait(&self) -> bool {
        !self.0.is_empty()
    }

    /// Waits until each process is gone, for [`ended_wait`] at most in all, and returns how many
    /// had not ended by then. A process the wait could not be made on is not counted.
    pub(super) fn wait(self) -> usize {
        let deadline = std::time::Instant::now() + ended_wait();
        let mut stuck = 0;
        for process in &self.0 {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            let millis = u32::try_from(left.as_millis()).unwrap_or(INFINITE - 1);
            // SAFETY: the handle is open, with `SYNCHRONIZE`, for the call.
            if unsafe { WaitForSingleObject(process.raw(), millis) } == WAIT_TIMEOUT {
                stuck += 1;
            }
        }
        stuck
    }
}

/// Has `command` start in a process group of its own, without a window of its own, and suspended,
/// for [`ChildHandle::started`] to put into its jobs and let run. It shares the daemon's console.
pub(crate) fn lead_group(command: &mut Command) {
    command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_SUSPENDED);
}

/// Has `command` start as [`lead_group`] does, with a hidden console of its own instead of the
/// daemon's, so that nothing that ends the daemon's console reaches it.
pub(crate) fn lead_session(command: &mut Command) {
    command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | CREATE_SUSPENDED);
}

/// Has `command` start apart from the daemon, as [`lead_session`] does, but running at once:
/// for an application that outlives the daemon, which nothing waits on or ends.
pub(crate) fn detach(command: &mut Command) {
    command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
}

/// No systemd user manager runs a daemon on Windows.
pub(crate) fn user_service_unit(_managed: bool) -> Option<String> {
    None
}

/// No systemd service runs the daemon on Windows.
pub(crate) fn in_systemd_service() -> bool {
    false
}

/// Never called on Windows, where [`user_service_unit`] names no service.
pub(crate) fn start_in_user_unit(
    _command: &Command,
    _unit: &str,
    _description: &str,
    _daemon: &str,
) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

/// Windows has no `ETXTBSY`: a file being written is refused by another error.
pub(crate) fn is_text_busy(_err: &anyhow::Error) -> bool {
    false
}

/// No systemd user manager is there to ask on Windows.
pub(crate) fn unit_state(_unit: &str) -> Option<UnitState> {
    None
}

/// Whether a service manager restarts this daemon on the status a planned restart ends it with:
/// none does on Windows, whatever `--service-managed` asked.
pub(crate) fn restarted_by_service_manager(_asked: bool) -> bool {
    false
}

/// A planned-restart request has no signal to go by on Windows: a process without a console takes
/// no request from another one but to be ended. The command line asks over loopback instead
/// (`POST /restart`).
pub(crate) fn request_restart(_id: &ProcessIdentity) -> Sent {
    Sent::Failed(io::Error::new(
        io::ErrorKind::Unsupported,
        "a planned-restart request cannot be delivered on Windows",
    ))
}

/// The command line does not quit the desktop application on Windows.
#[allow(
    dead_code,
    reason = "only the macOS application is quit by the command line"
)]
pub(crate) fn request_application_quit(_id: &ProcessIdentity) -> Sent {
    Sent::Failed(io::Error::new(
        io::ErrorKind::Unsupported,
        "the desktop application cannot be asked to quit by a signal on Windows",
    ))
}

/// Nothing to leave: a process on Windows is in no session a command's end could signal, and the
/// job it was started in ends with nothing the daemon does.
pub(crate) fn leave_session() {}

/// No child is told by its pid alone: `None`, as for a child already reaped.
#[allow(dead_code, reason = "only a transport test asks it on Windows")]
pub(crate) fn unreaped_state(_pid: ProcessId) -> Option<Unreaped> {
    None
}

/// Ends the process `id` names, or, for a polite request, answers that it takes none. Its pid is
/// opened once, and the process behind that handle is checked to have started when `id` says
/// before it is ended through the same handle, so a pid passed to another process is never ended.
pub(crate) fn signal_identified(id: &ProcessIdentity, signal: Signal) -> Sent {
    match signal {
        Signal::Polite(_) => unsupported(),
        Signal::Kill => match Process::open(
            id.pid.0,
            PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
        ) {
            Some(process) if start_of_handle(process.raw()) == Some(id.start_micros) => {
                terminate(process.raw())
            }
            Some(_) => Sent::Gone,
            None => {
                let err = last_error();
                if err.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
                    Sent::Gone
                } else {
                    Sent::Failed(err)
                }
            }
        },
    }
}

/// A group is reached only through its leader's [`ChildHandle`], whose job holds it: a polite
/// request has nothing to go to, and a kill goes through the handle.
pub(crate) fn signal_group(_leader: ProcessId, _signal: Signal) -> Sent {
    unsupported()
}

/// The console a process is attached to, as the system tells it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Console {
    /// The console the host with this pid serves.
    Host(u32),
    /// None: the process was started detached, or has not connected to its console yet.
    None,
    /// The system did not say.
    Unknown,
}

/// The console the process `process` is a handle on is attached to. Still answered once the
/// process has exited, for the console it last ran on.
///
/// The system answers the host's pid with the low bit set once the process has connected to a
/// console, and 1 for a process started detached; until it connects, the pid of the process that
/// started it, without that bit. The two low bits of a pid are always clear.
///
/// One system call and nothing else, so the crash cleanup can make it: it neither allocates nor
/// takes a lock.
pub(super) fn console_of(process: HANDLE) -> Console {
    let mut value = 0usize;
    // SAFETY: `value` is writable for the size given; the handle is open.
    let status = unsafe {
        NtQueryInformationProcess(
            process,
            PROCESS_CONSOLE_HOST_PROCESS,
            (&raw mut value).cast(),
            size_of::<usize>() as u32,
            std::ptr::null_mut(),
        )
    };
    if status != 0 {
        return Console::Unknown;
    }
    match value & !3 {
        host if value & 1 != 0 && host != 0 => Console::Host(host as u32),
        _ => Console::None,
    }
}

/// Whether the process `id` is attached to the console of the process `leader`: a leader on a
/// pseudoconsole takes every process attached to it down with it, since closing the pseudoconsole
/// ends them all, whatever keeps them. `None` when either cannot be opened, is no longer the
/// process named, or the system does not say which console it is on.
pub(crate) fn shares_console(leader: &ProcessIdentity, id: &ProcessIdentity) -> Option<bool> {
    let console = |id: &ProcessIdentity| {
        let process = Process::open(id.pid.0, PROCESS_QUERY_LIMITED_INFORMATION)?;
        (start_of_handle(process.raw()) == Some(id.start_micros)).then(|| console_of(process.raw()))
    };
    match (console(leader)?, console(id)?) {
        (Console::Unknown, _) | (_, Console::Unknown) => None,
        (Console::Host(leader), Console::Host(host)) => Some(leader == host),
        _ => Some(false),
    }
}

/// Whether `pid` is a console host: the process Windows starts to give a process started without
/// a window its hidden console. It is in its process's job without being anything the process
/// runs.
pub(crate) fn is_console_host(pid: ProcessId) -> bool {
    Process::open(pid.0, PROCESS_QUERY_LIMITED_INFORMATION)
        .is_some_and(|process| runs_console_host(process.raw()))
}

/// Whether the process `process` is a handle on is a console host ([`is_console_host`]).
fn runs_console_host(process: HANDLE) -> bool {
    let mut path = vec![0u16; 1024];
    let mut len = path.len() as u32;
    // SAFETY: `path` is writable for `len` characters.
    if unsafe { QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len) } == 0 {
        return false;
    }
    let path = String::from_utf16_lossy(&path[..len as usize]);
    let name = path.rsplit('\\').next().unwrap_or(&path);
    name.eq_ignore_ascii_case("conhost.exe") || name.eq_ignore_ascii_case("OpenConsole.exe")
}

/// Calls `on_gone` once the process `parent` has exited, waiting on a handle opened now, which
/// keeps the pid from passing to another process meanwhile. A process that cannot be opened
/// because it is already gone calls it at once; one that cannot be opened otherwise is never
/// watched.
pub(crate) fn watch_parent(parent: super::Parent, on_gone: impl FnOnce() + Send + 'static) {
    let pid = parent.pid;
    let Some(process) = Process::open(pid, PROCESS_SYNCHRONIZE) else {
        let err = last_error();
        if err.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
            on_gone();
        } else {
            tracing::warn!(%err, pid, "opening the parent process failed; its exit is not watched");
        }
        return;
    };
    let spawned = std::thread::Builder::new()
        .name("parent-watch".to_string())
        .spawn(move || {
            // SAFETY: the handle is open for the wait, which ends only once the process exits.
            unsafe { WaitForSingleObject(process.raw(), INFINITE) };
            on_gone();
        });
    if let Err(err) = spawned {
        tracing::warn!(%err, "starting the parent watch failed; the parent's exit is not watched");
    }
}

/// Resolves when the host asks the daemon to end: Ctrl-C or Ctrl-Break on its console, or its
/// console closing, after which the system ends the daemon a few seconds later whatever it is
/// doing. The logoff and shutdown notices are waited on as well, but Windows does not send them
/// to a process that has loaded user32.dll or gdi32.dll, as the daemon has (Microsoft Learn,
/// `SetConsoleCtrlHandler`), so at a sign-out or shutdown the system ends the daemon without
/// this resolving. The handlers are installed by this call, not by the first poll of what it
/// returns, so a request made after it returns is not lost to the default action.
pub(crate) fn shutdown_requested() -> impl std::future::Future<Output = ()> {
    use tokio::signal::windows;

    // A request whose handler cannot be installed never arrives, so the others still end the
    // daemon.
    macro_rules! arrival {
        ($install:expr, $name:literal) => {{
            let installed = match $install {
                Ok(stream) => Some(stream),
                Err(err) => {
                    tracing::warn!(%err, "installing the {} handler failed", $name);
                    None
                }
            };
            async move {
                match installed {
                    Some(mut stream) => {
                        stream.recv().await;
                    }
                    None => std::future::pending::<()>().await,
                }
            }
        }};
    }
    let ctrl_c = arrival!(windows::ctrl_c(), "Ctrl-C");
    let ctrl_break = arrival!(windows::ctrl_break(), "Ctrl-Break");
    let ctrl_close = arrival!(windows::ctrl_close(), "console close");
    let ctrl_logoff = arrival!(windows::ctrl_logoff(), "logoff");
    let ctrl_shutdown = arrival!(windows::ctrl_shutdown(), "shutdown");
    async move {
        tokio::select! {
            _ = ctrl_c => {}
            _ = ctrl_break => {}
            _ = ctrl_close => {}
            _ = ctrl_logoff => {}
            _ = ctrl_shutdown => {}
        }
    }
}

/// Whether ordinary parting also ends the holder itself, so terminal state not released before
/// the daemon stops cannot keep it running after a quit.
pub(crate) fn holder_ends_at_ordinary_parting() -> bool {
    true
}

/// The planned-restart requests the host delivers to the daemon: none on Windows, where the request
/// arrives over loopback as `POST /restart` (see [`request_restart`]).
pub(crate) struct RestartRequests;

impl RestartRequests {
    /// Whether the handler is installed: there is none to install, and no request to end the
    /// daemon either.
    pub(crate) fn installed(&self) -> bool {
        true
    }

    /// Never resolves.
    pub(crate) async fn next(&mut self) {
        std::future::pending::<()>().await;
    }
}

/// What the daemon waits on for a planned-restart request, which never comes by signal on Windows.
pub(crate) fn restart_requested() -> RestartRequests {
    RestartRequests
}

/// Where the Unix half points standard output at the error output: not done here, where no
/// command that asks it runs (`octoboardd update` refuses on Windows before it says anything), so
/// standard output is left as it is.
pub(crate) fn divert_stdout_to_stderr() -> Option<std::fs::File> {
    None
}
