//! What the daemon knows about an agent's installed CLI beyond launching it: its version, how it
//! was installed, the latest version published and an update of it that runs or ran. See "Agent
//! CLI versions" in `apps/daemon/PROTOCOL.md`.
//!
//! A check ([`check_requested`]) and an update ([`update_requested`], in [`update`]) are both
//! started by a client and neither happens on the daemon's own: a check is asked for by whatever shows the versions,
//! when it shows them, since the daemon cannot know what any window displays, and an update is
//! only ever the user's choice. The statuses are runtime state held in [`AgentClis`], never
//! stored, announced as `agent_cli_status_updated` and replayed in a `snapshot`.
//!
//! How the CLI was installed ([`install`]) decides both what updates it and where the latest
//! version is read from ([`latest`]); an install that is not recognised is shown with its version
//! and is never updated. An update runs the install's own tool with a long timeout while the
//! agent's sessions keep running: a running session keeps the process it has, and a session
//! started afterwards finds the new version on the refreshed shell environment. When it ends the
//! shell environment is taken again, the agent's availability is judged again on it and the status
//! is read afresh, so one `agent_cli_status_updated` carries the outcome and the new versions.
//! The tool writes its output to a file, not to a pipe of the daemon's, so that an update still
//! running when the daemon is stopped is not broken by it. A daemon that has begun to shut down
//! refuses a new update, and one that ends after the shutdown began only records its outcome:
//! it takes no shell environment and checks nothing.
//!
//! An install ended halfway can break the CLI, so the daemon does not cut an update off itself: a
//! planned restart is refused while one runs (and no update is claimed once one was accepted), and
//! a stop the daemon is asked for (`octoboardd stop`, `POST /shutdown`, the `shutdown` request, a
//! planned stop) waits for it up to its own deadline ([`AgentClis::wait_for_updates`]). A stop a
//! service manager makes is cut at the unit's `TimeoutStopSec`, which kills the update; outside a
//! unit the updater's tool outlives the daemon.

pub(crate) mod install;
pub(crate) mod latest;
#[cfg(test)]
mod tests;
mod update;

pub(crate) use update::update_requested;
#[cfg(test)]
use update::{error_line, prepare};
#[cfg(test)]
use update::{run_update_tool, start_update, Refresh, UPDATE_TIMEOUT};

use std::collections::HashMap;
use std::process::Output;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use anyhow::Result;

use crate::accounts::choice::agent_is_available;
use crate::adapter::{self, account_cli, AgentVersion};
use crate::platform::proc::Reach;
use crate::platform::shell::ResolvedBinary;
use crate::processes::subprocess::{run_bounded, BoundedFailure, Bounds};
use crate::protocol::{
    agent_cli_code, error_code, AgentCliStatus, AgentCliUpdate, AgentId, CliInstallMethod,
    CliUpdateState, CodedError, Event, PerAgent,
};
use crate::state::{shutting_down_refusal, AppState};
use crate::time::now_millis;
use install::{Install, ToolCommand};
use latest::VersionSources;

/// How long `--version` may take where the install does not tell the version.
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);

/// How soon after an agent's CLI was last checked a client's request to check it again is left
/// alone. Several clients can be connected and each asks on its own schedule, so an in-flight
/// claim alone would let N of them turn one check per interval into N.
const CHECK_FLOOR: Duration = Duration::from_secs(30);

/// The most of a tool's output kept for the line that says why it failed: the stderr of one the
/// daemon reads through pipes, the tail of an update's output file.
const STDERR_LIMIT: usize = 256 * 1024;

/// The longest failure line carried to clients, in characters.
const DETAIL_LIMIT: usize = 300;

/// How long a stop leaves a tool to exit after `SIGTERM` before it is killed.
const TERM_GRACE: Duration = Duration::from_secs(6);

/// The statuses and what is running, per agent.
#[derive(Default)]
pub struct AgentClis {
    inner: Mutex<Inner>,
    /// Notified whenever an update's claim is released ([`Self::wait_for_updates`]).
    ended: Condvar,
}

#[derive(Default)]
struct Inner {
    statuses: PerAgent<Option<AgentCliStatus>>,
    held: PerAgent<Held>,
}

impl Inner {
    /// The latest time at which a running update is given up on, or `None` while none runs.
    fn latest_update_deadline(&self) -> Option<Instant> {
        self.held.iter().filter_map(|(_, held)| held.updating).max()
    }
}

#[derive(Default)]
struct Held {
    checking: bool,
    /// While an update runs: when its own time, and the grace its updater has to end after it, runs
    /// out, the latest a stop waits for it ([`AgentClis::wait_for_updates`]).
    updating: Option<Instant>,
    /// When the last check or update of the agent ended.
    last_ended: Option<Instant>,
    /// Moved on whenever an update starts: a check that began before it read versions the update
    /// may have changed, so its result is dropped when it lands after.
    generation: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Work {
    Check,
    Update,
}

/// The right to check or update one agent's CLI, released when dropped: the work runs on a
/// blocking task that can panic, and an agent whose claim stays held would be left out of every
/// later check or update for the rest of the daemon's life. An update's claim that is dropped
/// with the status still `running` (the task panicked) ends it as failed, so no client waits on
/// an update that is no longer running.
pub(crate) struct Claim {
    state: Arc<AppState>,
    agent: AgentId,
    work: Work,
    /// The agent's [`Held::generation`] when the claim was taken.
    generation: u64,
}

impl Drop for Claim {
    fn drop(&mut self) {
        let mut inner = self.state.agent_clis.lock();
        let held = inner.held.get_mut(self.agent);
        match self.work {
            Work::Check => held.checking = false,
            Work::Update => held.updating = None,
        }
        held.last_ended = Some(Instant::now());
        if self.work == Work::Update {
            // A stop waiting for the updates to end.
            self.state.agent_clis.ended.notify_all();
            if let Some(status) = inner.statuses.get_mut(self.agent).as_mut() {
                let running = status
                    .update
                    .as_mut()
                    .filter(|update| update.state == CliUpdateState::Running);
                if let Some(update) = running {
                    update.state = CliUpdateState::Failed;
                    update.finished_at = Some(now_millis());
                    update.error = Some(agent_cli_code::UPDATE_FAILED);
                    update.detail = Some("internal error".to_owned());
                    let status = status.clone();
                    self.state
                        .broadcast(Event::AgentCliStatusUpdated { status });
                }
            }
        }
    }
}

impl AgentClis {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("agent CLI statuses lock poisoned")
    }

    /// Every status held, in the agents' own order.
    pub fn statuses(&self) -> Vec<AgentCliStatus> {
        let inner = self.lock();
        AgentId::ALL
            .into_iter()
            .filter_map(|agent| inner.statuses.get(agent).clone())
            .collect()
    }

    /// The claim to check `agent`, or `None` while it is being checked or updated or was checked
    /// or updated within [`CHECK_FLOOR`].
    fn begin_check(&self, state: &Arc<AppState>, agent: AgentId) -> Option<Claim> {
        let mut inner = self.lock();
        let held = inner.held.get_mut(agent);
        let recent = held
            .last_ended
            .is_some_and(|ended| ended.elapsed() < CHECK_FLOOR);
        if held.checking || held.updating.is_some() || recent {
            return None;
        }
        held.checking = true;
        Some(Claim {
            state: state.clone(),
            agent,
            work: Work::Check,
            generation: held.generation,
        })
    }

    /// The claim to update `agent`, which has `timeout` to run, or the refusal that one is
    /// running or that a planned restart has been asked for. A check running meanwhile is left to
    /// end, but what it reads is older than the update, so its result is dropped.
    ///
    /// A planned restart is refused while an update runs (`AppState::request_planned_restart`),
    /// and the two checks meet without a lock held across both: the restart is accepted under the
    /// stop's lock, reading the claims under this one, while this claim is taken under this lock
    /// and the stop is read after it is released. So either the restart sees the claim and is
    /// refused, or the claim sees the restart and is given back.
    pub(crate) fn begin_update(
        &self,
        state: &Arc<AppState>,
        agent: AgentId,
        timeout: Duration,
    ) -> Result<Claim> {
        if state.restart_asked() {
            return Err(shutting_down_refusal());
        }
        let claim = {
            let mut inner = self.lock();
            let held = inner.held.get_mut(agent);
            if held.updating.is_some() {
                return Err(CodedError::raised(
                    error_code::AGENT_CLI_UPDATE_RUNNING,
                    format!("{} is already being updated.", agent.label()),
                    &[("agent", agent.label())],
                ));
            }
            // Its own time, and the grace its updater is given to end once that runs out.
            held.updating = Some(Instant::now() + timeout + TERM_GRACE);
            held.generation += 1;
            Claim {
                state: state.clone(),
                agent,
                work: Work::Update,
                generation: held.generation,
            }
        };
        // Read again, after the claim: a restart accepted between the first read and the claim
        // saw no claim and was not refused.
        if state.restart_asked() {
            return Err(shutting_down_refusal());
        }
        Ok(claim)
    }

    /// Whether an update of any agent's CLI is running.
    pub(crate) fn any_updating(&self) -> bool {
        self.lock()
            .held
            .iter()
            .any(|(_, held)| held.updating.is_some())
    }

    /// Blocks until no update is running, or until the latest deadline of those running has
    /// passed: what a stop does so that an update, which nothing cancels, is not cut off by the
    /// exit. Updates that end early release it at once. Blocking.
    pub(crate) fn wait_for_updates(&self) {
        let mut inner = self.lock();
        loop {
            let Some(deadline) = inner.latest_update_deadline() else {
                return;
            };
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                return;
            };
            inner = self
                .ended
                .wait_timeout(inner, left)
                .expect("agent CLI statuses lock poisoned")
                .0;
        }
    }

    /// Records the result of a check taken under `claim`, keeping the update the status already
    /// carries, and announces it; dropped when an update started since the claim was taken.
    fn record_checked(&self, state: &AppState, claim: &Claim, mut status: AgentCliStatus) {
        let mut inner = self.lock();
        if inner.held.get(claim.agent).generation != claim.generation {
            return;
        }
        status.update = inner
            .statuses
            .get(status.agent)
            .as_ref()
            .and_then(|held| held.update.clone());
        *inner.statuses.get_mut(status.agent) = Some(status.clone());
        state.broadcast(Event::AgentCliStatusUpdated { status });
    }

    /// Records `status` whole, an update's last word included, and announces it.
    fn record(&self, state: &AppState, status: AgentCliStatus) {
        let mut inner = self.lock();
        *inner.statuses.get_mut(status.agent) = Some(status.clone());
        state.broadcast(Event::AgentCliStatusUpdated { status });
    }

    /// Marks an update as started on the status held for the agent, or on `found` where none is
    /// held yet, and announces it.
    fn record_update_started(&self, state: &AppState, found: AgentCliStatus) {
        let mut inner = self.lock();
        let mut status = inner.statuses.get_mut(found.agent).take().unwrap_or(found);
        status.update = Some(AgentCliUpdate {
            state: CliUpdateState::Running,
            started_at: now_millis(),
            finished_at: None,
            error: None,
            detail: None,
        });
        *inner.statuses.get_mut(status.agent) = Some(status.clone());
        state.broadcast(Event::AgentCliStatusUpdated { status });
    }
}

/// Starts checking the CLI of `agent`, or of every agent that is not known to be missing (one
/// whose availability is not determined yet included), and returns at once: each result is
/// announced when it lands. An agent already being checked or updated, or checked within the last
/// [`CHECK_FLOOR`], is left alone. Where the shell environment cannot be taken nothing is
/// announced for the round.
pub(crate) fn check_requested(state: &Arc<AppState>, agent: Option<AgentId>) {
    let agents: Vec<AgentId> = match agent {
        Some(agent) => vec![agent],
        None => AgentId::ALL
            .into_iter()
            .filter(|agent| agent_is_available(state, *agent))
            .collect(),
    };
    for agent in agents {
        let Some(claim) = state.agent_clis.begin_check(state, agent) else {
            continue;
        };
        let state = state.daemon_state();
        tokio::task::spawn_blocking(move || match check_shell() {
            Ok(shell_env) => {
                let status = check(agent, &shell_env, version_sources());
                state.agent_clis.record_checked(&state, &claim, status);
            }
            Err(err) => tracing::warn!(%agent, %err, "could not check the agent's CLI"),
        });
    }
}

/// Reads how `agent`'s CLI is installed and what it is, as it resolves on `shell_env`. Blocking.
pub(crate) fn check(
    agent: AgentId,
    shell_env: &HashMap<String, String>,
    sources: &dyn VersionSources,
) -> AgentCliStatus {
    let packaging = adapter::provider(agent).cli_packaging();
    let mut status = AgentCliStatus {
        agent,
        installed_version: None,
        install_method: CliInstallMethod::Unknown,
        npm_package: None,
        latest_version: None,
        latest_error: None,
        latest_detail: None,
        checked_at: 0,
        update: None,
    };
    if let Some((_, install, installed_version)) = inspect(agent, shell_env) {
        status.installed_version = installed_version;
        status.install_method = install.method;
        status.npm_package = install.npm_package();
        match latest::latest_version(agent, packaging, &install, shell_env, sources) {
            Some(Ok(version)) => status.latest_version = Some(version),
            Some(Err(failure)) => {
                status.latest_error = Some(failure.code());
                status.latest_detail = failure.detail();
            }
            None => {}
        }
    }
    status.checked_at = now_millis();
    status
}

/// The CLI of `agent` as `shell_env` resolves it: its binary, how it was installed and its
/// version; `None` where its binary does not resolve. Blocking, since the version may be asked of
/// the CLI.
fn inspect(
    agent: AgentId,
    shell_env: &HashMap<String, String>,
) -> Option<(ResolvedBinary, Install, Option<String>)> {
    let binary = adapter::resolve_binary(agent, shell_env).ok()?;
    let install = Install::of_binary(adapter::provider(agent).cli_packaging(), &binary);
    // The default account's version, the one the asked version would be.
    let version = adapter::version_for_account(
        agent,
        &binary.program.to_string_lossy(),
        &adapter::default_account_dir(agent, shell_env),
    )
    .or_else(|| asked_version(agent, shell_env));
    let version =
        version.map(|(major, minor, patch): AgentVersion| format!("{major}.{minor}.{patch}"));
    Some((binary, install, version))
}

/// What the CLI says its version is, for an install that does not tell it.
fn asked_version(agent: AgentId, shell_env: &HashMap<String, String>) -> Option<AgentVersion> {
    let output = account_cli::query(
        agent,
        shell_env,
        None,
        &["--version"],
        VERSION_TIMEOUT,
        16 * 1024,
        None,
    )
    .ok()?;
    adapter::version_from_output(&String::from_utf8_lossy(&output.stdout))
        .or_else(|| adapter::version_from_output(&String::from_utf8_lossy(&output.stderr)))
}

/// Runs `command` on `shell_env` within `timeout`, its output read through pipes.
fn run_tool(
    command: &ToolCommand,
    shell_env: &HashMap<String, String>,
    timeout: Duration,
    stdout_limit: usize,
) -> std::result::Result<Output, BoundedFailure> {
    let bounds = Bounds {
        timeout,
        stdout_limit,
        stderr_limit: STDERR_LIMIT,
        reach: tool_reach(command),
        term_grace: TERM_GRACE,
    };
    run_bounded(
        &mut command.command(shell_env),
        &bounds,
        &std::sync::atomic::AtomicBool::new(false),
    )
}

/// What stopping `command` reaches: a tool of an agent's own installer is held as an agent's CLI
/// is, to its whole session; any other, to its process group.
fn tool_reach(command: &ToolCommand) -> Reach {
    if command.is_agent_cli() {
        Reach::Session
    } else {
        Reach::Group
    }
}

/// The last non-empty line of `bytes`, trimmed.
fn last_line(bytes: &[u8]) -> Option<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .map(str::to_owned)
}

/// The last line a failed tool printed, on stderr, else on stdout, else `fallback`.
fn failure_line(output: &Output, fallback: &str) -> String {
    bounded(
        &last_line(&output.stderr)
            .or_else(|| last_line(&output.stdout))
            .unwrap_or_else(|| fallback.to_owned()),
    )
}

/// `text` trimmed and cut to [`DETAIL_LIMIT`] characters.
fn bounded(text: &str) -> String {
    let text = text.trim();
    match text.char_indices().nth(DETAIL_LIMIT) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    }
}

/// The shell environment a check runs in, the cached one: a check is paced by a client, not by a
/// person's launch.
#[cfg(not(test))]
fn check_shell() -> Result<HashMap<String, String>> {
    crate::env_shell::cached_snapshot()
}

/// Where the latest version is read from.
#[cfg(not(test))]
fn version_sources() -> &'static dyn VersionSources {
    &latest::Network::PUBLIC
}

/// Under test, no shell, no registry and no update: the host's login shell and the network are
/// not the tests' to depend on, and the CLI that would run is the user's own. A test that checks
/// or updates takes [`check`] and [`start_update`] with an environment and a registry of its own.
#[cfg(test)]
fn check_shell() -> Result<HashMap<String, String>> {
    anyhow::bail!("no shell environment under test")
}

#[cfg(test)]
fn version_sources() -> &'static dyn VersionSources {
    &tests::NoNetwork
}
