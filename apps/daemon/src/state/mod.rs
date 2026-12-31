//! The daemon's shared state, [`AppState`]: the store and the registries that live beside it. Each
//! concern has a file of its own holding its types and its methods as a further `impl AppState`
//! block; this file holds the struct, its construction and the methods no one concern owns.
//!
//! - [`sessions`]: the session records' writes, each of which writes only its own columns (see
//!   `crate::store`), and the removal of a record; [`status`], [`titles`]: the status transitions
//!   made through them, the status and title shown.
//! - [`live`], [`claims`], [`sharing_lock`], [`process_exit`]: the live sessions, the claims that
//!   keep two launches of one session, an archive or deletion and a lock change, or two of the
//!   operations that must have a session to themselves from racing, the locks of an account's
//!   change of sharing, and the stop of every session at shutdown with the output saved as each
//!   process ends, or their settling before a planned stop; [`unlinked`]: the sessions a start
//!   left claimed for the holders it could not link to.
//! - [`stop`]: how the daemon's run is asked to end, an ordinary or a planned stop;
//!   [`handover_barrier`]: what a planned stop refuses and waits for before it hands the terminals
//!   over; [`application_note`]: what the application says over stdin before it quits, which
//!   tells a quit from a crash; [`restart_screens`]: the screens a planned stop saved for the
//!   next daemon, which its adoption takes.
//! - [`mcp_tokens`], [`turns`], [`left_for_limit`]: the per-session MCP tokens, the turn
//!   bookkeeping a synthesised report rests on, and the accounts a session left for a usage limit.
//! - [`auto_switch`]: the hooks through which lower layers reach the automatic account switch.
//! - [`requests`]: the hands a waiting session request (`crate::session_request`) raises and the
//!   status each such session's agent is at meanwhile.
//! - [`background`], [`record_watch`]: each session's background tasks, default effort and record
//!   watch.
//! - [`git_status`]: each project's live git status, with the claim that keeps two checks of one
//!   project from racing and the timestamp that keeps them from piling up across several clients.
//! - [`field_versions`]: the version of each field of the records a form edits, and the lock of the
//!   writes that carry the versions they were based on.
//! - [`keep_awake`]: whether the host is held awake.
//! - [`agent_availability`]: each agent's availability; [`forget`]: what is dropped where a record
//!   is removed.
//! - [`bindings`], [`refusals`]: free functions rather than `AppState` methods: the reads of which
//!   sessions are bound to which, and the refusals every operation on a session shares.
//!
//! The write queues' methods on `AppState` (queuing, flushing, holds) are in
//! `crate::messaging::write_queue`.
//!
//! What is held in memory for a session, project or workspace is dropped where its record is
//! removed, the records the store removes by cascade included, except for what a later pass drops
//! by itself (the default efforts, which the record collector trims to the sessions on record).
//!
//! The types other modules name are re-exported here, so they are reached as `crate::state::X`.

mod agent_availability;
pub(crate) mod application_note;
mod auto_switch;
mod background;
mod background_store;
pub(crate) mod bindings;
mod claims;
mod clean_up_run;
pub(crate) mod composer;
mod conversation_feeds;
mod display_fallback;
mod field_versions;
mod forget;
mod git_status;
mod handover_barrier;
mod keep_awake;
mod late_turn_end;
mod left_for_limit;
mod live;
#[cfg(test)]
pub(crate) use live::ENDED_LAUNCHES_KEPT;
pub mod connection_checks;
mod mcp_tokens;
mod process_exit;
mod record_watch;
mod recoveries;
pub(crate) mod refusals;
mod requests;
pub(crate) mod restart_screens;
mod scripts_running;
mod server_overrides;
pub(crate) mod session_as_left;
mod sessions;
mod sharing_lock;
mod sharing_status;
mod standing_notices;
mod status;
mod stop;
#[cfg(test)]
pub(crate) mod test_support;
mod titles;
mod tool_calls;
mod turns;
mod unlinked;

pub use crate::messaging::write_queue::{OutboxHold, WriteHold};
pub(crate) use auto_switch::AutoSwitchHooks;
#[cfg(test)]
pub(crate) use background::EMPTY_TASKS_DELAY;
pub(crate) use claims::{project_busy, session_archived};
pub use claims::{ClaimKind, LaunchClaim, MigrationClaim, ProjectAssociationClaim};
pub use clean_up_run::StartWork;
pub(crate) use composer::WaitingOnBox;
pub use conversation_feeds::{ConversationFeeds, FeedChannel};
pub(crate) use field_versions::SETTINGS_FIELDS;
pub use field_versions::{FieldVersions, RecordKey, Stamp};
pub(crate) use git_status::blank_git_status;
pub use git_status::{GitCheckClaim, OwedCheck, PullAnswer};
pub use handover_barrier::ChangeAdmission;
pub use live::Running;
pub use restart_screens::ExactScreen;
pub use sessions::Deletion;
pub use sharing_lock::AccountSharingLock;
pub(crate) use standing_notices::withdrawn_in as withdrawn_notices_in;
pub use stop::{RestartRefusal, StopKind};
pub use tool_calls::ToolCallActivity;
pub use turns::{LastReport, TurnClose};
pub use unlinked::UnlinkedFinished;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use anyhow::Result;
use tokio::sync::broadcast;

use crate::blocking_pass::StalledPasses;
use crate::messaging::outbox::Outbox;
use crate::protocol::{
    error_code, AgentAvailability, AgentId, Availability, CodedError, Event, SessionStatus,
};
use crate::store::Store;
use crate::terminal::saved_output::SavedOutput;

use self::background::BackgroundWork;
use self::git_status::{GitCheck, GitStatuses};
use self::left_for_limit::AccountLeft;
use self::live::LiveSessions;
use self::sharing_status::SharingStatus;
use self::turns::TurnState;
use self::unlinked::Unlinked;

/// How long a message written to an idle session is given to be reported sent before it is taken
/// to be sitting unsent in the input box. A prompt's `UserPromptSubmit` normally arrives well
/// within a second of the Enter that sent it.
const SEND_WAIT: Duration = Duration::from_secs(3);

pub struct AppState {
    pub store: Store,
    shared: Arc<SharedState>,
    daemon: Option<Arc<AppState>>,
    committed_job: AtomicBool,
}

/// Only the original daemon state can cross a committed job's handoff.
pub(crate) struct DaemonState(Arc<AppState>);

impl std::ops::Deref for DaemonState {
    type Target = Arc<AppState>;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl std::ops::Deref for AppState {
    type Target = SharedState;
    fn deref(&self) -> &SharedState {
        &self.shared
    }
}

/// Shared across admissions. A request's store handle carries its live grant all the way
/// into blocking workers, which can outlive their originating socket and Tokio task.
pub struct SharedState {
    pub(crate) direct_data: std::path::PathBuf,
    pub(crate) direct: std::sync::OnceLock<Arc<crate::coordinator::direct::host::Service>>,
    pub port: u16,
    /// The secret every connection to the daemon has to carry (see `crate::server::access`).
    /// Generated at start and kept in memory; handed to the clients the daemon starts the way it
    /// hands them the port, so it is also in their arguments and environment and in the owner-only
    /// files of a session's scratch directory (the hook script, Grok's `config.toml`), which go
    /// with that directory.
    pub key: String,
    /// The owner key the guard accepts beside `key`, held only by a daemon that runs on its own;
    /// see [`crate::owner_key`]. Never handed to anything the daemon starts.
    pub owner_key: Arc<crate::owner_key::OwnerKey>,
    pub external_mcp: crate::mcp::external::Access,
    /// Remote access to a daemon that follows the application (Allow remote access): the owner
    /// socket it opens while the setting is on. Offers nothing in any other daemon.
    pub remote_access: crate::coordinator::remote_access::RemoteAccess,
    /// The alerts for phones with no client connected, once they were started; empty where no push
    /// service is configured.
    pub remote_push: std::sync::OnceLock<Arc<crate::coordinator::remote_push::RemotePush>>,
    pub self_exe: String,
    /// The installation's entry point (`crate::cli::launch_path`), which the session git hook
    /// dispatchers start: unlike `self_exe` or the copy of the build a holder runs from, an update
    /// replaces it in place rather than leaving it to be removed, so a job a session left running
    /// keeps finding it.
    pub install_exe: String,
    /// The running sessions, plus the ids currently being launched. One lock over both, because
    /// "is this session already running" has to be answered and acted on without a gap: a second
    /// `resume_session` arriving while the first is still forking would otherwise start a second
    /// process for the same session, and the first one's exit watcher would then evict the live
    /// one and leave an agent running that nothing tracks.
    live: RwLock<LiveSessions>,
    /// MCP token to session id. A token is issued per launch and dropped when the process goes
    /// away, so the MCP surface is reachable only by the children the daemon itself started.
    mcp_tokens: RwLock<HashMap<String, String>>,
    /// The sessions whose MCP server has answered a listing of its tools under the token the
    /// session holds now ([`mcp_tokens`]): forgotten with the token.
    mcp_tools_listed: RwLock<HashSet<String>>,
    /// Per-session turn bookkeeping, which is what makes a synthesised report possible without
    /// correlating turn ids. Entries are added on a turn start and removed when the session's
    /// process goes away.
    turns: Mutex<HashMap<String, TurnState>>,
    /// The accounts Octoboard moved each session off because a turn stopped on their usage limit,
    /// and when (`crate::coordinator::auto_switch`), so that it does not move the session straight
    /// back to one.
    left_for_limit: Mutex<HashMap<String, Vec<AccountLeft>>>,
    pub(crate) quota_recovery: crate::coordinator::auto_switch::RecoveryState,
    /// The waits to retry Codex turns that stopped at their model's capacity
    /// (`crate::messaging::capacity_retry`).
    pub(crate) capacity_retries: crate::messaging::capacity_retry::CapacityRetries,
    /// How the lower layers reach the automatic account switch (see [`auto_switch`]); none until
    /// installed.
    auto_switch: std::sync::OnceLock<AutoSwitchHooks>,
    /// How long a restart of a session (`crate::coordinator::restart`) waits for the process it
    /// ended to be recorded down, in place of the switch's generous wait
    /// (`crate::coordinator::launch::SWITCH_STOP_TIMEOUT`).
    #[cfg(test)]
    pub(crate) restart_stop_timeout: Mutex<Option<std::time::Duration>>,
    /// The lower launch tiers that stayed up after an early exit, per agent, program and version,
    /// which later launches start at for a while (`crate::session::relaunch::LowerTiers`).
    pub(crate) lower_tiers: Arc<crate::session::relaunch::LowerTiers>,
    /// The early exits the exit watcher handed to the operation following the launch under its
    /// claim, per session, for that operation to relaunch one tier down
    /// (`crate::coordinator::restart::came_up_under_claim`).
    early_exits: Mutex<HashMap<String, crate::session::relaunch::EarlyExitRelaunch>>,
    /// A model change can restart through a stand-in without enabling the
    /// separate early-exit recovery path in a control socket test.
    #[cfg(test)]
    pub(crate) model_launcher: Mutex<Option<crate::session::term::Relauncher>>,
    /// What a launch one tier down after an early exit starts its agent with, in place of
    /// `crate::session::term::launch`, which cannot start an agent in a test.
    #[cfg(test)]
    pub(crate) relauncher: Mutex<Option<crate::session::term::Relauncher>>,
    /// The generation each session's record watch (`crate::records::watch`, run for Claude Code by
    /// `crate::adapter::claude::transcript_watch` and for Codex by
    /// `crate::adapter::codex::rollout_watch`) is currently on. Starting a watch records a fresh
    /// value here; the watch keeps polling only while its own value is still the one recorded,
    /// which is what lets a newer watch for the same session retire an older one rather than race
    /// it. The counter it is drawn from is global, not per-session, because uniqueness is all that
    /// is asked of it.
    record_watch_generations: Mutex<HashMap<String, u64>>,
    next_record_watch_generation: std::sync::atomic::AtomicU64,
    /// How far into its record file each session's carried-offset watches have read
    /// (`crate::records::watch::Start::Carried`), with the file's path. A new turn's watch resumes
    /// from there rather than rescanning the whole file, which on a long session runs to
    /// megabytes; what an earlier watch read it has already judged.
    record_offsets: Mutex<HashMap<String, (std::path::PathBuf, u64)>>,
    /// The per-session write queues. Every message Octoboard sends into a running agent goes
    /// through them; see `crate::messaging::outbox`.
    pub(crate) outbox: Outbox,
    /// The hook events received and not yet applied, per session (`crate::hooks::queue`).
    pub hook_queues: crate::hooks::queue::HookQueues,
    /// Each project's live git status, broadcast as `project_git_status` on every change and
    /// replayed in a `snapshot`, with each project's in-flight push marker overlaying its activity
    /// while the push runs and excluding a second push of that project.
    /// Derived, never stored in SQLite — see `GitStatus`.
    git_statuses: RwLock<GitStatuses>,
    /// The ids of the projects whose git status is being checked right now, so
    /// `refresh_git_status` does not start a second check for one already in flight — a client
    /// polling faster than the checks finish, or several clients watching the same workspace, must
    /// not pile up work. Claimed and released through [`AppState::claim_git_check_queued`]; see
    /// [`GitCheck`] for what an entry carries.
    git_checks: Mutex<HashMap<String, GitCheck>>,
    /// When each project's last check completed, for the minimum-interval floor in
    /// `crate::project_git::status::due_for_check` — a second guard next to `git_checks` above,
    /// needed because that one only stops two checks from overlapping and does nothing about
    /// several clients each polling on their own 5-minute phase. Entries are removed wherever the
    /// project's `GitStatus` is, by `remove_git_status`, so a reused project id never inherits a
    /// stale timestamp. Each carries the wall-clock time too, in milliseconds since the epoch: the
    /// `Instant` stops while the machine sleeps, which suits the floor but not telling an agent how
    /// long ago the check was.
    git_check_completed: Mutex<HashMap<String, (Instant, i64)>>,
    /// Per repository, the gate every write to its branch origins takes and when rows were last
    /// added (`crate::branch_origin`).
    pub branch_origins: crate::branch_origin::Gates,
    /// The removal of the branches and worktrees bound to sessions archived or deleted: its gate
    /// per repository.
    pub branch_cleanups: crate::branch_cleanup::Cleanups,
    /// What requests reach the host through where a test stands in: `git`, the Trash.
    pub host_tools: crate::host_tools::HostTools,
    /// How long a message written to an idle Claude Code session is given to be reported sent, or
    /// `None` for no check at all; see `HookPrompts`. A seam for tests, whose stand-in sessions
    /// run no hooks and so never report sending anything.
    pub send_wait: Mutex<Option<Duration>>,
    pub record_hints: crate::records::Hints,
    /// The CLI versions whose records the reader was seen to recognise, without which a record
    /// missing proves nothing (`crate::records::witness`).
    pub record_witnesses: crate::records::Witnesses,
    /// The conversations connections follow, held while one does.
    pub conversation_feeds: ConversationFeeds,
    /// The context window each Claude Code session's status line last reported.
    pub context_windows: crate::records::context::ReportedWindows,
    pub launch_context: crate::records::context::LaunchReports,
    /// The repositories' refs under watch, so a commit made outside the daemon is re-read
    /// (`crate::project_git::watch`).
    pub git_watch: crate::project_git::watch::Watch,
    /// The repositories a session's git has reported moving refs of, with their re-read due or
    /// running (`crate::project_git::ref_moves`).
    pub ref_moves: crate::project_git::ref_moves::RefMoves,
    /// Each agent's availability and what its default account currently resolves to, derived once
    /// per daemon start (`crate::agents::availability`) and broadcast by its own event on change;
    /// never a field of `Store`'s settings row, which only the user's own updates write. Always
    /// holds all three agents, each starting `NotDetermined` — the state every run begins in.
    agent_availability: RwLock<HashMap<AgentId, AgentAvailability>>,
    /// Each ended session's last terminal output, written as its process ends and removed with its
    /// record.
    saved_output: SavedOutput,
    /// Parent of the workspaces' working directories; see [`AppState::workspace_workdir`].
    workspaces_dir: std::path::PathBuf,
    /// Where the handoff packages are kept, one file per receiving session; see `crate::handoff`.
    handoff_dir: std::path::PathBuf,
    /// Parent of the sessions' composer directories, which hold the files of their queued
    /// messages; see [`AppState::composer_dir`].
    composer_dir: std::path::PathBuf,
    /// The sessions' composer queues as the store holds them, with what their hand-overs to
    /// delivery stand at; see `composer`.
    pub(crate) composer: composer::ComposerQueues,
    /// The bounds every connection's browse requests share: how many reads run at once, and how
    /// many bytes their replies may hold before they are written.
    pub browse_gate: Arc<crate::browse::lane::Gate>,
    /// The bytes every connection's pasted image uploads may hold in memory together; see
    /// `crate::session::upload`.
    pub pasted_image_uploads: crate::session::upload::UploadBudget,
    /// The declared bytes every connection's attachment uploads may hold on disk together; see
    /// `crate::session::attachment`.
    pub attachment_uploads: crate::session::upload::UploadBudget,
    /// The `request_session` and `request_resume_session` calls waiting for the user's answer; see
    /// `crate::session_request`.
    /// Held in memory only: no caller outlives the daemon.
    pub session_requests: crate::session_request::SessionRequests,
    /// The blocking dialogs connected clients lend to external applications. Held in memory only,
    /// each as long as its connection.
    pub(crate) client_dialogs: crate::coordinator::client_dialogs::ClientDialogs,
    /// The model lists read lately, per agent and account directory (`crate::agents::models`).
    pub agent_models: crate::agents::models::ModelCache,
    /// The plan quota last read for each account (`crate::accounts::quotas`). Held in memory only.
    pub account_quotas: crate::accounts::quotas::AccountQuotas,
    /// The readings of an account's MCP servers and connectors running now, one per account
    /// (`crate::accounts::mcp_inventory`). Held in memory only.
    pub mcp_inventories: crate::accounts::mcp_inventory::McpInventoryReadings,
    /// The sign-ins to and sign-outs of an account's MCP servers running now, one per account and
    /// server (`crate::accounts::mcp_sign_in`). Held in memory only.
    pub mcp_server_auths: crate::accounts::mcp_sign_in::McpServerAuths,
    /// The logins running now, one per account (`crate::accounts::login`). Held in memory only.
    pub account_logins: crate::accounts::login::AccountLogins,
    /// What was last found out about each agent's installed CLI, and the updates running
    /// (`crate::agents::cli`). Held in memory only.
    pub agent_clis: crate::agents::cli::AgentClis,
    /// The daemon's own update: what it found, what it downloaded and installed
    /// (`crate::self_update`). Held in memory only.
    pub daemon_update: crate::self_update::DaemonUpdates,
    /// What wakes the scheduler of the scheduled tasks when one changes
    /// (`crate::coordinator::scheduled_tasks::scheduler`). Held in memory only.
    pub scheduler_wake: crate::coordinator::scheduled_tasks::scheduler::SchedulerWake,
    /// The scheduled tasks whose scripts are executing now (see [`scripts_running`]). Held in memory
    /// only.
    pub scripts_running: scripts_running::ScriptsRunning,
    /// By session, the unanswered question set last read and the id of the set it superseded: a
    /// read of the stored content that a session's wire record would otherwise repeat on every
    /// publish. The store stays the source of truth; an entry is filled when first read, is only
    /// used for the set it names, and is dropped when the set goes (`AppState::forget_question_set`)
    /// or the session's record does (`forget_held_for_session`, which every deletion goes through).
    pub question_supersedes:
        std::sync::Mutex<std::collections::HashMap<String, (String, Option<String>)>>,
    /// The accounts a `delete_account` that moves the directory to the Trash is running for, each
    /// with the number of such removals; see [`AppState::begin_account_removal`]. Held in memory
    /// only. A plain mutex, never held across an `.await`.
    accounts_being_removed: Mutex<HashMap<String, (crate::protocol::Account, usize)>>,
    /// What the accounts' changes of sharing of the default configuration hold: one lock per
    /// agent over the default directory (`crate::accounts::shared_config`). Held in memory only.
    pub account_sharing: crate::accounts::shared_config::Sharing,
    /// Each account's sharing state as clients were last told it, with its change's progress and
    /// last failure (`sharing_status.rs`). Held in memory only.
    sharing_status: SharingStatus,
    /// The shell terminals running, or exited and not yet closed (`crate::terminal::shell`). Held
    /// in memory only: each is a process of this daemon's.
    pub shell_terminals: crate::terminal::shell::ShellTerminals,
    /// The paths looked at on the file system whose look outran its deadline and is still running,
    /// stuck once it has run long enough (`crate::hostfs::place::looked_within`). Held in memory
    /// only.
    pub directory_looks: StalledPasses<std::path::PathBuf>,
    /// The roots of each project a path link was last checked against, reused for a few seconds
    /// (`crate::path_links`). Held in memory only. Dropped with their project.
    pub path_link_roots: crate::path_links::RootsCache,
    /// The places a `probe_path_links` looked at paths on whose look outran its deadline and is
    /// still running, by place (`crate::path_links::place_of`). Held in memory only.
    pub path_probes: StalledPasses<std::path::PathBuf>,
    /// The projects whose roots a `probe_path_links` could not find in time, the lookup still
    /// running. Held in memory only.
    pub path_root_lookups: StalledPasses<String>,
    /// The sessions whose skill listing (`list_session_skills`) outran its deadline and is still
    /// running. Held in memory only.
    pub skill_scans: StalledPasses<String>,
    /// For each session with a session request waiting, the status its agent's own events
    /// say it has, while the record shows `WaitingUser` for the request. Kept so that the daemon's
    /// decisions about the agent (can a message be written, did a turn end) keep reading the agent
    /// rather than the hand, and so the status can be restored when the request ends. Always taken
    /// before `session_requests`, never after. Dropped with the session's other bookkeeping.
    request_hands: Mutex<HashMap<String, SessionStatus>>,
    /// For each session whose process ended in the middle of a turn, that turn, so that its own
    /// normal end posted after the process had gone can still clear the paused flag the end set
    /// (`late_turn_end`). Held in memory only: such an end comes from the ended process's own
    /// hook forwarder, seconds after it, and a later daemon has a key that forwarder does not
    /// carry. Not dropped with the session's other bookkeeping, which goes with the process;
    /// dropped with the record.
    ended_turns: Mutex<HashMap<String, late_turn_end::EndedTurn>>,
    /// The background work each session's agent last said it left running
    /// (`Session::background_tasks`). Held in memory, with a copy in `saved_background`: the work
    /// belongs to the agent process and goes with it, but a daemon that restarts leaves the
    /// process running and loses this map, so the copy is loaded into it at start and an adopted
    /// session keeps it when it is of the launch adopted.
    /// Dropped with the session's other bookkeeping.
    background_tasks: Mutex<HashMap<String, BackgroundWork>>,
    /// The standing notices of each session's running launch (`Session::standing_notices`).
    /// Held in memory only; dropped with the session's other bookkeeping when its process leaves,
    /// and with the record.
    standing_notices: standing_notices::StandingNotices,
    /// The file `background_tasks` is copied to on every change, and what the previous daemon left
    /// in it; see [`background_store`].
    saved_background: background_store::SavedBackground,
    /// The tool calls of each session's current turn its hooks have reported open or waiting on
    /// the user, and when its last open call ended, for the title's cancel watch (`tool_calls`).
    /// Held in memory only: they belong to the agent process. Dropped with the session's other
    /// bookkeeping.
    tool_calls: Mutex<HashMap<String, tool_calls::ToolCalls>>,
    /// The effort each session's agent runs it at by itself (`Session::default_effort`), kept by
    /// the record collector for the sessions that have one. Held in memory only: it is read off
    /// the agent's own files again within a pass of the collector after a restart.
    default_efforts: Mutex<HashMap<String, String>>,
    /// Numbers the emptyings of a session's background task list that wait out
    /// [`EMPTY_TASKS_DELAY`], so one that was taken back is told from the one that replaced it.
    ///
    /// [`EMPTY_TASKS_DELAY`]: background::EMPTY_TASKS_DELAY
    next_tasks_ticket: std::sync::atomic::AtomicU64,
    events: broadcast::Sender<Event>,
    /// The version of each field of the records a form edits, stamped on them as they are
    /// published; see [`field_versions`].
    pub field_versions: FieldVersions,
    /// Held by every checked write (`update_settings`, `update_workspace`, `update_project` and
    /// `update_account` that carry `base_versions`, and an import's settings) from its check to its
    /// publication, so two cannot both pass the check; see [`AppState::checked_write`].
    checked_writes: Arc<tokio::sync::Mutex<()>>,
    /// Held by `create_account` and `update_account` from their uniqueness checks to their write,
    /// so two requests cannot both pass the checks and then both write. A plain mutex and never
    /// held across an `.await`; see [`AppState::lock_account_writes`].
    account_writes: Mutex<()>,
    /// Serializes session readback with event sends, including deletions, so a stale reader
    /// cannot announce its snapshot after a newer title or removal.
    pub(crate) session_publication: Mutex<()>,
    /// Lock changes and removal claims share this gate, so a lock cannot be accepted halfway
    /// through a cascade or while a project directory is being moved to the Trash.
    session_removals: Mutex<usize>,
    /// The stop asked for, if any; see [`stop`].
    stop: tokio::sync::watch::Sender<Option<StopKind>>,
    /// Whether the daemon follows an application; see [`Self::set_follows_application`].
    follows_application: AtomicBool,
    /// Whether a service manager restarts the daemon after a planned restart; see
    /// [`Self::set_service_managed`].
    service_managed: AtomicBool,
    /// Whether the daemon was started for a clean-up run; see [`clean_up_run`].
    clean_up_run: AtomicBool,
    /// What a planned stop refuses and waits for before it hands the terminals over; see
    /// [`handover_barrier`].
    handover_barrier: handover_barrier::HandoverBarrier,
    /// What the application said over stdin; see [`application_note`].
    application_note: application_note::ApplicationNote,
    /// Whether the sessions and shell terminals the holders kept are adopted (see
    /// [`Self::begin_adoption`]); true for a daemon that adopts nothing.
    adoption_done: tokio::sync::watch::Sender<bool>,
    /// What runs as the adoption ends, before it reads as done; see [`Self::after_adoption`].
    adoption_hooks: Mutex<Vec<Box<dyn FnOnce() + Send>>>,
    /// The sessions the start left claimed for the holders it could not link to; see
    /// [`unlinked`].
    unlinked: Unlinked,
    /// Set once [`Self::stop_all_sessions`] or [`Self::settle_for_planned_stop`] has begun: no
    /// claim is granted and no process stays registered from then on, so a launch that was under
    /// way cannot start an agent after the stop.
    shutting_down: AtomicBool,
    /// The ends of the launches registered once the stop of the sessions had listed them
    /// (`AppState::register_live`), each on a thread of its own, which the stop waits for
    /// ([`Self::await_late_ends`]).
    late_ends: Mutex<Vec<std::thread::JoinHandle<()>>>,
    /// Set once a planned stop has begun to hand the terminals over: from then on nothing of this
    /// daemon records a session's or a shell terminal's exit, which is the next daemon's to find.
    handing_over: AtomicBool,
    /// The screens the previous daemon's planned stop saved, until each is taken by the adoption
    /// of its terminal; see [`restart_screens`].
    restart_screens: restart_screens::RestartScreens,
    /// Whether the daemon holds its host awake (`crate::keep_awake`). Held in memory only: the
    /// hold goes with the process.
    keep_awake_held: AtomicBool,
    /// The sessions an `interrupt_session` is sending keys into now (`crate::session::interrupt`),
    /// so two at once cannot send a second interrupt key. Held in memory only.
    interrupts: Mutex<HashSet<String>>,
    /// Per workspace, the lock that serialises associating projects with it
    /// ([`Self::claim_project_association`]). Held in memory only. A workspace's entry is removed
    /// when its last claim is dropped.
    project_associations: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Short-lived directory users that have no live session or Git check claim.
    project_locations: Mutex<HashMap<String, std::sync::Weak<()>>>,
    /// Per workspace, the look at its projects' directories that outran its deadline and whose
    /// blocking thread is still stuck (`crate::coordinator::projects`). Held in memory only.
    pub stalled_directory_passes: StalledPasses<String>,
    /// The removal inspections' refusals that a path that could not be resolved decided, by token
    /// (`crate::removal_safety::project`). Held in memory only. Dropped with their project.
    pub unresolved_removals: crate::removal_safety::project::UnresolvedRemovals,
    /// The processes each agent launch started outside its terminal session, stopped when the
    /// launch ends (`crate::processes::ledger`).
    pub process_ledger: Arc<crate::processes::ledger::ProcessLedger>,
    /// The daemon-owned directory for persistent background query homes.
    pub agent_query_homes: std::path::PathBuf,
    /// The extension library (`~/.octoboard/extensions`); see `crate::extensions`.
    pub extensions: crate::extensions::Library,
    /// Where connectors' secret values are kept: the system's credential store (a store in memory
    /// in a test build), or the secrets file at the path given to [`Self::new`] where the system
    /// has none or refuses to keep one.
    pub secrets: crate::extensions::secrets::Secrets,
    /// The connectors' OAuth sign-ins waiting for the browser, and the sessions their servers gave
    /// the launches forwarding to them (`crate::extensions::oauth::live`).
    pub connector_auth: crate::extensions::oauth::live::Live,
    /// The latest connection test of each connector and plugin MCP server, and the tests running
    /// now (`connection_checks`).
    connection_checks:
        std::sync::Mutex<std::collections::HashMap<String, crate::protocol::ConnectionCheck>>,
    connection_tests_running: connection_checks::Running,
    /// The turns to test a server, [`connection_checks::MAX_RUNNING`] at once across the daemon.
    connection_test_turns: connection_checks::Turns,
    /// The configuration and library MCP server names to check, per agent, account and project.
    server_overrides: server_overrides::ServerOverrides,
    /// The colours last reported by any client, which a terminal answers its program's colour
    /// queries with when no client of its own has reported and its launch appearance is not newer
    /// (`crate::terminal::display`). Seeded from the store at start and stored on each change
    /// (`AppState::restore_display_fallback`).
    pub display_fallback: Arc<crate::terminal::display::DisplayFallback>,
}

impl AppState {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        store: Store,
        port: u16,
        key: String,
        self_exe: String,
        install_exe: String,
        saved_output_dir: std::path::PathBuf,
        workspaces_dir: std::path::PathBuf,
        handoff_dir: std::path::PathBuf,
        composer_dir: std::path::PathBuf,
        agent_query_homes: std::path::PathBuf,
        extensions_dir: std::path::PathBuf,
        secrets_path: std::path::PathBuf,
        process_ledger: Arc<crate::processes::ledger::ProcessLedger>,
    ) -> Self {
        let (events, _) = broadcast::channel(1024);
        let shared = SharedState {
            direct_data: secrets_path
                .parent()
                .unwrap_or_else(|| std::path::Path::new(""))
                .to_owned(),
            direct: Default::default(),
            port,
            key,
            owner_key: Arc::default(),
            external_mcp: crate::mcp::external::Access::new(
                secrets_path
                    .parent()
                    .expect("secrets path in the daemon data directory")
                    .join("mcp"),
            ),
            remote_access: Default::default(),
            remote_push: Default::default(),
            self_exe,
            install_exe,
            live: RwLock::new(LiveSessions::default()),
            mcp_tokens: RwLock::new(HashMap::new()),
            mcp_tools_listed: RwLock::new(HashSet::new()),
            turns: Mutex::new(HashMap::new()),
            left_for_limit: Mutex::new(HashMap::new()),
            quota_recovery: Default::default(),
            capacity_retries: Default::default(),
            auto_switch: Default::default(),
            #[cfg(test)]
            restart_stop_timeout: Mutex::new(None),
            lower_tiers: Default::default(),
            early_exits: Mutex::new(HashMap::new()),
            #[cfg(test)]
            relauncher: Mutex::new(None),
            #[cfg(test)]
            model_launcher: Mutex::new(None),
            request_hands: Mutex::new(HashMap::new()),
            ended_turns: Mutex::new(HashMap::new()),
            background_tasks: Mutex::new(HashMap::new()),
            standing_notices: Default::default(),
            saved_background: Default::default(),
            tool_calls: Mutex::new(HashMap::new()),
            default_efforts: Mutex::new(HashMap::new()),
            next_tasks_ticket: std::sync::atomic::AtomicU64::new(0),
            record_watch_generations: Mutex::new(HashMap::new()),
            next_record_watch_generation: std::sync::atomic::AtomicU64::new(0),
            record_offsets: Mutex::new(HashMap::new()),
            // Tests name the tickets they expect from 0.
            #[cfg(not(test))]
            outbox: Outbox::seeded_from_clock(),
            #[cfg(test)]
            outbox: Outbox::default(),
            hook_queues: Default::default(),
            git_statuses: RwLock::new(GitStatuses::default()),
            git_checks: Mutex::new(HashMap::new()),
            git_check_completed: Mutex::new(HashMap::new()),
            branch_origins: Default::default(),
            branch_cleanups: Default::default(),
            host_tools: Default::default(),
            send_wait: Mutex::new(Some(SEND_WAIT)),
            record_hints: Default::default(),
            record_witnesses: Default::default(),
            conversation_feeds: Default::default(),
            context_windows: Default::default(),
            launch_context: Default::default(),
            git_watch: Default::default(),
            ref_moves: Default::default(),
            agent_availability: RwLock::new(
                AgentId::ALL
                    .into_iter()
                    .map(|agent| {
                        (
                            agent,
                            AgentAvailability {
                                agent,
                                availability: Availability::NotDetermined,
                                default_account_dir: None,
                            },
                        )
                    })
                    .collect(),
            ),
            saved_output: SavedOutput::new(saved_output_dir),
            workspaces_dir,
            handoff_dir,
            composer_dir,
            composer: Default::default(),
            agent_query_homes,
            extensions: crate::extensions::Library::new(extensions_dir),
            secrets: crate::extensions::secrets::Secrets::with_file(secrets_path),
            connector_auth: Default::default(),
            server_overrides: Default::default(),
            connection_checks: Default::default(),
            connection_tests_running: Default::default(),
            connection_test_turns: Default::default(),
            browse_gate: Arc::new(crate::browse::lane::Gate::with_budget()),
            pasted_image_uploads: crate::session::upload::UploadBudget::images(),
            attachment_uploads: crate::session::upload::UploadBudget::attachments(),
            session_requests: Default::default(),
            client_dialogs: Default::default(),
            agent_models: Default::default(),
            account_quotas: Default::default(),
            mcp_inventories: Default::default(),
            mcp_server_auths: Default::default(),
            account_logins: Default::default(),
            agent_clis: Default::default(),
            daemon_update: Default::default(),
            scheduler_wake: Default::default(),
            scripts_running: Default::default(),
            question_supersedes: Default::default(),
            accounts_being_removed: Default::default(),
            account_sharing: Default::default(),
            sharing_status: Default::default(),
            shell_terminals: Default::default(),
            directory_looks: Default::default(),
            path_link_roots: Default::default(),
            path_probes: Default::default(),
            path_root_lookups: Default::default(),
            skill_scans: Default::default(),
            events,
            field_versions: FieldVersions::default(),
            checked_writes: Arc::default(),
            account_writes: Mutex::new(()),
            session_publication: Mutex::new(()),
            session_removals: Mutex::new(0),
            stop: tokio::sync::watch::channel(None).0,
            follows_application: AtomicBool::new(false),
            service_managed: AtomicBool::new(false),
            clean_up_run: AtomicBool::new(false),
            handover_barrier: handover_barrier::new_barrier(),
            application_note: Default::default(),
            adoption_done: tokio::sync::watch::channel(true).0,
            adoption_hooks: Mutex::new(Vec::new()),
            unlinked: Unlinked::default(),
            shutting_down: AtomicBool::new(false),
            late_ends: Mutex::new(Vec::new()),
            handing_over: AtomicBool::new(false),
            restart_screens: Default::default(),
            keep_awake_held: AtomicBool::new(false),
            interrupts: Mutex::new(HashSet::new()),
            project_associations: Mutex::new(HashMap::new()),
            project_locations: Mutex::new(HashMap::new()),
            stalled_directory_passes: Default::default(),
            unresolved_removals: Default::default(),
            process_ledger,
            display_fallback: Default::default(),
        };
        Self {
            store,
            shared: Arc::new(shared),
            daemon: None,
            committed_job: AtomicBool::new(false),
        }
    }

    /// Cloning a request keeps the grant on every commit, including on blocking
    /// workers. Only jobs that own an already accepted change may outlive it.
    /// Hand them daemon_state() at the job boundary so bookkeeping never depends
    /// on a request, a client connection or the continued existence of a grant.
    pub(crate) fn for_grant(
        self: &Arc<Self>,
        grant: octoboard_direct::CancellationToken,
    ) -> Arc<Self> {
        Arc::new(Self {
            store: self.store.for_grant(grant),
            shared: self.shared.clone(),
            daemon: Some(self.daemon_state().0),
            committed_job: AtomicBool::new(false),
        })
    }

    /// For registration without a preceding durable change. After this
    /// admission, a job must settle its own result even if the caller goes away.
    pub(crate) fn admit_job(self: &Arc<Self>) -> anyhow::Result<DaemonState> {
        self.store.check_grant()?;
        Ok(self.commit_job())
    }

    /// The request crossed an irreversible boundary. Its dispatcher must
    /// finish the job or its rollback even when delivery has been cancelled.
    /// The request store remains guarded for any unrelated work.
    pub(crate) fn commit_job(self: &Arc<Self>) -> DaemonState {
        self.committed_job.store(true, Ordering::Release);
        self.daemon_state()
    }

    pub(crate) fn owns_job(&self) -> bool {
        self.committed_job.load(Ordering::Acquire)
    }

    /// A message already written into a session must not be replayed after
    /// restart, even when the request that triggered the drain was revoked.
    pub(crate) fn forget_delivered_messages(&self, rows: &[i64]) -> crate::store::Result<()> {
        self.daemon
            .as_deref()
            .unwrap_or(self)
            .store
            .delete_kept_messages(rows)
    }

    pub(crate) fn daemon_state(self: &Arc<Self>) -> DaemonState {
        DaemonState(self.daemon.as_ref().unwrap_or(self).clone())
    }

    /// The composer directory of the session `id`, which holds the images and files of its queued
    /// messages: kept outside its scratch directory, which goes with its process, and removed with
    /// the session's record.
    pub fn composer_dir(&self, id: &str) -> std::path::PathBuf {
        self.composer_dir.join(id)
    }

    /// Where the handoff packages are kept; see `crate::handoff`.
    pub fn handoff_dir(&self) -> &std::path::Path {
        &self.handoff_dir
    }

    /// The working directory a workspace of this id gets, under the directory the daemon was started
    /// with for them rather than a fixed one, so a test points it at a scratch directory.
    pub fn workspace_workdir(&self, workspace_id: &str) -> std::path::PathBuf {
        self.workspaces_dir.join(workspace_id)
    }

    /// Marks the adoption of what the holders kept as not done yet, so what a helper asks of the
    /// daemon through a holder waits for the sessions it names to exist ([`Self::await_adoption`]).
    /// Called before the holders are linked.
    pub fn begin_adoption(&self) {
        self.adoption_done.send_replace(false);
    }

    /// Whether the adoption is done.
    pub fn adoption_done(&self) -> bool {
        *self.adoption_done.borrow()
    }

    /// Marks the adoption as done, once what [`Self::after_adoption`] was given has run.
    pub fn end_adoption(&self) {
        loop {
            let hooks = {
                let mut hooks = self
                    .adoption_hooks
                    .lock()
                    .expect("adoption hooks lock poisoned");
                if hooks.is_empty() {
                    // Under the lock, so a hook given meanwhile is either run above or runs now.
                    self.adoption_done.send_replace(true);
                    return;
                }
                std::mem::take(&mut *hooks)
            };
            for hook in hooks {
                hook();
            }
        }
    }

    /// Has `hook` run as the adoption ends, before anything waiting on it is let go, or now when
    /// it is done already: the relay's reports held back meanwhile are handled so, and so are
    /// queued before an adopted session's exit settles them (`coordinator::exit_watch`).
    pub fn after_adoption(&self, hook: impl FnOnce() + Send + 'static) {
        {
            let mut hooks = self
                .adoption_hooks
                .lock()
                .expect("adoption hooks lock poisoned");
            if !self.adoption_done() {
                hooks.push(Box::new(hook));
                return;
            }
        }
        hook();
    }

    /// Waits until the adoption is done, for at most `limit`; whether it is.
    pub async fn await_adoption(&self, limit: std::time::Duration) -> bool {
        let mut done = self.adoption_done.subscribe();
        let waited = tokio::time::timeout(limit, done.wait_for(|done| *done)).await;
        matches!(waited, Ok(Ok(_)))
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    /// How many listeners the broadcasts have: one per connected control client, besides any a
    /// test holds itself.
    pub fn subscriber_count(&self) -> usize {
        self.events.receiver_count()
    }

    /// The critical section of an account write that depends on what the other accounts hold (a
    /// name or a directory that must stay unique): take it before the checks and keep the guard
    /// until the write is done. Synchronous code only: the guard must not live across an `.await`.
    pub fn lock_account_writes(&self) -> std::sync::MutexGuard<'_, ()> {
        self.account_writes
            .lock()
            .expect("account writes lock poisoned")
    }

    pub fn broadcast(&self, event: Event) {
        debug_assert!(
            !matches!(
                event,
                Event::SettingsUpdated { .. }
                    | Event::WorkspaceUpserted { .. }
                    | Event::ProjectUpserted { .. }
            ),
            "form-edited records are published through publish_settings, publish_workspace and publish_project"
        );
        // Direct roster events are ordered by the roster lock. Neither event
        // needs field versions or push observations. Session publication can
        // be waiting for the very store connection publishing this change.
        if matches!(
            event,
            Event::DirectAccessChanged { .. } | Event::DirectDevicePaired { .. }
        ) {
            let _ = self.events.send(event);
            return;
        }
        let _publication = self
            .session_publication
            .lock()
            .expect("session publication lock poisoned");
        self.publish_locked(event);
    }

    fn broadcast_locked(&self, mut event: Event) {
        if let Some(push) = self.remote_push.get() {
            push.publish(&mut event);
        }
        // No subscribers is the normal state while the application is not running.
        let _ = self.events.send(event);
    }

    /// Whether the daemon has begun to shut down, after which nothing is started.
    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::Acquire)
    }

    /// Whether a planned stop has begun to hand the terminals over, after which nothing of this
    /// daemon records an exit.
    pub fn is_handing_over(&self) -> bool {
        self.handing_over.load(Ordering::Acquire)
    }

    /// Refuses what would start something once the daemon has begun to stop: an ordinary stop
    /// ending the sessions, or a planned stop that has raised its handover barrier (see
    /// [`handover_barrier`]), which the claims of a launch and a switch are refused by too.
    pub(crate) fn refuse_while_shutting_down(&self) -> Result<()> {
        if self.shutting_down.load(Ordering::Acquire) || self.handover_barrier_raised() {
            return Err(shutting_down_refusal());
        }
        Ok(())
    }
}

/// The refusal of what would start something once the daemon has begun to stop.
pub(crate) fn shutting_down_refusal() -> anyhow::Error {
    CodedError::raised(
        error_code::DAEMON_SHUTTING_DOWN,
        "the daemon is shutting down, so nothing is started",
        &[],
    )
}

/// The refusal of a planned stop or restart while a holder that runs programs is inside the
/// daemon's own systemd service ([`RestartRefusal::HoldersInService`]).
pub(crate) fn holders_in_service_refusal() -> anyhow::Error {
    CodedError::raised(
        error_code::HOLDERS_IN_SERVICE,
        RestartRefusal::HoldersInService.message(),
        &[],
    )
}

/// Broadcasts the current settings record — the pattern every settings-shaped mutation (the
/// trusted directories, `auto_pull_repositories` and the accounts) follows. The record is read
/// as it is published (see [`AppState::publish_settings`]).
pub(crate) fn broadcast_settings(state: &AppState) -> Result<()> {
    state.publish_settings()
}
