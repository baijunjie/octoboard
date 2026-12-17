//! A conservative mirror of input, used only to match actual submitted prompts to edit generations,
//! to tell a prompt submitted before a partly written message from one submitted after it, and to
//! tell when an empty input box read off the screen shows what the keys typed last did. What the
//! agent's output has done lately is `output_pace`'s.

use std::collections::VecDeque;
use std::ops::Range;
use std::time::{Duration, Instant};

use crate::protocol::AgentId;

#[derive(Default)]
pub(super) struct Draft {
    edited: u64,
    submitted: u64,
    submissions: VecDeque<(Option<u64>, String)>,
    /// The edit counts of the Enters pressed while the box text was unknown, oldest first: each
    /// may have submitted a prompt whose text the mirror cannot match, which the agent's report
    /// of a prompt no known submission matches then acknowledges ([`Self::prompt_sent`]).
    unknown_submissions: VecDeque<u64>,
    text: Option<Vec<u8>>,
    started: bool,
    paste: bool,
    escape: Vec<u8>,
    overflowed: bool,
    utf8_remaining: u8,
    /// The texts of the last prompts the agent reported sending, which it can send again by itself:
    /// a retry, or a prompt it had queued. Bounded by [`RECENTLY_SENT`] and [`RECENTLY_SENT_BYTES`].
    recently_sent: VecDeque<String>,
    /// The prompts submitted before a message was partly written ([`Self::mark_fragment`]), which
    /// a prompt the agent reports sending later may still be: the submissions still pending then
    /// and [`Self::recently_sent`] as it stood.
    before_fragment: Option<Vec<String>>,
    /// When the keys went in and what kind they were, what an empty box read off the screen is
    /// judged against.
    keys: KeyTiming,
    /// The edit count when the latest message of Octoboard's went in, and that message's text
    /// ([`Self::message_written`]): what the submit key retried for a message left unsent checks
    /// that nothing the user typed can be in the box with it.
    written: Option<(u64, String)>,
    /// Whether that message went in while a turn ran ([`Self::message_written_mid_turn`]).
    written_mid_turn: bool,
    /// The identity the queue wrote that message under, where it wrote it
    /// ([`Self::message_written_as`]).
    written_as: Option<String>,
    /// Whether a reported prompt matched the latest queued write. A turn can also clear held
    /// messages by itself, so this is set only when a matching prompt arrives.
    written_reported: bool,
    /// The edit count when that message was cleared from the box and queued to be written again,
    /// if it was ([`Self::message_queued_again`]).
    queued_again: Option<u64>,
    /// The messages of Octoboard's that went in while the turn ran, oldest first, the latest
    /// [`HELD_KEPT`]: the ones an agent that holds such messages for the end of the turn may
    /// still hold, and gives back or drops at a cancel ([`Self::held_messages`]).
    held: VecDeque<HeldMessage>,
    /// The messages written while a turn ran that the agent had not reported taking when the turn
    /// ended, oldest first, the latest [`HELD_KEPT`]: for an agent that reports each message it
    /// takes as a prompt sent, the ones it may never take ([`Self::turn_ended`]). A report of one
    /// sent takes it off, whenever it comes.
    untaken: VecDeque<(Instant, HeldMessage)>,
    /// The messages told as not carried out that a late report could still show were
    /// ([`Self::note_told_lost`]), oldest first, the latest [`HELD_KEPT`], each with when it was
    /// told and as what; one told longer than [`TOLD_KEPT_FOR`] ago is let go.
    told: VecDeque<(Instant, ToldLost, HeldMessage)>,
    /// What the messages cleared from the box and queued to be written again read together,
    /// where they were more than the latest one ([`Self::messages_queued_again`]).
    queued_again_text: Option<String>,
}

/// How many messages written while a turn ran are kept ([`Draft::held_messages`]): more than an
/// agent holds for one turn. The queue keeps as many of the messages it wrote to write again
/// (`crate::messaging::outbox`), so each message kept here can still be.
pub(crate) const HELD_KEPT: usize = 16;

/// How long a message told as not carried out is kept for a late report of it
/// ([`Draft::take_reported_message`]): a report later than this is no longer matched to it, and the
/// notice stands.
pub(crate) const TOLD_KEPT_FOR: Duration = Duration::from_secs(10 * 60);

/// A message of Octoboard's that went in while a turn ran.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct HeldMessage {
    pub(super) text: String,
    /// The identity the queue wrote it under, where it wrote it.
    pub(super) id: Option<String>,
    /// Whether the agent reports a prompt for it: not for a slash command or a message of images
    /// alone (`crate::session::Tail::records_prompt`), which no report can show taken, so a
    /// turn's end never tells it as untaken.
    pub(super) records_prompt: bool,
}

/// What a message was told as when it was told as not carried out ([`Draft::note_told_lost`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToldLost {
    /// Written while a turn ran and not taken by its end (`message_not_taken`).
    Untaken,
    /// Not sent, with the input box empty after it (`message_not_delivered`).
    Undelivered,
    /// Left in the input box whole and not sent, what it left there taken as a draft
    /// (`message_not_sent`).
    Unsent,
}

/// When the keys typed into the session went in and what kind they were: what an empty input box
/// read off the screen is judged against ([`Draft::settled`]), kept apart from the mirror of the
/// text the keys typed, which the prompts the agent reports sending are matched against.
#[derive(Default)]
struct KeyTiming {
    /// When the latest key went in ([`Draft::typed`]), and how many bytes the agent had printed
    /// by then.
    typed_at: Option<(Instant, u64)>,
    /// Whether every key since the last moment nothing typed was held ([`Draft::holds`]) is an Esc
    /// written on its own: the keys an agent may answer by printing nothing.
    escapes_only: bool,
    /// The edit count at the latest key that may put text in the box the mirror cannot know
    /// ([`may_insert`]): an empty box read off the screen proves nothing until a submission at or
    /// past it is acknowledged, or a message of Octoboard's has gone in after it
    /// ([`Draft::message_written`]).
    inserted_at: Option<u64>,
    /// When that key was typed.
    inserted_when: Option<Instant>,
    /// When the latest write was an Esc on its own, so that a second one soon after is told apart
    /// ([`DOUBLE_ESCAPE`]); forgotten once Octoboard writes a message ([`Draft::message_written`]),
    /// which the agent's own double-press window does not outlast, but not when Octoboard only
    /// reads the box.
    lone_escape_at: Option<Instant>,
}

/// How long after its last byte a key sequence still waiting for the rest of its bytes no longer
/// keeps out a message written as the box stands ([`Draft::sequence_abandoned`]), as long as a
/// message waits on a draft it cannot clear (`crate::session::draft_clear::UNCLEARABLE_DRAFT_WAIT`).
const ABANDONED_SEQUENCE: Duration = Duration::from_secs(30);

/// How soon after an Esc a second one counts as the double press that brings back an earlier
/// prompt to edit (Claude Code's rewind, Codex's backtrack). Claude Code's own window is about a
/// second; this is wider, so a double press is never missed, and a second Esc long after the first
/// is a key of its own.
const DOUBLE_ESCAPE: Duration = Duration::from_secs(2);

/// How long a key typed into the session may not be drawn yet: an agent reads a key and redraws
/// its box within milliseconds (Claude Code echoes one, or puts back the prompt an Esc cancelled,
/// in some 20 ms), and the margin covers a slower host. Output that arrives sooner after the key
/// may have been drawn before the agent read it.
const KEY_SETTLE: Duration = Duration::from_millis(500);

/// How many Enters pressed over unknown box text are kept ([`Draft::unknown_submissions`]); past
/// it the oldest is forgotten.
const UNKNOWN_ENTERS_KEPT: usize = 256;

/// How many of the prompts last reported sent are kept, for telling one sent again apart.
const RECENTLY_SENT: usize = 32;
/// How many bytes of them are kept, the same budget as the submissions'; here a long prompt pushes
/// the oldest out, and one longer than this is not kept at all.
const RECENTLY_SENT_BYTES: usize = 1024 * 1024;

impl Draft {
    /// Takes in `data`, keys written into the session at `at`, when the agent had printed `output`
    /// bytes in all.
    pub(super) fn typed(&mut self, data: &[u8], output: u64, at: Instant) {
        let lone_escape = data == b"\x1b";
        let escapes_only = lone_escape && (!self.holds() || self.keys.escapes_only);
        // An Esc left waiting from an earlier write is the Esc key once it has settled, not the
        // start of a sequence this write would finish; what it did to the box is not known.
        if self.lone_escape_settled(at) {
            self.escape.clear();
            self.text = None;
        }
        let inserted_before = self.keys.inserted_at;
        self.input(data);
        if lone_escape
            && self
                .keys
                .lone_escape_at
                .is_some_and(|first| at.saturating_duration_since(first) < DOUBLE_ESCAPE)
        {
            self.keys.inserted_at = Some(self.edited);
        }
        if self.keys.inserted_at != inserted_before {
            self.keys.inserted_when = Some(at);
        }
        self.keys.lone_escape_at = lone_escape.then_some(at);
        self.keys.typed_at = Some((at, output));
        self.keys.escapes_only = escapes_only;
    }

    fn input(&mut self, data: &[u8]) {
        if !self.started {
            self.text = Some(Vec::new());
            self.started = true;
        }
        for &byte in data {
            self.edited += 1;
            self.utf8_remaining = match byte {
                0xc2..=0xdf => 1,
                0xe0..=0xef => 2,
                0xf0..=0xf4 => 3,
                0x80..=0xbf => self.utf8_remaining.saturating_sub(1),
                _ => 0,
            };
            if byte == 0x1b || !self.escape.is_empty() {
                self.escape.push(byte);
                match self.escape.as_slice() {
                    b"\x1b[200~" => self.paste = true,
                    b"\x1b[201~" => self.paste = false,
                    b"\x1b\r" if !self.paste => self.append(b'\n'),
                    sequence
                        if b"\x1b[200~".starts_with(sequence)
                            || b"\x1b[201~".starts_with(sequence) =>
                    {
                        continue
                    }
                    sequence if incomplete_escape(sequence) => {
                        if self.escape.len() > 128 {
                            self.escape.truncate(2);
                        }
                        continue;
                    }
                    sequence => {
                        if may_insert(sequence) {
                            self.keys.inserted_at = Some(self.edited);
                        }
                        self.text = None;
                    }
                }
                self.escape.clear();
                continue;
            }
            if self.paste {
                self.append(if byte == b'\r' { b'\n' } else { byte });
                continue;
            }
            match byte {
                b'\r' => {
                    // An Enter can take a completion its menu offers for a command or a mention.
                    if self
                        .text
                        .as_ref()
                        .is_some_and(|text| text.first() == Some(&b'/') || text.contains(&b'@'))
                    {
                        self.keys.inserted_at = Some(self.edited);
                    }
                    match self.text.take().map(|text| String::from_utf8(text).ok()) {
                        Some(Some(text)) => {
                            if !text.is_empty() && !text.starts_with('/') {
                                self.submission(Some(self.edited), text);
                            }
                        }
                        // Unknown text: this Enter may have submitted a prompt.
                        _ => {
                            if self.unknown_submissions.len() >= UNKNOWN_ENTERS_KEPT {
                                self.unknown_submissions.pop_front();
                            }
                            self.unknown_submissions.push_back(self.edited);
                        }
                    }
                    // If this Enter did not submit, the next candidate will not match the hook's
                    // full prompt. An unknown edit can recover after a subsequent simple prompt.
                    self.text = Some(Vec::new());
                }
                0x08 | 0x7f => {
                    if let Some(text) = &mut self.text {
                        while text.pop().is_some_and(|byte| byte & 0xc0 == 0x80) {}
                    }
                }
                0x15 => {
                    if let Some(text) = &mut self.text {
                        let start = text
                            .iter()
                            .rposition(|&byte| byte == b'\n')
                            .map_or(0, |at| at + 1);
                        text.truncate(start);
                    }
                }
                b'\n' | 0x20..=0xff => self.append(byte),
                byte => {
                    if may_insert(&[byte]) {
                        self.keys.inserted_at = Some(self.edited);
                    }
                    self.text = None;
                }
            }
        }
    }

    fn append(&mut self, byte: u8) {
        if let Some(text) = &mut self.text {
            if text.len() < 1024 * 1024 {
                text.push(byte);
            } else {
                self.text = None;
            }
        }
    }

    pub(super) fn submission(&mut self, generation: Option<u64>, text: String) {
        if self.submissions.len() < 256
            && self
                .submissions
                .iter()
                .map(|(_, text)| text.len())
                .sum::<usize>()
                + text.len()
                <= 1024 * 1024
            && !self.overflowed
        {
            self.submissions.push_back((generation, text));
        } else {
            // Losing an origin could make an old program prompt acknowledge a later user edit.
            self.overflowed = true;
        }
    }

    pub(super) fn prompt_sent(
        &mut self,
        text: Option<&str>,
        agent: AgentId,
    ) -> Vec<(ToldLost, HeldMessage)> {
        let Some(text) = text else {
            return Vec::new();
        };
        let was_message = self.wrote_message(text, agent);
        let ran = self.take_reported_message(Instant::now(), text, agent);
        if text.len() <= RECENTLY_SENT_BYTES {
            while self.recently_sent.len() >= RECENTLY_SENT
                || self.recently_sent.iter().map(String::len).sum::<usize>() + text.len()
                    > RECENTLY_SENT_BYTES
            {
                self.recently_sent.pop_front();
            }
            self.recently_sent.push_back(text.to_string());
        }
        if self.overflowed {
            return ran;
        }
        // Several submissions the agent took together as one prompt each go.
        let texts: Vec<&str> = self
            .submissions
            .iter()
            .map(|(_, candidate)| candidate.as_str())
            .collect();
        let Some(taken) = reported_as(agent, &texts, text) else {
            // No submission the mirror knows is this prompt, so it is the one the oldest Enter
            // pressed over unknown text submitted, unless it is a message of Octoboard's. An
            // Enter that submitted nothing (a dialog took it) is never reported, and is passed
            // over once a known submission matches a later prompt or the box is seen empty.
            if !was_message {
                self.unknown_submissions.retain(|at| *at > self.submitted);
                if let Some(generation) = self.unknown_submissions.pop_front() {
                    self.submitted = self.submitted.max(generation);
                }
            }
            return ran;
        };
        let latest = self
            .submissions
            .drain(taken)
            .filter_map(|(generation, _)| generation)
            .max();
        if let Some(generation) = latest {
            self.submitted = self.submitted.max(generation);
            self.unknown_submissions.retain(|at| *at > generation);
        }
        ran
    }

    /// Marks that `fragment`, a message Octoboard wrote, reached the input only in part. Its own
    /// submission goes, since only the user's Enter can now send what of it is there; every other
    /// prompt submitted or sent so far is remembered, as one the agent may still report sending.
    pub(super) fn mark_fragment(&mut self, fragment: &str) {
        if let Some(at) = self
            .submissions
            .iter()
            .rposition(|(generation, text)| generation.is_none() && text == fragment)
        {
            self.submissions.remove(at);
        }
        self.before_fragment = Some(
            self.submissions
                .iter()
                .map(|(_, text)| text.clone())
                .chain(self.recently_sent.iter().cloned())
                .collect(),
        );
    }

    /// Whether a prompt the agent reported sending ([`Self::prompt_sent`]) was submitted after the
    /// last [`Self::mark_fragment`], so from an input the fragment can no longer be part of: it is
    /// none of the prompts remembered there, each of which can stand for one such report. A prompt
    /// whose text is unknown counts as later, and so does one submitted before the mark that an
    /// overflowing record had already lost or that was too long to keep.
    ///
    /// Several prompts remembered one after another that the agent sent as one are found as
    /// that prompt where its reader tells the join ([`reported_as`]), and are each taken off.
    ///
    /// Two misreadings are accepted: a later prompt with the same text as one remembered is taken
    /// for it, once, which only delays the end of a hold; and an agent whose reader cannot tell
    /// several prompts from before the mark sent as one reports one text none of them matches,
    /// which counts as later.
    pub(super) fn sent_after_fragment(&mut self, text: Option<&str>, agent: AgentId) -> bool {
        let (Some(before), Some(text)) = (self.before_fragment.as_mut(), text) else {
            return true;
        };
        let texts: Vec<&str> = before.iter().map(String::as_str).collect();
        match reported_as(agent, &texts, text) {
            Some(taken) => {
                before.drain(taken);
                false
            }
            None => true,
        }
    }

    /// Whether no key typed so far is still waiting for the rest of its bytes, so a key of
    /// Octoboard's written now cannot land inside one. A lone Esc counts as a whole key once it is
    /// [`KEY_SETTLE`] old: a terminal writes an escape sequence in one go, and the Esc key alone
    /// leaves the mirror waiting for a next byte that may never come, as when the user's Esc
    /// cancelled a turn and the agent put its prompt back in the box.
    pub(super) fn at_input_boundary(&self, now: Instant) -> bool {
        !self.paste
            && self.utf8_remaining == 0
            && (self.escape.is_empty() || self.lone_escape_settled(now))
    }

    /// Whether the latest key went in [`ABANDONED_SEQUENCE`] or more before `now`: a key sequence
    /// still waiting for the rest of its bytes — a bracketed paste never closed, an `ESC [` that an
    /// Alt-[ left — then no longer keeps out a message written into the box as it stands
    /// (`crate::session::LiveSession::write_message_into_box`), so that a message never waits on
    /// it without end. Nothing else takes it as complete: no stash key and no clearing key goes in
    /// on it.
    pub(super) fn sequence_abandoned(&self, now: Instant) -> bool {
        self.keys
            .typed_at
            .is_some_and(|(at, _)| now.saturating_duration_since(at) >= ABANDONED_SEQUENCE)
    }

    fn lone_escape_settled(&self, now: Instant) -> bool {
        self.escape == [0x1b] && self.keys.latest_settled(now)
    }

    pub(super) fn holds(&self) -> bool {
        self.overflowed || self.edited > self.submitted
    }

    /// Whether the mirror knows of text typed into the box that nothing since removed.
    pub(super) fn knows_text(&self) -> bool {
        self.escape.is_empty() && self.text.as_ref().is_some_and(|text| !text.is_empty())
    }

    /// How many bytes have been typed in all, a mark that moves with every key.
    pub(super) fn edits(&self) -> u64 {
        self.edited
    }
}

/// Reading an empty input box against the keys typed ([`KeyTiming`]) and the text they typed.
impl Draft {
    /// Whether an empty input box read at `now`, off a screen parsed from more than `output` bytes
    /// of the agent's output, shows what the keys typed so far did: the agent printed something
    /// after the last key went in, the key is [`KEY_SETTLE`] old, no key is still waiting for the
    /// rest of its bytes, and the mirror does not know of text typed that nothing since removed,
    /// which an empty box would show only if it was drawn before the text was. Nor may any key
    /// since the last acknowledged submission be one that can put text the mirror cannot know in
    /// the box ([`may_insert`]): drawn late, that text would take the message in after it. Where
    /// the keys since nothing was held are lone Escs typed with no turn running
    /// ([`Self::typed_mid_turn`]), nothing need have been printed after them: Claude Code at an
    /// idle empty box at times prints nothing for one (2.1.322), and an Esc there types no text.
    pub(super) fn settled(&self, output: u64, now: Instant) -> bool {
        let Some((_, before)) = self.keys.typed_at else {
            return false;
        };
        self.at_input_boundary(now)
            && !self.knows_text()
            && !self.keys.inserted_past(self.submitted)
            && (output > before || self.keys.escapes_only)
            && self.keys.latest_settled(now)
    }

    /// Takes the agent's input box, read empty at `now` off a screen parsed from more than
    /// `output` bytes of its output, as showing that nothing typed is left in it, where that
    /// reading is [`Self::settled`]: every edit so far counts as acknowledged, which ends the hold
    /// ([`Self::holds`]), and the mirror starts again from that empty box, a lone Esc left
    /// waiting included, so that a prompt typed next can be matched again. The caller reads the
    /// box only off a whole frame ([`super::output_pace::OutputPace::whole_frame`]). A record that
    /// has overflowed still holds.
    pub(super) fn shown_empty(&mut self, output: u64, now: Instant) {
        if self.overflowed || !self.holds() || !self.settled(output, now) {
            return;
        }
        self.submitted = self.edited;
        // A lone Esc left waiting is settled by now, a whole key the box shows done with: the
        // next key is a key of its own, not the second byte of a sequence.
        self.escape.clear();
        self.text = Some(Vec::new());
    }

    /// Notes that Octoboard's own keys emptied the input box, as a whole frame showed with nothing
    /// else written since (`crate::session::draft_clear`): whatever was typed before is gone from
    /// it, so it holds nothing any more. Never while a key is still waiting for the rest of its
    /// bytes, which the clearing refuses. Told in the same step as the write, under the input lock,
    /// as [`Self::restored_by_agent`] is: told later, messages meanwhile wait on text the box no
    /// longer holds.
    pub(super) fn cleared_by_octoboard(&mut self) {
        if self.overflowed {
            return;
        }
        self.submitted = self.edited;
        self.escape.clear();
        self.text = Some(Vec::new());
    }

    /// Notes that the agent put a stashed draft back in the box after a message of Octoboard's went
    /// in: text of the user's that no key typed now, counted as an edit after that message, so the
    /// box is not taken to hold that message alone and a message waits on the draft as on any
    /// other. The mirror's text is left as it was: the draft it typed is the one put back.
    pub(super) fn restored_by_agent(&mut self) {
        self.edited += 1;
    }

    /// Notes that the latest message of Octoboard's was left in the box unsent, whole or only in
    /// part (`crate::session::NotSubmitted`): what it left there is text no key typed, counted as
    /// an edit after that message, as a draft the agent put back is ([`Self::restored_by_agent`]),
    /// so the box is never taken to hold that message, left unsent, and a message written next
    /// takes it as a draft: it waits on it within its grace, and stashes it around itself or
    /// clears it first. Left in the box, it was not taken by the agent either, where it went in
    /// while a turn ran: the agent holds none of it for the end of the turn
    /// ([`Self::message_held_no_longer`]), so a cancel gives none of it back to be written again,
    /// and the turn's end does not count it among the untaken. Its composer queue's row is where
    /// the user sends it again.
    pub(super) fn left_in_box(&mut self) {
        self.message_held_no_longer();
        self.written_mid_turn = false;
        self.edited += 1;
    }

    /// Notes that a message of Octoboard's, `prompt`, went into the input at `now`, after every key
    /// typed so far. The agent took those keys before the message, so whatever text they brought back was
    /// in the box with it, sent or stashed with it, or drawn back where the box shows it: no key
    /// typed before can still bring text in late. Except the key that may insert typed less than
    /// [`KEY_SETTLE`] before: what it does can take longer than reading it (an image pasted with
    /// Ctrl-V, a prompt loaded from history), so it still holds. Nor is an Esc after the message
    /// a second press.
    pub(super) fn message_written(&mut self, now: Instant, prompt: &str) {
        self.keys.message_written(now);
        self.written = Some((self.edited, prompt.to_string()));
        self.written_mid_turn = false;
        self.written_as = None;
        self.written_reported = false;
        self.queued_again = None;
        self.queued_again_text = None;
        // Written at the prompt: the agent holds nothing for the end of a turn any more.
        self.held.clear();
    }

    /// Notes that the latest message of Octoboard's, which the agent gave back at a cancel, was
    /// cleared from the box, at least in part, and queued to be written again: what is left of it
    /// there is no longer a message to tell apart, nor a draft of the user's.
    pub(super) fn message_queued_again(&mut self) {
        self.queued_again = Some(self.edited);
        self.message_held_no_longer();
    }

    /// Notes that the latest message of Octoboard's, where it was written while the turn ran, is
    /// held by the agent no longer: it was given back at a cancel and cleared from the box,
    /// queued again or told as not.
    pub(super) fn message_held_no_longer(&mut self) {
        let latest = self.message_text();
        if self.written_mid_turn && self.held.back().map(|held| held.text.as_str()) == latest {
            self.held.pop_back();
        }
    }

    /// Whether the latest message of Octoboard's was cleared and queued to be written again.
    pub(super) fn was_queued_again(&self) -> bool {
        self.queued_again.is_some()
    }

    /// Whether anything has been typed into the input since that message was queued again: what
    /// the box holds then is no longer only what a clear left of it.
    pub(super) fn typed_since_queued_again(&self) -> bool {
        self.queued_again
            .is_some_and(|edited| edited != self.edited)
    }

    /// Notes the identity the queue wrote the latest message of Octoboard's under, right after
    /// [`Self::message_written`]: what the queue finds it by to write it again if it is later
    /// cleared from the box unsent. `None` for a write the queue did not make.
    pub(super) fn message_written_as(&mut self, id: Option<String>) {
        if self.written_mid_turn {
            if let Some(latest) = self.held.back_mut() {
                latest.id.clone_from(&id);
            }
        }
        self.written_as = id;
    }

    /// The identity the queue wrote the latest message of Octoboard's under, if it wrote it.
    pub(super) fn message_id(&self) -> Option<&str> {
        self.written_as.as_deref()
    }

    pub(super) fn message_reported(&self, id: &str) -> bool {
        self.written_reported && self.message_id() == Some(id)
    }

    /// [`Self::message_written`] for a message that went in while a turn ran, which an agent that
    /// holds such messages for the end of the turn takes out of its box and may give back at a
    /// cancel ([`Self::message_held_mid_turn`]).
    /// `records_prompt` says whether the agent reports a prompt for it ([`HeldMessage`]).
    pub(super) fn message_written_mid_turn(
        &mut self,
        now: Instant,
        prompt: &str,
        records_prompt: bool,
    ) {
        let mut held = std::mem::take(&mut self.held);
        self.message_written(now, prompt);
        self.written_mid_turn = true;
        if held.len() >= HELD_KEPT {
            held.pop_front();
        }
        held.push_back(HeldMessage {
            text: prompt.to_string(),
            id: None,
            records_prompt,
        });
        self.held = held;
    }

    /// The messages of Octoboard's that went in while the turn ran and that nothing has shown
    /// the agent to have taken since, oldest first: written since the turn began
    /// ([`Self::turn_began`]), with no message written at the prompt after them, and none of them
    /// reported sent ([`Self::prompt_sent`]).
    pub(super) fn held_messages(&self) -> impl DoubleEndedIterator<Item = &HeldMessage> + Clone {
        self.held.iter()
    }

    /// Notes that a turn began: the messages written while the turn before it ran are held no
    /// longer, since the agent sends what it held when a turn ends.
    pub(super) fn turn_began(&mut self) {
        self.held.clear();
    }

    /// Notes that the turn ended, not cancelled: the messages written while it ran that the agent
    /// has not reported taking ([`Self::held_messages`]) move to the ones it may never take
    /// ([`Self::take_untaken`]), where a report of one sent still takes it off. One no report
    /// can show taken (a slash command, images alone: [`HeldMessage::records_prompt`]) is left
    /// out. For an agent that reports each message it takes as a prompt sent; the list of held
    /// messages is left empty, as a turn's start leaves it. Returns whether any moved, and the
    /// oldest ones pushed off the list past [`HELD_KEPT`], which are to be told at once rather
    /// than let go unseen.
    pub(super) fn turn_ended(&mut self, now: Instant) -> (bool, Vec<HeldMessage>) {
        let ended = std::mem::take(&mut self.held);
        let mut any = false;
        let mut pushed_off = Vec::new();
        for message in ended.into_iter().filter(|message| message.records_prompt) {
            any = true;
            if self.untaken.len() >= HELD_KEPT {
                pushed_off.extend(self.untaken.pop_front().map(|(_, message)| message));
            }
            self.untaken.push_back((now, message));
        }
        (any, pushed_off)
    }

    /// Takes off the messages [`Self::turn_ended`] found untaken at a turn's end no later than
    /// `ended_by` that no report of one sent has taken off since, oldest first; the ones a later
    /// end found stay.
    pub(super) fn take_untaken(&mut self, ended_by: Instant) -> Vec<HeldMessage> {
        let (due, later): (VecDeque<_>, VecDeque<_>) = std::mem::take(&mut self.untaken)
            .into_iter()
            .partition(|(ended, _)| *ended <= ended_by);
        self.untaken = later;
        due.into_iter().map(|(_, message)| message).collect()
    }

    /// Notes that the message `text`, written under `id`, was told as not carried out, as `told`,
    /// at `now`: a report of it sent within [`TOLD_KEPT_FOR`] finds it
    /// ([`Self::take_reported_message`]).
    pub(super) fn note_told_lost(
        &mut self,
        now: Instant,
        told: ToldLost,
        id: Option<String>,
        text: String,
    ) {
        if self.told.len() >= HELD_KEPT {
            self.told.pop_front();
        }
        self.told.push_back((
            now,
            told,
            HeldMessage {
                text,
                id,
                records_prompt: true,
            },
        ));
    }

    /// Takes what this prompt reports from one history. A single exact match is preferred over a
    /// joined one. The hook carries no write identity, so among competing matches the older
    /// history wins and a late report cannot also confirm a newer write of the same text.
    fn take_reported_message(
        &mut self,
        now: Instant,
        reported: &str,
        agent: AgentId,
    ) -> Vec<(ToldLost, HeldMessage)> {
        self.told
            .retain(|(told, _, _)| now.saturating_duration_since(*told) < TOLD_KEPT_FOR);
        #[derive(Clone, Copy)]
        enum History {
            Told,
            Untaken,
            Held,
        }
        let histories: [(History, Vec<&str>); 3] = [
            (
                History::Told,
                self.told
                    .iter()
                    .map(|(_, _, held)| held.text.as_str())
                    .collect(),
            ),
            (
                History::Untaken,
                self.untaken
                    .iter()
                    .map(|(_, held)| held.text.as_str())
                    .collect(),
            ),
            (
                History::Held,
                self.held.iter().map(|held| held.text.as_str()).collect(),
            ),
        ];
        let find = |matcher: fn(AgentId, &[&str], &str) -> Option<Range<usize>>| {
            histories.iter().find_map(|(history, texts)| {
                matcher(agent, texts, reported).map(|range| (*history, range))
            })
        };
        let Some((history, taken)) = find(reported_as_single).or_else(|| find(reported_as_joined))
        else {
            return Vec::new();
        };
        let written_as = self.written_as.as_deref();
        let was_written = |message: &HeldMessage| {
            message.records_prompt && written_as.is_some() && message.id.as_deref() == written_as
        };
        match history {
            History::Told => {
                return self
                    .told
                    .drain(taken)
                    .map(|(_, told, held)| (told, held))
                    .collect()
            }
            History::Untaken => {
                self.written_reported |= self
                    .untaken
                    .drain(taken)
                    .any(|(_, held)| was_written(&held));
            }
            History::Held => {
                self.written_reported |= self.held.drain(taken).any(|held| was_written(&held));
            }
        }
        Vec::new()
    }

    /// Whether `reported`, a prompt the agent reports sending, is a message of Octoboard's the
    /// agent may still take or have taken unseen: one written while a turn ran and not reported
    /// sent since, or one told as not carried out ([`Self::take_reported_message`]).
    /// Several such messages one after another that the agent took together as one prompt
    /// ([`reported_as`]) are that prompt too.
    pub(super) fn wrote_message(&self, reported: &str, agent: AgentId) -> bool {
        let is = |texts: Vec<&str>| reported_as(agent, &texts, reported).is_some();
        is(self
            .held
            .iter()
            .map(|message| message.text.as_str())
            .collect())
            || is(self
                .untaken
                .iter()
                .map(|(_, message)| message.text.as_str())
                .collect())
            || is(self
                .told
                .iter()
                .map(|(_, _, message)| message.text.as_str())
                .collect())
    }

    /// [`Self::message_queued_again`] for the `count` latest messages written while the turn
    /// ran, which the agent gave back together: they are held no longer, and what is left of
    /// their text in the box is no draft of the user's.
    pub(super) fn messages_queued_again(&mut self, count: usize) {
        let from = self.held.len().saturating_sub(count);
        let text: String = self
            .held
            .drain(from..)
            .map(|message| message.text)
            .collect::<Vec<_>>()
            .join("\n");
        self.queued_again = Some(self.edited);
        self.queued_again_text = Some(text);
    }

    /// The text cleared from the box and queued to be written again
    /// ([`Self::message_queued_again`], [`Self::messages_queued_again`]): the latest message's,
    /// or that of the several given back together.
    pub(super) fn queued_again_text(&self) -> Option<&str> {
        self.queued_again?;
        self.queued_again_text
            .as_deref()
            .or_else(|| self.message_text())
    }

    /// Whether the latest message of Octoboard's went in while a turn ran.
    pub(super) fn message_held_mid_turn(&self) -> bool {
        self.written.is_some() && self.written_mid_turn
    }

    /// Whether anything has been typed into the input since the latest message of Octoboard's went
    /// in (since the start, where none has).
    pub(super) fn typed_since_message(&self) -> bool {
        self.written.as_ref().map_or(0, |(edited, _)| *edited) != self.edited
    }

    /// The text of the latest message of Octoboard's that went in, if any.
    pub(super) fn message_text(&self) -> Option<&str> {
        self.written.as_ref().map(|(_, text)| text.as_str())
    }

    /// Whether the latest key, typed less than [`KEY_SETTLE`] before `now`, may have left text in
    /// the box that the screen does not show yet: text the mirror knows was typed, a key that may
    /// bring back text the mirror cannot know ([`Self::may_hold_unknown_text`]), or any key while
    /// the mirror does not know what the box holds (after Left, Home or an Esc), when characters
    /// typed are not recorded at all.
    pub(super) fn text_may_be_undrawn(&self, now: Instant) -> bool {
        let text_unknown = self.text.is_none() || !self.escape.is_empty();
        self.keys.latest_young(now)
            && (self.knows_text() || self.may_hold_unknown_text() || text_unknown)
    }

    /// Whether a key that may have put text the mirror cannot know in the box
    /// ([`may_insert`]) has been typed since the last acknowledged submission.
    pub(super) fn may_hold_unknown_text(&self) -> bool {
        self.keys.inserted_past(self.submitted)
    }

    /// Marks the key just typed as written while the agent's title showed a turn running, or at a
    /// time that is not known: an Esc then cancels the turn, and the prompt the agent puts back in
    /// the box can come later than any output, so the key waits for output like any other.
    pub(super) fn typed_mid_turn(&mut self) {
        self.keys.escapes_only = false;
    }

    /// [`KeyTiming::settle_typing`].
    #[cfg(test)]
    pub(super) fn settle_typing(&mut self) {
        self.keys.settle_typing();
    }

    /// [`KeyTiming::fresh_typing`].
    #[cfg(test)]
    pub(super) fn fresh_typing(&mut self) {
        self.keys.fresh_typing();
    }
}

impl KeyTiming {
    /// Whether the latest key went in at least [`KEY_SETTLE`] before `now`.
    fn latest_settled(&self, now: Instant) -> bool {
        self.typed_at
            .is_some_and(|(at, _)| now.saturating_duration_since(at) >= KEY_SETTLE)
    }

    /// Whether the latest key went in less than [`KEY_SETTLE`] before `now`.
    fn latest_young(&self, now: Instant) -> bool {
        self.typed_at
            .is_some_and(|(at, _)| now.saturating_duration_since(at) < KEY_SETTLE)
    }

    /// Whether a key that may put text the mirror cannot know in the box ([`may_insert`]) went in
    /// past edit `submitted`.
    fn inserted_past(&self, submitted: u64) -> bool {
        self.inserted_at.is_some_and(|at| at > submitted)
    }

    /// [`Draft::message_written`]'s part: the key that may insert is forgotten unless it is younger
    /// than [`KEY_SETTLE`], and the next Esc is no second press.
    fn message_written(&mut self, now: Instant) {
        if self
            .inserted_when
            .is_none_or(|at| now.saturating_duration_since(at) >= KEY_SETTLE)
        {
            self.inserted_at = None;
        }
        self.lone_escape_at = None;
    }

    /// Moves the time of the latest key, and of the latest key that may insert, to [`KEY_SETTLE`]
    /// ago at the latest, as if they had been typed that much earlier.
    #[cfg(test)]
    fn settle_typing(&mut self) {
        let settled = Instant::now() - KEY_SETTLE;
        if let Some((at, _)) = &mut self.typed_at {
            *at = (*at).min(settled);
        }
        if let Some(at) = &mut self.inserted_when {
            *at = (*at).min(settled);
        }
    }

    /// Moves the time of the latest key, and of the latest key that may insert, an hour ahead, so
    /// that no check the test makes finds them [`KEY_SETTLE`] old, however slowly it runs, until
    /// [`Self::settle_typing`].
    #[cfg(test)]
    fn fresh_typing(&mut self) {
        let fresh = Instant::now() + Duration::from_secs(3600);
        if let Some((at, _)) = &mut self.typed_at {
            *at = fresh;
        }
        if let Some(at) = &mut self.inserted_when {
            *at = fresh;
        }
    }
}

/// Whether `text`, a prompt the agent reported sending, is `candidate` as it was submitted.
fn same_prompt(agent: AgentId, candidate: &str, text: &str) -> bool {
    crate::adapter::provider(agent)
        .screen()
        .same_as_submitted(candidate, text)
}

/// Where in `messages`, the texts of Octoboard's messages kept in the order they were written,
/// `reported`, a prompt the agent reported sending, is found: the first message it is
/// ([`same_prompt`]), or else the first run of two or more of them one after another that the
/// agent took together as that one prompt
/// (`crate::session::screen::ScreenReader::joined_messages`). `None` where it is none of them.
fn reported_as(agent: AgentId, messages: &[&str], reported: &str) -> Option<Range<usize>> {
    reported_as_single(agent, messages, reported)
        .or_else(|| reported_as_joined(agent, messages, reported))
}

fn reported_as_single(agent: AgentId, messages: &[&str], reported: &str) -> Option<Range<usize>> {
    messages
        .iter()
        .position(|message| same_prompt(agent, message, reported))
        .map(|at| at..at + 1)
}

fn reported_as_joined(agent: AgentId, messages: &[&str], reported: &str) -> Option<Range<usize>> {
    crate::adapter::provider(agent)
        .screen()
        .joined_messages(messages, reported)
}

/// Whether `key`, a control byte or a complete escape sequence the mirror does not follow, may put
/// text in the box that the mirror cannot know: a prompt from history (Up, Down, Ctrl-P, Ctrl-N,
/// Ctrl-R), a completion (Tab), a suggestion taken (Right, End, Ctrl-E, Ctrl-F), a yank (Ctrl-Y,
/// Alt-Y), a paste or a stash brought back (Ctrl-V, Ctrl-S), an undo, an editor's text. Only keys
/// known to move the cursor back, remove text or do nothing, a mouse report included, are not; any
/// other key counts as one that may.
fn may_insert(key: &[u8]) -> bool {
    let removes_or_moves_back = match key {
        // Ctrl-A, Ctrl-B, Ctrl-C, Ctrl-D, Backspace, Ctrl-K, Ctrl-L, Ctrl-W, Delete.
        [0x01..=0x04 | 0x08 | 0x0b | 0x0c | 0x17 | 0x7f] => true,
        // Alt-B, Alt-D, Alt-Backspace.
        [0x1b, b'b' | b'd' | 0x08 | 0x7f] => true,
        // A mouse report (`CSI < b;x;y M` or `m`): a click or wheel turn the agent may answer by
        // moving the cursor, which is not known to put text in.
        [0x1b, b'[', b'<', params @ .., b'M' | b'm'] => {
            !params.is_empty() && params.iter().all(|b| b.is_ascii_digit() || *b == b';')
        }
        // Left and Home, plain or modified.
        [0x1b, b'O', b'D' | b'H'] => true,
        [0x1b, b'[', params @ .., last]
            if params.iter().all(|b| b.is_ascii_digit() || *b == b';') =>
        {
            match last {
                b'D' | b'H' => true,
                // Home and Delete.
                b'~' => matches!(
                    params.split(|b| *b == b';').next(),
                    Some(b"1" | b"3" | b"7")
                ),
                _ => false,
            }
        }
        _ => false,
    };
    !removes_or_moves_back
}

fn incomplete_escape(sequence: &[u8]) -> bool {
    match sequence {
        b"\x1b" | b"\x1b[" | b"\x1bO" => true,
        [0x1b, b'[', rest @ ..] => rest.iter().all(|byte| (0x20..=0x3f).contains(byte)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_old_report_does_not_acknowledge_a_newer_write_of_the_same_text() {
        for turn_ended in [false, true] {
            let mut draft = Draft::default();
            let now = Instant::now();
            draft.message_written_mid_turn(now, "same message", true);
            draft.message_written_as(Some("launch:1".into()));
            if turn_ended {
                assert!(draft.turn_ended(now).0);
            }
            draft.message_written_mid_turn(now, "same message", true);
            draft.message_written_as(Some("launch:2".into()));

            draft.prompt_sent(Some("same message"), AgentId::TEST);
            assert!(!draft.message_reported("launch:2"));
            assert_eq!(draft.held_messages().count(), 1);
            draft.prompt_sent(Some("same message"), AgentId::TEST);
            assert!(draft.message_reported("launch:2"));
            assert_eq!(draft.held_messages().count(), 0);
        }
    }

    /// A message written while the turn ran and left in the box unsent was never the agent's to
    /// hold: neither given back at a cancel, nor untaken at the turn's end, so it is never
    /// written again behind the row it came back to.
    #[test]
    fn a_message_left_in_the_box_is_not_held_for_the_turn() {
        let mut draft = Draft::default();
        draft.message_written_mid_turn(Instant::now(), "earlier", true);
        draft.message_written_as(Some("launch:1".into()));
        draft.message_written_mid_turn(Instant::now(), "message", true);
        draft.message_written_as(Some("launch:2".into()));
        draft.left_in_box();
        assert!(!draft.message_held_mid_turn());
        let held: Vec<_> = draft
            .held_messages()
            .map(|held| held.text.as_str())
            .collect();
        assert_eq!(held, ["earlier"]);
        assert!(draft.typed_since_message());
    }

    #[test]
    fn a_write_cleared_at_a_turn_boundary_never_counts_as_reported() {
        let mut draft = Draft::default();
        draft.message_written_mid_turn(Instant::now(), "message", true);
        draft.message_written_as(Some("launch:1".into()));
        draft.turn_began();
        draft.prompt_sent(Some("unrelated prompt"), AgentId::TEST);
        assert!(!draft.message_reported("launch:1"));
    }

    /// A message no report can show taken (a slash command, images alone) is never among the
    /// untaken: a turn's end leaves it out, and a turn whose messages were all such moves none.
    #[test]
    fn a_message_that_reports_no_prompt_is_never_untaken() {
        let mut draft = Draft::default();
        let end = Instant::now();
        draft.message_written_mid_turn(end, "/status", false);
        assert!(!draft.turn_ended(end).0);
        draft.message_written_mid_turn(end, "/status", false);
        draft.message_written_mid_turn(end, "words", true);
        assert!(draft.turn_ended(end).0);
        let due: Vec<_> = draft
            .take_untaken(end)
            .into_iter()
            .map(|message| message.text)
            .collect();
        assert_eq!(due, ["words"]);
    }

    /// More untaken messages than are kept push the oldest off the list, and a turn's end hands
    /// them back to be told, never let go unseen.
    #[test]
    fn untaken_messages_pushed_off_the_list_are_handed_back() {
        let mut draft = Draft::default();
        let end = Instant::now();
        for at in 0..HELD_KEPT {
            draft.message_written_mid_turn(end, &format!("message {at}"), true);
        }
        assert!(draft.turn_ended(end).1.is_empty());
        draft.message_written_mid_turn(end, "one more", true);
        let (_, pushed_off) = draft.turn_ended(end);
        let pushed_off: Vec<_> = pushed_off.into_iter().map(|message| message.text).collect();
        assert_eq!(pushed_off, ["message 0"]);
        assert_eq!(draft.take_untaken(end).len(), HELD_KEPT);
    }

    /// A message told as not carried out is found by a later report of it, once, while it is
    /// kept, and is let go once kept for longer than that.
    #[test]
    fn a_message_told_lost_is_found_by_a_late_report_while_kept() {
        let mut draft = Draft::default();
        let told = Instant::now();
        draft.note_told_lost(
            told,
            ToldLost::Untaken,
            Some("l:7".to_string()),
            "first".to_string(),
        );
        draft.note_told_lost(told, ToldLost::Undelivered, None, "second".to_string());
        assert!(draft.wrote_message("first", AgentId::TEST));
        assert!(draft
            .take_reported_message(told, "other", AgentId::TEST)
            .is_empty());
        let [(as_what, message)] = &draft.take_reported_message(told, "first", AgentId::TEST)[..]
        else {
            panic!("the message is found, alone");
        };
        assert_eq!(*as_what, ToldLost::Untaken);
        assert_eq!(message.id.as_deref(), Some("l:7"));
        assert!(
            draft
                .take_reported_message(told, "first", AgentId::TEST)
                .is_empty(),
            "once"
        );
        assert!(draft
            .take_reported_message(told + TOLD_KEPT_FOR, "second", AgentId::TEST)
            .is_empty());
        assert!(!draft.wrote_message("second", AgentId::TEST));
    }

    /// The messages a turn's end found untaken are taken off by a report of one sent, whenever it
    /// comes, and a check for one end leaves what a later end found: each end has its own grace.
    #[test]
    fn untaken_messages_are_kept_per_turn_end_until_reported() {
        let mut draft = Draft::default();
        let first_end = Instant::now();
        draft.message_written_mid_turn(first_end, "first", true);
        draft.message_written_mid_turn(first_end, "taken late", true);
        assert!(draft.turn_ended(first_end).0);
        assert_eq!(draft.held_messages().count(), 0);
        let second_end = first_end + Duration::from_secs(1);
        draft.message_written_mid_turn(second_end, "second", true);
        assert!(draft.turn_ended(second_end).0);
        assert!(
            !draft.turn_ended(second_end).0,
            "nothing held is left to move"
        );

        draft.prompt_sent(Some("taken late"), AgentId::TEST);
        let due: Vec<_> = draft
            .take_untaken(first_end)
            .into_iter()
            .map(|message| message.text)
            .collect();
        assert_eq!(due, ["first"]);
        let later: Vec<_> = draft
            .take_untaken(second_end)
            .into_iter()
            .map(|message| message.text)
            .collect();
        assert_eq!(later, ["second"]);
        assert!(
            draft.take_untaken(second_end).is_empty(),
            "none is told twice"
        );
    }

    /// A record that has overflowed still tells a prompt from before a fragment, one it kept, from
    /// a later one, which ends a takeover.
    #[test]
    fn an_overflowed_record_still_tells_a_later_prompt_from_an_earlier_one() {
        let mut draft = Draft::default();
        draft.prompt_sent(Some("sent before"), AgentId::GROK);
        for at in 0..300 {
            draft.submission(None, format!("message {at}"));
        }
        assert!(draft.overflowed);
        draft.mark_fragment("message 299");
        draft.prompt_sent(Some("later"), AgentId::GROK);
        assert!(draft.sent_after_fragment(Some("later"), AgentId::GROK));
        draft.prompt_sent(Some("sent before"), AgentId::GROK);
        assert!(!draft.sent_after_fragment(Some("sent before"), AgentId::GROK));
    }

    /// The message a write records as the latest is the one the caller names, not the latest
    /// submission the record kept: past the record's room the submissions are no longer kept at all.
    #[test]
    fn the_message_written_is_the_text_the_caller_names() {
        let now = Instant::now();
        let mut draft = Draft::default();
        assert_eq!(draft.message_text(), None);
        draft.message_written(now, "mine");
        assert_eq!(draft.message_text(), Some("mine"));
        assert!(!draft.typed_since_message());

        let mut overflowed = Draft::default();
        for at in 0..300 {
            overflowed.submission(None, format!("message {at}"));
        }
        assert!(overflowed.overflowed);
        overflowed.message_written(now, "after the overflow");
        assert_eq!(overflowed.message_text(), Some("after the overflow"));

        let mut other = Draft::default();
        other.submission(None, "someone else".to_string());
        other.message_written(now, "mine");
        assert_eq!(other.message_text(), Some("mine"));
        draft.typed(b"x", 10, now);
        assert!(draft.typed_since_message());
        draft.message_written(now, "next");
        assert_eq!(draft.message_text(), Some("next"));
        assert!(!draft.typed_since_message());
    }

    /// Octoboard's own keys that emptied the box leave the typing record holding nothing; text
    /// the record knew of is gone with them. A record that has overflowed keeps holding.
    #[test]
    fn a_box_octoboard_emptied_leaves_the_record_holding_nothing() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"draft", 10, typed);
        assert!(draft.holds() && draft.knows_text());
        draft.cleared_by_octoboard();
        assert!(!draft.holds() && !draft.knows_text());

        // Text typed and removed again leaves none for the record to know of, though it still holds.
        let mut removed = Draft::default();
        removed.typed(b"ab\x7f\x7f", 10, typed);
        assert!(removed.holds() && !removed.knows_text());
        removed.typed(b"cd", 11, typed);
        assert!(removed.knows_text());

        let mut overflowed = Draft::default();
        for at in 0..300 {
            overflowed.submission(None, format!("message {at}"));
        }
        overflowed.cleared_by_octoboard();
        assert!(
            overflowed.holds(),
            "an overflowed record cannot tell what is left"
        );
    }

    /// Keys that leave the box empty — a lone Esc, text cleared again, a recalled prompt whose
    /// text the mirror cannot know, a prompt sent that no hook matched — stop holding once an
    /// empty box is read off a screen the agent printed after them, at least `KEY_SETTLE` after.
    #[test]
    fn an_empty_box_ends_the_hold_only_once_the_keys_can_have_been_drawn() {
        let typed = Instant::now();
        for keys in [
            &b"abc\x15"[..],
            b"typed\r",
            b"ab\x1b[D\x17",
            b"x\x1b[1;5D\x1b[3~",
            b"\x7f\x0b",
        ] {
            let mut draft = Draft::default();
            draft.typed(keys, 10, typed);
            assert!(draft.holds());
            draft.shown_empty(10, typed + KEY_SETTLE);
            assert!(draft.holds(), "{keys:?}: nothing printed since the keys");
            draft.shown_empty(11, typed + KEY_SETTLE - Duration::from_millis(1));
            assert!(
                draft.holds(),
                "{keys:?}: printed perhaps before the keys were read"
            );
            draft.shown_empty(11, typed + KEY_SETTLE);
            assert!(!draft.holds(), "{keys:?}");
        }
    }

    /// Text the mirror knows was typed and not removed, and a key still waiting for the rest of
    /// its bytes, keep the hold whatever the box shows: the screen showing it empty was drawn
    /// before them, or reads a box the key has yet to change.
    #[test]
    fn known_text_or_an_unfinished_key_holds_over_an_empty_box() {
        let typed = Instant::now();
        for keys in [
            &b"draft"[..],
            b"\x1b[200~pasted",
            b"\x1b[1;",
            &[0xe7, 0x8c][..],
        ] {
            let mut draft = Draft::default();
            draft.typed(keys, 10, typed);
            draft.shown_empty(11, typed + KEY_SETTLE * 4);
            assert!(draft.holds(), "{keys:?}");
        }
        let mut overflowed = Draft::default();
        for at in 0..300 {
            overflowed.submission(None, format!("message {at}"));
        }
        overflowed.typed(b"\x1b", 10, typed);
        overflowed.shown_empty(11, typed + KEY_SETTLE);
        assert!(overflowed.holds(), "an overflowed record still holds");
    }

    /// After an empty box ended the hold the mirror starts from it, so a prompt typed next is
    /// matched to its hook again although the keys before left the mirror unknown.
    #[test]
    fn a_prompt_typed_after_an_empty_box_is_matched_again() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"x\x03", 10, typed);
        draft.shown_empty(11, typed + KEY_SETTLE);
        assert!(!draft.holds());
        draft.typed(b"next\r", 20, typed + KEY_SETTLE);
        assert!(draft.holds());
        draft.prompt_sent(Some("next"), AgentId::CLAUDE);
        assert!(!draft.holds());
    }

    /// A lone Esc typed while nothing was held needs nothing printed after it: an empty box read
    /// `KEY_SETTLE` after it ends the hold. One after other keys still held waits for output.
    #[test]
    fn a_lone_escape_typed_while_nothing_was_held_needs_no_output_after_it() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.shown_empty(10, typed + KEY_SETTLE - Duration::from_millis(1));
        assert!(draft.holds());
        draft.shown_empty(10, typed + KEY_SETTLE);
        assert!(!draft.holds());

        let mut draft = Draft::default();
        draft.typed(b"abc\x15", 10, typed);
        draft.typed(b"\x1b", 10, typed);
        draft.shown_empty(10, typed + KEY_SETTLE * 4);
        assert!(draft.holds(), "keys before the Esc were still held");
        draft.shown_empty(11, typed + KEY_SETTLE);
        assert!(!draft.holds());

        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.typed_mid_turn();
        draft.shown_empty(10, typed + KEY_SETTLE * 4);
        assert!(
            draft.holds(),
            "an Esc that cancels a turn may have the prompt put back late"
        );
        draft.shown_empty(11, typed + KEY_SETTLE);
        assert!(!draft.holds());
    }

    /// A key that may put text the mirror cannot know in the box keeps the hold over an empty box
    /// however long ago it was typed and whatever was printed since: drawn late, its text would
    /// take a message in after it. A matching submission after it ends that hold.
    #[test]
    fn a_key_that_may_put_unknown_text_in_the_box_holds_over_an_empty_box() {
        let typed = Instant::now();
        for keys in [
            &b"\x1b[A"[..],
            b"\x1bOA",
            b"\x1b[B",
            b"\x1b[1;5A",
            b"\t",
            b"\x19",
            b"\x12",
            b"\x10",
            b"\x0e",
            b"\x16",
            b"\x13",
            b"\x1f",
            b"\x05",
            b"\x06",
            b"\x1b[C",
            b"\x1b[F",
            b"\x1b[4~",
            b"\x1by",
            b"\x1b\x1b",
            b"/mo\r",
            b"see @fi\r",
            b"\x1b[Z",
        ] {
            let mut draft = Draft::default();
            draft.typed(keys, 10, typed);
            draft.shown_empty(11, typed + KEY_SETTLE * 4);
            assert!(draft.holds(), "{keys:?}");
        }
        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.typed(b"\x1b", 10, typed + KEY_SETTLE);
        draft.shown_empty(11, typed + KEY_SETTLE * 4);
        assert!(draft.holds(), "a second Esc on its own");

        let mut draft = Draft::default();
        // The recalled prompt sent, whose text the mirror does not know, then a typed one.
        draft.typed(b"\x1b[A\r", 10, typed);
        draft.typed(b"new\r", 11, typed);
        draft.prompt_sent(Some("new"), AgentId::CLAUDE);
        assert!(!draft.holds());
        draft.typed(b"\x1b", 12, typed);
        draft.shown_empty(13, typed + KEY_SETTLE);
        assert!(
            !draft.holds(),
            "an acknowledged submission ends what the Up held"
        );
    }

    /// Two Escs make a double press only when the second comes soon after the first, whether or not
    /// the box was read empty between them: one long after, or after a message of Octoboard's went
    /// in between, is a key of its own and needs no output.
    #[test]
    fn only_a_second_escape_soon_after_the_first_is_a_double_press() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.shown_empty(10, typed + KEY_SETTLE);
        assert!(!draft.holds());
        let later = typed + Duration::from_secs(10);
        draft.typed(b"\x1b", 10, later);
        draft.shown_empty(10, later + KEY_SETTLE);
        assert!(
            !draft.holds(),
            "an Esc long after the first, the box shown empty between"
        );

        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.typed(b"\x1b", 10, later);
        draft.shown_empty(10, later + KEY_SETTLE);
        assert!(!draft.holds(), "an Esc long after the first");

        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.shown_empty(10, typed + KEY_SETTLE);
        assert!(!draft.holds());
        let soon = typed + KEY_SETTLE + Duration::from_millis(100);
        draft.typed(b"\x1b", 10, soon);
        draft.shown_empty(11, soon + KEY_SETTLE * 4);
        assert!(
            draft.holds(),
            "a double press, though the box was shown empty between the two"
        );

        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.message_written(typed + KEY_SETTLE, "message");
        draft.typed(b"\x1b", 10, soon);
        draft.shown_empty(11, soon + KEY_SETTLE * 4);
        assert!(
            !draft.holds(),
            "a message of Octoboard's went in between the two"
        );

        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.typed(
            b"\x1b",
            10,
            typed + DOUBLE_ESCAPE - Duration::from_millis(1),
        );
        draft.shown_empty(11, typed + DOUBLE_ESCAPE * 4);
        assert!(draft.holds(), "a double press");
        assert!(draft.may_hold_unknown_text());
    }

    /// A message of Octoboard's written after a key that may bring back unknown text ends what that
    /// key holds: an empty box read after it ends the hold again.
    #[test]
    fn a_message_written_after_a_history_key_lets_an_empty_box_end_the_hold() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b[A", 10, typed);
        draft.typed(b"\x15\x15", 11, typed);
        draft.shown_empty(12, typed + KEY_SETTLE * 4);
        assert!(draft.holds());
        draft.submission(None, "message".to_string());
        draft.message_written(typed + KEY_SETTLE, "message");
        assert!(!draft.may_hold_unknown_text());
        draft.shown_empty(12, typed + KEY_SETTLE * 4);
        assert!(!draft.holds());
    }

    /// A key typed less than `KEY_SETTLE` ago may have left text the screen does not show yet when
    /// it typed text, may bring back text, or came while the mirror does not know the box's text.
    /// Text cleared again, or a key that only moves back over an empty box, leaves none.
    #[test]
    fn a_young_key_may_leave_undrawn_text_unless_it_leaves_the_box_known_empty() {
        let typed = Instant::now();
        let young = typed + KEY_SETTLE - Duration::from_millis(1);
        for (keys, undrawn) in [
            (&b"abc"[..], true),
            (b"\x1b[A", true),
            (b"ab\x1b[D", true),
            (b"\x1b", true),
            (b"ab\x1b[Dc", true),
            (b"abc\x15", false),
            (b"typed\r", false),
        ] {
            let mut draft = Draft::default();
            draft.typed(keys, 10, typed);
            assert_eq!(draft.text_may_be_undrawn(young), undrawn, "{keys:?}");
            assert!(!draft.text_may_be_undrawn(typed + KEY_SETTLE), "{keys:?}");
        }
    }

    /// A message written less than `KEY_SETTLE` after a key that may insert does not end what that
    /// key holds: its text can land after the message.
    #[test]
    fn a_message_written_right_after_an_inserting_key_keeps_its_hold() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x16", 10, typed);
        draft.message_written(typed + KEY_SETTLE - Duration::from_millis(1), "message");
        assert!(draft.may_hold_unknown_text());
        draft.message_written(typed + KEY_SETTLE, "message");
        assert!(!draft.may_hold_unknown_text());
    }

    /// A lone Esc the empty box settled is a whole key: the next key is not read as Alt and a
    /// prompt typed after it is matched to its hook.
    #[test]
    fn a_lone_escape_an_empty_box_settled_leaves_the_next_key_alone() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        draft.shown_empty(11, typed + KEY_SETTLE);
        assert!(!draft.holds());
        draft.typed(b"next\r", 20, typed + KEY_SETTLE);
        draft.prompt_sent(Some("next"), AgentId::CLAUDE);
        assert!(!draft.holds());
    }

    /// A lone Esc leaves the mirror waiting for a next byte; once it is `KEY_SETTLE` old it is a
    /// whole key, and a key of Octoboard's may follow it. The start of a longer sequence is not.
    #[test]
    fn a_lone_escape_becomes_an_input_boundary_once_it_is_settled() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b", 10, typed);
        assert!(!draft.at_input_boundary(typed));
        assert!(draft.at_input_boundary(typed + KEY_SETTLE));
        draft.typed(b"[1;", 10, typed);
        assert!(!draft.at_input_boundary(typed + KEY_SETTLE * 4));
    }

    /// A key sequence that never gets the rest of its bytes — a bracketed paste never closed, the
    /// `ESC [` an Alt-[ leaves — is abandoned once its last byte is `ABANDONED_SEQUENCE` old, and
    /// not before; it still is no input boundary, which a stash or a clearing key waits for.
    #[test]
    fn an_incomplete_sequence_is_abandoned_after_a_while_but_stays_incomplete() {
        for first in [&b"\x1b[200~draft"[..], &b"\x1b["[..]] {
            let typed = Instant::now();
            let mut draft = Draft::default();
            draft.typed(first, 10, typed);
            assert!(
                !draft.sequence_abandoned(typed + ABANDONED_SEQUENCE - KEY_SETTLE),
                "{first:?}"
            );
            assert!(
                draft.sequence_abandoned(typed + ABANDONED_SEQUENCE),
                "{first:?}"
            );
            assert!(
                !draft.at_input_boundary(typed + ABANDONED_SEQUENCE),
                "{first:?}"
            );
        }
    }

    #[test]
    fn a_partial_paste_escape_or_utf8_character_cannot_be_taken_over() {
        for (first, rest) in [
            (&b"\x1b[200~draft"[..], &b"\x1b[201~"[..]),
            (&b"\x1b[1;"[..], &b"5D"[..]),
            (&b"\x1bO"[..], &b"D"[..]),
            (&[0xe7, 0x8c][..], &[0xab][..]),
        ] {
            let mut draft = Draft::default();
            draft.input(first);
            assert!(!draft.at_input_boundary(Instant::now()));
            draft.input(rest);
            assert!(draft.at_input_boundary(Instant::now()));
        }
    }

    #[test]
    fn only_a_matching_submission_acknowledges_the_input_before_its_enter() {
        let mut draft = Draft::default();
        draft.submission(None, "program".to_string());
        draft.input(b"first\rnext draft");
        draft.prompt_sent(Some("program"), AgentId::GROK);
        draft.prompt_sent(Some("background notification"), AgentId::GROK);
        assert!(draft.holds());
        draft.prompt_sent(Some("first"), AgentId::GROK);
        assert!(draft.holds(), "typing after Enter is a new draft");
        draft.input(b"\r");
        draft.prompt_sent(Some("next draft"), AgentId::GROK);
        assert!(!draft.holds());
    }

    #[test]
    fn paste_and_enter_in_one_chunk_can_be_acknowledged_but_embedded_enters_cannot() {
        let mut draft = Draft::default();
        for chunk in [&b"\x1b[20"[..], b"0~line one\rline two\x1b[201~"] {
            draft.input(chunk);
        }
        draft.prompt_sent(Some("line one\nline two"), AgentId::GROK);
        assert!(draft.holds());
        draft.input(b"\r");
        draft.prompt_sent(Some("line one\nline two"), AgentId::GROK);
        assert!(!draft.holds());
        draft.input(b"\x1b[200~next\nlines\x1b[201~\r");
        draft.prompt_sent(Some("next\nlines"), AgentId::GROK);
        assert!(!draft.holds());
    }

    #[test]
    fn non_submitting_enters_and_unknown_edits_do_not_make_later_submissions_lag() {
        let mut draft = Draft::default();
        draft.input(b"\r/model\rhello\x1b[A\r");
        draft.prompt_sent(Some("a recalled prompt"), AgentId::GROK);
        assert!(
            !draft.holds(),
            "the Enter over the recalled prompt was taken"
        );
        draft.input(b"a simple prompt\r");
        draft.prompt_sent(Some("a simple prompt"), AgentId::GROK);
        assert!(!draft.holds());
    }

    #[test]
    fn an_enter_over_unknown_text_is_acknowledged_by_the_prompt_the_agent_reports() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b[A\t", 10, typed);
        assert!(draft.may_hold_unknown_text());
        draft.typed(b"\r", 11, typed);
        assert!(
            draft.may_hold_unknown_text(),
            "an Enter nothing reported taken does not end it"
        );
        draft.prompt_sent(Some("whatever the box held"), AgentId::CLAUDE);
        assert!(!draft.may_hold_unknown_text());
        assert!(!draft.holds());
    }

    #[test]
    fn each_report_no_known_submission_matches_takes_the_oldest_enter_over_unknown_text() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b[A\r", 10, typed);
        draft.typed(b"\x1b[A\r", 11, typed);
        draft.prompt_sent(Some("the first recalled prompt"), AgentId::CLAUDE);
        assert!(draft.holds(), "the second Enter is still unaccounted for");
        assert!(draft.may_hold_unknown_text());
        draft.prompt_sent(Some("the second recalled prompt"), AgentId::CLAUDE);
        assert!(!draft.holds());
        assert!(!draft.may_hold_unknown_text());
    }

    #[test]
    fn a_report_without_a_prompt_text_acknowledges_no_enter_over_unknown_text() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\t\r", 10, typed);
        draft.prompt_sent(None, AgentId::CLAUDE);
        assert!(draft.holds());
        assert!(draft.may_hold_unknown_text());
    }

    #[test]
    fn a_message_of_octoboards_the_agent_reports_is_not_taken_for_an_enter_over_unknown_text() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b[A\r", 10, typed);
        draft.message_written_mid_turn(typed + KEY_SETTLE * 2, "a message", true);
        draft.prompt_sent(Some("a message"), AgentId::CLAUDE);
        assert!(draft.holds(), "the Enter is still unaccounted for");
        draft.prompt_sent(Some("what the user sent"), AgentId::CLAUDE);
        assert!(!draft.holds());
    }

    #[test]
    fn a_known_submission_a_report_matches_discards_the_older_enters_over_unknown_text() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        // This Enter submitted nothing (a dialog took it): no prompt is ever reported for it.
        draft.typed(b"\x1b[A\r", 10, typed);
        draft.typed(b"hello\r", 11, typed);
        draft.prompt_sent(Some("hello"), AgentId::CLAUDE);
        assert!(!draft.holds());
        // A later Enter over unknown text is taken by the next prompt no known submission
        // matches, which the discarded one cannot have taken.
        draft.typed(b"\x1b[A\r", 12, typed);
        assert!(draft.holds());
        draft.prompt_sent(Some("a recalled prompt"), AgentId::CLAUDE);
        assert!(!draft.holds());
        assert!(!draft.may_hold_unknown_text());
    }

    #[test]
    fn a_known_submission_leaves_a_later_enter_over_unknown_text_to_be_taken() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"hello\r", 10, typed);
        draft.typed(b"\x1b[A\r", 11, typed);
        draft.prompt_sent(Some("hello"), AgentId::CLAUDE);
        assert!(draft.holds());
        draft.prompt_sent(Some("a recalled prompt"), AgentId::CLAUDE);
        assert!(!draft.holds());
    }

    #[test]
    fn an_enter_over_known_command_text_is_not_one_over_unknown_text() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"/model\r", 10, typed);
        draft.prompt_sent(Some("a prompt of something else"), AgentId::CLAUDE);
        assert!(draft.holds(), "no Enter is left for the report to take");
    }

    #[test]
    fn enters_over_unknown_text_are_remembered_up_to_a_bound() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        for _ in 0..UNKNOWN_ENTERS_KEPT + 44 {
            draft.typed(b"\x1b[A\r", 10, typed);
        }
        for at in 0..UNKNOWN_ENTERS_KEPT - 1 {
            draft.prompt_sent(Some(&format!("prompt {at}")), AgentId::CLAUDE);
        }
        assert!(
            draft.holds(),
            "the oldest Enters past the bound were forgotten"
        );
        draft.prompt_sent(Some("the last"), AgentId::CLAUDE);
        assert!(!draft.holds());
    }

    #[test]
    fn a_mouse_report_in_any_form_inserts_nothing_and_leaves_the_text_unknown() {
        let typed = Instant::now();
        for report in [
            &b"\x1b[<0;10;5M"[..],
            b"\x1b[<0;10;5m",
            b"\x1b[<64;120;40M",
            b"\x1b[<32;7;9M",
        ] {
            let mut draft = Draft::default();
            draft.typed(report, 10, typed);
            assert!(!draft.may_hold_unknown_text(), "{report:?}");
            let mut draft = Draft::default();
            draft.typed(b"hi", 10, typed);
            draft.typed(report, 11, typed);
            assert!(!draft.may_hold_unknown_text(), "{report:?}");
            assert!(!draft.knows_text(), "{report:?}");
        }
        let mut draft = Draft::default();
        draft.typed(b"hi", 10, typed);
        draft.typed(b"\x1b[<0;1", 11, typed);
        draft.typed(b"0;5M", 12, typed);
        assert!(!draft.may_hold_unknown_text(), "split across writes");
    }

    #[test]
    fn an_enter_a_view_took_is_passed_over_once_the_box_is_seen_empty() {
        let typed = Instant::now();
        let mut draft = Draft::default();
        draft.typed(b"\x1b[<0;1;1M\r", 10, typed);
        draft.shown_empty(11, typed + KEY_SETTLE * 4);
        draft.typed(b"\x1b[<0;1;1M\r", 12, typed + KEY_SETTLE * 5);
        assert!(draft.holds());
        draft.prompt_sent(Some("a recalled prompt"), AgentId::CLAUDE);
        assert!(!draft.holds());
        assert!(!draft.may_hold_unknown_text());
    }

    #[test]
    fn clearing_a_draft_does_not_acknowledge_it_and_alt_enter_inserts_a_newline() {
        let mut draft = Draft::default();
        draft.input(b"draft\x15");
        draft.prompt_sent(Some("draft"), AgentId::GROK);
        assert!(draft.holds());
        draft.input(b"first\x1b\rsecond\r");
        draft.prompt_sent(Some("first\nsecond"), AgentId::GROK);
        assert!(!draft.holds());
    }

    #[test]
    fn backspace_removes_one_unicode_character() {
        let mut draft = Draft::default();
        draft.input("hi猫".as_bytes());
        draft.input(b"\x7f!\r");
        draft.prompt_sent(Some("hi!"), AgentId::GROK);
        assert!(!draft.holds());
    }

    #[test]
    fn excess_candidates_stay_bounded_and_cannot_be_acknowledged_out_of_order() {
        let mut draft = Draft::default();
        for _ in 0..1000 {
            draft.input(b"ignored\r");
        }
        assert_eq!(draft.submissions.len(), 256);
        draft.prompt_sent(Some("ignored"), AgentId::GROK);
        assert!(draft.holds());
    }

    #[test]
    fn codex_trims_only_outer_whitespace_when_matching_a_pasted_submission() {
        let mut draft = Draft::default();
        draft.input(b"\x1b[200~\n  first\nsecond\n\n\x1b[201~\r");
        draft.prompt_sent(Some("first\nsecond"), AgentId::CODEX);
        assert!(!draft.holds());
    }

    #[test]
    fn claude_paste_wrapper_normalization_is_applied_to_candidates_too() {
        let mut draft = Draft::default();
        draft.input(b" leading space\r");
        draft.prompt_sent(Some("leading space"), AgentId::CLAUDE);
        assert!(!draft.holds());
    }

    /// A prompt recorded at launch (`LiveSession::note_launch_prompt`) is cleared when the agent
    /// reports sending it. Grok Build reports a prompt verbatim and matches it as it is, so only
    /// the text exactly as it was passed is cleared; one recorded with a leading space the agent
    /// never got stays pending.
    #[test]
    fn a_launch_prompt_recorded_as_passed_is_cleared_when_grok_reports_it() {
        let mut draft = Draft::default();
        draft.submission(None, "- update deps".to_string());
        draft.prompt_sent(Some("- update deps"), AgentId::GROK);
        assert!(draft.submissions.is_empty());

        draft.submission(None, " - update deps".to_string());
        draft.prompt_sent(Some("- update deps"), AgentId::GROK);
        assert_eq!(draft.submissions.len(), 1);
    }

    /// Claude Code reports a command-line prompt without the invisible characters it removed from
    /// it and with the ones it kept, while the launch prompt is recorded as it was passed, with
    /// all of them: the record is cleared by either report, since they are ignored in the match.
    #[test]
    fn a_launch_prompt_is_cleared_whichever_invisible_characters_claude_reports_it_without() {
        const TASK: &str = "## Goal\n\n\u{2068}\u{0645}\u{06CC}\u{200C}\u{062E}\u{2069} \u{0915}\u{094D}\u{200D}\u{0937}";
        for reported in [
            // The isolates removed, the non-joiner and the joiner kept.
            "## Goal\n\n\u{0645}\u{06CC}\u{200C}\u{062E} \u{0915}\u{094D}\u{200D}\u{0937}",
            // Nothing removed.
            TASK,
        ] {
            let mut draft = Draft::default();
            draft.submission(None, TASK.to_string());
            draft.prompt_sent(Some(reported), AgentId::CLAUDE);
            assert!(draft.submissions.is_empty(), "{reported:?}");
        }

        let mut draft = Draft::default();
        draft.submission(None, TASK.to_string());
        draft.prompt_sent(Some("## Goal\n\nanother prompt"), AgentId::CLAUDE);
        assert_eq!(draft.submissions.len(), 1);
    }

    /// A message Octoboard wrote holds no invisible character, so for it the match is the exact
    /// one it was, a leading space and a paste wrapper aside; for Grok Build nothing is ignored.
    #[test]
    fn a_written_messages_match_is_exact_apart_from_what_the_provider_ignores() {
        let mut draft = Draft::default();
        draft.submission(None, "report: done".to_string());
        draft.prompt_sent(Some("report: done."), AgentId::CLAUDE);
        assert_eq!(draft.submissions.len(), 1);
        draft.prompt_sent(Some("report: done"), AgentId::CLAUDE);
        assert!(draft.submissions.is_empty());

        draft.submission(None, "a\u{200C}b".to_string());
        draft.prompt_sent(Some("ab"), AgentId::GROK);
        assert_eq!(draft.submissions.len(), 1);
    }

    /// A reader that tells messages joined into one prompt as the agent of a joining provider
    /// would: each message whole, in order, a blank line between two.
    struct Joining;

    impl crate::session::screen::ScreenReader for Joining {
        fn joined_messages(
            &self,
            typed: &[&str],
            reported: &str,
        ) -> Option<std::ops::Range<usize>> {
            typed
                .windows(2)
                .position(|pair| pair.join("\n\n") == reported)
                .map(|at| at..at + 2)
        }
    }

    static JOINING: Joining = Joining;

    /// Has the test-only provider read prompts with [`Joining`], on this thread while it lives.
    fn joining() -> crate::test_support::test_provider::Declared<
        &'static dyn crate::session::screen::ScreenReader,
    > {
        crate::test_support::test_provider::declaring_screen(&JOINING)
    }

    /// Two messages written mid-turn that the agent took together as one prompt are each taken:
    /// held no longer, so its turn's end tells neither as not taken. A message the prompt is not
    /// part of stays held.
    #[test]
    fn messages_the_agent_joined_into_one_prompt_are_each_taken() {
        let joined = "first\n\nsecond";
        let now = Instant::now();
        {
            let _joining = joining();
            let mut draft = Draft::default();
            for text in ["zeroth", "first", "second", "third"] {
                draft.message_written_mid_turn(now, text, true);
                draft.message_written_as(Some(format!("launch:{text}")));
            }
            assert!(draft.wrote_message(joined, AgentId::TEST));
            draft.prompt_sent(Some(joined), AgentId::TEST);
            let held: Vec<_> = draft
                .held_messages()
                .map(|held| held.text.as_str())
                .collect();
            assert_eq!(held, ["zeroth", "third"]);
            assert!(!draft.message_reported("launch:third"));
            // Untaken at the turn's end, they are taken off by the joined prompt reported later.
            let mut draft = Draft::default();
            draft.message_written_mid_turn(now, "first", true);
            draft.message_written_as(Some("launch:1".to_string()));
            draft.message_written_mid_turn(now, "second", true);
            draft.message_written_as(Some("launch:2".to_string()));
            assert!(draft.turn_ended(now).0);
            draft.prompt_sent(Some(joined), AgentId::TEST);
            assert!(draft.take_untaken(now).is_empty());
            assert!(draft.message_reported("launch:2"));
        }
        // A reader that cannot tell a join counts none of them taken.
        let mut draft = Draft::default();
        draft.message_written_mid_turn(now, "first", true);
        draft.message_written_mid_turn(now, "second", true);
        draft.prompt_sent(Some(joined), AgentId::TEST);
        assert_eq!(draft.held_messages().count(), 2);
    }

    /// Messages told as not carried out that a later prompt shows the agent took together are
    /// each found by it, in their order, and only once.
    #[test]
    fn messages_told_lost_are_found_by_a_late_prompt_that_joined_them() {
        let _joining = joining();
        let joined = "first\n\nsecond";
        let mut draft = Draft::default();
        let told = Instant::now();
        draft.note_told_lost(
            told,
            ToldLost::Untaken,
            Some("l:1".to_string()),
            "first".to_string(),
        );
        draft.note_told_lost(
            told,
            ToldLost::Untaken,
            Some("l:2".to_string()),
            "second".to_string(),
        );
        assert!(draft.wrote_message(joined, AgentId::TEST));
        let found: Vec<_> = draft
            .take_reported_message(told, joined, AgentId::TEST)
            .into_iter()
            .map(|(as_what, message)| (as_what, message.id))
            .collect();
        assert_eq!(
            found,
            [
                (ToldLost::Untaken, Some("l:1".to_string())),
                (ToldLost::Untaken, Some("l:2".to_string()))
            ]
        );
        assert!(draft
            .take_reported_message(told, joined, AgentId::TEST)
            .is_empty());
    }

    #[test]
    fn a_prompt_that_joins_messages_in_an_older_history_prefers_a_current_single_match() {
        let _joining = joining();
        let prompt = "first\n\nsecond";
        let now = Instant::now();
        for told in [false, true] {
            let mut draft = Draft::default();
            for text in ["first", "second"] {
                if told {
                    draft.note_told_lost(now, ToldLost::Untaken, None, text.into());
                } else {
                    draft.message_written_mid_turn(now, text, true);
                }
            }
            if !told {
                assert!(draft.turn_ended(now).0);
            }
            draft.message_written_mid_turn(now, prompt, true);
            draft.message_written_as(Some("launch:3".into()));

            assert!(draft.prompt_sent(Some(prompt), AgentId::TEST).is_empty());
            assert!(draft.message_reported("launch:3"));
            assert_eq!(draft.told.len() + draft.untaken.len(), 2);
        }
    }

    /// Only messages one after another, whole and in their order, are taken together: a prompt
    /// that joins two that are not next to each other in what is held, in another order, or with
    /// one only in part, takes none of them, and a prompt that is one message alone takes just it.
    #[test]
    fn a_prompt_that_joins_messages_not_next_to_each_other_takes_none_of_them() {
        let _joining = joining();
        let joined = |first: &str, second: &str| format!("{first}\n\n{second}");
        let now = Instant::now();
        let held = |texts: &[&str]| {
            let mut draft = Draft::default();
            for text in texts {
                draft.message_written_mid_turn(now, text, true);
            }
            draft
        };
        let left = |draft: &Draft| -> Vec<String> {
            draft
                .held_messages()
                .map(|held| held.text.clone())
                .collect()
        };

        // Not next to each other.
        let mut draft = held(&["first", "between", "second"]);
        let prompt = joined("first", "second");
        assert!(!draft.wrote_message(&prompt, AgentId::TEST));
        draft.prompt_sent(Some(&prompt), AgentId::TEST);
        assert_eq!(left(&draft), ["first", "between", "second"]);

        // In another order than they were written.
        let mut draft = held(&["first", "second"]);
        let prompt = joined("second", "first");
        assert!(!draft.wrote_message(&prompt, AgentId::TEST));
        draft.prompt_sent(Some(&prompt), AgentId::TEST);
        assert_eq!(left(&draft), ["first", "second"]);

        // One of them in part, or with text added.
        for prompt in [joined("first", "seco"), joined("first", "second and more")] {
            let mut draft = held(&["first", "second"]);
            assert!(!draft.wrote_message(&prompt, AgentId::TEST), "{prompt}");
            draft.prompt_sent(Some(&prompt), AgentId::TEST);
            assert_eq!(left(&draft), ["first", "second"], "{prompt}");
        }

        // Two next to each other in the middle, and the ones around them stay.
        let mut draft = held(&["a", "first", "second", "z"]);
        draft.prompt_sent(Some(&joined("first", "second")), AgentId::TEST);
        assert_eq!(left(&draft), ["a", "z"]);

        // A prompt that is one message takes that one alone, even if two before it join to it.
        let prompt = joined("first", "second");
        let mut draft = held(&["first", "second", &prompt]);
        draft.prompt_sent(Some(&prompt), AgentId::TEST);
        assert_eq!(left(&draft), ["first", "second"]);
    }

    /// Submissions the agent took together as one prompt each go, and the latest edit among them
    /// counts as acknowledged; prompts remembered before a fragment that it sent as one are found
    /// as that prompt, so it does not count as sent after the fragment.
    #[test]
    fn submissions_and_prompts_before_a_fragment_joined_into_one_prompt_are_each_found() {
        let _joining = joining();
        let mut draft = Draft::default();
        draft.submission(Some(3), "first".to_string());
        draft.submission(Some(5), "second".to_string());
        draft.submission(None, "third".to_string());
        draft.prompt_sent(Some("first\n\nsecond"), AgentId::TEST);
        let left: Vec<_> = draft
            .submissions
            .iter()
            .map(|(_, text)| text.as_str())
            .collect();
        assert_eq!(left, ["third"]);
        assert_eq!(draft.submitted, 5);

        let mut draft = Draft::default();
        draft.submission(None, "first".to_string());
        draft.submission(None, "second".to_string());
        draft.submission(None, "part".to_string());
        draft.mark_fragment("part");
        assert!(!draft.sent_after_fragment(Some("first\n\nsecond"), AgentId::TEST));
        assert!(
            draft.sent_after_fragment(Some("first"), AgentId::TEST),
            "each is found once"
        );
    }
}
