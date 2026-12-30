//! A Codex session's private app server ([`server`]), and the automatic messages submitted to it
//! over JSON-RPC ([`rpc`]).
//!
//! While the session's conversation runs a turn, a message is steered into that turn
//! (`turn/steer`), as the terminal's own Enter steers what the user types: Codex hands it to the
//! model at its next step, and the terminal shows it in the conversation then. Otherwise it goes
//! into the conversation's queue (`thread/queue/add`), which runs it as a turn of its own once the
//! thread is idle. A turn counts as running here only while Octoboard's own reading of the session,
//! from its hooks, sees it running too: Codex still reports a turn in progress while its `Stop`
//! hooks run, after the hook has told Octoboard the turn ended, and a message written from then on
//! is for a turn of its own. A message steered while a slow `Stop` hook ran was still answered in
//! that turn (0.167.1), but by the source, steered input still pending when the turn finishes is
//! recorded unanswered. It is queued too where something waits in the queue already, which a
//! steered message would overtake, and where Codex will not steer it (the turn ended meanwhile, or
//! is a review or a compaction). A cancel throws away what was steered into the turn and not yet
//! handed to the model (0.167.1), as it does with what the terminal steered, so such a message is
//! reported as [`Sent::Steered`] and counted with those; a queued one waits past the cancel.
//!
//! A message goes to the session's own conversation, identified once and kept: the resumed thread,
//! or for a new session the first user thread the server reports starting to a connection opened
//! before the terminal starts. Other threads the server loads are never written to: Codex's title
//! generation runs in an ephemeral thread of its own after a turn, and the terminal's agent command
//! center can start further tasks, but the session's messages belong to its original one. Once that
//! one is known, a message never goes to the terminal, whose composer may be showing another task:
//! the server unloads the original a few minutes after the terminal switched away from it, and the
//! message reloads it (`thread/resume`, which also runs what its queue holds) or waits until it can,
//! the session being told once a wait has lasted. One Codex refuses outright fails, to its sender.
//!
//! The server belongs to the terminal: it is ended once the terminal has exited, and the terminal
//! is ended when the server dies, since it would otherwise wait for a server that never comes back.
//! Where the terminal runs in a holder, the server is the holder's too, started as the terminal's
//! companion: the holder ends it with the terminal, and a daemon that adopts the terminal links to
//! it again ([`CodexTransport::adopt`]). Octoboard's messages in the queue are known by their id,
//! `<launch id>:<ticket>` as the outbox names them. A message a planned restart carries over keeps
//! its ticket (`messaging::restart_outbox`), so the run that holds the transport now finds it in
//! the queue by that id, starts it where it waits and does not add it a second time; one steered
//! into a turn has left the outbox, and is not carried over. A daemon that exits without a planned
//! stop loses its outbox, and a message kept in the store is queued again only by a later resume,
//! under a new launch and ticket: it gets another id.

mod resume;
mod rpc;
mod server;
mod skills;
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::transport_losing_an_add;

use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};

use super::private_server::PrivateServerPlan;
use crate::extensions::outcome::GivenExtensions;
use crate::platform::shell::ResolvedBinary;
use crate::platform::term::PartialWrite;
use crate::session::term::{self, MessageTransport, Piece, QueueStart, Sent, TransportEvents};
use crate::terminal::server_host::{RunningServer, ServerEndpoint, ServerHost};
use rpc::{Endpoint, Rpc, RpcFailure};
use server::{launch_server, watch_for_exit};

/// How long a message held back waits before the queue is written out again, where no event of
/// the server's says it can be taken now: the session has no conversation yet (its terminal still
/// starting or at its trust confirmation, or the agent command center open with no task), its
/// conversation could not be loaded again, or the server did not answer.
const IDENTITY_RETRY: Duration = Duration::from_secs(2);
/// How long messages may wait for the session's conversation before the session is told.
const HELD_NOTICE_AFTER: Duration = Duration::from_secs(30);
/// The most pages of a listing read; far more than one session's server holds.
const MAX_PAGES: usize = 8;
/// How long after starting the queue a second start, while the turn it started runs or finding
/// nothing of Octoboard's waiting, starts nothing and still reports what the first started: the
/// cancel's own hook and an owner's interrupt both start it, and the interrupt's note is to count
/// what ran.
const RECENT_START: Duration = Duration::from_secs(10);
/// How long a queue start waits for Codex to report the turn it started as running. Codex answers
/// the start once its core has begun the turn, but the thread's status turns active only when the
/// server has handled the turn's start event, a moment later (0.167.1): a second start reading the
/// status in between would take the thread for idle, as after a cancel of its own, and count only
/// what is left. It also bounds how long a refused start reads an idle thread again: Codex refuses
/// a start while a turn is just beginning, before the status says so.
const START_SETTLE: Duration = Duration::from_secs(2);
/// How often the status is read while a start settles, or a refused start reads it again.
const START_SETTLE_POLL: Duration = Duration::from_millis(20);

/// The code of the notice that the session's messages have waited long.
fn held_code() -> crate::protocol::Code {
    crate::protocol::Code::of_provider(crate::providers::codex::MESSAGES_HELD)
}

/// The notice that messages for the session have waited long for Codex to take them.
fn held_notice() -> crate::protocol::Notice {
    crate::protocol::Notice::new(
        held_code(),
        format!(
            "Messages {} wrote for this session are waiting, because Codex is not taking them \
             yet. They go in once it does; nothing is written into the conversation view \
             meanwhile.",
            crate::APP_NAME
        ),
        &[],
    )
}

/// What the server, its watchers and the session share.
struct Shared {
    /// The session's own conversation, once identified.
    thread: OnceLock<String>,
    events: Mutex<Events>,
    stopping: AtomicBool,
    /// A retry of the queue is already scheduled.
    retry_scheduled: AtomicBool,
    /// The `clientUserMessageId` of every message this transport added to the queue, which tells
    /// its messages there from the user's along with [`Self::launch_prefix`].
    added: Mutex<std::collections::HashSet<String>>,
    /// `<launch id>:`, which the id of every message the outbox gives the launch starts with: a
    /// queued message whose id does is Octoboard's, whichever daemon run added it. Empty where the
    /// launch is not known, and then only [`Self::added`] tells.
    launch_prefix: String,
    /// When messages began to wait, whether the session has been told of the wait, and whether
    /// the wait has been logged as a warning.
    held_since: Mutex<Option<Held>>,
    /// When the queue was last started, and how many of this transport's messages it started.
    last_start: Mutex<Option<(Instant, usize)>>,
    /// The `clientUserMessageId` of every message Codex took into the queue but would not start
    /// yet, as it was overloaded: written again, such a message is started where it waits rather
    /// than added a second time.
    start_held: Mutex<std::collections::HashSet<String>>,
    /// [`HELD_NOTICE_AFTER`], lowered by a test.
    held_notice_after: Duration,
    /// [`START_SETTLE`], lowered by a test.
    start_settle: Duration,
    /// [`START_SETTLE_POLL`], lowered by a test.
    start_settle_poll: Duration,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            thread: OnceLock::new(),
            events: Mutex::default(),
            stopping: AtomicBool::new(false),
            retry_scheduled: AtomicBool::new(false),
            added: Mutex::default(),
            launch_prefix: String::new(),
            held_since: Mutex::new(None),
            last_start: Mutex::new(None),
            start_held: Mutex::default(),
            held_notice_after: HELD_NOTICE_AFTER,
            start_settle: START_SETTLE,
            start_settle_poll: START_SETTLE_POLL,
        }
    }
}

/// A wait of messages for Codex to take them.
struct Held {
    since: Instant,
    told: bool,
    warned: bool,
}

/// The session's handlers, and what happened before they were attached.
#[derive(Default)]
struct Events {
    handlers: Option<TransportEvents>,
    ready: bool,
    server_gone: bool,
    held: bool,
}

impl Shared {
    /// What a transport of the launch `launch_id` starts with.
    fn for_launch(launch_id: &str) -> Self {
        Self {
            launch_prefix: if launch_id.is_empty() {
                String::new()
            } else {
                format!("{launch_id}:")
            },
            ..Self::default()
        }
    }

    fn thread(&self) -> Option<String> {
        self.thread.get().cloned()
    }

    /// Remembers `id` as the session's conversation, unless one already is; whether it now is.
    fn identify(&self, id: &str) -> bool {
        self.thread.get_or_init(|| id.to_string()) == id
    }

    fn ready(&self) {
        let mut events = self.events.lock().expect("Codex events lock poisoned");
        match &events.handlers {
            Some(handlers) => (handlers.ready)(),
            None => events.ready = true,
        }
    }

    fn server_gone(&self) {
        let mut events = self.events.lock().expect("Codex events lock poisoned");
        match &events.handlers {
            Some(handlers) => (handlers.server_gone)(),
            None => events.server_gone = true,
        }
    }

    /// Notes that a message waits, for `reason`: logged as a warning once a wait and then only
    /// for debugging, and told to the session once the wait has lasted
    /// [`Self::held_notice_after`].
    fn note_held(&self, reason: &str) {
        let mut held = self.held_since.lock().expect("Codex hold lock poisoned");
        let held = held.get_or_insert(Held {
            since: Instant::now(),
            told: false,
            warned: false,
        });
        if held.warned {
            tracing::debug!(%reason, "a message for the session still waits for Codex");
        } else {
            held.warned = true;
            tracing::warn!(%reason, "a message for the session waits for Codex");
        }
        if held.told || held.since.elapsed() < self.held_notice_after {
            return;
        }
        held.told = true;
        let mut events = self.events.lock().expect("Codex events lock poisoned");
        match &events.handlers {
            Some(handlers) => (handlers.held)(held_notice()),
            None => events.held = true,
        }
    }

    /// Ends a wait, withdrawing what the session was told of it.
    fn end_held(&self) {
        let told = self
            .held_since
            .lock()
            .expect("Codex hold lock poisoned")
            .take()
            .is_some_and(|held| held.told);
        let mut events = self.events.lock().expect("Codex events lock poisoned");
        events.held = false;
        if let (true, Some(handlers)) = (told, &events.handlers) {
            (handlers.released)(held_code());
        }
    }

    /// Has the queue written out again after [`IDENTITY_RETRY`], once however often it is asked.
    fn retry_later(self: &Arc<Self>) {
        if self.retry_scheduled.swap(true, Ordering::AcqRel) {
            return;
        }
        let shared = Arc::downgrade(self);
        std::thread::spawn(move || {
            std::thread::sleep(IDENTITY_RETRY);
            if let Some(shared) = shared.upgrade() {
                shared.retry_scheduled.store(false, Ordering::Release);
                if !shared.stopping.load(Ordering::Acquire) {
                    shared.ready();
                }
            }
        });
    }

    /// How many of this transport's messages the queue start made within [`RECENT_START`] found
    /// waiting, if one did.
    fn recent_start(&self) -> Option<usize> {
        self.last_start
            .lock()
            .expect("Codex start lock poisoned")
            .filter(|(at, _)| at.elapsed() < RECENT_START)
            .map(|(_, started)| started)
    }

    /// Forgets a message's id once Codex refused it, so nothing of its is looked for in the queue.
    fn forget_added(&self, id: &str) {
        self.added
            .lock()
            .expect("Codex added lock poisoned")
            .remove(id);
    }

    /// Forgets that the message `id` waits in the queue unstarted.
    fn forget_start_held(&self, id: &str) {
        self.start_held
            .lock()
            .expect("Codex start-held lock poisoned")
            .remove(id);
    }

    fn was_added(&self, id: &str) -> bool {
        self.added
            .lock()
            .expect("Codex added lock poisoned")
            .contains(id)
    }

    /// Whether `id` names a message of the session's launch, whichever daemon run gave it.
    fn of_this_launch(&self, id: &str) -> bool {
        !self.launch_prefix.is_empty() && id.starts_with(&self.launch_prefix)
    }

    /// Whether the queued message `id` is Octoboard's: added by this transport, or named as the
    /// outbox names the launch's messages, as one an earlier daemon run added is.
    fn is_own(&self, id: &str) -> bool {
        self.was_added(id) || self.of_this_launch(id)
    }

    fn is_start_held(&self, id: &str) -> bool {
        self.start_held
            .lock()
            .expect("Codex start-held lock poisoned")
            .contains(id)
    }
}

pub struct CodexTransport {
    /// The server, where it still runs as far as this transport knows; taken out once stopped.
    server: Arc<Mutex<Option<Box<dyn RunningServer>>>>,
    endpoint: Endpoint,
    shared: Arc<Shared>,
    operation: Mutex<()>,
}

impl CodexTransport {
    /// Starts the private server of the launch `launch_id` through `host`, as `plan` says, before
    /// the terminal. A resume starts it twice: the first, on an endpoint of its own, tells the
    /// fingerprints of the hooks to trust, and is ended before the second starts. The plan's skills
    /// are given to the server the terminal attaches to, before it does, and the outcome returned
    /// with the transport; a server that refuses them is started again with the instructions that
    /// tell of them instead, and the outcome is then `None`, as it is for a plan with none. A start
    /// that fails leaves whatever the daemon ran ended; what a holder ran is ended through `host`
    /// ([`ServerHost::end`]). **Blocks.**
    pub fn start(
        binary: &ResolvedBinary,
        plan: &PrivateServerPlan,
        environment: &HashMap<String, String>,
        cwd: &Path,
        host: &dyn ServerHost,
        launch_id: &str,
    ) -> Result<(Self, Option<GivenExtensions>)> {
        let launch = |args: &[String]| launch_server(host, binary, args, environment, cwd);
        let mut server_args = plan.args.clone();
        let (mut server, mut endpoint) = launch(&server_args)?;
        let mut rpc = endpoint
            .connect()
            .context("initializing the private Codex app server")?;
        if plan.resume_thread.is_some() {
            // A remote resume ignores the hook-trust bypass. Trust only the generated commands, by
            // Codex's own fingerprint of each, as overrides of this start alone.
            let metadata = rpc.request("hooks/list", json!({"cwds":[cwd]}))?;
            let commands: Vec<&str> = std::iter::once(plan.hook_command.as_str())
                .chain(plan.guard_command.as_deref())
                .chain(plan.context_commands.iter().map(String::as_str))
                .collect();
            let trusts = resume::own_hook_trust(&metadata, &commands)?;
            drop(rpc);
            // The first server goes, and what it left with it, before the next starts elsewhere.
            server.end();
            drop(server);
            server_args.extend(trusts);
            (server, endpoint) = launch(&server_args)?;
            rpc = endpoint
                .connect()
                .context("initializing the restarted private Codex app server")?;
        }
        let mut given = None;
        if let Some(offered) = &plan.skills {
            match skills::give(&mut rpc, cwd, offered) {
                Ok(outcome) => given = Some(outcome),
                Err(error) => {
                    tracing::warn!(error = %format!("{error:#}"), "Codex did not take the skills; the session's instructions tell of them instead");
                    drop(rpc);
                    server.end();
                    drop(server);
                    if let Some(context) = &offered.fallback_context {
                        context.write()?;
                    }
                    // The server's instructions are the ones a conversation gets, whatever its
                    // terminal passes, so the index has to be in them from its start.
                    (server, endpoint) = launch(&offered.fallback_args(&server_args))?;
                    rpc = endpoint.connect().context(
                        "initializing the private Codex app server with the skill index",
                    )?;
                }
            }
        }
        let shared = Arc::new(Shared::for_launch(launch_id));
        if let Some(thread) = &plan.resume_thread {
            if let Some(permissions) = plan.resume_permissions {
                rpc.request(
                    "thread/resume",
                    resume::resume_params(thread, cwd, permissions),
                )
                .context("applying the Codex permission preset before the remote resume")?;
            }
            shared.identify(thread);
        } else {
            // Opened before the terminal starts, so it is told of the thread the terminal starts.
            watch_for_thread(rpc, shared.clone());
        }
        Ok((Self::running(server, endpoint, shared), given))
    }

    /// The transport of the launch `launch_id`, whose terminal a daemon took over, to `server`
    /// listening on `endpoint`, which a holder runs with the terminal. It opens no server. With
    /// the session's conversation known (`thread`) it is the session's at once; without, a thread
    /// the user starts from now on is watched for, and one started before is identified when a
    /// message finds it loaded, as for any session. A server already gone is reported once the
    /// session attaches. Fails only for an endpoint that names no port to reach. Never waits for
    /// the server: the thread watch is opened on a thread of its own, since a daemon adopts its
    /// terminals within the time its start is given, and a server that does not answer would hold
    /// the start up to the RPC timeout. A thread started before the watch is open is identified
    /// as one started before the adoption is.
    pub fn adopt(
        endpoint: ServerEndpoint,
        server: Box<dyn RunningServer>,
        launch_id: &str,
        thread: Option<&str>,
    ) -> Result<Self> {
        let endpoint = Endpoint::reached_at(endpoint, None)
            .ok_or_else(|| anyhow!("the private Codex app server's endpoint names no port"))?;
        let shared = Arc::new(Shared::for_launch(launch_id));
        match thread {
            Some(thread) => {
                shared.identify(thread);
            }
            None => {
                let (watched, watching) = (endpoint.clone(), shared.clone());
                std::thread::spawn(move || match watched.connect() {
                    Ok(rpc) => watch_for_thread(rpc, watching),
                    // Gone, or not answering: its end is reported by the exit watch, and a message
                    // looks for the conversation itself.
                    Err(error) => {
                        tracing::debug!(%error, "could not watch an adopted Codex server for its thread");
                    }
                });
            }
        }
        Ok(Self::running(server, endpoint, shared))
    }

    /// The transport to `server`, reached at `endpoint`, watched for its exit from now on.
    fn running(server: Box<dyn RunningServer>, endpoint: Endpoint, shared: Arc<Shared>) -> Self {
        let server = Arc::new(Mutex::new(Some(server)));
        let (stopping, gone) = (shared.clone(), shared.clone());
        watch_for_exit(
            server.clone(),
            move || stopping.stopping.load(Ordering::Acquire),
            move || {
                tracing::warn!("the private Codex app server exited; ending its terminal");
                gone.server_gone();
            },
        );
        Self {
            server,
            endpoint,
            shared,
            operation: Mutex::new(()),
        }
    }

    pub fn client_args(&self) -> Vec<String> {
        self.endpoint.client_args()
    }

    pub fn client_env(&self) -> Vec<(String, String)> {
        self.endpoint.client_env()
    }

    fn server_exited(&self) -> bool {
        self.server
            .lock()
            .expect("Codex server lock poisoned")
            .as_ref()
            .is_none_or(|server| server.exited())
    }

    /// The session's conversation, identified now if it has not been, and loaded again if the
    /// server unloaded it. A message waits while the server has loaded no conversation the session
    /// could own, or the session's own cannot be loaded; it goes to the terminal only while the
    /// session's own is not known and cannot be told apart from others.
    fn conversation(&self, rpc: &mut Rpc) -> Result<String, Refusal> {
        let loaded = loaded_threads(rpc).map_err(|error| Refusal::Decline(error.to_string()))?;
        if let Some(thread) = self.shared.thread() {
            if loaded.contains(&thread) {
                return Ok(thread);
            }
            // Its settings are left as they are: a resume naming nothing else keeps them.
            return match load_again(rpc, &thread) {
                Ok(()) => Ok(thread),
                Err(error) => {
                    tracing::debug!(%error, "could not load the session's Codex conversation again");
                    Err(Refusal::Wait(
                        "the session's conversation could not be loaded",
                    ))
                }
            };
        }
        let found =
            session_threads(rpc, &loaded).map_err(|error| Refusal::Decline(error.to_string()))?;
        match (found.candidates.len(), found.users.as_slice()) {
            (0, _) => Err(Refusal::Wait("the session has no conversation yet")),
            (_, [only]) => {
                self.shared.identify(only);
                self.shared
                    .thread()
                    .ok_or(Refusal::Wait("the session has no conversation yet"))
            }
            (_, []) => Err(Refusal::Decline(
                "none of the server's conversations was started by the user".to_string(),
            )),
            _ => Err(Refusal::Decline(
                "the server holds several conversations the session could own".to_string(),
            )),
        }
    }

    /// Whether a queue start that was refused leaves the message `id` running or to run: gone from
    /// the queue, or still in it behind a turn that is running. A thread the server unloaded
    /// meanwhile is loaded again, which runs its queue, and judged again. An idle thread is read
    /// again for at most [`START_SETTLE`]: Codex refuses a start while a turn is just beginning,
    /// before the thread's status says so. An active status is taken as it reads, though right
    /// after a cancel it may still be the cancelled turn's, which the server has yet to see end; a
    /// refused start names no turn to tell them apart. `None` when that cannot be told.
    fn runs_after_refused_start(&self, rpc: &mut Rpc, thread: &str, id: &str) -> Option<bool> {
        let deadline = Instant::now() + self.shared.start_settle;
        let mut loaded_again = false;
        loop {
            let queued = queued_items(rpc, thread).ok()?;
            if !queued.iter().any(|item| item.id == id) {
                return Some(true);
            }
            match thread_status(rpc, thread).ok()?.as_str() {
                "active" => return Some(true),
                "notLoaded" if !loaded_again => {
                    load_again(rpc, thread).ok()?;
                    loaded_again = true;
                }
                "idle" if Instant::now() < deadline => {
                    std::thread::sleep(self.shared.start_settle_poll);
                }
                _ => return Some(false),
            }
        }
    }

    /// Has the message `id`, just added to `thread`'s queue, run in its turn, without overtaking
    /// anything queued before it. An idle thread starts an item added to an empty queue itself;
    /// one added behind others waits there (Codex 0.166.0, after a cancel left items queued), so
    /// the queue's first item is started where it is Octoboard's, and nothing someone else queued
    /// is started or overtaken. Whether the message runs is read off the queue afterwards, not off
    /// what a refused start says; a start Codex refuses as overloaded leaves the message where it
    /// waits, to be started when it is written again.
    fn start_after_add(
        &self,
        rpc: &mut Rpc,
        thread: &str,
        id: &str,
    ) -> Result<AfterAdd, RpcFailure> {
        let queued = queued_items(rpc, thread)?;
        let Some(head) = queued.first() else {
            return Ok(AfterAdd::Runs);
        };
        if !queued.iter().any(|item| item.id == id) {
            return Ok(AfterAdd::Runs);
        }
        if !self.shared.is_own(&head.client_id) {
            tracing::info!("a message waits in Codex's queue behind one someone else queued");
            return Ok(AfterAdd::Runs);
        }
        let refusal = match rpc.request(
            "thread/queue/start",
            json!({"threadId": thread, "queuedSubmissionId": head.id}),
        ) {
            Ok(started) => {
                // The next message written reads the status this start saw settle, rather than
                // take the thread for idle and the turn it began for one that never started.
                self.await_running(rpc, thread, started_turn(&started));
                return Ok(AfterAdd::Runs);
            }
            Err(refusal) => refusal,
        };
        if self.runs_after_refused_start(rpc, thread, id) == Some(true) {
            return Ok(AfterAdd::Runs);
        }
        match refusal {
            RpcFailure::Rejected { code, message } if is_transient(code, &message) => {
                Ok(AfterAdd::Held)
            }
            _ => Err(RpcFailure::Transport(
                "Codex did not start the queued message".to_string(),
            )),
        }
    }

    /// The id Codex gave the message `logical_id` in `thread`'s queue, where it may be there
    /// already: Codex took it before but would not start it, as it was overloaded, or it is of the
    /// session's launch and an earlier daemon run may have queued it. An earlier run's message
    /// keeps its `logical_id` only where a planned restart carried it over with its ticket.
    /// `Some(None)` when it is not queued; `None` for a message that cannot be there.
    fn already_queued(
        &self,
        rpc: &mut Rpc,
        thread: &str,
        logical_id: &str,
    ) -> Option<Result<Option<String>, RpcFailure>> {
        if !self.shared.is_start_held(logical_id) && !self.shared.of_this_launch(logical_id) {
            return None;
        }
        Some(queued_items(rpc, thread).map(|queued| {
            queued
                .into_iter()
                .find(|item| item.client_id == logical_id)
                .map(|item| item.id)
        }))
    }

    /// Waits, for at most [`START_SETTLE`], until Codex reports `thread` running the turn `turn`,
    /// the one a queue start just began, where the start named it. Only an idle status is the lag
    /// waited out, along with an active one that is still the turn before, whose end the server may
    /// not have handled yet: a turn that ends before it is seen running costs the whole wait, while
    /// any other status, or one that cannot be read, ends it at once. None of these changes what
    /// the start reports; the next start judges the thread as it finds it.
    fn await_running(&self, rpc: &mut Rpc, thread: &str, turn: Option<&str>) {
        let deadline = Instant::now() + self.shared.start_settle;
        loop {
            let running = match thread_status(rpc, thread) {
                Ok(status) if status == "active" => match turn {
                    // The server merges the turn running into the turns it lists, from the same
                    // events it reads the status off. The rest of the list comes from the
                    // rollout, which may record the new turn before those events are handled, so
                    // a stale status can still pass here in that narrow window.
                    Some(turn) => match latest_turn(rpc, thread) {
                        Ok(latest) => latest.as_deref() == Some(turn),
                        Err(error) => {
                            tracing::debug!(%error, "could not read which turn Codex runs");
                            return;
                        }
                    },
                    None => return,
                },
                Ok(status) if status == "idle" => false,
                Ok(status) => {
                    tracing::debug!(%status, "Codex did not report the started turn as running");
                    return;
                }
                Err(error) => {
                    tracing::debug!(%error, "could not read whether Codex runs the started turn");
                    return;
                }
            };
            if running {
                return;
            }
            if Instant::now() >= deadline {
                tracing::debug!("Codex did not report the started turn as running in time");
                return;
            }
            std::thread::sleep(self.shared.start_settle_poll);
        }
    }

    /// Starts the first of this transport's messages waiting in `thread`'s queue, unless something
    /// someone else queued is ahead of it there, which keeps its place.
    fn start_own_queued(&self, rpc: &mut Rpc, thread: &str) -> Result<QueueStart, RpcFailure> {
        let queued = queued_items(rpc, thread)?;
        let Some(first) = queued
            .iter()
            .position(|item| self.shared.is_own(&item.client_id))
        else {
            return Ok(self
                .shared
                .recent_start()
                .map_or(QueueStart::Nothing, QueueStart::Started));
        };
        let own = queued
            .iter()
            .filter(|item| self.shared.is_own(&item.client_id))
            .count();
        // Started a moment ago, by the cancel's own hook or an owner's interrupt, and running: what
        // follows its first message runs after it, so nothing is started again, and the first
        // start's count stands where it was the larger. An idle thread had a cancel of its own
        // since, and its queue is started as after any cancel.
        if let Some(started) = self.shared.recent_start() {
            let status = thread_status(rpc, thread);
            if status.as_ref().map_or(true, |status| status == "active") {
                if let Err(error) = status {
                    tracing::debug!(%error, "could not read whether Codex runs a turn");
                }
                return Ok(QueueStart::Started(started.max(own)));
            }
        }
        if first > 0 {
            return Ok(QueueStart::BehindOthers(own));
        }
        // Codex runs what follows it after its turn, as after any turn.
        let id = &queued[first].id;
        let started = match rpc.request(
            "thread/queue/start",
            json!({"threadId": thread, "queuedSubmissionId": id}),
        ) {
            Ok(started) => {
                // Starts are made one at a time, so the next one reads the status this one saw
                // settle rather than the idle one the cancel left.
                self.await_running(rpc, thread, started_turn(&started));
                true
            }
            Err(_) => self.runs_after_refused_start(rpc, thread, id) == Some(true),
        };
        if started {
            *self
                .shared
                .last_start
                .lock()
                .expect("Codex start lock poisoned") = Some((Instant::now(), own));
            Ok(QueueStart::Started(own))
        } else {
            Err(RpcFailure::Transport(
                "Codex did not start the queued message".to_string(),
            ))
        }
    }
}

impl Drop for CodexTransport {
    fn drop(&mut self) {
        self.stop();
    }
}

/// What came of starting a message just added to the queue.
enum AfterAdd {
    /// It runs, or is to run after what is ahead of it.
    Runs,
    /// Codex was overloaded and did not start it; it waits in the queue.
    Held,
}

/// Why a message did not go into the queue, with nothing of it sent.
enum Refusal {
    /// It is to wait, and the queue is written out again later.
    Wait(&'static str),
    /// The terminal is to take it, while the session's own conversation is not known; once it is
    /// (`send` reads it again then), the message waits instead.
    Decline(String),
}

impl MessageTransport for CodexTransport {
    fn attach(&self, events: TransportEvents) {
        let mut slot = self
            .shared
            .events
            .lock()
            .expect("Codex events lock poisoned");
        if std::mem::take(&mut slot.server_gone) {
            (events.server_gone)();
        }
        if std::mem::take(&mut slot.held) {
            (events.held)(held_notice());
        }
        if std::mem::take(&mut slot.ready) {
            (events.ready)();
        }
        slot.handlers = Some(events);
    }

    fn start_queue(&self) -> QueueStart {
        let _operation = self.operation.lock().expect("Codex message lock poisoned");
        // Nothing can be queued before the conversation is known.
        let Some(thread) = self.shared.thread() else {
            return QueueStart::Nothing;
        };
        let started = self
            .endpoint
            .connect()
            .and_then(|mut rpc| self.start_own_queued(&mut rpc, &thread));
        match started {
            Ok(outcome) => outcome,
            Err(error) => QueueStart::Failed(error.to_string()),
        }
    }

    fn command_host(&self) -> Option<crate::platform::proc::ProcessIdentity> {
        self.server
            .lock()
            .expect("Codex server lock poisoned")
            .as_ref()
            .and_then(|server| server.process())
    }

    fn stop(&self) {
        // What the session was told of a wait no longer holds once its server is gone.
        self.shared.end_held();
        self.shared.stopping.store(true, Ordering::Release);
        let server = self
            .server
            .lock()
            .expect("Codex server lock poisoned")
            .take();
        // A server the holder runs with the terminal is the holder's to end, and outlives a daemon
        // that stops before the terminal does.
        if let Some(server) = server.filter(|server| !server.ends_with_its_terminal()) {
            server.end();
        }
    }

    fn send(&self, text: &str, logical_id: &str, mid_turn: bool) -> Result<Sent, PartialWrite> {
        self.send_input(json!([text_item(text)]), logical_id, mid_turn)
    }

    /// The pieces as `localImage` and `text` items in their order, which Codex keeps as the
    /// content of the user's message in that order; it reads the images when the message is
    /// queued (0.167.1), so the files need to exist then. One steered into a turn is read, by the
    /// 0.167.1 source, when the turn hands the message to the model, which a running command puts
    /// off until it ends.
    fn send_with_images(
        &self,
        pieces: &[Piece],
        logical_id: &str,
        mid_turn: bool,
    ) -> Result<Sent, PartialWrite> {
        self.send_input(input_of_pieces(pieces), logical_id, mid_turn)
    }
}

/// The `UserInput` item of Codex's queue for `text`.
fn text_item(text: &str) -> Value {
    json!({"type":"text","text":text,"text_elements":[]})
}

/// Codex 0.180.0 displays unmarked images above the message even when the model receives
/// them in place. Keep each image at its original position and give its placeholder a text
/// item of its own so the byte range is local to the marker, independent of preceding UTF-8.
fn input_of_pieces(pieces: &[Piece]) -> Value {
    let mixed = pieces
        .iter()
        .any(|piece| matches!(piece, Piece::Text(text) if !text.trim().is_empty()));
    let mut input = Vec::with_capacity(pieces.len());
    let mut number = 0;
    for piece in pieces {
        match piece {
            Piece::Text(text) => input.push(text_item(text)),
            Piece::Image(path) => {
                input.push(json!({"type":"localImage","path":path}));
                if mixed {
                    number += 1;
                    let marker = format!("[Image #{number}]");
                    input.push(json!({
                        "type": "text",
                        "text": marker,
                        "text_elements": [{
                            "byteRange": {"start": 0, "end": marker.len()},
                            "placeholder": marker
                        }]
                    }));
                }
            }
        }
    }
    Value::Array(input)
}

impl CodexTransport {
    /// Steers the message `input` (Codex's `UserInput` items) into the turn the thread runs, where
    /// Octoboard reads one running too (`mid_turn`), or adds it to the thread's queue as
    /// `logical_id` and has it started; see [`MessageTransport::send`].
    fn send_input(
        &self,
        input: Value,
        logical_id: &str,
        mid_turn: bool,
    ) -> Result<Sent, PartialWrite> {
        let _operation = self.operation.lock().expect("Codex message lock poisoned");
        let wait = |reason: &str| {
            self.shared.note_held(reason);
            self.shared.retry_later();
            PartialWrite {
                written: 0,
                error: io::Error::new(
                    io::ErrorKind::WouldBlock,
                    term::HeldByServer(reason.to_string()),
                ),
            }
        };
        // The one place the terminal is chosen, with the conversation read at that moment: a
        // thread the watch identified meanwhile keeps the message for itself.
        let decline = |reason: String| {
            if self.shared.thread().is_some() {
                tracing::debug!(%reason, "the private Codex app server did not take a message");
                return Err(wait("the private Codex app server did not answer"));
            }
            self.shared.end_held();
            Ok(Sent::Declined(reason))
        };
        let unconfirmed = |detail: String| {
            self.shared.end_held();
            uncertain(detail)
        };
        // A message in the queue is started; one Codex was too overloaded to start waits there, to
        // be started when it is written again.
        let start =
            |rpc: &mut Rpc, thread: &str, id: &str| match self.start_after_add(rpc, thread, id) {
                Ok(AfterAdd::Runs) => {
                    self.shared.forget_start_held(logical_id);
                    self.shared.end_held();
                    Ok(Sent::Queued)
                }
                Ok(AfterAdd::Held) => {
                    self.shared
                        .start_held
                        .lock()
                        .expect("Codex start-held lock poisoned")
                        .insert(logical_id.to_string());
                    Err(wait("the private Codex app server is overloaded"))
                }
                Err(error) => {
                    self.shared.forget_start_held(logical_id);
                    Err(unconfirmed(format!(
                        "Codex accepted the queued message but its start could not be confirmed: \
                     {error}"
                    )))
                }
            };
        let mut rpc = match self.endpoint.connect() {
            Ok(rpc) => rpc,
            // A server that is gone takes its terminal with it, so the message waits for that end
            // rather than being written into a terminal that can no longer send it.
            Err(_) if self.server_exited() => {
                return Err(PartialWrite {
                    written: 0,
                    error: io::Error::new(
                        io::ErrorKind::WouldBlock,
                        "the private Codex app server has exited",
                    ),
                })
            }
            Err(error) => return decline(error.to_string()),
        };
        let thread_id = match self.conversation(&mut rpc) {
            Ok(thread) => thread,
            Err(Refusal::Wait(reason)) => return Err(wait(reason)),
            Err(Refusal::Decline(reason)) => return decline(reason),
        };
        // Taken before, by this run or an earlier one whose planned restart carried the message
        // over under the same id, and still waiting: started where it waits, never added a second
        // time. One taken but not started, as Codex was overloaded, that is no longer queued has
        // run since.
        match self.already_queued(&mut rpc, &thread_id, logical_id) {
            None => {}
            Some(Ok(Some(id))) => return start(&mut rpc, &thread_id, &id),
            Some(Ok(None)) if self.shared.is_start_held(logical_id) => {
                self.shared.forget_start_held(logical_id);
                self.shared.end_held();
                return Ok(Sent::Queued);
            }
            Some(Ok(None)) => {}
            Some(Err(error)) => {
                tracing::debug!(%error, "could not read Codex's queue");
                return Err(wait("the private Codex app server did not answer"));
            }
        }
        // Into the turn running now, as the terminal's own Enter puts it, where Octoboard and
        // Codex both see it running and nothing queued waits to be overtaken; queued below where
        // Codex will not take it into the turn. Once the hooks said the turn ended, Codex still
        // reports it in progress while its `Stop` hooks run, and the message is the next turn's.
        let steerable = if mid_turn {
            steerable_turn(&mut rpc, &thread_id)
        } else {
            Ok(None)
        };
        let steerable = match steerable {
            Ok(steerable) => steerable,
            // Only a refusal for want of room is left as an error ([`steerable_turn`]).
            Err(RpcFailure::Rejected { message, .. }) => {
                tracing::debug!(%message, "Codex had no room to tell which turn it runs");
                return Err(wait("the private Codex app server is overloaded"));
            }
            Err(error) => {
                tracing::debug!(%error, "could not read whether Codex runs a turn to steer into");
                return Err(wait("the private Codex app server did not answer"));
            }
        };
        if let Some(turn) = steerable {
            match rpc.request(
                "turn/steer",
                json!({
                    "threadId":thread_id,
                    "input":&input,
                    "expectedTurnId":turn,
                    "clientUserMessageId":logical_id,
                }),
            ) {
                Ok(_) => {
                    self.shared.end_held();
                    return Ok(Sent::Steered);
                }
                Err(RpcFailure::Rejected { code, message }) if is_transient(code, &message) => {
                    return Err(wait("the private Codex app server is overloaded"));
                }
                // Codex takes nothing of a message it does not steer: the turn ended or changed
                // since it was read, or is one it does not steer (a review, a compaction). The
                // queue takes it instead, and refuses one it cannot take at all.
                Err(RpcFailure::Rejected { message, .. }) => {
                    tracing::debug!(%message, "Codex did not steer a message; queuing it");
                }
                // Losing the answer may have lost an acceptance, so it is not queued as well.
                Err(error) => {
                    return Err(unconfirmed(format!(
                        "Codex did not confirm steering the message into its turn: {error}"
                    )))
                }
            }
        }
        // Recorded before the request, so a message whose acceptance is not confirmed is still
        // known as Octoboard's in the queue and started after a cancel.
        self.shared
            .added
            .lock()
            .expect("Codex added lock poisoned")
            .insert(logical_id.to_string());
        let added = rpc.request(
            "thread/queue/add",
            json!({
                "threadId":thread_id,
                "input":input,
                "clientUserMessageId":logical_id,
            }),
        );
        let added = match added {
            Ok(added) => added,
            // Codex answers a request it has no room for now that way; it takes nothing in.
            Err(RpcFailure::Rejected { code, message }) if is_transient(code, &message) => {
                self.shared.forget_added(logical_id);
                return Err(wait("the private Codex app server is overloaded"));
            }
            // Codex takes a message even for a conversation it has unloaded, so another refusal is
            // of the message itself: it fails, and is not tried again by any route.
            Err(RpcFailure::Rejected { message, .. }) => {
                self.shared.forget_added(logical_id);
                self.shared.end_held();
                return Err(PartialWrite {
                    written: 0,
                    error: io::Error::other(term::RefusedByAgent(message)),
                });
            }
            // Losing the answer may have lost an acceptance.
            Err(error) => return Err(unconfirmed(error.to_string())),
        };
        let Some(id) = added
            .pointer("/queuedSubmission/id")
            .and_then(Value::as_str)
        else {
            return Err(unconfirmed(
                "Codex acknowledged a queue request without its submission id".to_string(),
            ));
        };
        start(&mut rpc, &thread_id, id)
    }
}

fn uncertain(detail: impl Into<String>) -> PartialWrite {
    PartialWrite {
        written: 1,
        error: io::Error::other(term::UncertainSubmission(detail.into())),
    }
}

/// Whether a refusal of Codex's is for now only: the app server answers a request it has no room
/// for with "Server overloaded; retry later." (in Codex 0.166.0's program; the code is taken to be
/// -32001, its JSON-RPC server-error code for it).
fn is_transient(code: i64, message: &str) -> bool {
    code == -32001 || message.contains("retry later") || message.contains("overloaded")
}

/// Whether `thread`, as the server describes one, is a conversation the user holds in the
/// terminal: started by the user, kept on disk, and no sub-agent's. Codex's title generation runs
/// in an ephemeral thread of its own.
fn is_user_thread(thread: &Value) -> bool {
    is_candidate_thread(thread)
        && thread.get("threadSource").and_then(Value::as_str) == Some("user")
}

/// Whether `thread` could be the session's conversation at all: kept on disk and no sub-agent's.
fn is_candidate_thread(thread: &Value) -> bool {
    thread.get("ephemeral").and_then(Value::as_bool) == Some(false)
        && thread.get("parentThreadId").is_none_or(Value::is_null)
}

/// Every item of a paginated listing `method` answers, for `params`.
fn listed(rpc: &mut Rpc, method: &str, params: Value) -> Result<Vec<Value>, RpcFailure> {
    let mut items = Vec::new();
    let mut cursor = Value::Null;
    for _ in 0..MAX_PAGES {
        let mut params = params.clone();
        params["cursor"] = cursor;
        let page = rpc.request(method, params)?;
        items.extend(
            page.get("data")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .cloned(),
        );
        cursor = page.get("nextCursor").cloned().unwrap_or(Value::Null);
        if cursor.is_null() {
            return Ok(items);
        }
    }
    Err(RpcFailure::Transport(format!(
        "the server's {method} did not fit the pages read"
    )))
}

/// The ids of the threads the server holds loaded.
fn loaded_threads(rpc: &mut Rpc) -> Result<Vec<String>, RpcFailure> {
    Ok(listed(rpc, "thread/loaded/list", json!({}))?
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect())
}

/// One message waiting in a thread's queue.
struct QueuedItem {
    id: String,
    client_id: String,
}

/// The messages waiting in `thread`'s queue, in order.
fn queued_items(rpc: &mut Rpc, thread: &str) -> Result<Vec<QueuedItem>, RpcFailure> {
    Ok(
        listed(rpc, "thread/queue/list", json!({"threadId": thread}))?
            .iter()
            .filter_map(|item| {
                Some(QueuedItem {
                    id: item.get("id")?.as_str()?.to_string(),
                    client_id: item
                        .get("clientUserMessageId")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                })
            })
            .collect(),
    )
}

/// The id of the turn a queue start's answer names, where it names one.
fn started_turn(answer: &Value) -> Option<&str> {
    answer.pointer("/turn/id").and_then(Value::as_str)
}

/// The id of `thread`'s latest turn, the one running included, where it has one.
fn latest_turn(rpc: &mut Rpc, thread: &str) -> Result<Option<String>, RpcFailure> {
    Ok(latest_turn_entry(rpc, thread)?
        .and_then(|turn| turn.get("id")?.as_str().map(str::to_string)))
}

/// `thread`'s latest turn as Codex lists it, the one running included, where it has one.
fn latest_turn_entry(rpc: &mut Rpc, thread: &str) -> Result<Option<Value>, RpcFailure> {
    let page = rpc.request(
        "thread/turns/list",
        json!({"threadId": thread, "limit": 1, "sortDirection": "desc", "itemsView": "notLoaded"}),
    )?;
    Ok(page.pointer("/data/0").cloned())
}

/// The id of the turn `thread` runs, where a message may be steered into it now: Codex reports
/// the thread active and its latest turn in progress, and nothing waits in its queue, which a
/// steered message would overtake (Codex 0.167.1 runs a message steered behind a queued one before
/// it). `None` where any of that does not hold, or Codex refuses to tell, as for a thread that has
/// not recorded a turn yet ("list_turns is not supported yet"). An error where the server did not
/// answer, or had no room to ([`is_transient`]): the message waits then, since it would be queued
/// past a turn that may still take it. The id is checked again by Codex, which refuses the steer
/// if the thread no longer runs that turn.
fn steerable_turn(rpc: &mut Rpc, thread: &str) -> Result<Option<String>, RpcFailure> {
    match running_turn_read(rpc, thread) {
        Err(RpcFailure::Rejected { code, message }) if !is_transient(code, &message) => {
            tracing::debug!(%message, "Codex did not tell which turn it runs");
            Ok(None)
        }
        read => read,
    }
}

/// [`steerable_turn`], with every refusal of Codex's as it came.
fn running_turn_read(rpc: &mut Rpc, thread: &str) -> Result<Option<String>, RpcFailure> {
    if !queued_items(rpc, thread)?.is_empty() || thread_status(rpc, thread)? != "active" {
        return Ok(None);
    }
    Ok(latest_turn_entry(rpc, thread)?
        .filter(|turn| turn.get("status").and_then(Value::as_str) == Some("inProgress"))
        .and_then(|turn| turn.get("id")?.as_str().map(str::to_string)))
}

/// The status of `thread`: `active` with a turn running, `idle`, `notLoaded`, or `systemError`.
fn thread_status(rpc: &mut Rpc, thread: &str) -> Result<String, RpcFailure> {
    let read = rpc.request("thread/read", json!({"threadId": thread}))?;
    Ok(read
        .pointer("/thread/status/type")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string())
}

/// Loads `thread` again after the server unloaded it, leaving its settings as they are: a resume
/// naming nothing else keeps them. Codex then runs what its queue holds. The connection that loads
/// it is subscribed to it, so a request of a turn that starts then (an approval) goes to this
/// connection while it is open and waits for the terminal once it closes, which shows it when the
/// person opens that task.
fn load_again(rpc: &mut Rpc, thread: &str) -> Result<(), RpcFailure> {
    rpc.request(
        "thread/resume",
        json!({"threadId": thread, "excludeTurns": true}),
    )
    .map(|_| ())
}

/// Which of the threads `ids` could be the session's conversation, and which of those the user
/// started.
#[derive(Default)]
struct SessionThreads {
    candidates: Vec<String>,
    users: Vec<String>,
}

fn session_threads(rpc: &mut Rpc, ids: &[String]) -> Result<SessionThreads, RpcFailure> {
    let mut found = SessionThreads::default();
    for id in ids {
        let thread = match rpc.request("thread/read", json!({"threadId": id})) {
            Ok(read) => read.get("thread").cloned().unwrap_or(Value::Null),
            // One that closed since the list, as a title thread does, is none of them.
            Err(RpcFailure::Rejected { .. }) => continue,
            Err(error) => return Err(error),
        };
        if is_candidate_thread(&thread) {
            found.candidates.push(id.clone());
            if is_user_thread(&thread) {
                found.users.push(id.clone());
            }
        }
    }
    Ok(found)
}

/// Watches a connection for the first user thread the server starts, takes it as the session's
/// conversation, and lets the session's queue be written out.
fn watch_for_thread(mut rpc: Rpc, shared: Arc<Shared>) {
    std::thread::spawn(move || loop {
        // Identified meanwhile by a message that found it loaded, or stopping: nothing to watch.
        if shared.stopping.load(Ordering::Acquire) || shared.thread().is_some() {
            return;
        }
        match rpc.next_message(Duration::from_secs(1)) {
            Ok(Some(value)) => {
                if value.get("method").and_then(Value::as_str) == Some("thread/started")
                    && value.pointer("/params/thread").is_some_and(is_user_thread)
                {
                    if let Some(id) = value.pointer("/params/thread/id").and_then(Value::as_str) {
                        if shared.identify(id) {
                            shared.ready();
                        }
                        return;
                    }
                }
            }
            Ok(None) => {}
            Err(error) => {
                tracing::debug!(%error, "the Codex thread watch ended");
                return;
            }
        }
    });
}
