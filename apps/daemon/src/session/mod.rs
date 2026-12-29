//! One running agent process: its PTY (`crate::terminal::pty`), and what is the agent's own on top
//! of it — the agent, its title, its folder-trust watch and the count of writes into its input.
//!
//! The submodules are the parts of that: `term/` launches the agent in a PTY and writes messages
//! into it, `interrupt/` interrupts its turn, `title_activity` reads what its terminal title, or
//! the status the agent reports, says about its turns, `program_status` takes the session's status
//! from those reports for an agent with no status of its own, `turn_reading` reads in one go
//! whether a turn is running for everything that acts on it, and `title_interrupt` a cancel that
//! left no other trace off that reading, `dialogs` finds the dialogs only a person can answer,
//! `trust/` presses the folder-trust confirmation, `input_box` reads what the agent's input box
//! holds off its screen, `input_box_clear` empties it a Ctrl-U at a time, `draft` mirrors the input
//! to match the prompts that were submitted and times the keys typed, `draft_hold` ends the hold
//! those keys keep on Octoboard's messages once the box is drawn empty, `output_pace` tells whether
//! its parsed screen shows a whole frame, `swap` handles the native composer stashes that keep
//! editor state inside the CLI while a message uses the input, `draft_clear` clears a draft out of
//! the way of a message past the draft's grace where no stash can take it, `paste_apart` submits a
//! message whose Enter has to wait until the agent has taken its paste, and `usage_limit` holds
//! where the process stands with the hold on Octoboard's writes after a turn stopped on its
//! account's usage limit. `pasted_image` keeps an image the user pasted as a file in its scratch
//! directory, for the agent to read by path, and `attachment` any file a client attached, both
//! taken in parts through `upload` from a client on a slow link.

pub(crate) mod attachment;
pub(crate) mod channel;
pub(crate) mod composer;
pub(crate) mod dialogs;
mod draft;
mod draft_clear;
mod draft_hold;
pub(crate) mod hook_absence;
pub(crate) mod input_box;
mod input_box_clear;
pub(crate) mod integration;
pub(crate) mod interaction;
pub(crate) mod interrupt;
mod output_pace;
mod paste_apart;
pub(crate) mod pasted_image;
mod program_status;
pub(crate) mod queued_files;
pub(crate) mod relaunch;
pub(crate) mod scratch;
pub(crate) mod screen;
pub(crate) mod startup;
mod swap;
pub(crate) mod term;
#[cfg(test)]
pub(crate) mod test_support;
mod text;
pub(crate) mod title_activity;
pub(crate) mod title_interrupt;
mod title_status;
pub(crate) mod trust;
mod turn_reading;
mod unsent;
pub(crate) mod upload;
pub(crate) mod usage_limit;
pub(crate) mod wait;
mod waiting_notices;

#[cfg(test)]
mod rendered_tests;

use draft::Draft;
pub(crate) use draft::{ToldLost, HELD_KEPT};
#[cfg(test)]
pub(crate) use paste_apart::submits_paste_apart_for;
pub(crate) use paste_apart::NotSubmitted;
#[cfg(test)]
pub(crate) use program_status::shorten_turn_message_bound;
pub use program_status::ReportedSignals;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
pub(crate) use swap::{HeldFragment, RecoveryPhase};

use crate::platform::proc::Polite;
use crate::platform::term::{Input, PartialWrite};
use crate::protocol::AgentId;
use crate::session::trust::{TrustCarrier, TrustState};
use crate::terminal::input_class::is_terminal_protocol;
use crate::terminal::pty::{NewPty, PtyCore, PtyOwner};
use dialogs::{Dialog, Sighting};
use title_activity::TitleActivity;

pub use crate::terminal::pty::spawn_reader_thread;

pub(crate) struct PromptReport {
    /// The message marked unsent was sent: its notice is withdrawn, and its composer row, by this
    /// outbox ticket, taken out ([`LiveSession::note_prompt_sent`]).
    pub(crate) withdraw_unsent_notice: Option<crate::messaging::outbox::Ticket>,
    /// A prompt came after the message marked unsent whose submit key was retried, and does not
    /// read as it: a report of that message, this outbox ticket, sent is found by its text from
    /// now on, as for a message left in the box, not by the count.
    pub(crate) unsent_by_text: Option<crate::messaging::outbox::Ticket>,
    pub(crate) ran_after_all: Vec<(ToldLost, Option<String>, String)>,
}

/// How long an agent's error holds its session's writes ([`LiveSession::agent_error`]). Every flush
/// looks at the screen afresh, so this covers what a look can miss: the PTY reader getting the
/// modal's bytes into the parsed screen (`on_output` can block behind a slow client), and a version
/// that draws the modal slightly after its hooks.
pub const AGENT_ERROR_SETTLE: Duration = Duration::from_secs(2);

#[derive(Default)]
struct TitleObserver {
    parser: crate::terminal::title::Parser,
    latest: Option<Option<String>>,
    /// What the agent's titles, or the status it reports, have said about its turns; see
    /// `title_activity`.
    activity: TitleActivity,
    state: Weak<crate::state::AppState>,
    runtime: Option<tokio::runtime::Handle>,
}

impl TitleObserver {
    fn publish(&self, session: &LiveSession) {
        if let (Some(state), Some(title)) = (self.state.upgrade(), &self.latest) {
            let cleared = state.record_terminal_title(session, title.as_deref());
            let action_required = session.needs_user_action();
            // Output arrives on the PTY reader thread, outside the Tokio runtime. A write
            // must not block that reader while the agent is still draining its output.
            if let (true, Some(runtime)) = (cleared || action_required, &self.runtime) {
                let id = session.id.clone();
                let launch_id = session.launch_id.clone();
                runtime.spawn_blocking(move || {
                    if action_required {
                        // The prompt is read off the screen while the session waits, as on a
                        // hook's wait: no hook may have raised the hand (one the agent resolves
                        // itself is held back), or a later hook may have lowered it and stopped
                        // the watch before the title came.
                        if let Some(live) = state
                            .live_session(&id)
                            .filter(|live| live.launch_id == launch_id)
                        {
                            crate::session::interaction::watch::ensure(&state, &live);
                        }
                        crate::messaging::owner_notices::tell_owner_it_waits(&state, &id);
                    }
                    if cleared {
                        if let Ok(record) = state.session_record(&id) {
                            state.flush_outbox(&id, state.agent_status(&record));
                        }
                    }
                });
            }
        }
    }
}

/// A running agent session. Everything about its process and PTY is its [`PtyCore`]'s, reached
/// through it directly (it dereferences to it); what is here is the agent's own.
pub struct LiveSession {
    pub id: String,
    pub agent: AgentId,
    /// The launch this process is, as its processes are tagged with (`crate::processes::ledger`).
    pub launch_id: String,
    pty: PtyCore,
    pub(crate) transport: Option<Arc<dyn term::MessageTransport>>,
    pub(crate) checks_composer: bool,
    title: Mutex<TitleObserver>,
    /// Whether the session's terminal is read as a host that renders what the program draws has it
    /// read ([`Self::host_renders`]).
    host_renders: AtomicBool,
    action_required: AtomicBool,
    /// Permission hooks can describe automatic reviews without a dialog. Visible action prompts
    /// are observed separately, since this setting does not rule out manual approvals.
    pub resolves_approvals_itself: bool,
    /// The launch wrote its first task as the session's first message
    /// ([`Self::note_first_task_queued`]).
    first_task_queued: AtomicBool,
    /// Watches the session's output for its agent's folder-trust confirmation.
    pub trust: TrustState,
    /// The tool calls of the current turn and the prompt published for the session
    /// ([`interaction`]).
    pub interaction: interaction::InteractionState,
    /// How many times anything but the trust path has written into this session's input. An
    /// attached terminal's own protocol replies (focus reports, answers to the agent's terminal
    /// queries) are not counted, because they cannot move a cursor. Changed only under the PTY's
    /// input lock, so that the trust path's check of the count and its key are one step that no
    /// other writer can fall between. See [`Self::write_raw_input`].
    input_writes: AtomicU64,
    draft: Mutex<Draft>,
    swap: Mutex<swap::InputSwap>,
    /// The standing notices of the draft protection that stand ([`Self::settle_draft_notices`]).
    draft_notices: Mutex<waiting_notices::DraftNotices>,
    native_stash: AtomicBool,
    recovery_scheduled: AtomicBool,
    /// How many prompts the agent's hooks have reported it sending (`UserPromptSubmit`), counted
    /// once the event's status has been applied. What the outbox waits on to know that a message
    /// it wrote was sent rather than left in the input box.
    prompts_sent: AtomicU64,
    /// The message the agent did not confirm sending, while it holds later messages, the notice
    /// that it was not sent stands, or its retried submit key is still to tell what became of it
    /// ([`unsent`]).
    unsent: unsent::Unsent,
    /// What the release of the hold the user's keys keep on Octoboard's messages works from; see
    /// [`draft_hold`].
    draft_hold: draft_hold::DraftHold,
    /// What stood when a press clearing the input box was not seen to change it (`draft_clear`): no
    /// key clears it again until the box shows something else, a prompt is reported, a turn ends,
    /// or a while has passed.
    unseen_clear: Mutex<Option<draft_clear::UnseenClear>>,
    /// The message that past its grace found a draft in the input box, by its identity
    /// ([`Self::message_key`]), and since when (`draft_clear`): once
    /// [`draft_clear::UNCLEARABLE_DRAFT_WAIT`] has passed and the box still cannot be emptied, it
    /// goes into the box as the box stands. Forgotten once a message goes in.
    unclearable_since: Mutex<Option<(String, Instant)>>,
    /// The message whose wait on the input box the user ended, by the same identity: its grace
    /// and its wait count as over ([`Self::box_wait_skipped`]). Forgotten with the wait.
    box_wait_skipped: Mutex<Option<draft_clear::SkippedWait>>,
    /// Whether a message of the queue waits on a box only the user can bring back into view, and
    /// whether the session's standing notice says so
    /// (`LiveSession::settle_waits_on_input`).
    waits_on_input: Mutex<waiting_notices::WaitsOnInput>,
    /// The identity of the message whose write is under way, as the queue knows it
    /// (`term::send_message_with_id`), while it is ([`Self::write_message_input_as`]).
    writing: Mutex<Option<String>>,
    /// The acknowledgement count and the time at which a message the session's own server may
    /// have taken was not confirmed taken (`term::UncertainSubmission`). It holds later messages
    /// for [`crate::messaging::outbox::DRAFT_WAIT`], or until a prompt is reported after it.
    uncertain_at: Mutex<Option<(u64, Instant)>>,
    /// When the agent stopped on an error. It holds the session's writes for [`AGENT_ERROR_SETTLE`]
    /// after that, or until the next prompt is sent; gone with the process.
    agent_error_at: Mutex<Option<Instant>>,
    /// The hold on Octoboard's writes after a turn stopped on the account's usage limit; gone with
    /// the process.
    pub(crate) usage_limit: usage_limit::UsageLimitHold,
    /// What the screen last showed of the dialogs only a person can answer; see
    /// [`crate::session::dialogs`]. Read and updated under this lock together, so a look that read
    /// an older screen never overwrites a newer one.
    dialogs: Mutex<Sighting>,
    /// How many checked writes are in flight, each of which has the screen looked at on every chunk
    /// of output so a dialog drawn and closed inside the write is still seen; see
    /// [`Self::watch_screen`].
    screen_watchers: AtomicU32,
    /// Set by [`Self::end`] when it found the process running and stopped it: the end of this
    /// process was somebody's doing, not the agent's own.
    ended_on_purpose: AtomicBool,
    /// Set while Octoboard's own account switch, or the restoring of a session after a failed one
    /// (`LaunchClaim::watches_launch`), watches this process come up under its claim: if it dies
    /// meanwhile that operation reports the outcome, and the owner is not also told the process
    /// ended on its own.
    watched_under_claim: AtomicBool,
    /// Set while an operation holding the session's claim watches this process come up and
    /// relaunches it itself after an early exit (`LaunchClaim::follows_launch`), until it has seen
    /// it come up: the exit watcher hands such an early exit to it instead of relaunching.
    followed_under_claim: AtomicBool,
    /// What this launch's process has shown of an interactive program, and what it was asked
    /// (`startup`): what tells its exit at start from any other.
    pub startup: startup::StartupEvidence,
    /// Set by the exit watcher (`crate::coordinator::exit_watch::watch_exit`) once it is done with
    /// this process's end: the end is recorded and the owner, if it was to be told, has been sent
    /// the notice (written to it or queued for it) or could not be.
    exit_settled: AtomicBool,
    /// The agent's hooks and signals give no status, so the program's own reports (OSC 7501) do,
    /// as the launch was planned; see [`program_status`]. A launch whose hooks are absent takes
    /// its status from the reports whatever this says ([`Self::status_from_reports`]).
    status_from_reports: bool,
    /// The moves of the program's root status record on their way to the session's status.
    status_reports: Arc<program_status::StatusReports>,
    /// How long a `done` straight after `working` is held as a possible gap inside the turn, as
    /// the provider declares (`AgentProvider::reported_done_gap`); `None` where a `done` ends the
    /// turn at once. Read only where the reports give this session its status
    /// ([`Self::done_gap`]).
    done_gap: Option<std::time::Duration>,
    /// Whether the provider's cancel puts the messages it held back into its input box
    /// (`screen::ScreenReader::cancel_restores_held_messages`), read once at the launch.
    cancel_gives_back: bool,
    /// Whether the launch's cancel can drop the messages its agent held, as its provider answered
    /// for the launch (`AgentProvider::launch_cancel_drops_held_messages`); never while its hooks
    /// are absent ([`Self::cancel_drops`]).
    cancel_drops: bool,
    /// Whether the provider's reader declares a cancel that can drop the messages the agent held
    /// (`screen::ScreenReader::cancel_drops_held_messages`), read once at the launch: where the
    /// launch is without the reports that tell a message the turn took from one the cancel
    /// dropped, nothing queues them again ([`Self::cancel_drops_unseen`]).
    reader_cancel_drops: bool,
    /// What the reports say beside the provider's own status integration, where it declares that
    /// they do; see [`program_status::ReportedSignals`].
    signals: program_status::DeclaredSignals,
    /// The message the provider read for the current turn, for the turn end a report closes.
    turn_messages: Arc<program_status::TurnMessages>,
    /// The launch gave the agent a prompt on its command line and the reports have not shown its
    /// turn start yet; see [`program_status`], "The idle before a launch's first turn".
    awaits_launch_turn: AtomicBool,
    /// The watch that closes the turns the title opens runs ([`title_status`]).
    title_watch: AtomicBool,
    /// Until when the launch waits, before anything is written into it, for the session's MCP
    /// server to have answered a listing of its tools ([`Self::await_tool_listing`]); `None`
    /// where the provider declares no such wait, or for a launch a daemon adopted.
    tool_listing_until: Mutex<Option<Instant>>,
    /// The agent's configuration directory this launch runs on, where the launch named one.
    config_dir: Option<std::path::PathBuf>,
    /// The skills given to this launch that its agent took, where it was asked
    /// ([`NewSession::given_skills`]).
    pub given_skills: Vec<crate::protocol::SessionSkill>,
    /// What the provider's hook interpreter keeps for this session from one event to the next
    /// (`crate::hooks::HookSession::carry`); gone with the process.
    pub(crate) hook_carry: crate::hooks::HookCarry,
    /// What the launch carries of Octoboard's integration ([`integration::Integration`]).
    integration: integration::Integration,
    /// Where the launch stands with its hooks ([`integration::HookPresence`],
    /// `crate::session::hook_absence`).
    pub hooks: integration::HookPresence,
}

impl std::ops::Deref for LiveSession {
    type Target = PtyCore;

    fn deref(&self) -> &PtyCore {
        &self.pty
    }
}

impl PtyOwner for LiveSession {
    fn pty(&self) -> &PtyCore {
        &self.pty
    }

    fn on_output(&self, data: &[u8]) {
        LiveSession::on_output(self, data);
    }
}

/// Everything one running session is built from. A struct rather than a parameter list: these are
/// all values the launch produced, and half of them are indistinguishable by type.
pub struct NewSession {
    pub id: String,
    pub agent: AgentId,
    /// See `LiveSession::launch_id`.
    pub launch_id: String,
    pub spawned: crate::terminal::backend::Started,
    pub transport: Option<Arc<dyn term::MessageTransport>>,
    /// Real agents have a composer; stand-in PTYs can explicitly opt out of its screen check.
    pub checks_composer: bool,
    /// Per-session scratch directory (Grok's `GROK_HOME` symlink farm), removed when the session's
    /// process is gone.
    pub scratch_dir: Option<std::path::PathBuf>,
    pub resolves_approvals_itself: bool,
    /// Grok's: where the trust it records when its confirmation is pressed is carried from and to;
    /// see `adapter::LaunchPlan::carried_trust`.
    pub carried_trust: Option<Arc<dyn TrustCarrier>>,
    /// Runs after the process is reaped and before its scratch directory is removed.
    pub before_scratch_removal: Option<Box<dyn FnOnce() + Send>>,
    /// See `NewPty::display`.
    pub display: crate::terminal::display::DisplaySeed,
    /// What the launch carries of Octoboard's integration and the provider's per-launch answers
    /// (`integration::Integration`), through which the session reads them.
    pub integration: integration::Integration,
    /// The agent's configuration directory the launch runs on (`LaunchSpec::config_dir`).
    pub config_dir: Option<std::path::PathBuf>,
    /// The skills given to the launch that its agent took, where it was asked
    /// (`crate::extensions::outcome`).
    pub given_skills: Vec<crate::protocol::SessionSkill>,
}

impl LiveSession {
    pub fn new(session: NewSession) -> Self {
        let pty = PtyCore::new(NewPty {
            label: session.id.clone(),
            spawned: session.spawned,
            scratch_dir: session.scratch_dir,
            kill_session_leftovers: true,
            before_scratch_removal: session.before_scratch_removal,
            display: session.display,
        });
        // Every session's terminal supports the protocol: it keeps the reports and answers their
        // support query. Only an agent with no status of its own takes its status from them.
        pty.keep_program_status();
        // Read here, on the thread that launches: the declarations are the provider's for the
        // whole launch.
        let provider = crate::adapter::provider(session.agent);
        let integration = session.integration;
        let status_from_reports = integration.status_from_reports(provider);
        let cancel_gives_back = provider.screen().cancel_restores_held_messages();
        let cancel_drops = integration.cancel_drops(provider);
        let reader_cancel_drops = provider.screen().cancel_drops_held_messages();
        let signals = integration.reported_signals(provider);
        let awaits_turn_message = status_from_reports && provider.hooks().supplies_turn_message();
        let done_gap = provider.reported_done_gap();
        let hooks = integration::HookPresence::of(&integration);
        let msg_is_turn_message = provider.hooks().report_msg_is_turn_message();
        let host_renders = crate::platform::term::facts().host_renders;
        if host_renders {
            pty.report_titles();
        }
        // Where a paste reaches the agent as keys, a query its host holds it up on delays its
        // taking the paste in, which is when a message's submit key waits (`paste_apart`).
        if crate::platform::term::facts().paste_as_keys {
            pty.log_queries();
        }
        Self {
            pty,
            transport: session.transport,
            checks_composer: session.checks_composer,
            id: session.id,
            agent: session.agent,
            launch_id: session.launch_id,
            title: Mutex::new(TitleObserver::default()),
            host_renders: AtomicBool::new(host_renders),
            action_required: AtomicBool::new(false),
            resolves_approvals_itself: session.resolves_approvals_itself,
            first_task_queued: AtomicBool::new(false),
            trust: TrustState::new(session.agent, session.carried_trust),
            interaction: interaction::InteractionState::default(),
            input_writes: AtomicU64::new(0),
            draft: Mutex::new(Draft::default()),
            swap: Mutex::new(swap::InputSwap::default()),
            draft_notices: Mutex::new(waiting_notices::DraftNotices::default()),
            native_stash: AtomicBool::new(false),
            recovery_scheduled: AtomicBool::new(false),
            prompts_sent: AtomicU64::new(0),
            unsent: unsent::Unsent::default(),
            draft_hold: draft_hold::DraftHold::default(),
            unseen_clear: Mutex::new(None),
            unclearable_since: Mutex::new(None),
            box_wait_skipped: Mutex::new(None),
            waits_on_input: Mutex::new(waiting_notices::WaitsOnInput::default()),
            writing: Mutex::new(None),
            uncertain_at: Mutex::new(None),
            agent_error_at: Mutex::new(None),
            usage_limit: Default::default(),
            dialogs: Mutex::new(Sighting::default()),
            screen_watchers: AtomicU32::new(0),
            ended_on_purpose: AtomicBool::new(false),
            watched_under_claim: AtomicBool::new(false),
            followed_under_claim: AtomicBool::new(false),
            startup: startup::StartupEvidence::new(),
            exit_settled: AtomicBool::new(false),
            status_from_reports,
            status_reports: Arc::default(),
            done_gap,
            cancel_gives_back,
            cancel_drops,
            reader_cancel_drops,
            signals: program_status::DeclaredSignals::new(signals),
            turn_messages: Arc::new(program_status::TurnMessages::new(
                awaits_turn_message,
                msg_is_turn_message,
            )),
            awaits_launch_turn: AtomicBool::new(false),
            title_watch: AtomicBool::new(false),
            tool_listing_until: Mutex::new(None),
            config_dir: session.config_dir,
            given_skills: session.given_skills,
            hook_carry: crate::hooks::HookCarry::default(),
            integration,
            hooks,
        }
    }

    /// Whether the launch is taken to be without hooks: bare, or an expected hook did not come
    /// within the bound (`crate::session::hook_absence`). Every generic reader of a fact that only
    /// holds with hooks takes the no-hooks answer then.
    pub(crate) fn hooks_absent(&self) -> bool {
        self.hooks.absent()
    }

    /// Whether the program's reports (OSC 7501) give the session its status: as the launch was
    /// planned, and always while its hooks are absent.
    pub(crate) fn status_from_reports(&self) -> bool {
        self.status_from_reports || self.hooks_absent()
    }

    /// How long a `done` straight after `working` is held as a possible gap inside the turn, where
    /// the reports give the session its status and the provider declares one.
    fn done_gap(&self) -> Option<std::time::Duration> {
        self.done_gap.filter(|_| self.status_from_reports())
    }

    /// Whether the launch's cancel can drop the messages its agent held and have them queued
    /// again: as the provider answered for the launch, and never while its hooks are absent, since
    /// nothing then reports a message the turn took.
    pub(crate) fn cancel_drops(&self) -> bool {
        self.cancel_drops && !self.hooks_absent()
    }

    /// Whether the launch's cancel can drop the messages its agent held although nothing queues
    /// them again: the provider's reader declares such a cancel and the launch is without the
    /// reports that tell a message the turn took from one the cancel dropped. Such messages may not
    /// have been carried out, which the user is told (`crate::messaging::cleared_messages`).
    pub(crate) fn cancel_drops_unseen(&self) -> bool {
        self.reader_cancel_drops && !self.cancel_drops()
    }

    /// What this launch carries of Octoboard's integration with its agent: the tier it was started
    /// at, the CLI version it started and the provider's per-launch answers.
    pub fn integration(&self) -> integration::Integration {
        self.integration
    }

    /// Whether the session's terminal is read as a host that renders what the program draws has it
    /// read (`TermFacts::host_renders`): the output is the host's repaint, so the titles are the
    /// parsed screen's title changes rather than what the output's own title sequences say, and an
    /// input box that shows the provider's placeholder text is empty whatever the attributes it is
    /// drawn with. The trust screen and the agent's readiness follow the same fact
    /// ([`TrustState::reads_screen`]).
    pub(crate) fn host_renders(&self) -> bool {
        self.host_renders.load(Ordering::Relaxed)
    }

    /// Reads the session's terminal from now on as a host that renders what the program draws has
    /// it read ([`Self::host_renders`], [`TrustState::read_the_screen`]), for a test of that
    /// reading on a host that does not. Called before any output, as a host's own reading starts.
    #[cfg(test)]
    pub(crate) fn read_as_rendered(&self) {
        self.host_renders.store(true, Ordering::Relaxed);
        self.pty.report_titles();
        self.trust.read_the_screen();
    }

    /// Output may already have arrived before the launch is registered. Bind and publish the
    /// retained observation under the same lock as feeding, so an older title cannot win later.
    pub(crate) fn observe_titles(&self, state: &Arc<crate::state::AppState>) {
        let mut observer = self.title.lock().expect("title observer lock poisoned");
        observer.state = Arc::downgrade(state);
        observer.runtime = tokio::runtime::Handle::try_current().ok();
        observer.publish(self);
        drop(observer);
        // Reports the program made before then are applied now.
        self.apply_program_status();
        if self.signals.waits() {
            self.publish_declared_wait();
        }
    }

    /// The state the session was registered with and the runtime it was registered on
    /// ([`Self::observe_titles`]), for work started from the PTY reader thread, which runs outside
    /// the runtime; `None` before it is registered, or once the state is gone.
    fn state_and_runtime(&self) -> Option<(Arc<crate::state::AppState>, tokio::runtime::Handle)> {
        let observer = self.title.lock().expect("title observer lock poisoned");
        Some((observer.state.upgrade()?, observer.runtime.clone()?))
    }

    /// The state the session was registered with ([`Self::observe_titles`]), for code that acts
    /// on the session from where it holds no handle of the state of its own; `None` before it is
    /// registered, or once the state is gone.
    pub(crate) fn app_state(&self) -> Option<Arc<crate::state::AppState>> {
        self.title
            .lock()
            .expect("title observer lock poisoned")
            .state
            .upgrade()
    }

    /// Whether a key or a message of Octoboard's may go into the session now: nothing holds its
    /// automatic input ([`Self::allows_automatic_input`]), its trust confirmation is not holding
    /// writes, and no dialog only the user can answer is up. Read under the input lock, right
    /// before the write.
    fn takes_automatic_keys(&self) -> bool {
        self.allows_automatic_input()
            && !self.trust.holds_writes()
            && self.look_for_dialog().current.is_none()
    }

    /// Consult hook and lifecycle holds without retaining the observer lock across state reads.
    fn allows_automatic_input(&self) -> bool {
        let state = self
            .title
            .lock()
            .expect("title observer lock poisoned")
            .state
            .clone();
        match state.upgrade() {
            Some(state) => state.permits_automatic_input(&self.id),
            // Isolated sessions have no observer; a formerly bound session fails closed.
            None => state.ptr_eq(&Weak::new()),
        }
    }

    /// What the agent's terminal title, or the status it reports, has said about its turns so far.
    pub fn title_activity(&self) -> TitleActivity {
        self.title
            .lock()
            .expect("title observer lock poisoned")
            .activity
    }

    /// The dialog the screen showed at the latest look, whoever made it: the watch, a write about
    /// to be made, a description of the session, or the output of a write in flight.
    pub fn agent_dialog(&self) -> Option<Dialog> {
        self.dialogs.lock().expect("dialogs lock poisoned").current
    }

    /// What the screen showed at the latest look, whoever made it ([`Self::agent_dialog`]).
    pub(crate) fn dialog_sighting(&self) -> Sighting {
        *self.dialogs.lock().expect("dialogs lock poisoned")
    }

    /// Looks at the screen now for a dialog and notes what it shows. Takes the sighting lock and
    /// then the output's, never the other way round, so the reader thread can call it between
    /// chunks.
    pub fn look_for_dialog(&self) -> Sighting {
        let mut shown = self.dialogs.lock().expect("dialogs lock poisoned");
        *shown = shown.after(dialogs::recognise(self.agent, &self.pty.screen_text()));
        *shown
    }

    /// Starts (`true`) or ends (`false`) having the screen looked at on every chunk of output, for
    /// the length of a write whose outcome depends on what a dialog did to it. A dialog a write
    /// closes within milliseconds is gone before any look made after the write, and the watch's
    /// own polling is too slow to catch it.
    pub fn watch_screen(&self, on: bool) {
        if on {
            self.screen_watchers.fetch_add(1, Ordering::AcqRel);
        } else {
            self.screen_watchers.fetch_sub(1, Ordering::AcqRel);
        }
    }

    /// Whether the process is held up by something only the user can answer that no hook reports:
    /// the folder-trust confirmation, Codex's title saying it waits on the user, or a dialog on
    /// the screen as the latest look left it.
    pub(crate) fn waits_for_user(&self) -> bool {
        self.waits_for_user_unless(|_| false)
    }

    /// [`Self::waits_for_user`], except that a usage-limit dialog on the screen (see
    /// `Dialog::is_usage_limit`), a view of the background agents or a view the person opened
    /// themselves is not a wait that keeps the session from being switched.
    pub(crate) fn waits_for_user_beyond_usage_limit(&self) -> bool {
        self.waits_for_user_unless(|dialog| {
            dialog.is_usage_limit() || dialog.is_agents_view() || dialog.is_own_view()
        })
    }

    /// [`Self::waits_for_user`] as the status shown judges it: a view of the background agents is
    /// no wait for the user there, since the session is shown dormant for it instead, and a view
    /// the person opened themselves is none either, the session reading as it did before it.
    pub(crate) fn waits_for_user_outside_views(&self) -> bool {
        self.waits_for_user_unless(|dialog| dialog.is_agents_view() || dialog.is_own_view())
    }

    /// [`Self::waits_for_user`] with the dialogs `not_a_wait` picks out left out of it.
    fn waits_for_user_unless(&self, not_a_wait: impl Fn(&Dialog) -> bool) -> bool {
        self.trust.needs_user()
            || self.needs_user_action()
            || self
                .agent_dialog()
                .is_some_and(|dialog| !not_a_wait(&dialog))
    }

    /// Whether the screen shows one of Claude Code's views of its background agents (see
    /// `Dialog::is_agents_view`).
    pub(crate) fn shows_agents_view(&self) -> bool {
        self.agent_dialog()
            .is_some_and(|dialog| dialog.is_agents_view())
    }

    /// The launch's provider offers Octoboard's tools to its model only once the session's MCP
    /// server has answered a listing of them
    /// (`crate::adapter::AgentProvider::awaits_tool_listing`): nothing is written into the
    /// session for `bound` from now, unless the listing is answered first
    /// (`crate::state::AppState::awaits_tool_listing`). Only a launch waits: a daemon that
    /// adopts one finds the listing long answered.
    pub(crate) fn await_tool_listing(&self, bound: Duration) {
        *self
            .tool_listing_until
            .lock()
            .expect("tool listing lock poisoned") = Some(Instant::now() + bound);
    }

    /// Has the wait [`Self::await_tool_listing`] began run out now, as its bound passing does,
    /// for a test of what picks that up.
    #[cfg(test)]
    pub(crate) fn end_tool_listing_wait(&self) {
        *self
            .tool_listing_until
            .lock()
            .expect("tool listing lock poisoned") = Some(Instant::now());
    }

    /// Whether the wait [`Self::await_tool_listing`] began has not run out.
    pub(crate) fn tool_listing_wait_open(&self) -> bool {
        self.tool_listing_until
            .lock()
            .expect("tool listing lock poisoned")
            .is_some_and(|until| Instant::now() < until)
    }

    /// Whether the agent says only the user can act: by its title, or by a `blocked` status report
    /// where its provider declares its reports say so (`program_status::ReportedSignals`).
    pub(crate) fn needs_user_action(&self) -> bool {
        self.action_required.load(Ordering::Acquire) || self.signals.waits()
    }

    pub(crate) fn title_echoes_notice(&self, raw: &str) -> bool {
        raw.contains(crate::messaging::texts::NOTICE_PREFIX)
            && crate::adapter::provider(self.agent)
                .task_title(raw, &[])
                .is_some_and(|task| crate::messaging::texts::is_notice_title(&task))
    }

    /// Notes whether `title` says only the user can act, and says whether that changed. A title
    /// says nothing of it once the program's reports do.
    pub(crate) fn observe_action_title(&self, title: Option<&str>) -> bool {
        let screen = crate::adapter::provider(self.agent).screen();
        let waiting = !self.signals.say_the_wait()
            && title.is_some_and(|title| screen.title_needs_user(title));
        self.action_required.swap(waiting, Ordering::AcqRel) != waiting
    }

    /// Called from the PTY reader thread for every chunk read; see [`PtyCore::push_output`].
    ///
    /// A status report (OSC 7501) in the chunk moves the title activity, and so the turn reading,
    /// before this returns. Where the reports give the session its status, what one does to the
    /// stored status and the turn is applied later, on a blocking task
    /// (`Self::apply_program_status`): a caller that needs that awaits
    /// [`Self::settle_program_status`].
    pub fn on_output(&self, data: &[u8]) {
        // Where the host renders, the title the chunk completes is known once the parsed screen
        // has taken it in, which is still before any client is handed the chunk.
        let rendered = self.host_renders();
        let mut titled = !rendered && self.observe_title(|parser| parser.feed(data));
        // Before the screen takes the chunk in, so that a reading which finds the chunk on the
        // screen also finds it noted (`Self::composer_for_draft`).
        self.note_output_pace(data);
        self.pty.push_output(data, |total, titles| {
            if rendered {
                titled = self.observe_title(|parser| parser.take(&titles));
            }
            // The count without its lock: a writer holds that lock while the agent may be waiting
            // for this very thread to drain its output.
            self.trust.on_output(
                data,
                || self.pty.screen_text(),
                self.input_writes.load(Ordering::Acquire),
                total,
            );
            // Run outside the output's lock, as a look takes that after the sighting's.
            if self.screen_watchers.load(Ordering::Acquire) > 0 {
                self.look_for_dialog();
            }
            if self.trust.follows_paste_mode() {
                self.trust.note_paste_mode(self.pty.bracketed_paste_on());
            }
            self.look_for_input_box();
        });
        if titled {
            self.startup.note_shown();
            self.trust.note_title();
        }
        self.note_program_status();
        // After the reports the chunk carried, so a title that came with the program's first
        // report does not open a turn the report has taken over.
        if titled {
            self.follow_title_status();
        }
        self.schedule_input_recovery();
    }

    /// The screen the agent's input box is read off now, as its provider's reader asks for it
    /// ([`screen::ScreenReader::input_box_screen`]): with faint cells blanked, or as drawn. Every
    /// reading of what the box holds takes its screen from here, so none knows which provider
    /// reads which.
    pub(crate) fn box_screen(&self) -> String {
        let reader = crate::adapter::provider(self.agent).screen();
        self.screen_as(reader.input_box_screen(), reader.input_cursor_hint())
    }

    /// The visible rows of the screen now, as the text a reader asked for. The one place a
    /// [`screen::ScreenText`] becomes a rendering, for every reader that declares one.
    pub(crate) fn screen_as(
        &self,
        text: screen::ScreenText,
        hint: Option<crate::terminal::snapshot::CursorHint>,
    ) -> String {
        match text {
            screen::ScreenText::FaintBlanked => self.screen_text_without_hint(hint),
            screen::ScreenText::AsDrawn => self.screen_text(),
        }
    }

    /// Whether the agent's input box is read off the screen as drawn, faint cells included.
    fn reads_box_as_drawn(&self) -> bool {
        crate::adapter::provider(self.agent)
            .screen()
            .input_box_screen()
            == screen::ScreenText::AsDrawn
    }

    /// The rows of the agent's input box as `screen` (the visible rows, as [`Self::box_screen`]
    /// gives them) shows them ([`input_box::input_box_rows`]); where a faint cell reaches the
    /// reader as text, because the host renders what the program draws ([`Self::host_renders`])
    /// or the box is read off the screen as drawn, a box that shows only the provider's
    /// placeholder is an empty one whatever it is drawn with
    /// ([`input_box::placeholder_as_empty`]).
    pub(crate) fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        let rows = input_box::input_box_rows(self.agent, screen)?;
        Some(if self.host_renders() || self.reads_box_as_drawn() {
            input_box::placeholder_as_empty(self.agent, rows)
        } else {
            rows
        })
    }

    /// The text in the agent's input box as `screen` shows it, read as [`Self::input_box_rows`]
    /// reads its rows: empty for an empty box, `None` where no input box is recognised.
    pub(crate) fn input_box(&self, screen: &str) -> Option<String> {
        self.input_box_rows(screen).map(input_box::text_of)
    }

    /// Looks at the parsed screen for the agent's input box while the trust watch asks for it
    /// ([`TrustState::watches_input_box`]): where the host renders what the program draws, the box
    /// drawn after the agent's `SessionStart` hook says that it reads its input.
    pub(crate) fn look_for_input_box(&self) {
        if self.trust.watches_input_box() {
            let shown = input_box::input_box_rows(self.agent, &self.pty.screen_text()).is_some();
            self.trust.note_input_box(shown);
        }
    }

    /// Takes the title `read` completes, if any, as the agent's latest: what it says about its
    /// turns, and, when it changed, the session's terminal title. Says whether one was completed.
    fn observe_title(
        &self,
        read: impl FnOnce(&mut crate::terminal::title::Parser) -> Option<Option<String>>,
    ) -> bool {
        let mut observer = self.title.lock().expect("title observer lock poisoned");
        let completed = read(&mut observer.parser);
        if let Some(title) = &completed {
            let glyph = observer.parser.leading_glyph();
            // A title of nothing but a spinner reaches here empty, and still shows a turn.
            let empty = title.is_none() && glyph.is_none();
            let shown = title_activity::shown(self.agent, glyph, empty);
            let now = Instant::now();
            observer.activity.note(shown, now);
            // A turn shown running: a hook that comes with the first turn may be due.
            if observer.activity.shows_running(now) {
                self.hooks.note_turn_shown();
            }
        }
        if let Some(title) = &completed {
            // A title that only spun since the last one changes nothing, so it does not reach the
            // store's lock.
            let changed = observer.latest.as_ref() != Some(title);
            observer.latest = Some(title.clone());
            if changed {
                observer.publish(self);
            }
        }
        completed.is_some()
    }

    /// Writes raw input. The error says how many bytes went in, because a caller deciding whether
    /// to retry has to know: whatever was accepted is already in the child's input buffer.
    ///
    /// Counted: every writer but the trust path comes through here or through
    /// [`Self::write_keys_if`], which counts its keys too, and that is how the trust path learns
    /// that someone else has typed into the session since it last looked. A write made up
    /// only of what an attached terminal sends by itself — focus reports, replies to the agent's
    /// terminal queries, mouse movement, wheel turns and button releases — is not counted: Claude
    /// Code turns focus reporting on as it draws its trust screen, and Grok Build turns on
    /// reporting every mouse movement as it draws its own, so an attached terminal writes that
    /// traffic all the time and none of it answers a screen. A mouse button press is counted: it
    /// is the person acting. Where mouse reporting is off, as at Codex's trust screen, the wheel
    /// arrives as arrow keys, which are counted too.
    #[cfg(test)]
    pub fn write_input(&self, data: &[u8]) -> Result<(), PartialWrite> {
        self.write_raw_input(data, false)
    }

    pub(crate) fn write_terminal_input(&self, data: &[u8]) -> Result<(), PartialWrite> {
        // A person who quits a program has to type; the terminal's own reports are not typing.
        if !is_terminal_protocol(data) {
            self.startup.note_typed();
            // A line ended once the program is up is what starts a turn; one before the program
            // has shown itself, or at its trust screen, answers a screen and starts none.
            if data.iter().any(|&b| b == b'\r' || b == b'\n')
                && self.startup.has_shown()
                && !trust::screen_up(self)
            {
                self.hooks.note_submitted();
            }
        }
        if self.buffer_terminal_input(data)? {
            return Ok(());
        }
        self.write_raw_input(data, true)
    }

    pub(crate) fn write_terminal_reply(&self, data: &[u8]) -> Result<(), PartialWrite> {
        let input = self.pty.lock_input();
        if self.pty.is_frozen() {
            return Err(swap::archived_refusal());
        }
        self.pty.write_reply_locked(&input, data)
    }

    fn write_raw_input(&self, data: &[u8], user: bool) -> Result<(), PartialWrite> {
        let input = self.pty.lock_input();
        let track_draft = if user {
            match self.route_terminal_input(data)? {
                swap::InputRoute::Buffered => return Ok(()),
                swap::InputRoute::Dialog => false,
                swap::InputRoute::Direct => true,
            }
        } else {
            false
        };
        if !user && self.input_swap_active() && !is_terminal_protocol(data) {
            return Err(swap::blocked("an input replacement is in progress"));
        }
        if self.pty.is_frozen() {
            return Err(swap::archived_refusal());
        }
        if !is_terminal_protocol(data) {
            self.input_writes.fetch_add(1, Ordering::AcqRel);
            if track_draft {
                // An Esc on its own is the one key that reading as typed at the prompt changes
                // anything for ([`turn_reading::TurnReading::escape_mid_turn`]).
                let mid_turn = data == b"\x1b" && self.turn_reading().escape_mid_turn();
                let mut draft = self.draft.lock().expect("draft lock poisoned");
                draft.typed(data, self.output_total(), Instant::now());
                if mid_turn {
                    draft.typed_mid_turn();
                }
            }
        }
        self.pty.write_locked(&input, data)
    }

    /// Checks the composer and the unacknowledged user input under the same lock as the write.
    /// A rendered empty box acknowledges that input only off a screen that can no longer predate
    /// it ([`Self::composer_for_draft`]); keys still waiting in the child's input are not.
    /// Past the draft's grace (`past_grace`) the keys typed need not be acknowledged, but the box
    /// must still read empty ([`Self::past_grace_refusal`]), and dialogs and the process's lifetime
    /// are checked as ever.
    fn write_empty_message_input(
        &self,
        message: &[Input],
        prompt: &str,
        past_grace: bool,
        finish: Finish<'_>,
    ) -> Result<(), PartialWrite> {
        self.write_message_into_box(message, prompt, past_grace, BoxIs::Read, finish)
    }

    /// [`Self::write_empty_message_input`], with what the box is taken to hold as `box_is` says:
    /// read as the grace requires; emptied by Octoboard's own keys ([`BoxIs::Cleared`]), refused if
    /// anything else has written since, and otherwise, in the same step as the write, the typing
    /// record told the box holds nothing any more ([`Draft::cleared_by_octoboard`]); or holding
    /// text no key could clear for [`draft_clear::UNCLEARABLE_DRAFT_WAIT`]
    /// ([`BoxIs::Unclearable`]), written into as it stands. A box read past the grace that keeps
    /// the message waiting on text it may hold and no key can clear (an unreadable box, or one read
    /// empty off a frame not drawn whole, while the typing record knows of text typed into it) is
    /// written into as it stands too, once that wait has run out for this message. Such a write
    /// still waits for a dialog, a key not yet complete and a key that may not be drawn yet, and
    /// every client is told what the box held ([`Self::report_sent_with_draft`]). A box that cannot
    /// be read after keys whose text is not all known keeps the message waiting, a view such as a
    /// picker perhaps hiding it, whatever the grace, a standing notice saying so
    /// ([`Self::settle_waits_on_input`]), as long only ([`Self::hidden_box_wait_over`]). A box not
    /// recognised for a message told apart by what the box holds before it
    /// ([`Tail::needs_box_before`]) keeps the message waiting as long only, after which it is
    /// written with nothing known of what the box held ([`Self::box_before_wait_over`]).
    fn write_message_into_box(
        &self,
        message: &[Input],
        prompt: &str,
        past_grace: bool,
        box_is: BoxIs<'_>,
        finish: Finish<'_>,
    ) -> Result<(), PartialWrite> {
        let needs_empty_box = finish.is_some_and(|tail| tail.needs_empty_box);
        let needs_box_before = finish.is_some_and(|tail| tail.needs_box_before);
        let input = self.pty.lock_input();
        if self.pty.is_frozen() {
            return Err(swap::archived_refusal());
        }
        // Read before the typing record is locked, as a key's is (`Self::write_raw_input`).
        let mid_turn = self.turn_reading().escape_mid_turn();
        if needs_empty_box && matches!(box_is, BoxIs::Unclearable { .. }) {
            tracing::warn!(session = %self.id, "a command was refused: the input box holds text that could not be cleared");
            return Err(Tail::refuse_beside_text());
        }
        // A hold on the input that has lasted its bound no longer keeps a message written as the
        // box stands out ([`Self::input_swap_held_too_long`]).
        let through_hold = self.input_swap_active();
        if through_hold
            && !(matches!(box_is, BoxIs::Unclearable { .. }) && self.input_swap_held_too_long())
        {
            return Err(swap::blocked("an input replacement holds the composer"));
        }
        if !self.takes_automatic_keys() {
            return Err(swap::blocked(
                "the session is waiting for user action or showing a dialog or trust confirmation",
            ));
        }
        let mut draft = self.draft.lock().expect("draft lock poisoned");
        if let BoxIs::Cleared(cleared) = box_is {
            if self.input_writes.load(Ordering::Acquire) != cleared {
                return Err(swap::blocked(
                    "something else wrote into the session after its input box was cleared",
                ));
            }
            draft.cleared_by_octoboard();
        }
        let (mut as_it_stands, read_before) = match box_is {
            BoxIs::Unclearable { read_before } => (true, read_before),
            _ => (false, None),
        };
        if self.checks_composer && !past_grace && !as_it_stands {
            // A stash on show refuses the write whatever the box holds, so the box is not read then.
            let shown = (!self.stash_shown()).then(|| self.composer_for_draft(&mut draft).0);
            if draft.holds()
                || shown
                    .as_ref()
                    .is_none_or(|box_text| box_text.as_deref() != Some(""))
            {
                let message_shown = shown.flatten().is_some_and(|text| {
                    !draft.holds() && self.holds_only_the_message_written_last(&text, &draft)
                });
                return Err(swap::refused_over_box(
                    "the session's composer is not known to be empty",
                    message_shown,
                ));
            }
        }
        // Whether the message's wait for a box recognised before its first paste is over, as seen
        // before the reading past the grace: that reading ends a wait on the box once it reads a
        // whole frame, and the wait asked after it would start afresh at every attempt.
        let mut box_before_waited = false;
        if self.checks_composer && past_grace && !as_it_stands {
            if needs_box_before && self.read_box().0.is_none() {
                if !self.box_before_wait_over(prompt) {
                    return Err(self.refuse_waiting_on_box(
                        prompt,
                        draft_clear::WaitCause::BoxBefore,
                        Tail::UNREAD_BOX_BEFORE,
                        || {
                            drop(draft);
                            drop(input);
                        },
                    ));
                }
                box_before_waited = true;
            }
            if let Some(refusal) = self.past_grace_refusal(&draft) {
                if !refusal
                    .unclearable
                    .is_some_and(|cause| self.wait_on_box(prompt, cause))
                {
                    if refusal.waits_on_user {
                        return Err(self.refuse_waiting_on_box(
                            prompt,
                            draft_clear::WaitCause::HiddenBox,
                            refusal.reason,
                            || {
                                drop(draft);
                                drop(input);
                            },
                        ));
                    }
                    return Err(swap::refused_over_box(
                        refusal.reason,
                        refusal.message_shown,
                    ));
                }
                if needs_empty_box {
                    tracing::warn!(session = %self.id, "a command was refused: the input box holds text that could not be cleared");
                    return Err(Tail::refuse_beside_text());
                }
                as_it_stands = true;
            }
        }
        // What the box held as the message went in with it, and whether that was only the message
        // Octoboard wrote last; or the draft a clear's presses turned out to have emptied it of.
        let mut held = None;
        let mut emptied = None;
        if as_it_stands {
            let now = Instant::now();
            if !draft.at_input_boundary(now) && !draft.sequence_abandoned(now) {
                return Err(swap::blocked(
                    "a key typed into the session is still waiting for the rest of its bytes",
                ));
            }
            if draft.text_may_be_undrawn(now) {
                return Err(swap::blocked(
                    "keys just typed into the session may not be drawn in its input box yet",
                ));
            }
            let (composer, whole, _) = self.read_box();
            // A box that cannot be read after a key that may have brought in text the typing
            // record cannot know may be hidden by a view such as a picker, which would take the
            // message's keys, and the message waits for the box, a standing notice saying so,
            // for [`draft_clear::UNCLEARABLE_DRAFT_WAIT`] only; a message told apart by what the
            // box holds before it (`Tail::needs_box_before`) has nothing to go by, and waits for
            // it as long. Past that it is written as the box stands. Asked only of a box that
            // cannot be read, so no wait starts for one that can.
            let (hidden, before) = if composer.is_none() {
                let hidden = draft.may_hold_unknown_text()
                    && !self.hidden_box_wait_over(prompt, whole.is_some());
                let before = !hidden
                    && needs_box_before
                    && !box_before_waited
                    && !self.box_before_wait_over(prompt);
                (hidden, before)
            } else {
                (false, false)
            };
            if hidden || before {
                let (cause, reason) = if hidden {
                    (
                        draft_clear::WaitCause::HiddenBox,
                        draft_clear::HIDDEN_BOX_REFUSAL,
                    )
                } else {
                    (draft_clear::WaitCause::BoxBefore, Tail::UNREAD_BOX_BEFORE)
                };
                return Err(self.refuse_waiting_on_box(prompt, cause, reason, || {
                    drop(draft);
                    drop(input);
                }));
            }
            // A box seen empty off a whole frame holds nothing the message could go in with,
            // whatever the typing record still holds: it is written as into any empty box, and the
            // record told so.
            let empty = composer.as_deref() == Some("") && whole.is_some();
            if empty {
                draft.cleared_by_octoboard();
                // The presses of a clear before this write emptied the box after all: what they
                // removed is told once the message is in.
                emptied = read_before;
            } else {
                let text = composer.filter(|text| !text.is_empty());
                let kind = match text.as_deref() {
                    Some(text) if self.holds_only_the_message_written_last(text, &draft) => {
                        draft_clear::Held::Message
                    }
                    _ => draft_clear::Held::Draft,
                };
                // A draft a clear began on before this write is handed back whole, what the clear
                // removed included.
                let text = read_before.map(str::to_string).or(text);
                held = Some((text, kind));
            }
        }
        let Ok(box_before) = Tail::box_before(
            finish,
            || self.input_box(&self.box_screen()),
            || box_before_waited || self.box_before_wait_over(prompt),
        ) else {
            return Err(self.refuse_waiting_on_box(
                prompt,
                draft_clear::WaitCause::BoxBefore,
                Tail::UNREAD_BOX_BEFORE,
                || {
                    drop(draft);
                    drop(input);
                },
            ));
        };
        let (now, rest) = paste_apart::split(message, self.submits_paste_apart());
        if finish.is_none_or(|tail| tail.records_prompt) {
            draft.submission(None, prompt.to_string());
        }
        self.input_writes.fetch_add(1, Ordering::AcqRel);
        let written = self.pty.write_input_locked(&input, now);
        let saw = box_before.map(|box_before| Written {
            writes: self.input_writes.load(Ordering::Acquire),
            box_before,
            stashed: false,
        });
        if written.is_ok() {
            // A prompt has gone in: a hook that comes with the first turn is due.
            self.hooks.note_due();
            if held.is_some() {
                // What the box held goes with the message: the typing record holds nothing of it.
                draft.cleared_by_octoboard();
            }
            if mid_turn {
                draft.message_written_mid_turn(
                    Instant::now(),
                    prompt,
                    finish.is_none_or(|tail| tail.records_prompt),
                );
            } else {
                draft.message_written(Instant::now(), prompt);
            }
            draft.message_written_as(self.queued_as());
            self.end_torn_run();
            self.note_message_written();
            self.end_unclearable_wait();
            if through_hold {
                self.note_forced_through_hold(prompt);
            }
        }
        drop(draft);
        drop(input);
        written?;
        if let Some((text, kind)) = held {
            self.report_sent_with_draft(text.as_deref(), kind);
        }
        if let Some(draft) = emptied {
            self.report_draft_cleared(draft);
        }
        // Only a box found empty above has to show the message alone.
        self.submit_rest(now, rest, self.checks_composer && !past_grace)?;
        match (finish, saw) {
            (Some(tail), Some(saw)) => (tail.then)(saw),
            _ => Ok(()),
        }
    }

    /// Whether an input box that shows `text` holds nothing but `message`, the message Octoboard
    /// wrote last: nothing at all, the message itself (compared without whitespace, so wrapping does
    /// not count), or one placeholder the agent shows for a long paste
    /// ([`screen::ScreenReader::collapsed_paste`]).
    fn holds_only_the_message(&self, text: &str, message: Option<&str>) -> bool {
        let shown = self::text::bare(text);
        if shown.is_empty() {
            return true;
        }
        let Some(message) = message else {
            return false;
        };
        shown == self::text::bare(message)
            || crate::adapter::provider(self.agent)
                .screen()
                .collapsed_paste(text.trim())
    }

    /// Whether an input box that shows `text`, which is not empty, holds nothing but the message
    /// Octoboard wrote last ([`Self::holds_only_the_message`]), with nothing typed since it went in.
    fn holds_only_the_message_written_last(&self, text: &str, draft: &Draft) -> bool {
        !text.is_empty()
            && !draft.typed_since_message()
            && self.holds_only_the_message(text, draft.message_text())
    }

    /// The launch queued its first task as the session's first message
    /// (`crate::adapter::LaunchPlan::first_message`) in place of giving it on the command line: the
    /// agent is at its prompt, not in a turn, until that message is written.
    pub(crate) fn note_first_task_queued(&self) {
        self.first_task_queued.store(true, Ordering::Release);
    }

    /// Whether the launch queued its first task as a message ([`Self::note_first_task_queued`]).
    pub(crate) fn first_task_queued(&self) -> bool {
        self.first_task_queued.load(Ordering::Acquire)
    }

    /// The agent's configuration directory this launch runs on, where the launch named one.
    pub(crate) fn config_dir(&self) -> Option<&std::path::Path> {
        self.config_dir.as_deref()
    }

    /// The prompt this launch put on the agent's command line: it goes in with the launch, so a
    /// hook that comes with the first turn is due, and the draft keeps it as submitted. An adopted
    /// launch restores the draft alone ([`Self::restore_launch_prompt`]).
    pub(crate) fn note_launch_prompt(&self, prompt: String) {
        self.hooks.note_due();
        self.restore_launch_prompt(prompt);
    }

    /// Keeps the prompt the launch put on the command line as submitted in the draft, without
    /// marking a first hook due: for a launch adopted from a holder, whose prompt went in, and
    /// whose first turn ran, under the previous daemon (`crate::coordinator::adopt`), so its next
    /// hook comes with its next turn.
    pub(crate) fn restore_launch_prompt(&self, prompt: String) {
        self.draft
            .lock()
            .expect("draft lock poisoned")
            .submission(None, prompt);
    }

    /// Writes `data` only if nobody else has written into the input since the count read as
    /// `expected`, and says whether it did. For the trust path alone: its own keys are not counted,
    /// and the check and the write happen under the lock every other writer takes.
    pub(crate) fn write_input_if_untouched(
        &self,
        expected: u64,
        keys: &[Input],
    ) -> Result<bool, PartialWrite> {
        let input = self.pty.lock_input();
        if self.input_swap_active() || self.input_writes.load(Ordering::Acquire) != expected {
            return Ok(false);
        }
        self.pty.write_input_locked(&input, keys).map(|()| true)
    }

    /// Writes `keys` only if nobody else has written into the input since the count read as
    /// `expected` and `gate` still holds, and says whether it did; `gate` runs under the lock every
    /// other writer takes, so nothing written in between can make it stale. Unlike the trust
    /// path's keys these are counted, so a later step of the same caller is told apart from
    /// someone else's write only by expecting the count past its own.
    pub(crate) fn write_keys_if(
        &self,
        expected: u64,
        gate: impl FnOnce() -> bool,
        keys: &[Input],
    ) -> Result<bool, PartialWrite> {
        let input = self.pty.lock_input();
        if self.pty.is_frozen() {
            return Err(swap::archived_refusal());
        }
        if self.input_swap_active()
            || self.input_writes.load(Ordering::Acquire) != expected
            || !gate()
        {
            return Ok(false);
        }
        self.input_writes.fetch_add(1, Ordering::AcqRel);
        self.pty.write_input_locked(&input, keys).map(|()| true)
    }

    /// Writes `keys` of a message begun, under the input lock, unless the session can no longer take
    /// them (it has ended, is frozen, or shows a dialog, which a key would answer), or, with
    /// `expected`, anyone else has written since the count read as it, or `gate` does not hold, and
    /// says whether it did. Unlike [`Self::write_keys_if`] it is not refused for an input
    /// replacement: a message written while the draft is stashed is the replacement's own.
    pub(crate) fn write_message_keys_if(
        &self,
        expected: Option<u64>,
        gate: impl FnOnce() -> bool,
        keys: &[Input],
    ) -> Result<bool, PartialWrite> {
        let input = self.pty.lock_input();
        if self.is_frozen() || self.poll_exit() || !self.takes_automatic_keys() {
            return Ok(false);
        }
        if expected.is_some_and(|expected| self.input_writes.load(Ordering::Acquire) != expected)
            || !gate()
        {
            return Ok(false);
        }
        self.input_writes.fetch_add(1, Ordering::AcqRel);
        self.pty.write_input_locked(&input, keys).map(|()| true)
    }

    /// How many writes anyone else has made into this session's input so far.
    pub fn input_writes(&self) -> u64 {
        // Under the lock, so that the count is never read in the middle of a write.
        let _input = self.pty.lock_input();
        self.input_writes_locked()
    }

    /// The same count inside an input transaction, including a conditional screen freeze.
    pub(crate) fn input_writes_locked(&self) -> u64 {
        self.input_writes.load(Ordering::Acquire)
    }

    /// Counts a prompt the agent's hooks reported it sending, which also ends the hold an agent
    /// error put on the session's writes, and, for a prompt submitted after a partly written
    /// message, the hold a takeover keeps on them. Returns the notices this report withdraws.
    pub(crate) fn note_prompt_sent(&self, prompt: Option<&str>) -> PromptReport {
        let (after_fragment, ran_after_all) = {
            let mut draft = self.draft.lock().expect("draft lock poisoned");
            let ran = draft.prompt_sent(prompt, self.agent);
            (draft.sent_after_fragment(prompt, self.agent), ran)
        };
        if after_fragment {
            self.end_input_takeover();
        }
        self.end_hold_forced_through(prompt);
        self.prompts_sent.fetch_add(1, Ordering::AcqRel);
        *self
            .agent_error_at
            .lock()
            .expect("agent error lock poisoned") = None;
        let (withdraw_unsent_notice, unsent_by_text) = self.unsent_prompt_sent(prompt);
        // A prompt sent settles a stash left unsettled, and a takeover or hold it ended.
        self.settle_draft_notices();
        PromptReport {
            withdraw_unsent_notice,
            unsent_by_text,
            ran_after_all: ran_after_all
                .into_iter()
                .map(|(told, message)| (told, message.id, message.text))
                .collect(),
        }
    }

    /// Records that the agent stopped on an error.
    pub fn mark_agent_error(&self) {
        *self
            .agent_error_at
            .lock()
            .expect("agent error lock poisoned") = Some(Instant::now());
    }

    /// Whether the agent stopped on an error less than [`AGENT_ERROR_SETTLE`] ago and no prompt
    /// has been sent since. Past that, whatever the error left on screen is the dialog watch's to
    /// recognise ([`crate::session::dialogs`]): Grok Build draws its usage-limit modal before the
    /// error's hooks arrive, and after an error that draws none (a refused request, retries run
    /// out, a modal dismissed) its input is free, so holding on until a prompt would only keep
    /// messages from a session that can take them.
    pub fn agent_error(&self) -> bool {
        self.agent_error_at
            .lock()
            .expect("agent error lock poisoned")
            .is_some_and(|at| at.elapsed() < AGENT_ERROR_SETTLE)
    }

    /// How many prompts the agent's hooks have reported it sending so far.
    pub fn prompts_sent(&self) -> u64 {
        self.prompts_sent.load(Ordering::Acquire)
    }

    /// Whether the agent reported taking the message written mid-turn under this queue identity.
    /// The waiter polls this rather than blocking on a concurrent terminal write or report.
    pub(crate) fn queued_message_reported(&self, logical_id: &str) -> bool {
        self.draft
            .try_lock()
            .is_ok_and(|draft| draft.message_reported(logical_id))
    }

    /// The identity the wait of the message `prompt` on a draft is kept under
    /// ([`Self::unclearable_since`]): the queue's for the message whose write is under way, or,
    /// for a write made directly (as under test), its text.
    pub(super) fn message_key(&self, prompt: &str) -> String {
        self.writing
            .lock()
            .expect("writing lock poisoned")
            .clone()
            .unwrap_or_else(|| prompt.to_string())
    }

    /// Whether a message written into the session, which the agent did not report sending, went
    /// elsewhere: the provider declares that an empty box then means so
    /// (`screen::ScreenReader::empty_box_means_write_went_elsewhere`) and the box reads empty off a
    /// whole frame now. A box that cannot be read so (a dialog drawn over it) tells nothing.
    /// Where it went elsewhere, the typing record holds nothing of it any more
    /// (`Draft::cleared_by_octoboard`): the box was read empty, and the messages queued behind it
    /// are not to wait on its text as on a draft. Read and noted under the input lock, so no key
    /// goes in between.
    pub(crate) fn write_went_elsewhere(&self) -> bool {
        if !self.empty_box_is_elsewhere() {
            return false;
        }
        let _input = self.pty.lock_input();
        if !self.input_box_reads_empty() {
            return false;
        }
        let mut draft = self.draft.lock().expect("draft lock poisoned");
        if draft.at_input_boundary(Instant::now()) {
            draft.cleared_by_octoboard();
        }
        true
    }

    /// Whether the provider declares that an empty box after an unconfirmed write means the
    /// message went elsewhere (`screen::ScreenReader::empty_box_means_write_went_elsewhere`).
    fn empty_box_is_elsewhere(&self) -> bool {
        crate::adapter::provider(self.agent)
            .screen()
            .empty_box_means_write_went_elsewhere()
    }

    /// A draft already on screen at takeover predates the daemon's record of typed keys.
    pub(crate) fn prompt_clear_for_exit(&self) -> bool {
        if self.input_swap_active() || self.stash_shown() {
            return false;
        }
        let mut draft = self.draft.lock().expect("draft lock poisoned");
        let (composer, whole) = self.composer_for_draft(&mut draft);
        whole.is_some() && composer.as_deref() == Some("") && !draft.holds()
    }

    /// Whether the agent's input box reads empty off a whole frame now (nothing at all, once
    /// whitespace is left out); `false` where it cannot be read so.
    fn input_box_reads_empty(&self) -> bool {
        let (composer, whole, _) = self.read_box();
        whole.is_some()
            && composer
                .as_deref()
                .is_some_and(|text| self::text::bare(text).is_empty())
    }

    /// Has the session's queue written out again on the daemon's runtime, at once, for a drain
    /// that stopped with nothing left to hold what is queued behind it. Nothing where the session
    /// is not bound to a runtime (as under a test that drains by hand).
    pub(crate) fn retry_queue_soon(&self) {
        self.retry_queue_after(Duration::ZERO);
    }

    /// Has the session's queue written out again on the daemon's runtime once `delay` has passed,
    /// where this launch of the session is still the live one then. Nothing where the session is
    /// not bound to a runtime (as under a test that drains by hand).
    fn retry_queue_after(&self, delay: Duration) {
        let observer = self.title.lock().expect("title observer lock poisoned");
        let (state, runtime) = (observer.state.clone(), observer.runtime.clone());
        drop(observer);
        let Some(runtime) = runtime else {
            return;
        };
        let (id, launch) = (self.id.clone(), self.launch_id.clone());
        runtime.spawn(async move {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            if let Some(state) = state.upgrade() {
                if state
                    .live_session(&id)
                    .is_some_and(|live| live.launch_id == launch)
                {
                    state.retry_pending_outbox(&id);
                }
            }
        });
    }

    /// Holds later messages briefly after one, written when the acknowledgement count stood at
    /// `before`, may have been taken by the session's own server without that being confirmed;
    /// nothing is written into its input box. The queue is written out again once the hold has run
    /// its course, which nothing else watches for promptly.
    pub fn mark_submission_uncertain(&self, before: u64) {
        *self
            .uncertain_at
            .lock()
            .expect("uncertain submission lock poisoned") = Some((before, Instant::now()));
        self.retry_queue_after(crate::messaging::outbox::DRAFT_WAIT);
    }

    /// Whether a message marked by [`Self::mark_submission_uncertain`] still holds later ones: for
    /// [`crate::messaging::outbox::DRAFT_WAIT`] after it, unless a prompt was reported since.
    pub fn submission_uncertain(&self) -> bool {
        let mut at = self
            .uncertain_at
            .lock()
            .expect("uncertain submission lock poisoned");
        match *at {
            Some((before, started))
                if self.prompts_sent() <= before
                    && started.elapsed() < crate::messaging::outbox::DRAFT_WAIT =>
            {
                true
            }
            Some(_) => {
                *at = None;
                false
            }
            None => false,
        }
    }

    /// Asks the agent to exit, escalating to a kill only if it does not, with its screen frozen
    /// first so that what it draws on the way out does not replace it. **Blocks**; see
    /// [`PtyCore::stop`].
    pub fn terminate(&self) {
        self.note_input_recovery_ended();
        if self.pty.poll_exit() {
            return;
        }
        self.pty.freeze_output();
        // Graceful teardown: the agent is asked to terminate and only killed if it does not. This
        // is not politeness — Grok's `Stop` hook fires with `reason: "shutdown"` on that request
        // and not at all on a kill, and repeatedly killing Claude Code mid-startup trips its own
        // renderer-fallback counter, which is machine-level state it keeps about itself.
        self.pty.stop(Polite::Terminate);
    }

    /// [`Self::terminate`] for an operation that ends the process on purpose (an archive, an
    /// account switch, a change of sharing), which records that it did: whether it found the
    /// process still running and stopped it. A process that had exited by itself before is not the
    /// operation's end, whatever the operation did next. **Blocks**.
    pub fn end(&self) -> bool {
        if self.pty.poll_exit() {
            return false;
        }
        self.ended_on_purpose.store(true, Ordering::Release);
        self.terminate();
        true
    }

    /// A holder can lose its link after the last idle check and miss both signals. Leave a
    /// surviving terminal usable and its next exit observable as an ordinary one.
    pub(crate) fn end_if_idle(&self, still_idle: impl FnOnce() -> bool) -> bool {
        if !self.pty.freeze_if_unattended(still_idle) {
            return false;
        }
        self.end();
        if self.has_exited() {
            return true;
        }
        self.ended_on_purpose.store(false, Ordering::Release);
        self.pty.thaw();
        false
    }

    /// Marks the process as watched by the operation that launched it under its claim, until that
    /// operation calls [`Self::release_watch`].
    pub fn watch_under_claim(&self) {
        self.watched_under_claim.store(true, Ordering::Release);
    }

    /// The operation that watched the process has seen it come up: its end from here on is the
    /// agent's own again.
    pub fn release_watch(&self) {
        self.watched_under_claim.store(false, Ordering::Release);
        self.followed_under_claim.store(false, Ordering::Release);
    }

    /// Marks the process as followed by the operation that launched it under its claim, which
    /// relaunches it itself after an early exit, until that operation calls
    /// [`Self::release_watch`].
    pub fn follow_under_claim(&self) {
        self.followed_under_claim.store(true, Ordering::Release);
    }

    /// Whether an operation holding the session's claim follows this process come up and
    /// relaunches it after an early exit ([`Self::follow_under_claim`]).
    pub fn is_followed_under_claim(&self) -> bool {
        self.followed_under_claim.load(Ordering::Acquire)
    }

    /// Whether an operation holding the session's claim is watching this process come up.
    pub fn is_watched_under_claim(&self) -> bool {
        self.watched_under_claim.load(Ordering::Acquire)
    }

    /// Whether [`Self::end`] stopped this process.
    pub fn was_ended_on_purpose(&self) -> bool {
        self.ended_on_purpose.load(Ordering::Acquire)
    }

    /// Notes that the exit watcher is done with this process's end.
    pub fn settle_exit(&self) {
        self.exit_settled.store(true, Ordering::Release);
    }

    /// Whether the exit watcher is done with this process's end, so that what it would send is
    /// sent: what a test waits for before asserting an owner was not told, and what an operation
    /// following its launch waits for before it takes an early exit handed to it.
    pub fn is_exit_settled(&self) -> bool {
        self.exit_settled.load(Ordering::Acquire)
    }
}

/// What a composer request does after the first paste of its message went into the box, within the
/// same draft-preservation step: a stash waits for the agent to restore the draft only once the
/// whole message, its submit key included, has been written (`crate::session::composer`).
pub(crate) struct Tail<'a> {
    /// Writes the rest of the message and submits it, given what the write of the first paste
    /// saw. A failure is the message's.
    pub then: &'a dyn Fn(Written) -> Result<(), PartialWrite>,
    /// Whether the prompt of the message is recorded as the one the agent is expected to report
    /// sending; not for a message that reports no prompt of its own (a slash command) or whose text
    /// is not what the box sends.
    pub records_prompt: bool,
    /// Whether the message may be written only into a box found or made empty, never as the box
    /// stands beside other text: a slash command, which the text would turn into another.
    pub needs_empty_box: bool,
    /// Whether the message is to wait for an input box recognised just before its first paste:
    /// the rest of it is told apart by what the box held then ([`Written::box_before`]), and a box
    /// not recognised says nothing of that. It waits for
    /// [`draft_clear::UNCLEARABLE_DRAFT_WAIT`] only ([`LiveSession::box_before_wait_over`]), and is
    /// then written with nothing known of what the box held.
    pub needs_box_before: bool,
    /// How many images the message attaches.
    pub images: usize,
    /// The encoded length of the whole message, every paste of it, for a failure's `written`.
    pub bytes: usize,
}

/// What the write of a [`Tail`]'s first paste saw, read under the input lock with it.
#[derive(Debug, Clone)]
pub(crate) struct Written {
    /// How many writes the session's input had counted once it was in.
    pub writes: u64,
    /// The text the input box showed just before it, `None` where no box was recognised.
    pub box_before: Option<String>,
    /// Whether the draft was stashed around the message: the agent then puts it back as it sends
    /// the message, so the box is not seen empty after the submit key.
    pub stashed: bool,
}

/// The rest of a message after its first paste, where it has one ([`Tail`]).
pub(crate) type Finish<'a> = Option<&'a Tail<'a>>;

impl Tail<'_> {
    /// Why a write whose tail needs a box recognised before its first paste is refused where none
    /// is ([`Tail::needs_box_before`]).
    const UNREAD_BOX_BEFORE: &'static str =
        "the session's input box is not recognised, and the message's later pieces are told apart \
         by what it holds";

    /// What the input box shows just before the first paste of `finish`'s message, as `read` reads
    /// it, where there is a tail; or `Err` where the tail needs a box recognised then, none is
    /// ([`Tail::needs_box_before`]) and the message's wait on one is not over (`waited`), for the
    /// write to be refused with nothing written and the message to wait on the box
    /// ([`LiveSession::refuse_waiting_on_box`]).
    fn box_before(
        finish: Finish<'_>,
        read: impl FnOnce() -> Option<String>,
        waited: impl FnOnce() -> bool,
    ) -> Result<Option<Option<String>>, ()> {
        let Some(tail) = finish else {
            return Ok(None);
        };
        let shown = read();
        if tail.needs_box_before && shown.is_none() && !waited() {
            return Err(());
        }
        Ok(Some(shown))
    }

    /// The refusal of a message that needs an empty box when the box holds text that could not be
    /// cleared: written beside it, the text would be part of the message.
    fn refuse_beside_text() -> PartialWrite {
        PartialWrite {
            written: 0,
            error: io::Error::other(term::Unwritable(
                "the session's input box holds text that could not be cleared, and the command \
                 would run together with it"
                    .to_string(),
            )),
        }
    }
}

/// What a message's write takes the agent's input box to hold
/// ([`LiveSession::write_message_into_box`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BoxIs<'a> {
    /// What the write reads off the screen, as the draft's grace requires.
    Read,
    /// Emptied by Octoboard's own keys (`draft_clear`), the count of writes after the last of them.
    Cleared(u64),
    /// Text no key could clear for [`draft_clear::UNCLEARABLE_DRAFT_WAIT`]: the message goes in
    /// as the box stands. `read_before`, the draft as a clear read it before its first press,
    /// where one ran.
    Unclearable { read_before: Option<&'a str> },
}

#[cfg(test)]
mod tests {
    use crate::platform::term::Input;

    #[test]
    fn an_empty_prompt_drawn_after_the_user_cleared_the_draft_can_be_reclaimed() {
        use crate::protocol::AgentId;
        use crate::test_support::{fake_live_session_running, programs};

        let live =
            fake_live_session_running("cleared-draft", AgentId::TEST, 80, 24, &programs::sleep(60))
                .with_composer();
        live.on_output(b"INPUT> ");
        live.write_terminal_input(b"draft").unwrap();
        live.on_output(b"draft");
        live.settle_input();
        assert!(!live.prompt_clear_for_exit());

        live.write_terminal_input(b"\x15").unwrap();
        live.on_output(b"\x1b[H\x1b[2JINPUT> ");
        live.settle_input();
        assert!(live.prompt_clear_for_exit());
    }

    #[test]
    fn a_client_becoming_interactive_during_the_idle_check_keeps_the_agent_running() {
        use crate::terminal::display::DisplayFacts;
        use crate::test_support::{idle_stand_in, is_running};

        let live = idle_stand_in("became-interactive");
        let client = live.attach(0).answering.unwrap().client;
        let ended = live.end_if_idle(|| {
            live.report_display(client, DisplayFacts::default());
            true
        });

        assert!(!ended);
        assert!(is_running(live.process_id().0 as i32));
        assert!(!live.is_frozen());
    }

    #[test]
    fn uncertain_native_acceptance_cannot_hold_later_messages_forever() {
        let live = crate::test_support::fake_live_session(
            "uncertain-bounded",
            crate::protocol::AgentId::CODEX,
            120,
            40,
            "sleep 30",
        );
        live.mark_submission_uncertain(0);
        assert!(live.submission_uncertain());
        assert!(!live.unsent_waiting());
        *live.uncertain_at.lock().unwrap() = Some((
            0,
            std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT,
        ));
        assert!(!live.submission_uncertain());
        assert_eq!(*live.uncertain_at.lock().unwrap(), None);
    }

    #[test]
    fn a_stale_empty_screen_cannot_send_keys_that_have_not_been_rendered() {
        use crate::protocol::AgentId;
        let live = crate::test_support::fake_live_session(
            "draft-gate",
            AgentId::CLAUDE,
            120,
            40,
            "sleep 30",
        )
        .with_composer();
        live.on_output(include_bytes!(
            "../../testdata/claude_input_placeholder.bin"
        ));
        assert_eq!(
            super::input_box::input_box(AgentId::CLAUDE, &live.screen_text_undimmed()).as_deref(),
            Some("")
        );
        live.write_terminal_input(b"unrendered draft").unwrap();
        let before = live.input_writes();
        let error = live
            .write_message_input(
                &[Input::Text("must not be written".into())],
                "program",
                false,
            )
            .unwrap_err();
        assert_eq!(error.written, 0);
        assert_eq!(live.input_writes(), before);
        live.note_prompt_sent(None);
        assert!(
            live.write_message_input(&[Input::Text("still held".into())], "program", false)
                .is_err(),
            "a hook without a user submission candidate does not clear edits"
        );
        live.write_terminal_input(b"\rnext").unwrap();
        live.note_prompt_sent(Some("unrendered draft"));
        assert!(
            live.write_message_input(&[Input::Text("still held".into())], "program", false)
                .is_err(),
            "a hook for Enter cannot clear later input"
        );
        live.write_terminal_input(b"\r").unwrap();
        live.note_prompt_sent(Some("next"));
        live.write_message_input(
            &[Input::Text("now empty and acknowledged".into())],
            "program",
            false,
        )
        .unwrap();
    }

    #[test]
    fn a_known_draft_or_unknown_composer_prevents_a_message_for_all_three_agents() {
        use crate::protocol::AgentId;
        for (agent, draft) in [
            (
                AgentId::CLAUDE,
                &include_bytes!("../../testdata/claude_input_restored.bin")[..],
            ),
            (
                AgentId::GROK,
                &include_bytes!("../../testdata/grok_composer_draft.bin")[..],
            ),
            (
                AgentId::CODEX,
                &include_bytes!("../../testdata/codex_blank_first_draft.bin")[..],
            ),
        ] {
            let live =
                crate::test_support::fake_live_session("composer-gate", agent, 140, 45, "sleep 30")
                    .with_composer();
            assert!(live
                .write_message_input(&[Input::Text("unknown".into())], "unknown", false)
                .is_err());
            live.on_output(draft);
            let before = live.input_writes();
            assert!(live
                .write_message_input(&[Input::Text("draft".into())], "draft", false)
                .is_err());
            assert_eq!(live.input_writes(), before);
        }
    }

    /// A key a client typed is startup evidence of its own (a person who quits has to type); the
    /// terminal's own protocol traffic (focus reports, replies to the program's queries) is not
    /// typing, however it reaches the program.
    #[test]
    fn only_a_typed_key_counts_as_typed_not_the_terminals_own_traffic() {
        let live = crate::test_support::fake_live_session(
            "startup-typed",
            crate::protocol::AgentId::CLAUDE,
            120,
            40,
            "sleep 30",
        );
        assert!(!live.startup.was_typed());

        live.write_terminal_input(b"\x1b[I").unwrap();
        live.write_terminal_input(b"\x1b[?62;4c").unwrap();
        live.write_terminal_reply(b"\x1b[1;1R").unwrap();
        assert!(!live.startup.was_typed());
        // Nothing the program drew or reported is typed either.
        live.on_output(b"\x1b]0;agent\x07");
        assert!(!live.startup.was_typed());

        live.write_terminal_input(b"q").unwrap();
        assert!(live.startup.was_typed());
    }
}
