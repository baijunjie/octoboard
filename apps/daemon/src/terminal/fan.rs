//! The output side of a process on a PTY: the replay ring, the parsed screen, and the clients
//! attached to follow the output, behind one lock.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use bytes::Bytes;
use tokio::sync::Notify;

use crate::terminal::activity::Activity;
use crate::terminal::display::{DisplayFacts, DisplaySeed};
use crate::terminal::program_status::RootMove;
use crate::terminal::queries::Query;
use crate::terminal::query_log::{self, QueryLog};
use crate::terminal::reply_route::ReplyRoute;
use crate::terminal::ringbuf::RingBuffer;
use crate::terminal::saved_screen::{ReplayRule, SavedScreen};
use crate::terminal::snapshot::{TakenIn, TerminalSnapshot};
use crate::terminal::title::TitleChange;

/// Terminal replay buffer per process.
pub const RING_CAPACITY: usize = 2 * 1024 * 1024;

/// How many bytes of output a client may have been sent and not yet acknowledged before nothing
/// more is sent to it. A client acknowledges what its terminal has consumed, so this bounds what
/// waits unparsed in the client, and on the way to it, whatever the link.
pub const CREDIT_WINDOW: usize = 512 * 1024;

/// How many bytes of output may wait unsent for one client before they are discarded and replaced
/// with a fresh paint of the screen: past this a client is so far behind that catching up byte by
/// byte would only show it what is no longer on screen. The reader never waits on a client, so
/// one slow client neither throttles the program nor holds up the other clients; nor does it feed
/// a bounded channel, which fills within a fraction of a second under heavy output.
pub const BACKLOG_CAP: usize = 4 * 1024 * 1024;

/// The terminal's size as the clients are told it: its rows and columns, and whether any attached
/// client has asked for a size and not withdrawn it, which is what decides it (see [`Fan::request_size`]). While none
/// has, the terminal keeps the size it has, and a client that asks for one takes it over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TermSize {
    pub rows: u16,
    pub cols: u16,
    pub held: bool,
}

/// What is sent to a client following live output, in order.
#[derive(Debug, Clone)]
pub enum Outgoing {
    /// Live output.
    Output(Bytes),
    /// A fresh paint of the screen, without history, in place of output the client had fallen too
    /// far behind on ([`BACKLOG_CAP`]): `offset` is where it leaves the output, as the replay mark
    /// of an attach says, and `size` the terminal's size at that point.
    Paint {
        offset: u64,
        paint: Bytes,
        size: TermSize,
    },
    /// The terminal's size changed, or whether a client holds it did, at this point in the output:
    /// the output after it is laid out for the new size.
    Size(TermSize),
}

impl Outgoing {
    /// The bytes of output it sends, which the client's credit counts: none for a size, a text
    /// frame.
    pub fn bytes(&self) -> usize {
        match self {
            Self::Output(bytes) | Self::Paint { paint: bytes, .. } => bytes.len(),
            Self::Size(_) => 0,
        }
    }
}

/// What [`Fan::take_output`] has for a client.
#[derive(Debug)]
pub enum Delivery {
    /// To send now, in order.
    Send(Vec<Outgoing>),
    /// Nothing to send until the client is woken: no output is waiting, or its credit is used up.
    Wait,
    /// The stream is over: the output ended and everything for the client has been taken, or the
    /// client has left.
    Over,
}

struct Subscriber {
    id: u64,
    /// The count of bytes of output handed to the clients when the client attached: a chunk
    /// ending at or before it is already in its first paint.
    from: u64,
    /// Output waiting to be sent to the client, oldest first, and its size in bytes.
    backlog: VecDeque<Outgoing>,
    backlog_bytes: usize,
    /// Bytes sent to the client and not yet acknowledged, its first paint included.
    unacknowledged: usize,
    /// Whether the client has acknowledged anything yet: until it does, the credit does not hold
    /// it back, so a client that predates the acknowledgements is not stalled by them.
    acknowledging: bool,
    /// A size published while output it follows was parsed and not yet handed to the client
    /// (see [`State::publish_size`]), sent once that output is.
    held_back_size: Option<TermSize>,
    /// Wakes the client's connection when there may be something for it to take.
    wake: Arc<Notify>,
}

/// Raw replay, parsed screen and subscribers share one lock: a client's first paint is taken and
/// the client subscribed at the same point output is appended, so attaching has no output gap or
/// duplicate, and freezing captures one exact boundary before exit cleanup can change the screen.
struct State {
    ring: RingBuffer,
    terminal: TerminalSnapshot,
    /// Every byte ever pushed into `ring`, which it forgets and this does not: what lets a caller
    /// mark a point in the output and later read exactly what came after it.
    total: u64,
    /// Every byte ever handed to the clients: the output without the queries the daemon answered
    /// and without a sequence held back until its end arrives. Points in the output the clients
    /// name (the replay mark, a reply's offset) count these.
    delivered: u64,
    /// The end of the output last added to the clients' backlogs ([`State::deliver`]): short of
    /// `delivered` between a chunk's parsing and its delivery, which take the lock apart.
    handed: u64,
    subscribers: Vec<Subscriber>,
    next_id: u64,
    /// No client follows the output any more; see [`Fan::close`].
    closed: bool,
    /// Which clients' answers to the queries passed through to them are written. Beside the
    /// output, since an answer is admitted against how far the output has come.
    replies: ReplyRoute,
    /// Which attached client was active most recently.
    activity: Activity,
    /// The size, as rows and columns, each attached client last asked for and has not withdrawn
    /// ([`Fan::watch`]). The most recently active one's is the terminal's size; see
    /// [`Fan::request_size`].
    sizes: HashMap<u64, (u16, u16)>,
    /// The size the PTY and the parsed screen have, as rows and columns.
    size: (u16, u16),
    /// The size the attached clients were last told of; see [`State::publish_size`].
    published: TermSize,
    /// The display each attached client last reported. The most recently active one's is what
    /// the program's colour and size queries are answered with.
    displays: HashMap<u64, DisplayFacts>,
    /// What the queries are answered with while no attached client has reported a display.
    display_seed: DisplaySeed,
    /// Where the device attributes and cursor position queries are logged; see
    /// [`Fan::log_queries`].
    queries: Option<QueryLog>,
    /// The moves of the program's root status record not yet taken; see
    /// [`Fan::take_program_status`].
    program_status: Vec<RootMove>,
    /// The tail being replayed after a handover, while it lasts; see [`Fan::begin_replay`].
    replay: Option<Replay>,
}

/// A tail replayed after a handover, and how much of it has been pushed.
struct Replay {
    rule: ReplayRule,
    pushed: u64,
}

/// A terminal client registered by [`Fan::attach`].
pub struct Attached {
    /// What the client is sent before the live output: the first paint of a live terminal, the
    /// frozen screen, or the paint of a terminal whose output is over.
    pub opening: Vec<u8>,
    /// For a client following live output, what wakes its connection to [`Fan::take_output`].
    /// `None` when nothing follows.
    pub live: Option<Arc<Notify>>,
    /// For a client following live output: its id among the clients answering the program's
    /// queries, and where its first paint leaves the output. `None` when nothing follows.
    pub answering: Option<Answering>,
}

/// A live client's part in answering the program's queries.
pub struct Answering {
    pub client: u64,
    /// The count of bytes of output handed to the clients when the first paint was taken, which
    /// live output counts on from. The paint asks nothing, so the client answers only what
    /// follows.
    pub offset: u64,
    /// When the precedence attaching gave the client lapses, unless it is used before: the one
    /// deadline [`Fan::settle_activity`] is to be called at.
    pub precedence_lapses: Instant,
    /// The terminal's size when the first paint was taken. Later changes reach the client as
    /// [`Outgoing::Size`] at the point in the output they were made.
    pub size: TermSize,
}

pub struct Fan(Mutex<State>);

impl Fan {
    /// A fan for a terminal of `rows` by `cols`, whose [`Self::push`] answers the program's
    /// queries; the device attributes, status and cursor reports pass through to the clients
    /// where `host_answers_queries` (`TermFacts::host_answers_queries`).
    pub fn new(rows: u16, cols: u16, host_answers_queries: bool) -> Self {
        Self::with_display(rows, cols, host_answers_queries, DisplaySeed::default())
    }

    /// As [`Self::new`], answering with the display `display_seed` gives while no client has
    /// reported one.
    pub fn with_display(
        rows: u16,
        cols: u16,
        host_answers_queries: bool,
        display_seed: DisplaySeed,
    ) -> Self {
        let mut terminal = TerminalSnapshot::new(rows, cols);
        terminal.answer_queries(host_answers_queries);
        terminal.set_display(display_seed.fallback());
        Self(Mutex::new(State {
            ring: RingBuffer::new(RING_CAPACITY),
            terminal,
            total: 0,
            delivered: 0,
            handed: 0,
            subscribers: Vec::new(),
            next_id: 0,
            closed: false,
            replies: ReplyRoute::default(),
            activity: Activity::default(),
            sizes: HashMap::new(),
            size: (rows, cols),
            published: TermSize {
                rows,
                cols,
                held: false,
            },
            displays: HashMap::new(),
            display_seed,
            queries: None,
            program_status: Vec::new(),
            replay: None,
        }))
    }

    /// Keeps the program's status reports (OSC 7501) from now on and answers the protocol's
    /// support query; see [`TerminalSnapshot::keep_program_status`].
    pub fn keep_program_status(&self) {
        self.lock().terminal.keep_program_status();
    }

    /// Forgets the program's `working` and `blocked` status records once its process has ended;
    /// see [`TerminalSnapshot::end_program_status`].
    pub fn end_program_status(&self) {
        self.lock().terminal.end_program_status();
    }

    /// The state of the program's root status record as it stands, moves not yet taken included.
    pub fn program_status_root(&self) -> RootMove {
        self.lock().terminal.program_status_root()
    }

    pub(crate) fn record_program_status(
        &self,
        record: crate::terminal::program_status::Record,
    ) -> Option<RootMove> {
        self.lock().terminal.record_program_status(record)
    }

    /// The states the program's root status record moved to since the last call, in order;
    /// `None` where it went. See [`Self::keep_program_status`].
    pub fn take_program_status(&self) -> Vec<RootMove> {
        std::mem::take(&mut self.lock().program_status)
    }

    /// Logs the program's device attributes and cursor position queries from now on, under
    /// `label`, with who answered each and how long it took; see [`QueryLog`].
    pub fn log_queries(&self, label: String) {
        self.lock().queries = Some(QueryLog::new(label));
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().expect("fan mutex poisoned")
    }

    /// Registers a terminal client. A live terminal's client is given its first paint, with up to
    /// `history` rows of scrollback (see [`TerminalSnapshot::paint`]), and the receiver picks up
    /// with the very next byte of output after it, taken with [`Self::take_output`] once `live`
    /// wakes. Once frozen, returns the archived screen alone, so exit cleanup cannot replace it;
    /// once the output is closed, the paint of the last screen alone.
    pub fn attach(&self, history: usize) -> Attached {
        let mut fan = self.lock();
        if let Some(output) = fan.terminal.frozen() {
            let opening = output.to_vec();
            return Attached {
                opening,
                live: None,
                answering: None,
            };
        }
        if fan.closed {
            // Painted from the parsed screen as a live attach is, so it shows the last screen
            // whatever the client's width, with the scrollback asked for, rather than replaying
            // raw output laid out for the width the terminal had.
            return Attached {
                opening: fan.terminal.paint(history),
                live: None,
                answering: None,
            };
        }
        let opening = fan.terminal.paint(history);
        let client = fan.next_id;
        fan.next_id += 1;
        let wake = Arc::new(Notify::new());
        let from = fan.delivered;
        fan.subscribers.push(Subscriber {
            id: client,
            from,
            backlog: VecDeque::new(),
            backlog_bytes: 0,
            unacknowledged: opening.len(),
            acknowledging: false,
            held_back_size: None,
            wake: wake.clone(),
        });
        // Attaching is activity, though it changes neither the display nor the size: the client
        // has reported neither yet. The size it asks for once its paint has been sent is applied
        // then, being the most recently active client's.
        let precedence_lapses = fan.activity.attach(client, Instant::now());
        Attached {
            opening,
            live: Some(wake),
            answering: Some(Answering {
                client,
                offset: from,
                precedence_lapses,
                size: fan.published,
            }),
        }
    }

    /// What there is to send to `client` now: the output waiting for it, as much as its credit
    /// allows ([`CREDIT_WINDOW`]) once it has acknowledged anything, all of it before; a frame is
    /// sent whole once any credit is left, so a client may hold up to one frame more than the
    /// window. Once the output is closed, everything still waiting, whatever the credit, so a
    /// finishing terminal's last output reaches the client before its stream ends, and then
    /// [`Delivery::Over`].
    pub fn take_output(&self, client: u64) -> Delivery {
        let mut fan = self.lock();
        let closed = fan.closed;
        let Some(index) = fan.subscribers.iter().position(|sub| sub.id == client) else {
            return Delivery::Over;
        };
        if closed {
            let sub = fan.subscribers.remove(index);
            return if sub.backlog.is_empty() {
                Delivery::Over
            } else {
                Delivery::Send(sub.backlog.into())
            };
        }
        let sub = &mut fan.subscribers[index];
        let mut frames = Vec::new();
        while !sub.acknowledging || sub.unacknowledged < CREDIT_WINDOW {
            let Some(frame) = sub.backlog.pop_front() else {
                break;
            };
            sub.backlog_bytes -= frame.bytes();
            sub.unacknowledged += frame.bytes();
            frames.push(frame);
        }
        if frames.is_empty() {
            Delivery::Wait
        } else {
            Delivery::Send(frames)
        }
    }

    /// Notes that `client` has consumed `bytes` more of what it was sent, which gives it that
    /// much credit back.
    pub fn acknowledge(&self, client: u64, bytes: u64) {
        let mut fan = self.lock();
        if let Some(sub) = fan.subscribers.iter_mut().find(|sub| sub.id == client) {
            let bytes = usize::try_from(bytes).unwrap_or(usize::MAX);
            sub.unacknowledged = sub.unacknowledged.saturating_sub(bytes);
            sub.acknowledging = true;
            sub.wake.notify_one();
        }
    }

    /// Notes that `client` was used (it sent input, or the person turned to it), which makes it
    /// the most recently active client: its size and display are applied, as
    /// [`Self::settle_activity`] does. Returns what to write to the program, as
    /// [`Self::report_display`] does.
    #[must_use = "what is returned is the program's to read, and only the caller can write it"]
    pub fn activate(
        &self,
        client: u64,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> Vec<u8> {
        let mut fan = self.lock();
        if fan.closed || !fan.subscribers.iter().any(|sub| sub.id == client) {
            return Vec::new();
        }
        // Applied even when the client was the most recently active one already: another
        // client's attach may have lapsed since, which nothing has applied yet. Nothing that is
        // already so is changed again.
        fan.activity.activate(client);
        fan.reconcile(Instant::now(), resize_pty)
    }

    /// Records the size, `rows` by `cols`, that `client` asks for, and applies it with
    /// `resize_pty` while it is the most recently active client that has asked for one; a size
    /// asked for by any other client waits until that client is the most recently active. The
    /// display is brought up to date with it, as [`Self::settle_activity`] does, both ranked at the
    /// same moment. Returns what to write to the program, as
    /// [`Self::report_display`] does. Refused once the screen is frozen.
    #[must_use = "what is returned is the program's to read, and only the caller can write it"]
    pub fn request_size(
        &self,
        client: u64,
        rows: u16,
        cols: u16,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> anyhow::Result<Vec<u8>> {
        let mut fan = self.lock();
        anyhow::ensure!(
            fan.terminal.frozen().is_none(),
            "the terminal's screen has been frozen"
        );
        if fan.closed || !fan.subscribers.iter().any(|sub| sub.id == client) {
            return Ok(Vec::new());
        }
        fan.sizes.insert(client, (rows, cols));
        Ok(fan.reconcile(Instant::now(), resize_pty))
    }

    /// Withdraws the size `client` asked for and the display it reported: it goes back to watching,
    /// taking no part in either until it asks for a size or reports a display again. The size and
    /// display of the most recently active client that has one apply in their place, as when a
    /// client leaves ([`Self::leave`]); with no client asking for a size, the terminal keeps the
    /// one it has. Returns what to write to the program, as [`Self::report_display`] does.
    #[must_use = "what is returned is the program's to read, and only the caller can write it"]
    pub fn watch(
        &self,
        client: u64,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> Vec<u8> {
        let mut fan = self.lock();
        if fan.closed || !fan.subscribers.iter().any(|sub| sub.id == client) {
            return Vec::new();
        }
        fan.sizes.remove(&client);
        fan.displays.remove(&client);
        fan.reconcile(Instant::now(), resize_pty)
    }

    /// Applies what follows the most recently active client at `now` again, together under the
    /// lock, once an attach's precedence may have lapsed ([`Answering::precedence_lapses`]): the
    /// size with `resize_pty`, and the display. Returns what to write to the program, as
    /// [`Self::report_display`] does.
    #[must_use = "what is returned is the program's to read, and only the caller can write it"]
    pub fn settle_activity(
        &self,
        now: Instant,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> Vec<u8> {
        let mut fan = self.lock();
        if fan.closed {
            return Vec::new();
        }
        fan.reconcile(now, resize_pty)
    }

    /// Records the display `client` reports, which the program's colour and size queries are
    /// answered with while it is the most recently active client that has reported one. Returns
    /// what to write to the program: that the colour scheme changed, where the colours the queries
    /// are answered with did and the program subscribed to such changes.
    #[must_use = "what is returned is the program's to read, and only the caller can write it"]
    pub fn report_display(&self, client: u64, display: DisplayFacts) -> Vec<u8> {
        let mut fan = self.lock();
        if fan.closed || !fan.subscribers.iter().any(|sub| sub.id == client) {
            return Vec::new();
        }
        fan.display_seed.record(display);
        fan.displays.insert(client, display);
        fan.apply_display(Instant::now())
    }

    /// Forgets `client`, whose connection has ended: it no longer follows the output, and
    /// neither its size nor its display counts any more. The size of the client that is the most
    /// recently active one now is applied with `resize_pty`, as [`Self::request_size`] does.
    /// Returns what to write to the program, as [`Self::report_display`] does.
    #[must_use = "what is returned is the program's to read, and only the caller can write it"]
    pub fn leave(
        &self,
        client: u64,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> Vec<u8> {
        let mut fan = self.lock();
        fan.subscribers.retain(|sub| sub.id != client);
        fan.activity.forget(client);
        if fan.closed {
            return Vec::new();
        }
        fan.sizes.remove(&client);
        fan.displays.remove(&client);
        fan.reconcile(Instant::now(), resize_pty)
    }

    /// Whether this client's answer to the output up to `offset`, `reply`, is the one written; see
    /// [`ReplyRoute::admit`].
    pub fn admit_reply(&self, client: u64, offset: u64, reply: &[u8]) -> bool {
        let mut fan = self.lock();
        let total = fan.delivered;
        let now = Instant::now();
        let admitted = fan.replies.admit(client, offset, total, now);
        if let Some(queries) = fan.queries.as_mut() {
            queries.reply(client, offset, &query_log::answers_in(reply), admitted, now);
        }
        admitted
    }

    /// Whether a client owes the program the answer to a query the parsed terminal left to the
    /// clients; see [`ReplyRoute::owed`].
    pub fn replies_owed(&self) -> bool {
        self.lock().replies.owed(Instant::now())
    }

    /// Ends every attached client's stream once the output it follows is over: what is waiting for
    /// a client is still taken ([`Self::take_output`]), and then its stream is over. Makes every
    /// later [`Self::attach`] a paint alone. Output that still arrives reaches the parsed screen
    /// and the ring alone.
    pub fn close(&self) {
        let mut fan = self.lock();
        fan.closed = true;
        for sub in &fan.subscribers {
            sub.wake.notify_one();
        }
        fan.activity = Activity::default();
        fan.sizes.clear();
        fan.displays.clear();
    }

    /// The tail of the output, at most `max_bytes` of it, from the replay ring.
    pub fn recent_output(&self, max_bytes: usize) -> Vec<u8> {
        self.lock().ring.tail(max_bytes)
    }

    pub(super) fn has_interactive_client(&self) -> bool {
        self.lock().has_interactive_client()
    }

    pub(super) fn freeze_if_unattended(&self, output: u64) -> bool {
        let mut fan = self.lock();
        fan.total == output && !fan.has_interactive_client() && fan.terminal.freeze()
    }

    /// Freezes the screen; `true` when this call is the one that froze it.
    pub fn freeze(&self) -> bool {
        self.lock().terminal.freeze()
    }

    pub fn discard_frozen(&self) {
        self.lock().terminal.discard_frozen();
    }

    pub fn frozen_output(&self) -> Option<Vec<u8>> {
        self.lock().terminal.frozen().map(<[u8]>::to_vec)
    }

    pub fn is_frozen(&self) -> bool {
        self.lock().terminal.frozen().is_some()
    }

    /// The final parsed screen, or the frozen one.
    pub fn output(&self) -> Vec<u8> {
        self.lock().terminal.output()
    }

    /// How many bytes have been pushed in all. A mark for [`Self::output_since`].
    pub fn total(&self) -> u64 {
        self.lock().total
    }

    /// The size, as rows and columns, the parsed screen was last given: the one the rule last
    /// applied ([`Self::request_size`]), or the size the terminal started at until it applied one.
    pub fn screen_size(&self) -> (u16, u16) {
        self.lock().size
    }

    pub fn has_title(&self) -> bool {
        self.lock().terminal.has_title()
    }

    pub fn bracketed_paste_on(&self) -> bool {
        self.lock().terminal.bracketed_paste_on()
    }

    pub fn screen_text(&self) -> String {
        self.lock().terminal.visible_text()
    }

    pub fn screen_text_undimmed(&self) -> String {
        self.lock().terminal.visible_text_undimmed()
    }

    pub fn screen_text_without_hint(
        &self,
        hint: Option<crate::terminal::snapshot::CursorHint>,
    ) -> String {
        self.lock().terminal.visible_text_without_hint(hint)
    }

    pub fn screen_text_inverse(&self) -> String {
        self.lock().terminal.visible_text_inverse()
    }

    /// Has [`Self::push`] hand over the title changes each chunk makes; see
    /// [`TerminalSnapshot::report_titles`].
    pub fn report_titles(&self) {
        self.lock().terminal.report_titles();
    }

    /// What was pushed after `mark`, as taken from [`Self::total`] — less of it if the ring
    /// buffer has already let some go.
    pub fn output_since(&self, mark: u64) -> Vec<u8> {
        let fan = self.lock();
        let wanted = fan.total.saturating_sub(mark);
        fan.ring.tail(usize::try_from(wanted).unwrap_or(usize::MAX))
    }

    /// Resizes the parsed screen to `rows` by `cols` once `resize_pty` has resized the PTY, both
    /// under the lock so that no chunk is parsed between the two, whichever client is the most
    /// recently active and without counting as any client's activity or changing the display: a
    /// test's resize, a repaint nudge that ends at the size it started from
    /// (`PtyCore::nudge_repaint`), or the size of a saved screen restored ([`Self::restore`]).
    /// Refused once the screen is frozen.
    pub fn resize(
        &self,
        rows: u16,
        cols: u16,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> anyhow::Result<()> {
        let mut fan = self.lock();
        anyhow::ensure!(
            fan.terminal.frozen().is_none(),
            "the terminal's screen has been frozen"
        );
        let resized = fan.resize_screen(rows, cols, resize_pty);
        fan.publish_size();
        resized
    }

    /// Takes output that is history into the replay and the parsed screen as plain output, as
    /// [`Self::push`] does, `chunk_size` bytes at a time: what it answers is dropped, and so are
    /// the moves of the program's status records and the title changes it makes. It reaches no
    /// client, since none is attached yet.
    pub fn seed(&self, output: &[u8], chunk_size: usize) {
        for chunk in output.chunks(chunk_size) {
            let _answers = self.push(chunk, |_, _| {});
        }
        self.take_program_status();
    }

    /// Takes a saved screen (see [`SavedScreen`]) in: the parsed screen is given its size, `rows`
    /// by `cols`, and then `bytes`, as [`Self::seed`] takes output in. The PTY is not resized:
    /// the caller has made sure it has that size.
    pub fn restore(&self, rows: u16, cols: u16, bytes: &[u8], chunk_size: usize) {
        if let Err(err) = self.resize(rows, cols, |_, _| Ok(())) {
            tracing::warn!(%err, "giving the parsed screen the saved screen's size failed");
        }
        self.seed(bytes, chunk_size);
    }

    /// Sets whether the parsed screen has shown something since titles were reported, for a
    /// restored one; see [`TerminalSnapshot::set_drawn`].
    pub fn set_drawn(&self, drawn: bool) {
        self.lock().terminal.set_drawn(drawn);
    }

    /// The parsed screen as the bytes that rebuild it; see [`TerminalSnapshot::save`].
    pub fn save_screen(&self) -> Option<SavedScreen> {
        self.lock().terminal.save()
    }

    /// Has [`Self::push`] take the next `rule.len` bytes in as a replayed tail: within it a query
    /// is answered, or passed to the clients to answer, only where the rule allows, and dropped
    /// otherwise; see [`ReplayRule`]. Everything else is taken in as live output. Called before the
    /// reader starts, once whatever is restored is in, so that the tail is the first output
    /// pushed.
    pub fn begin_replay(&self, rule: ReplayRule) {
        self.lock().replay = (rule.len > 0).then_some(Replay { rule, pushed: 0 });
    }

    /// Takes one chunk read from the PTY into the replay, the parsed screen and every attached
    /// client. `before_delivery` is told the new total and the title changes the chunk made on the
    /// parsed screen (none unless [`Self::report_titles`] asked for them) once the chunk is
    /// buffered and before any client is handed it, and runs outside the lock.
    ///
    /// Never waits on a client: the chunk joins each client's backlog, which its connection sends
    /// as the client's credit allows ([`Self::take_output`]). A client whose backlog grows past
    /// [`BACKLOG_CAP`] has it replaced with a fresh paint of the screen.
    ///
    /// Returns the answers to write into the program's input: those to the queries in this chunk
    /// the parsed terminal answers ([`TerminalSnapshot::take_in`]), whether any client is attached
    /// or not. The clients are handed the chunk without them, so no client answers them again; a
    /// query the parsed terminal cannot answer reaches the clients for one of them to answer.
    /// Within a replayed tail ([`Self::begin_replay`]), a query its rule does not allow does
    /// neither.
    #[must_use = "the answers are the program's to read, and only the caller can write them"]
    pub fn push(
        &self,
        data: &[u8],
        before_delivery: impl FnOnce(u64, Vec<TitleChange>),
    ) -> Vec<u8> {
        let (total, titles, delivered, end, answers) = {
            let mut fan = self.lock();
            fan.ring.push(data);
            fan.total += data.len() as u64;
            let now = Instant::now();
            let mut taken = fan.take_in(data, now);
            fan.program_status.append(&mut taken.program_status);
            let titles = fan.terminal.take_titles();
            if !taken.delivered.is_empty() {
                fan.delivered += taken.delivered.len() as u64;
                let end = fan.delivered;
                fan.replies.note_output(end, now);
                // A query the parsed terminal left to the clients is owed by one of them, while
                // any is attached to answer it.
                let left_to_clients = taken.asked.iter().any(|(_, by_daemon)| !by_daemon);
                if left_to_clients && !fan.subscribers.is_empty() {
                    fan.replies.owe(end);
                }
            }
            let (clients, end) = (fan.subscribers.len(), fan.delivered);
            if let Some(queries) = fan.queries.as_mut() {
                let (mut asked, mut answered) = (Vec::new(), Vec::new());
                for (query, by_daemon) in &taken.asked {
                    if let Some(query) = query_log::Query::of(query) {
                        asked.push(query);
                        if *by_daemon {
                            answered.push(query);
                        }
                    }
                }
                queries.note(end, &asked, clients, now);
                if !answered.is_empty() {
                    queries.reply(query_log::DAEMON, end, &answered, true, now);
                }
            }
            (
                fan.total,
                titles,
                Bytes::from(taken.delivered),
                end,
                taken.answers,
            )
        };

        before_delivery(total, titles);

        if !delivered.is_empty() {
            self.lock().deliver(&delivered, end);
        }
        answers
    }
}

impl State {
    fn has_interactive_client(&self) -> bool {
        !self.sizes.is_empty() || !self.displays.is_empty()
    }

    /// Takes `data` into the parsed terminal, which answers the queries in it, under the rule of
    /// a replayed tail for the part of it that is still within one ([`Fan::begin_replay`]): the
    /// queries there are judged, at `now`, by how old the output was where the stretch between two
    /// known ages that the query's last byte is in starts.
    fn take_in(&mut self, data: &[u8], now: Instant) -> TakenIn {
        let Some(replay) = self.replay.as_mut() else {
            return self.terminal.take_in(data);
        };
        let start = replay.pushed;
        let left = replay.rule.len - start;
        let within = data.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        let end = start + within as u64;
        let mut cuts: Vec<u64> = replay
            .rule
            .ages
            .iter()
            .map(|(from, _)| *from)
            .filter(|from| *from > start && *from < end)
            .collect();
        cuts.sort_unstable();
        cuts.dedup();
        let segments: Vec<(u64, bool)> = std::iter::once(start)
            .chain(cuts)
            .map(|from| (from, replay.rule.fresh(from, now)))
            .collect();
        let skip_device_attributes = replay.rule.skip_device_attributes;
        replay.pushed = end;
        if end >= replay.rule.len {
            self.replay = None;
        }
        let mut taken = TakenIn::default();
        for (at, &(from, fresh)) in segments.iter().enumerate() {
            let to = segments.get(at + 1).map_or(end, |next| next.0);
            let part = &data[(from - start) as usize..(to - start) as usize];
            taken.append(self.terminal.take_in_allowing(part, |query| {
                fresh && !(skip_device_attributes && *query == Query::DeviceAttributes)
            }));
        }
        if within < data.len() {
            taken.append(self.terminal.take_in(&data[within..]));
        }
        taken
    }

    /// Adds `chunk`, the output that ends at `end`, to the backlog of every client that attached
    /// before that point (a client that attached since has it in its first paint already),
    /// followed by a size published while the chunk was on its way ([`State::publish_size`]), and
    /// replaces a backlog grown past [`BACKLOG_CAP`] with a fresh paint, taken now: the chunk has
    /// been parsed, so the paint leaves the output where the backlog would have.
    fn deliver(&mut self, chunk: &Bytes, end: u64) {
        self.handed = end;
        if self.closed {
            return;
        }
        let offset = self.delivered;
        let size = self.published;
        let Self {
            subscribers,
            terminal,
            ..
        } = self;
        let mut paint: Option<Bytes> = None;
        for sub in subscribers.iter_mut().filter(|sub| sub.from < end) {
            sub.backlog_bytes += chunk.len();
            sub.backlog.push_back(Outgoing::Output(chunk.clone()));
            // A size published since the chunk was parsed, which was parsed at the size before.
            if let Some(held_back) = sub.held_back_size.take() {
                sub.backlog.push_back(Outgoing::Size(held_back));
            }
            if sub.backlog_bytes > BACKLOG_CAP {
                let paint = paint
                    .get_or_insert_with(|| Bytes::from(terminal.paint(0)))
                    .clone();
                sub.backlog.clear();
                sub.backlog_bytes = paint.len();
                sub.backlog.push_back(Outgoing::Paint {
                    offset,
                    paint,
                    size,
                });
            }
            sub.wake.notify_one();
        }
    }

    /// Has the parsed terminal answer with the display of the most recently active client at
    /// `now` that has reported one, or the terminal's seed while none has. Returns what to tell
    /// the program; see [`TerminalSnapshot::set_display`].
    fn apply_display(&mut self, now: Instant) -> Vec<u8> {
        let displays = &self.displays;
        let display = self
            .activity
            .most_recent_of(|client| displays.contains_key(&client), now)
            .and_then(|client| displays.get(&client).copied())
            .unwrap_or_else(|| self.display_seed.fallback());
        self.terminal.set_display(display)
    }

    /// Brings what follows the most recently active client at `now` up to date, both ranked at the
    /// same moment: the size with `resize_pty`, then the display, each among the clients that have
    /// reported one.
    /// A failed resize is only logged: what moved the size is a client's activity, not a request
    /// the client could be refused. Returns what to tell the program, as [`Self::apply_display`]
    /// does.
    fn reconcile(
        &mut self,
        now: Instant,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> Vec<u8> {
        if self.terminal.frozen().is_none() {
            if let Err(err) = self.resize_to_most_recent(now, resize_pty) {
                tracing::debug!(
                    %err,
                    "resizing the terminal for the most recently active client failed"
                );
            }
        }
        self.publish_size();
        self.apply_display(now)
    }

    /// Tells every attached client the terminal's size, at this point in the output, where it or
    /// whether a client holds it has changed since they were last told. A chunk parsed and not yet
    /// delivered was parsed at the size before: a client it is still to reach is told after it.
    fn publish_size(&mut self) {
        let (rows, cols) = self.size;
        let size = TermSize {
            rows,
            cols,
            held: !self.sizes.is_empty(),
        };
        if size == self.published {
            return;
        }
        self.published = size;
        if self.closed {
            return;
        }
        let in_flight = self.handed < self.delivered;
        let delivered = self.delivered;
        for sub in &mut self.subscribers {
            if in_flight && sub.from < delivered {
                sub.held_back_size = Some(size);
                continue;
            }
            sub.backlog.push_back(Outgoing::Size(size));
            sub.wake.notify_one();
        }
    }

    /// Resizes the terminal with `resize_pty` to the size the most recently active client at
    /// `now` that has asked for one asked for, unless it has that size already. While no attached
    /// client has asked for a size, the terminal keeps the one it has.
    fn resize_to_most_recent(
        &mut self,
        now: Instant,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> anyhow::Result<()> {
        let sizes = &self.sizes;
        let Some((rows, cols)) = self
            .activity
            .most_recent_of(|client| sizes.contains_key(&client), now)
            .and_then(|client| sizes.get(&client).copied())
        else {
            return Ok(());
        };
        if (rows, cols) == self.size {
            return Ok(());
        }
        self.resize_screen(rows, cols, resize_pty)
    }

    /// Resizes the PTY with `resize_pty`, then the parsed screen, so that no chunk is parsed
    /// between the two: the caller holds the fan's lock.
    fn resize_screen(
        &mut self,
        rows: u16,
        cols: u16,
        resize_pty: impl FnOnce(u16, u16) -> anyhow::Result<()>,
    ) -> anyhow::Result<()> {
        resize_pty(rows, cols)?;
        self.terminal.resize(rows, cols);
        self.size = (rows, cols);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Instant;

    use super::{
        Attached, Delivery, Fan, Outgoing, TermSize, BACKLOG_CAP, CREDIT_WINDOW, RING_CAPACITY,
    };
    use crate::protocol::TerminalAppearance;
    use crate::terminal::activity::ATTACH_CLAIM;
    use crate::terminal::display::{DisplayFacts, DisplayFallback, DisplaySeed};
    use crate::terminal::saved_screen::ReplayRule;
    use crate::terminal::snapshot::assert_same_state;
    use crate::terminal::snapshot::TerminalSnapshot;
    use crate::terminal::title::TitleChange;
    use crate::test_support::next_millisecond;

    fn push(fan: &Fan, data: &[u8]) -> Vec<u8> {
        fan.push(data, |_, _| {})
    }

    /// A client that reads everything it is sent as soon as it looks, acknowledging it at once.
    struct Reader {
        client: u64,
        received: Vec<u8>,
        /// How many fresh paints replaced output it had fallen behind on.
        paints: usize,
    }

    impl Reader {
        fn new(fan: &Fan, attached: &Attached) -> Self {
            let client = client_of(attached);
            fan.acknowledge(client, attached.opening.len() as u64);
            Self {
                client,
                received: Vec::new(),
                paints: 0,
            }
        }

        /// Takes what is waiting for the client; `false` once its stream is over.
        fn read(&mut self, fan: &Fan) -> bool {
            loop {
                match fan.take_output(self.client) {
                    Delivery::Send(frames) => {
                        for frame in frames {
                            let len = frame.bytes() as u64;
                            match frame {
                                Outgoing::Output(bytes) => self.received.extend_from_slice(&bytes),
                                Outgoing::Paint { paint, .. } => {
                                    self.paints += 1;
                                    self.received.extend_from_slice(&paint);
                                }
                                Outgoing::Size(_) => {}
                            }
                            fan.acknowledge(self.client, len);
                        }
                    }
                    Delivery::Wait => return true,
                    Delivery::Over => return false,
                }
            }
        }
    }

    /// What has reached a client so far.
    fn received(fan: &Fan, attached: &Attached) -> Vec<u8> {
        let mut reader = Reader::new(fan, attached);
        reader.read(fan);
        reader.received
    }

    /// A PTY resize for a test that does not follow the size.
    fn keep_size(_rows: u16, _cols: u16) -> anyhow::Result<()> {
        Ok(())
    }

    /// The live client's id among the attached clients.
    fn client_of(attached: &super::Attached) -> u64 {
        attached.answering.as_ref().expect("a live client").client
    }

    fn light() -> DisplayFacts {
        DisplayFacts::reported("#383a42", "#fafafa", "#101010", Some((9, 20))).expect("a display")
    }

    /// The answers to the program's colour queries and `CSI ? 996 n`, as the fan gives them.
    struct Answers {
        foreground: Vec<u8>,
        background: Vec<u8>,
        cursor: Vec<u8>,
        scheme: Vec<u8>,
    }

    fn answers(fan: &Fan) -> Answers {
        Answers {
            foreground: push(fan, b"\x1b]10;?\x07"),
            background: push(fan, b"\x1b]11;?\x07"),
            cursor: push(fan, b"\x1b]12;?\x07"),
            scheme: push(fan, b"\x1b[?996n"),
        }
    }

    const LIGHT_BACKGROUND: &[u8] = b"\x1b]11;rgb:fafa/fafa/fafa\x07";
    const DARK_BACKGROUND: &[u8] = b"\x1b]11;rgb:1e1e/1f1f/2222\x07";
    const CURSOR: &[u8] = b"\x1b]12;rgb:8080/8080/8080\x07";
    /// The answer to the query for the size of a cell: the default cell, 8 by 17.
    const DEFAULT_CELL: &[u8] = b"\x1b[6;17;8t";

    fn background(fan: &Fan) -> Vec<u8> {
        push(fan, b"\x1b]11;?\x07")
    }

    /// A terminal launched for `appearance` (none: with no appearance), sharing `shared`.
    fn launched(shared: &Arc<DisplayFallback>, appearance: Option<TerminalAppearance>) -> Fan {
        Fan::with_display(24, 80, false, DisplaySeed::new(shared.clone(), appearance))
    }

    /// Attaches a client to `fan`, which reports `display`.
    fn client_reporting(fan: &Fan, display: DisplayFacts) -> u64 {
        let client = client_of(&fan.attach(0));
        let _ = fan.report_display(client, display);
        client
    }

    fn dark() -> DisplayFacts {
        DisplayFacts::reported("#e4e4e6", "#1e1f22", "#808080", Some((11, 23))).expect("a display")
    }

    #[test]
    fn the_daemon_answers_with_nobody_attached() {
        let fan = Fan::new(24, 80, false);
        assert_eq!(push(&fan, b"\x1b[c"), b"\x1b[?6c");
        assert_eq!(push(&fan, b"ab\x1b[6n"), b"\x1b[1;3R");
        assert_eq!(push(&fan, b"\x1b[5n"), b"\x1b[0n");
        assert_eq!(push(&fan, b"\x1b]11;?\x07"), DARK_BACKGROUND);
        assert_eq!(
            fan.lock().delivered,
            2,
            "only the output that is not a query counts"
        );
    }

    #[test]
    fn with_clients_attached_each_query_is_answered_once_and_reaches_none_of_them() {
        let fan = Fan::new(24, 80, false);
        let first = fan.attach(0);
        let second = fan.attach(0);
        assert_eq!(
            push(&fan, b"x\x1b[6ny\x1b[c\x1b]10;?\x07"),
            b"\x1b[1;2R\x1b[?6c\x1b]10;rgb:e4e4/e4e4/e6e6\x07"
        );
        assert_eq!(received(&fan, &first), b"xy");
        assert_eq!(received(&fan, &second), b"xy");
        assert_eq!(push(&fan, b"\x1b[c"), b"\x1b[?6c");
        assert!(
            received(&fan, &first).is_empty(),
            "a chunk that was all queries reaches nobody"
        );
    }

    #[test]
    fn a_query_the_daemon_cannot_answer_reaches_the_clients_whose_answers_are_routed() {
        let fan = Fan::new(24, 80, false);
        assert!(!push(&fan, b"ab\x1b[6n").is_empty());
        let attached = fan.attach(0);
        let answering = attached.answering.as_ref().expect("a live client");
        assert_eq!(answering.offset, 2, "the answered query is not counted");
        let palette = b"\x1b]4;1;?\x07";
        assert!(push(&fan, palette).is_empty());
        assert_eq!(received(&fan, &attached), palette);
        let end = 2 + palette.len() as u64;
        assert!(fan.admit_reply(answering.client, end, b"\x1b]4;1;rgb:0000/0000/0000\x07"));
        assert!(
            !fan.admit_reply(answering.client, end + 1, b"x"),
            "a point past the delivered output"
        );
    }

    #[test]
    fn where_the_host_answers_the_reports_they_reach_the_clients() {
        let fan = Fan::new(24, 80, true);
        let attached = fan.attach(0);
        assert!(push(&fan, b"\x1b[c\x1b[6n").is_empty());
        assert_eq!(received(&fan, &attached), b"\x1b[c\x1b[6n");
        assert!(
            !push(&fan, b"\x1b]11;?\x07").is_empty(),
            "a colour is still answered"
        );
    }

    #[test]
    fn the_most_recently_active_client_with_a_display_decides_the_colours() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        assert_eq!(background(&fan), DARK_BACKGROUND, "the default");

        assert!(fan.report_display(first, light()).is_empty());
        assert_eq!(
            background(&fan),
            LIGHT_BACKGROUND,
            "the second client is more recent but has reported nothing"
        );
        let dark = DisplayFacts::reported("#ffffff", "#000000", "#ffffff", None).unwrap();
        assert!(fan.report_display(second, dark).is_empty());
        assert_eq!(background(&fan), b"\x1b]11;rgb:0000/0000/0000\x07");

        assert!(fan.activate(first, keep_size).is_empty());
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
        assert!(fan.leave(first, keep_size).is_empty());
        assert_eq!(background(&fan), b"\x1b]11;rgb:0000/0000/0000\x07");
        assert!(fan.leave(second, keep_size).is_empty());
        assert_eq!(
            background(&fan),
            b"\x1b]11;rgb:0000/0000/0000\x07",
            "the display last reported by any client"
        );
        assert!(
            fan.report_display(second, light()).is_empty()
                && background(&fan).ends_with(b"0000\x07"),
            "a client that left reports nothing"
        );
    }

    #[test]
    fn a_terminal_launched_for_an_appearance_answers_from_that_theme_at_the_first_query() {
        let light = launched(&Arc::default(), Some(TerminalAppearance::Light));
        let answered = answers(&light);
        assert_eq!(answered.foreground, b"\x1b]10;rgb:3838/3a3a/4242\x07");
        assert_eq!(answered.background, LIGHT_BACKGROUND);
        assert_eq!(answered.cursor, CURSOR);
        assert_eq!(answered.scheme, b"\x1b[?997;2n");

        let dark = launched(&Arc::default(), Some(TerminalAppearance::Dark));
        let answered = answers(&dark);
        assert_eq!(answered.foreground, b"\x1b]10;rgb:e4e4/e4e4/e6e6\x07");
        assert_eq!(answered.background, DARK_BACKGROUND);
        assert_eq!(answered.cursor, CURSOR);
        assert_eq!(answered.scheme, b"\x1b[?997;1n");
    }

    #[test]
    fn a_client_that_attached_without_reporting_leaves_the_launch_appearance_in_force() {
        let fan = launched(&Arc::default(), Some(TerminalAppearance::Light));
        let attached = fan.attach(0);
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
        assert!(fan.activate(client_of(&attached), keep_size).is_empty());
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
        assert_eq!(push(&fan, b"\x1b[?996n"), b"\x1b[?997;2n");
    }

    #[test]
    fn a_terminal_with_no_appearance_and_no_report_anywhere_answers_dark() {
        let fan = launched(&Arc::default(), None);
        let answered = answers(&fan);
        assert_eq!(answered.background, DARK_BACKGROUND);
        assert_eq!(answered.scheme, b"\x1b[?997;1n");
    }

    #[tokio::test]
    async fn a_terminal_created_after_a_report_on_another_terminal_answers_that_report() {
        let shared = Arc::new(DisplayFallback::default());
        let reporting = launched(&shared, None);
        client_reporting(&reporting, light());
        next_millisecond().await;

        let created = launched(&shared, None);
        let answered = answers(&created);
        assert_eq!(answered.background, LIGHT_BACKGROUND);
        assert_eq!(answered.foreground, b"\x1b]10;rgb:3838/3a3a/4242\x07");
        assert_eq!(
            answered.cursor, b"\x1b]12;rgb:1010/1010/1010\x07",
            "the reported cursor colour"
        );
        assert_eq!(answered.scheme, b"\x1b[?997;2n");
        let elsewhere = launched(&Arc::default(), None);
        assert_eq!(
            background(&elsewhere),
            DARK_BACKGROUND,
            "a report on another daemon's terminals does not reach it"
        );
    }

    #[tokio::test]
    async fn a_terminal_launched_for_an_appearance_after_a_report_answers_its_own_appearance() {
        let shared = Arc::new(DisplayFallback::default());
        client_reporting(&launched(&shared, None), dark());
        next_millisecond().await;

        let light = launched(&shared, Some(TerminalAppearance::Light));
        assert_eq!(background(&light), LIGHT_BACKGROUND);
        assert_eq!(push(&light, b"\x1b[?996n"), b"\x1b[?997;2n");
    }

    #[tokio::test]
    async fn a_later_report_on_another_terminal_overrides_the_launch_appearance_when_the_display_is_next_worked_out(
    ) {
        let shared = Arc::new(DisplayFallback::default());
        let fan = launched(&shared, Some(TerminalAppearance::Light));
        assert!(push(&fan, b"\x1b[?2031h").is_empty());
        let attached = fan.attach(0);
        assert_eq!(background(&fan), LIGHT_BACKGROUND);

        next_millisecond().await;
        client_reporting(&launched(&shared, None), dark());
        assert_eq!(
            fan.activate(client_of(&attached), keep_size),
            b"\x1b[?997;1n",
            "the program is told the scheme is dark now"
        );
        assert_eq!(background(&fan), DARK_BACKGROUND);
        assert_eq!(push(&fan, b"\x1b[?996n"), b"\x1b[?997;1n");
    }

    #[tokio::test]
    async fn a_client_that_reported_on_the_terminal_wins_over_the_fallback() {
        let shared = Arc::new(DisplayFallback::default());
        let fan = launched(&shared, Some(TerminalAppearance::Dark));
        let client = client_reporting(&fan, light());
        assert_eq!(background(&fan), LIGHT_BACKGROUND);

        next_millisecond().await;
        client_reporting(&launched(&shared, None), dark());
        assert!(fan.activate(client, keep_size).is_empty());
        assert_eq!(
            background(&fan),
            LIGHT_BACKGROUND,
            "a later report elsewhere does not override its own client's"
        );
        assert!(fan.settle_activity(Instant::now(), keep_size).is_empty());
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
    }

    #[tokio::test]
    async fn a_client_that_reported_wins_over_a_launch_appearance_newer_than_its_report() {
        let shared = Arc::new(DisplayFallback::default());
        let fan = launched(&shared, None);
        client_reporting(&fan, dark());
        next_millisecond().await;
        let _newer_launch = launched(&shared, Some(TerminalAppearance::Light));
        assert_eq!(background(&fan), DARK_BACKGROUND);
    }

    #[test]
    fn a_quiet_client_attaching_later_does_not_take_the_decision_from_a_reporting_one() {
        let fan = launched(&Arc::default(), Some(TerminalAppearance::Dark));
        client_reporting(&fan, light());
        let quiet = client_of(&fan.attach(0));
        assert!(fan.activate(quiet, keep_size).is_empty());
        assert_eq!(
            background(&fan),
            LIGHT_BACKGROUND,
            "the quiet client has no display to decide with"
        );
    }

    #[test]
    fn when_the_last_client_leaves_the_terminal_goes_back_to_the_fallback_not_to_dark() {
        let fan = Fan::new(24, 80, false);
        assert!(push(&fan, b"\x1b[?2031h").is_empty());
        let client = client_reporting(&fan, light());
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
        assert!(
            fan.leave(client, keep_size).is_empty(),
            "the daemon's last report is still light, so nothing changed"
        );
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
        assert_eq!(push(&fan, b"\x1b[?996n"), b"\x1b[?997;2n");
    }

    #[tokio::test]
    async fn on_the_last_client_leaving_a_report_made_since_on_another_terminal_decides() {
        let shared = Arc::new(DisplayFallback::default());
        let fan = launched(&shared, Some(TerminalAppearance::Dark));
        assert!(push(&fan, b"\x1b[?2031h").is_empty());
        let client = client_reporting(&fan, dark());
        next_millisecond().await;
        client_reporting(&launched(&shared, None), light());
        assert_eq!(
            background(&fan),
            DARK_BACKGROUND,
            "its client still decides"
        );

        assert_eq!(fan.leave(client, keep_size), b"\x1b[?997;2n");
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
    }

    #[tokio::test]
    async fn on_a_client_that_never_reported_leaving_the_launch_appearance_newer_than_every_report_stays(
    ) {
        let shared = Arc::new(DisplayFallback::default());
        client_reporting(&launched(&shared, None), dark());
        next_millisecond().await;
        let fan = launched(&shared, Some(TerminalAppearance::Light));
        let client = client_of(&fan.attach(0));
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
        assert!(fan.leave(client, keep_size).is_empty());
        assert_eq!(background(&fan), LIGHT_BACKGROUND);
    }

    #[tokio::test]
    async fn only_colours_are_shared_a_clients_cell_stays_its_own() {
        let shared = Arc::new(DisplayFallback::default());
        let fan = launched(&shared, None);
        let client = client_reporting(&fan, light());
        assert_eq!(
            push(&fan, b"\x1b[16t"),
            b"\x1b[6;20;9t",
            "the client's own cell while it decides"
        );
        next_millisecond().await;

        let other = launched(&shared, None);
        assert_eq!(background(&other), LIGHT_BACKGROUND);
        assert_eq!(
            push(&other, b"\x1b[16t"),
            DEFAULT_CELL,
            "the daemon-wide fallback carries no cell"
        );
        let _ = fan.leave(client, keep_size);
        assert_eq!(
            push(&fan, b"\x1b[16t"),
            DEFAULT_CELL,
            "the terminal back on the fallback uses the default cell"
        );
        let seeded = launched(&Arc::default(), Some(TerminalAppearance::Light));
        assert_eq!(push(&seeded, b"\x1b[16t"), DEFAULT_CELL);
    }

    #[test]
    fn a_program_subscribed_to_colour_scheme_updates_is_told_when_another_client_takes_over() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        assert!(push(&fan, b"\x1b[?2031h").is_empty());
        assert!(
            fan.report_display(first, DisplayFacts::default())
                .is_empty(),
            "the same colours"
        );
        assert_eq!(fan.report_display(second, light()), b"\x1b[?997;2n");
        assert_eq!(fan.activate(first, keep_size), b"\x1b[?997;1n");
        assert!(
            fan.activate(first, keep_size).is_empty(),
            "still the most recent"
        );
        assert_eq!(fan.leave(first, keep_size), b"\x1b[?997;2n");
    }

    #[test]
    fn the_most_recently_active_client_that_asked_for_a_size_decides_it() {
        let fan = Fan::new(24, 80, false);
        let resized = std::cell::RefCell::new(Vec::new());
        let resize = |rows: u16, cols: u16| {
            resized.borrow_mut().push((rows, cols));
            Ok(())
        };
        let taken = || std::mem::take(&mut *resized.borrow_mut());
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));

        fan.request_size(first, 30, 100, resize).unwrap();
        assert_eq!(
            taken(),
            [(30, 100)],
            "the second client is more recent but has asked for no size"
        );
        fan.request_size(second, 24, 80, resize).unwrap();
        assert_eq!(taken(), [(24, 80)]);
        fan.request_size(first, 40, 120, resize).unwrap();
        assert!(taken().is_empty(), "kept until the first client is active");

        assert!(fan.activate(first, resize).is_empty());
        assert_eq!(taken(), [(40, 120)], "becoming active applies its size");
        assert!(fan.activate(first, resize).is_empty());
        assert!(taken().is_empty(), "the terminal has that size already");
        assert!(fan.activate(second, resize).is_empty());
        assert_eq!(taken(), [(24, 80)]);

        assert!(fan.leave(second, resize).is_empty());
        assert_eq!(
            taken(),
            [(40, 120)],
            "the client left is followed by the one before"
        );
        fan.request_size(second, 10, 20, resize).unwrap();
        assert!(
            !fan.lock().sizes.contains_key(&second),
            "a client that left leaves no size behind"
        );
        assert!(fan.leave(first, resize).is_empty());
        assert!(
            taken().is_empty(),
            "with nobody attached the terminal keeps its size"
        );
    }

    #[test]
    fn a_client_that_attaches_and_stays_quiet_stops_deciding_once_its_claim_lapses() {
        let fan = Fan::new(24, 80, false);
        let resized = std::cell::RefCell::new(Vec::new());
        let resize = |rows: u16, cols: u16| {
            resized.borrow_mut().push((rows, cols));
            Ok(())
        };
        let first_attached = fan.attach(0);
        let first = client_of(&first_attached);
        fan.request_size(first, 40, 120, resize).unwrap();
        assert!(fan.report_display(first, light()).is_empty());
        assert!(fan.activate(first, resize).is_empty());

        let second_attached = fan.attach(0);
        let second = client_of(&second_attached);
        fan.request_size(second, 20, 50, resize).unwrap();
        let dark = DisplayFacts::reported("#ffffff", "#000000", "#ffffff", None).unwrap();
        assert!(fan.report_display(second, dark).is_empty());
        assert_eq!(background(&fan), b"\x1b]11;rgb:0000/0000/0000\x07");
        assert!(fan.settle_activity(Instant::now(), resize).is_empty());
        assert_eq!(*resized.borrow(), [(40, 120), (20, 50)], "not lapsed yet");

        assert!(fan
            .settle_activity(Instant::now() + ATTACH_CLAIM, resize)
            .is_empty());
        assert_eq!(
            *resized.borrow(),
            [(40, 120), (20, 50), (40, 120)],
            "the size goes back to the client that typed"
        );
        assert_eq!(background(&fan), LIGHT_BACKGROUND, "and so do the colours");
    }

    #[test]
    fn turning_back_to_a_client_takes_its_size_and_colours_together_and_tells_the_program_once() {
        let fan = Fan::new(24, 80, false);
        let resized = std::cell::RefCell::new(Vec::new());
        let resize = |rows: u16, cols: u16| {
            resized.borrow_mut().push((rows, cols));
            Ok(())
        };
        assert!(push(&fan, b"\x1b[?2031h").is_empty());
        let first_attached = fan.attach(0);
        let first = client_of(&first_attached);
        assert!(fan.request_size(first, 40, 120, resize).unwrap().is_empty());
        assert_eq!(fan.report_display(first, light()), b"\x1b[?997;2n");
        let second_attached = fan.attach(0);
        let second = client_of(&second_attached);
        assert!(fan.request_size(second, 20, 50, resize).unwrap().is_empty());
        assert_eq!(
            fan.report_display(second, DisplayFacts::default()),
            b"\x1b[?997;1n"
        );
        assert!(fan.activate(second, resize).is_empty());
        assert_eq!(
            std::mem::take(&mut *resized.borrow_mut()),
            [(40, 120), (20, 50)]
        );

        // No input, and no output either: the person turned back to the first client.
        assert_eq!(fan.activate(first, resize), b"\x1b[?997;2n");
        assert_eq!(*resized.borrow(), [(40, 120)], "the size with the colours");
        assert!(fan.activate(first, resize).is_empty(), "told once");
        assert_eq!(*resized.borrow(), [(40, 120)], "resized once");
    }

    #[test]
    fn being_used_never_lapses_and_without_use_the_latest_attach_stays_the_fallback() {
        let fan = Fan::new(24, 80, false);
        let resized = std::cell::RefCell::new(Vec::new());
        let resize = |rows: u16, cols: u16| {
            resized.borrow_mut().push((rows, cols));
            Ok(())
        };
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        fan.request_size(first, 40, 120, resize).unwrap();
        fan.request_size(second, 20, 50, resize).unwrap();
        assert_eq!(*resized.borrow(), [(40, 120), (20, 50)]);
        let much_later = Instant::now() + 10 * ATTACH_CLAIM;
        assert!(fan.settle_activity(much_later, resize).is_empty());
        assert_eq!(
            *resized.borrow(),
            [(40, 120), (20, 50)],
            "neither was used, so the latest attach keeps the size"
        );

        assert!(fan.activate(first, resize).is_empty());
        let third_attached = fan.attach(0);
        let third = client_of(&third_attached);
        fan.request_size(third, 10, 30, resize).unwrap();
        assert!(fan.settle_activity(much_later, resize).is_empty());
        assert_eq!(
            *resized.borrow(),
            [(40, 120), (20, 50), (40, 120), (10, 30), (40, 120)],
            "the activation outlasts the attach after it"
        );
    }

    #[test]
    fn the_precedence_of_an_attach_lapses_at_one_deadline_taken_when_it_attached() {
        let fan = Fan::new(24, 80, false);
        let before = Instant::now();
        let attached = fan.attach(0);
        let after = Instant::now();
        let lapses = attached
            .answering
            .as_ref()
            .expect("a live client")
            .precedence_lapses;
        assert!(before + ATTACH_CLAIM <= lapses && lapses <= after + ATTACH_CLAIM);
    }

    #[test]
    fn a_frozen_screen_refuses_sizes_and_keeps_its_own() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        fan.request_size(first, 30, 100, keep_size).unwrap();
        fan.request_size(second, 20, 50, keep_size).unwrap();
        assert!(fan.freeze());

        let resize =
            |_: u16, _: u16| -> anyhow::Result<()> { panic!("a frozen screen is resized") };
        let refused = fan
            .request_size(second, 40, 120, resize)
            .expect_err("a size asked for once the screen is frozen");
        assert_eq!(refused.to_string(), "the terminal's screen has been frozen");
        assert!(
            fan.activate(first, resize).is_empty(),
            "the first client's size is not applied"
        );
    }

    /// What reached a client, in order: output and the size events between it.
    #[derive(Debug, PartialEq)]
    enum Seen {
        Output(Vec<u8>),
        Size(TermSize),
    }

    /// Takes everything waiting for `client`, without acknowledging any of it.
    fn seen(fan: &Fan, client: u64) -> Vec<Seen> {
        let mut all = Vec::new();
        while let Delivery::Send(frames) = fan.take_output(client) {
            for frame in frames {
                all.push(match frame {
                    Outgoing::Output(bytes) => Seen::Output(bytes.to_vec()),
                    Outgoing::Size(size) => Seen::Size(size),
                    Outgoing::Paint { .. } => panic!("a paint in place of output"),
                });
            }
        }
        all
    }

    fn size(rows: u16, cols: u16, held: bool) -> TermSize {
        TermSize { rows, cols, held }
    }

    /// A PTY resize that fails the test: the size must not be touched.
    fn no_resize(_: u16, _: u16) -> anyhow::Result<()> {
        panic!("the terminal was resized")
    }

    #[test]
    fn an_attach_is_told_the_size_and_whether_a_client_holds_it() {
        let fan = Fan::new(24, 80, false);
        let first = fan.attach(0);
        assert_eq!(
            first.answering.as_ref().expect("a live client").size,
            size(24, 80, false)
        );

        let _ = fan
            .request_size(client_of(&first), 30, 100, keep_size)
            .unwrap();
        let second = fan.attach(0);
        assert_eq!(
            second.answering.as_ref().expect("a live client").size,
            size(30, 100, true),
            "the size at the point of the paint, and that a client holds it"
        );
        let _ = fan.leave(client_of(&first), keep_size);
        let third = fan.attach(0);
        assert_eq!(
            third.answering.as_ref().expect("a live client").size,
            size(30, 100, false),
            "the holder left: the size stays, held no more"
        );
    }

    #[test]
    fn a_size_change_reaches_every_client_at_its_place_in_the_output() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        let _ = push(&fan, b"before");
        let _ = fan.request_size(first, 30, 100, keep_size).unwrap();
        let _ = push(&fan, b"after");

        let expected = vec![
            Seen::Output(b"before".to_vec()),
            Seen::Size(size(30, 100, true)),
            Seen::Output(b"after".to_vec()),
        ];
        assert_eq!(seen(&fan, first), expected);
        assert_eq!(seen(&fan, second), expected);
    }

    #[test]
    fn a_change_of_whether_a_client_holds_the_size_is_sent_with_the_size_unchanged() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));

        let _ = fan.request_size(first, 24, 80, no_resize).unwrap();
        assert_eq!(seen(&fan, first), [Seen::Size(size(24, 80, true))]);
        assert_eq!(seen(&fan, second), [Seen::Size(size(24, 80, true))]);

        let _ = fan.watch(first, no_resize);
        assert_eq!(seen(&fan, second), [Seen::Size(size(24, 80, false))]);
        let _ = fan.request_size(first, 24, 80, no_resize).unwrap();
        let _ = fan.leave(first, no_resize);
        assert_eq!(
            seen(&fan, second),
            [
                Seen::Size(size(24, 80, true)),
                Seen::Size(size(24, 80, false))
            ],
            "the only holder leaving"
        );
    }

    #[test]
    fn nothing_is_sent_while_neither_the_size_nor_whether_it_is_held_changes() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        let _ = fan.request_size(first, 30, 100, keep_size).unwrap();
        let _ = seen(&fan, first);
        let _ = seen(&fan, second);

        let _ = fan.request_size(first, 30, 100, no_resize).unwrap();
        let _ = fan.activate(first, no_resize);
        let _ = fan.activate(second, no_resize);
        let _ = fan.report_display(second, light());
        let _ = fan.settle_activity(Instant::now() + 10 * ATTACH_CLAIM, no_resize);
        let _ = fan.watch(second, no_resize);
        let _ = fan.leave(second, no_resize);
        assert!(seen(&fan, first).is_empty());
        assert!(seen(&fan, second).is_empty());
    }

    #[test]
    fn a_second_holder_that_leaves_keeps_the_size_held_and_follows_the_first() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        let _ = fan.request_size(first, 30, 100, keep_size).unwrap();
        let _ = fan.request_size(second, 20, 50, keep_size).unwrap();
        let _ = seen(&fan, first);
        let _ = fan.leave(second, keep_size);
        assert_eq!(seen(&fan, first), [Seen::Size(size(30, 100, true))]);
    }

    #[test]
    fn a_watcher_takes_no_part_in_the_size_by_attaching_or_being_used() {
        let fan = Fan::new(24, 80, false);
        let holder_attached = fan.attach(0);
        let holder = client_of(&holder_attached);
        let _ = fan.request_size(holder, 30, 100, keep_size).unwrap();
        let _ = fan.activate(holder, no_resize);

        // Within the attach's precedence, the watcher is the most recently active client.
        let watcher_attached = fan.attach(0);
        let watcher = client_of(&watcher_attached);
        assert_eq!(
            watcher_attached.answering.as_ref().unwrap().size,
            size(30, 100, true)
        );
        let _ = fan.activate(watcher, no_resize);
        let _ = fan.settle_activity(Instant::now(), no_resize);
        let _ = fan.settle_activity(Instant::now() + 10 * ATTACH_CLAIM, no_resize);
        let _ = fan.activate(holder, no_resize);
        let _ = fan.activate(watcher, no_resize);
        assert_eq!(
            seen(&fan, holder),
            [Seen::Size(size(30, 100, true))],
            "told once, of the holder's own size, and nothing after"
        );
        assert_eq!(seen(&fan, watcher), []);
    }

    #[test]
    fn a_watcher_alone_leaves_the_terminal_the_size_it_has() {
        let fan = Fan::new(24, 80, false);
        let attached = fan.attach(0);
        let watcher = client_of(&attached);
        let _ = fan.activate(watcher, no_resize);
        let _ = fan.settle_activity(Instant::now() + 10 * ATTACH_CLAIM, no_resize);
        assert!(seen(&fan, watcher).is_empty());
        assert_eq!(
            fan.attach(0).answering.unwrap().size,
            size(24, 80, false),
            "no client has asked for a size"
        );
    }

    #[test]
    fn a_watcher_takes_the_terminal_over_by_asking_for_a_size_and_becoming_active() {
        let fan = Fan::new(24, 80, false);
        let resized = std::cell::RefCell::new(Vec::new());
        let resize = |rows: u16, cols: u16| {
            resized.borrow_mut().push((rows, cols));
            Ok(())
        };
        let taken = || std::mem::take(&mut *resized.borrow_mut());
        let (holder_attached, watcher_attached) = (fan.attach(0), fan.attach(0));
        let (holder, watcher) = (client_of(&holder_attached), client_of(&watcher_attached));
        let _ = fan.request_size(holder, 30, 100, resize).unwrap();
        let _ = fan.activate(holder, resize);
        assert_eq!(taken(), [(30, 100)]);
        let _ = seen(&fan, holder);
        let _ = seen(&fan, watcher);

        let _ = fan.request_size(watcher, 20, 50, resize).unwrap();
        assert!(
            taken().is_empty(),
            "the holder was used last, so a size alone is only kept"
        );
        assert!(seen(&fan, holder).is_empty());
        let _ = fan.activate(watcher, resize);
        assert_eq!(taken(), [(20, 50)]);
        let expected = [Seen::Size(size(20, 50, true))];
        assert_eq!(seen(&fan, holder), expected);
        assert_eq!(seen(&fan, watcher), expected);

        let _ = fan.activate(holder, resize);
        assert_eq!(taken(), [(30, 100)], "its size counts as any client's does");
    }

    #[test]
    fn watching_gives_the_size_to_the_next_most_recently_active_client_that_has_one() {
        let fan = Fan::new(24, 80, false);
        let resized = std::cell::RefCell::new(Vec::new());
        let resize = |rows: u16, cols: u16| {
            resized.borrow_mut().push((rows, cols));
            Ok(())
        };
        let taken = || std::mem::take(&mut *resized.borrow_mut());
        let attached: Vec<_> = (0..3).map(|_| fan.attach(0)).collect();
        let (first, second, third) = (
            client_of(&attached[0]),
            client_of(&attached[1]),
            client_of(&attached[2]),
        );
        let _ = fan.request_size(first, 30, 100, resize).unwrap();
        let _ = fan.request_size(second, 20, 50, resize).unwrap();
        assert_eq!(taken(), [(30, 100), (20, 50)]);
        let _ = seen(&fan, third);

        let _ = fan.watch(third, resize);
        assert!(
            taken().is_empty() && seen(&fan, third).is_empty(),
            "a client that asked for nothing watches already"
        );
        let _ = fan.watch(second, resize);
        assert_eq!(taken(), [(30, 100)]);
        assert_eq!(seen(&fan, third), [Seen::Size(size(30, 100, true))]);
        assert_eq!(
            fan.attach(0).answering.unwrap().size,
            size(30, 100, true),
            "the one that is left holds it"
        );

        let _ = fan.watch(first, resize);
        assert!(taken().is_empty(), "no client asks for a size: it is kept");
        assert_eq!(seen(&fan, third), [Seen::Size(size(30, 100, false))]);
        let _ = fan.watch(first, resize);
        assert!(seen(&fan, third).is_empty());
    }

    #[test]
    fn watching_by_a_client_that_is_not_attached_changes_nothing() {
        let fan = Fan::new(24, 80, false);
        let attached = fan.attach(0);
        let client = client_of(&attached);
        let _ = fan.request_size(client, 30, 100, keep_size).unwrap();
        let _ = seen(&fan, client);
        assert!(fan.watch(client + 100, no_resize).is_empty());
        assert!(seen(&fan, client).is_empty());
        let _ = fan.leave(client, keep_size);
        assert!(fan.watch(client, no_resize).is_empty());
    }

    #[test]
    fn watching_takes_back_the_display_that_answered_the_programs_queries() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        let _ = fan.report_display(first, light());
        let black = DisplayFacts::reported("#ffffff", "#000000", "#ffffff", None).unwrap();
        let _ = fan.report_display(second, black);
        assert_eq!(background(&fan), b"\x1b]11;rgb:0000/0000/0000\x07");

        let _ = fan.watch(second, keep_size);
        assert_eq!(
            background(&fan),
            LIGHT_BACKGROUND,
            "the next client's display answers"
        );
    }

    #[test]
    fn a_fresh_paint_in_place_of_a_discarded_backlog_carries_the_current_size() {
        let fan = Fan::new(24, 80, false);
        let stalled = fan.attach(100);
        let stalled_client = client_of(&stalled);
        let reading = fan.attach(100);
        let mut reader = Reader::new(&fan, &reading);
        let _ = fan
            .request_size(client_of(&reading), 30, 100, keep_size)
            .unwrap();
        let mut pushed = 0;
        let mut i = 0;
        while pushed < 2 * BACKLOG_CAP {
            let chunk = line(i);
            let _ = push(&fan, &chunk);
            pushed += chunk.len();
            reader.read(&fan);
            i += 1;
        }
        // A change after the paint was queued reaches the client behind it.
        let _ = fan
            .request_size(client_of(&reading), 40, 120, keep_size)
            .unwrap();

        let mut frames = Vec::new();
        while let Delivery::Send(more) = fan.take_output(stalled_client) {
            fan.acknowledge(
                stalled_client,
                more.iter().map(Outgoing::bytes).sum::<usize>() as u64,
            );
            frames.extend(more);
        }
        let Some(Outgoing::Paint { size: painted, .. }) = frames.first() else {
            panic!("the stalled client is not sent a paint first: {frames:?}");
        };
        assert_eq!(
            *painted,
            size(30, 100, true),
            "the size queued behind the output the paint replaced was discarded with it"
        );
        let sizes: Vec<_> = frames
            .iter()
            .filter_map(|frame| match frame {
                Outgoing::Size(size) => Some(*size),
                _ => None,
            })
            .collect();
        assert_eq!(sizes, [size(40, 120, true)]);
        assert!(matches!(frames.last(), Some(Outgoing::Size(_))));
    }

    #[test]
    fn a_size_published_while_a_chunk_is_being_handed_over_follows_that_chunk() {
        let fan = Fan::new(24, 80, false);
        let (first_attached, second_attached) = (fan.attach(0), fan.attach(0));
        let (first, second) = (client_of(&first_attached), client_of(&second_attached));
        let _ = fan.push(b"parsed at the old size", |_, _| {
            let _ = fan.request_size(first, 30, 100, keep_size).unwrap();
        });
        let _ = push(&fan, b"next");

        let expected = vec![
            Seen::Output(b"parsed at the old size".to_vec()),
            Seen::Size(size(30, 100, true)),
            Seen::Output(b"next".to_vec()),
        ];
        assert_eq!(seen(&fan, first), expected);
        assert_eq!(seen(&fan, second), expected);
    }

    #[test]
    fn several_sizes_published_while_a_chunk_is_being_handed_over_all_come_after_it() {
        let fan = Fan::new(24, 80, false);
        let attached = fan.attach(0);
        let client = client_of(&attached);
        let _ = fan.push(b"chunk", |_, _| {
            let _ = fan.request_size(client, 30, 100, keep_size).unwrap();
            let _ = fan.request_size(client, 40, 120, keep_size).unwrap();
        });
        let frames = seen(&fan, client);
        assert_eq!(frames.first(), Some(&Seen::Output(b"chunk".to_vec())));
        assert!(
            frames[1..]
                .iter()
                .all(|frame| matches!(frame, Seen::Size(_))),
            "{frames:?}"
        );
        assert_eq!(
            frames.last(),
            Some(&Seen::Size(size(40, 120, true))),
            "the client ends on the size the terminal has"
        );
    }

    #[test]
    fn a_client_attached_while_a_chunk_is_being_handed_over_has_it_in_its_paint_and_is_told_a_size_at_once(
    ) {
        let fan = Fan::new(24, 80, false);
        let early_attached = fan.attach(0);
        let early = client_of(&early_attached);
        let late = std::cell::RefCell::new(None);
        let _ = fan.push(b"in the paint", |_, _| {
            let attached = fan.attach(0);
            let _ = fan.request_size(early, 30, 100, keep_size).unwrap();
            *late.borrow_mut() = Some(attached);
        });
        let late = late.into_inner().unwrap();
        let late_client = client_of(&late);

        let mut shown = TerminalSnapshot::new(24, 80);
        shown.process(&late.opening);
        assert!(shown.visible_text().contains("in the paint"));
        assert_eq!(
            late.answering.as_ref().unwrap().size,
            size(24, 80, false),
            "the size its paint was taken at"
        );
        assert_eq!(
            seen(&fan, late_client),
            [Seen::Size(size(30, 100, true))],
            "the chunk is not sent again, and the size is not held back behind it"
        );
        assert_eq!(
            seen(&fan, early),
            [
                Seen::Output(b"in the paint".to_vec()),
                Seen::Size(size(30, 100, true))
            ]
        );
    }

    #[test]
    fn a_chunk_that_overflows_the_backlog_into_a_paint_carries_the_size_published_while_it_was_handed_over(
    ) {
        let fan = Fan::new(24, 80, false);
        let stalled_attached = fan.attach(0);
        let stalled = client_of(&stalled_attached);
        let holder_attached = fan.attach(0);
        let holder = client_of(&holder_attached);
        let chunk = vec![b'x'; BACKLOG_CAP + 1];
        let _ = fan.push(&chunk, |_, _| {
            let _ = fan.request_size(holder, 30, 100, keep_size).unwrap();
        });

        let mut frames = Vec::new();
        while let Delivery::Send(more) = fan.take_output(stalled) {
            frames.extend(more);
        }
        let [Outgoing::Paint { size: painted, .. }] = frames.as_slice() else {
            panic!("a paint alone, with no separate size behind it: {frames:?}");
        };
        assert_eq!(*painted, size(30, 100, true));
    }

    #[test]
    fn a_size_event_is_no_output_and_is_not_counted_against_the_credit() {
        assert_eq!(Outgoing::Size(size(24, 80, true)).bytes(), 0);

        let fan = Fan::new(24, 80, false);
        let attached = fan.attach(0);
        let client = client_of(&attached);
        fan.acknowledge(client, attached.opening.len() as u64);
        let unacknowledged = |fan: &Fan| {
            fan.lock()
                .subscribers
                .iter()
                .find(|sub| sub.id == client)
                .map(|sub| sub.unacknowledged)
                .unwrap()
        };
        let before = unacknowledged(&fan);
        for cols in 2..400 {
            let _ = fan.request_size(client, 24, cols, keep_size).unwrap();
        }
        let Delivery::Send(frames) = fan.take_output(client) else {
            panic!("size events wait for a client with credit");
        };
        assert_eq!(frames.len(), 398);
        assert!(frames
            .iter()
            .all(|frame| matches!(frame, Outgoing::Size(_))));
        assert_eq!(unacknowledged(&fan), before);
    }

    #[test]
    fn logging_the_queries_records_the_daemons_answers() {
        let fan = Fan::new(24, 80, false);
        fan.log_queries("t".into());
        assert_eq!(push(&fan, b"\x1b[c\x1b[6n"), b"\x1b[?6c\x1b[1;1R");
        assert!(fan
            .lock()
            .queries
            .as_ref()
            .expect("logging")
            .waiting()
            .is_empty());

        let fan = Fan::new(24, 80, true);
        fan.log_queries("t".into());
        let mut attached = fan.attach(0);
        let answering = attached.answering.take().expect("a live client");
        assert!(push(&fan, b"\x1b[6n").is_empty());
        assert_eq!(fan.lock().queries.as_ref().unwrap().waiting().len(), 1);
        assert!(fan.admit_reply(answering.client, 4, b"\x1b[1;1R"));
        assert!(fan.lock().queries.as_ref().unwrap().waiting().is_empty());
    }

    /// A query left to the clients is owed while one is attached to answer it, until one does;
    /// with none attached, nobody owes it.
    #[test]
    fn a_query_left_to_the_clients_is_owed_until_one_answers() {
        let fan = Fan::new(24, 80, true);
        assert!(push(&fan, b"\x1b[6n").is_empty());
        assert!(!fan.replies_owed(), "owed with no client attached");
        let mut attached = fan.attach(0);
        let answering = attached.answering.take().expect("a live client");
        assert!(push(&fan, b"\x1b[6n").is_empty());
        assert!(fan.replies_owed());
        assert!(fan.admit_reply(answering.client, 8, b"\x1b[1;1R"));
        assert!(!fan.replies_owed());
    }

    /// A styled line on the normal screen, with an application cursor mode change now and then.
    fn line(i: usize) -> Vec<u8> {
        let mode = if i.is_multiple_of(7) {
            "\x1b[?1h"
        } else {
            "\x1b[?1l"
        };
        let pad = "x".repeat(i % 90);
        format!("{mode}\x1b[3{}mline {i:07} {pad}\x1b[0m\r\n", i % 8).into_bytes()
    }

    /// Entering the alternate screen with mouse reporting, bracketed paste and a hidden cursor.
    const ENTER_ALTERNATE: &[u8] = b"\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2004h\x1b[?25l";
    const LEAVE_ALTERNATE: &[u8] = b"\x1b[?1049l\x1b[?1002l\x1b[?1006l\x1b[?2004l\x1b[?25h";

    /// A full-screen redraw on the alternate screen.
    fn frame(i: usize) -> Vec<u8> {
        let mut chunk = String::from("\x1b[H\x1b[2J");
        for row in 1..=24 {
            chunk.push_str(&format!(
                "\x1b[{row};3H\x1b[7;9{}mframe {i} row {row}\x1b[0m",
                row % 8
            ));
        }
        chunk.push_str("\x1b[12;10H");
        chunk.into_bytes()
    }

    /// Reads what the client is sent on a thread of its own until its stream is over.
    fn drain(fan: Arc<Fan>, attached: &Attached) -> std::thread::JoinHandle<Reader> {
        let mut reader = Reader::new(&fan, attached);
        std::thread::spawn(move || {
            while reader.read(&fan) {
                std::thread::sleep(std::time::Duration::from_micros(100));
            }
            reader
        })
    }

    fn client_terminal(opening: &[u8], live: &[u8]) -> TerminalSnapshot {
        let mut terminal = TerminalSnapshot::new(24, 80);
        terminal.process(opening);
        terminal.process(live);
        terminal
    }

    /// A client attaching while output goes on, after well over the ring's size of it with
    /// alternate-screen stretches and mode changes, ends up in the state of a client attached
    /// throughout, scrollback included. What is written after the attach stays well within the
    /// scrollback, so the rows of the first paint and the point the live output takes over are
    /// among the rows compared, and a byte lost or repeated there would show.
    #[test]
    fn a_client_attaching_after_heavy_output_shows_what_a_client_attached_throughout_shows() {
        for on_alternate in [false, true] {
            let fan = Arc::new(Fan::new(24, 80, false));
            let throughout = fan.attach(10_000);
            // Read after every chunk, so it never falls behind however busy the machine is, and
            // so is sent every byte rather than a fresh paint.
            let mut throughout_reader = Reader::new(&fan, &throughout);

            let mut i = 0;
            while fan.total() < 2 * RING_CAPACITY as u64 {
                let chunk = if i % 500 == 499 {
                    [ENTER_ALTERNATE, &frame(i), LEAVE_ALTERNATE].concat()
                } else {
                    line(i)
                };
                let _ = push(&fan, &chunk);
                throughout_reader.read(&fan);
                i += 1;
            }
            if on_alternate {
                let _ = push(&fan, &[ENTER_ALTERNATE, &frame(i)].concat());
                throughout_reader.read(&fan);
            }
            // The program's own output in the mode it is in: lines on the normal screen, redraws
            // on the alternate one, which a client attaching then is painted on.
            let output = move |n: usize| if on_alternate { frame(n) } else { line(n) };

            // The pusher writes until the late client has attached, and some more after.
            let attached = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (started, attach_now) = std::sync::mpsc::channel();
            let pusher = {
                let (fan, attached) = (fan.clone(), attached.clone());
                let mut reader = throughout_reader;
                std::thread::spawn(move || {
                    let mut push = |data: &[u8]| {
                        let _ = fan.push(data, |_, _| {});
                        reader.read(&fan);
                    };
                    started.send(()).expect("the test waits");
                    let mut n = i;
                    let deadline = Instant::now() + std::time::Duration::from_secs(30);
                    while !attached.load(std::sync::atomic::Ordering::SeqCst)
                        && Instant::now() < deadline
                    {
                        push(&output(n));
                        n += 1;
                        // Leaves the lock to the attach.
                        std::thread::yield_now();
                    }
                    let seen = attached.load(std::sync::atomic::Ordering::SeqCst);
                    for n in n..n + 200 {
                        push(&output(n));
                    }
                    if !on_alternate {
                        push(&[ENTER_ALTERNATE, &frame(n)].concat());
                        for n in n..n + 50 {
                            push(&frame(n));
                        }
                        push(LEAVE_ALTERNATE);
                        for n in n..n + 100 {
                            push(&line(n));
                        }
                    }
                    (seen, reader)
                })
            };
            attach_now.recv().expect("the pusher starts");
            let late = fan.attach(10_000);
            attached.store(true, std::sync::atomic::Ordering::SeqCst);
            let late_reader = drain(fan.clone(), &late);
            let (seen, mut throughout_reader) = pusher.join().expect("the pusher");
            assert!(seen, "the late client attached while the output went on");
            fan.close();
            while throughout_reader.read(&fan) {}
            let late_reader = late_reader.join().unwrap();
            assert_eq!(
                (throughout_reader.paints, late_reader.paints),
                (0, 0),
                "neither client fell behind"
            );

            let throughout = client_terminal(&throughout.opening, &throughout_reader.received);
            let late = client_terminal(&late.opening, &late_reader.received);
            assert_same_state(&late, &throughout);
            assert_same_state(&late, &fan.lock().terminal);
        }
    }

    /// The size of the output a client has been sent, from what [`Fan::take_output`] returned.
    fn sent(delivery: &Delivery) -> usize {
        match delivery {
            Delivery::Send(frames) => frames.iter().map(Outgoing::bytes).sum(),
            Delivery::Wait | Delivery::Over => 0,
        }
    }

    #[test]
    fn a_client_is_sent_no_more_than_its_credit_until_it_acknowledges() {
        let fan = Fan::new(24, 80, false);
        let attached = fan.attach(0);
        let client = client_of(&attached);
        let opening = attached.opening.len();
        let chunk = vec![b'x'; 64 * 1024];
        let _ = push(&fan, &chunk);
        let _ = push(&fan, &chunk);
        assert_eq!(
            sent(&fan.take_output(client)),
            2 * chunk.len(),
            "a client that has acknowledged nothing yet is not held back"
        );
        fan.acknowledge(client, 2 * chunk.len() as u64);
        for _ in 0..(2 * CREDIT_WINDOW / chunk.len()) {
            let _ = push(&fan, &chunk);
        }

        let first = sent(&fan.take_output(client));
        assert!(
            opening + first >= CREDIT_WINDOW && opening + first - chunk.len() < CREDIT_WINDOW,
            "sent until the window is used up, the paint included: {opening} + {first}"
        );
        assert!(matches!(fan.take_output(client), Delivery::Wait));

        fan.acknowledge(client, chunk.len() as u64);
        assert_eq!(
            sent(&fan.take_output(client)),
            chunk.len(),
            "an acknowledgement lets as much through again"
        );
        fan.acknowledge(client, u64::MAX);
        let rest = sent(&fan.take_output(client));
        assert_eq!(first + chunk.len() + rest, 2 * CREDIT_WINDOW);
        assert!(matches!(fan.take_output(client), Delivery::Wait));
    }

    /// The completion criterion of the stream's flow control: a client that stops reading while
    /// the program floods output stays attached, is sent a fresh paint of the screen in place of
    /// the backlog when it reads again, and holds the other client up in nothing.
    #[test]
    fn a_client_that_falls_past_the_cap_gets_a_fresh_paint_and_the_others_every_byte() {
        let fan = Fan::new(24, 80, false);
        let stalled = fan.attach(100);
        let stalled_client = client_of(&stalled);
        let reading = fan.attach(100);
        let mut reader = Reader::new(&fan, &reading);
        let mut pushed = Vec::new();
        let mut i = 0;
        while pushed.len() < 2 * BACKLOG_CAP {
            let chunk = line(i);
            let _ = push(&fan, &chunk);
            pushed.extend_from_slice(&chunk);
            reader.read(&fan);
            let waiting = fan
                .lock()
                .subscribers
                .iter()
                .find(|sub| sub.id == stalled_client)
                .map(|sub| sub.backlog_bytes)
                .expect("the stalled client stays attached");
            assert!(waiting <= BACKLOG_CAP, "{waiting} bytes wait for it");
            i += 1;
        }
        assert_eq!(reader.paints, 0);
        assert_eq!(
            reader.received, pushed,
            "the reading client is sent every byte"
        );
        let reading = client_terminal(&reading.opening, &reader.received);
        assert_same_state(&reading, &fan.lock().terminal);

        // Reads again, acknowledging what it is sent as it goes.
        let mut resumed = Vec::new();
        while let Delivery::Send(frames) = fan.take_output(stalled_client) {
            fan.acknowledge(
                stalled_client,
                frames.iter().map(Outgoing::bytes).sum::<usize>() as u64,
            );
            resumed.extend(frames);
        }
        let Some(Outgoing::Paint { offset, paint, .. }) = resumed.first() else {
            panic!("the resumed client is not sent a paint first: {resumed:?}");
        };
        assert_eq!(
            *offset,
            fan.lock().delivered - resumed[1..].iter().map(|f| f.bytes() as u64).sum::<u64>(),
            "the paint leaves the output where the output after it takes over"
        );
        let mut shown = TerminalSnapshot::new(24, 80);
        shown.process(paint);
        for frame in &resumed[1..] {
            let Outgoing::Output(bytes) = frame else {
                panic!("a second paint queued behind the first");
            };
            shown.process(bytes);
        }
        assert_eq!(shown.visible_text(), fan.lock().terminal.visible_text());
        assert!(
            paint.len() + resumed[1..].iter().map(Outgoing::bytes).sum::<usize>() <= BACKLOG_CAP,
            "the backlog was discarded rather than sent"
        );
    }

    #[test]
    fn a_closed_fan_hands_over_what_waits_whatever_the_credit_and_then_ends_the_stream() {
        let fan = Fan::new(24, 80, false);
        let attached = fan.attach(0);
        let client = client_of(&attached);
        let chunk = vec![b'y'; 64 * 1024];
        let pushes = 2 * CREDIT_WINDOW / chunk.len();
        fan.acknowledge(client, 0);
        for _ in 0..pushes {
            let _ = push(&fan, &chunk);
        }
        let first = sent(&fan.take_output(client));
        fan.close();
        let _ = push(&fan, b"after the close");
        let rest = sent(&fan.take_output(client));
        assert_eq!(
            first + rest,
            pushes * chunk.len(),
            "the last output reaches the client, and nothing after the close does"
        );
        assert!(matches!(fan.take_output(client), Delivery::Over));
    }

    /// A terminal as an agent session's is on a host that renders: it keeps the program's status
    /// reports and reports title changes.
    fn session_terminal(rows: u16, cols: u16) -> Fan {
        let fan = Fan::new(rows, cols, false);
        fan.keep_program_status();
        fan.report_titles();
        fan
    }

    /// Pushes `data`, returning the answers and the title changes it made.
    fn push_titled(fan: &Fan, data: &[u8]) -> (Vec<u8>, Vec<TitleChange>) {
        let mut titles = Vec::new();
        let answers = fan.push(data, |_, changes| titles = changes);
        (answers, titles)
    }

    /// A screen saved wherever the output was cut, sequences, UTF-8 characters and queries cut
    /// short included, and restored into a fresh terminal, takes the rest of the output as the
    /// original does: the same state, scrollback, status records and colour scheme updates
    /// included, the same answers, the same status moves and the same title changes.
    #[test]
    fn a_restored_screen_goes_on_from_wherever_the_output_was_cut_as_the_original_does() {
        let output = [
            &b"\x1b]7501;state=working:app=x\x07line one\r\nline two\r\n"[..],
            "wide \u{754c} caf\u{e9}\r\n".as_bytes(),
            b"\x1b[1;31mred\x1b[0m \x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\\r\n",
            b"\x1b[?2031h\x1bPq#0;2;0;0;0#0~~\x1b\\\x1b_Gf=24;AAAA\x1b\\",
            b"\x1b]7501;state=blocked:id=a:kind=question\x1b\\\x1b[6n",
            b"more\r\nlines\r\nscroll\r\ninto\r\nthe\r\nscrollback\r\n",
            b"\x1b]0;a title\x07\x1b[2;5r\x1b[3;1H\x1b[?1h\x1b[5 q",
            b"\x1b[3\n\r1m after a control \x1b]11;?\x07\x1b7\x1b[1;1H\x1b8",
            b"\x1b[r\x1b[H\x1b[2J\x1b[3J\x1b]2;after the clear\x07",
            b"drawn again \x1b]7501;state=idle\x07\x1b[?2031$p\x1b[c",
        ]
        .concat();
        for at in 0..=output.len() {
            let (head, tail) = output.split_at(at);
            let original = session_terminal(6, 20);
            let _ = push(&original, head);
            let _ = original.take_program_status();
            let saved = original.save_screen().expect("nothing too long to keep");
            assert_eq!((saved.rows, saved.cols, saved.inexact), (6, 20, false));

            let restored = session_terminal(4, 10);
            restored.set_drawn(saved.drawn);
            restored.restore(saved.rows, saved.cols, &saved.bytes, 8 * 1024);
            assert!(restored.take_program_status().is_empty());
            let context = format!("cut before {:?}", String::from_utf8_lossy(tail));
            assert_eq!(
                push_titled(&restored, tail),
                push_titled(&original, tail),
                "{context}"
            );
            assert_eq!(
                restored.take_program_status(),
                original.take_program_status(),
                "{context}"
            );
            let (restored, original) = (restored.lock(), original.lock());
            assert_same_state(&restored.terminal, &original.terminal);
            assert_eq!(
                restored.terminal.program_status_reports(),
                original.terminal.program_status_reports(),
                "{context}"
            );
        }
    }

    #[test]
    fn a_screen_in_the_middle_of_a_sequence_too_long_to_keep_is_not_saved() {
        let fan = Fan::new(24, 80, false);
        let _ = push(&fan, b"\x1bPq");
        let _ = push(&fan, &vec![b'#'; 100 * 1024]);
        assert!(fan.save_screen().is_none());
        let _ = push(&fan, b"\x1b\\");
        assert!(fan.save_screen().is_some());
    }

    /// Within a replayed tail a query is answered only where the output that asked it is still
    /// fresh, never the device attributes where the rule skips them, and one not answered reaches
    /// no client either; once the tail's length has been pushed, the output is live again, from
    /// within the chunk that crosses its end.
    #[test]
    fn a_replayed_tail_answers_only_the_queries_still_waited_for_up_to_its_length() {
        let fan = Fan::new(24, 80, false);
        let attached = fan.attach(0);
        let stale = b"old\x1b[6n";
        let (attributes, position) = (b"\x1b[c", b"\x1b[6n");
        fan.begin_replay(ReplayRule {
            len: (stale.len() + attributes.len() + position.len() + 2) as u64,
            ages: vec![
                (0, std::time::Duration::from_secs(5)),
                (stale.len() as u64, std::time::Duration::ZERO),
            ],
            measured_at: Instant::now(),
            skip_device_attributes: true,
        });
        assert!(push(&fan, stale).is_empty(), "stale");
        assert!(push(&fan, attributes).is_empty(), "skipped");
        assert_eq!(push(&fan, position), b"\x1b[1;4R", "fresh");
        assert_eq!(push(&fan, b"ab\x1b[c"), b"\x1b[?6c", "past the tail");
        assert!(fan.lock().replay.is_none());
        assert_eq!(received(&fan, &attached), b"oldab");
    }

    /// A query is judged by the stretch of the tail its last byte is in, not by the chunk it
    /// arrives in: a stale burst followed in the same chunk by a fresh query leaves the fresh one
    /// answered.
    #[test]
    fn a_replayed_chunk_judges_each_query_by_its_own_place_in_the_tail() {
        let fan = Fan::new(24, 80, false);
        let attached = fan.attach(0);
        let chunk = b"old\x1b[6nx\x1b[6n";
        fan.begin_replay(ReplayRule {
            len: chunk.len() as u64,
            ages: vec![
                (0, std::time::Duration::from_secs(5)),
                (7, std::time::Duration::ZERO),
            ],
            measured_at: Instant::now(),
            skip_device_attributes: false,
        });
        assert_eq!(push(&fan, chunk), b"\x1b[1;5R", "only the fresh one");
        assert!(fan.lock().replay.is_none());
        assert_eq!(received(&fan, &attached), b"oldx");
    }

    #[test]
    fn a_terminal_whose_output_is_over_is_painted_with_its_last_screen() {
        let fan = Fan::new(24, 80, false);
        let _ = push(&fan, b"\x1b[?1000h\x1b[?1006hfirst\r\nlast words");
        fan.close();
        let attached = fan.attach(10);
        assert!(attached.live.is_none() && attached.answering.is_none());
        assert!(attached.opening.starts_with(b"\x1bc"), "a paint");
        let shown = client_terminal(&attached.opening, b"");
        assert_same_state(&shown, &fan.lock().terminal);
    }
}
