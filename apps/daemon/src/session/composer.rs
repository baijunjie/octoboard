//! The user's composer requests that are more than a paste and an Enter, written into the agent's
//! terminal: a message with images (image segments of `send_message` or a queued message) and a
//! slash command (`send_command`).
//!
//! **Images.** A message with images is written as its pieces in turn
//! ([`super::term::terminal_pieces`]): in the order the user placed them where the provider keeps
//! an image where it was pasted, else its images first, then its text. Each image path is pasted
//! alone as its own bracketed paste, and the next paste waits until the agent's input box shows
//! that image ([`crate::session::screen::ScreenReader::shows_pasted_image`]): as one more image
//! placeholder than it held before ([`crate::session::screen::ScreenReader::image_placeholders`]),
//! or, where the box scrolls earlier ones out of sight, by the provider's own reading of the
//! image just pasted. Claude Code loses the Enter that follows a path it has not finished reading
//! as an image, and Codex, Grok Build and Pi do not need the wait, which costs them nothing. The
//! number of images is not bounded here: a message has as many as the agent's own box takes. Each
//! text is pasted as a message's is; one an image follows is waited on until the box shows it put
//! whole into what the box held just before its paste, and settled
//! ([`super::paste_apart::paste_shown`]), before the image's
//! path is pasted; a box not recognised before such a paste says nothing of what it held, so the
//! text is pasted only once one is. Since every placeholder is counted against what the box held
//! before the first paste, a message with images waits while no box is recognised
//! (`super::Tail::needs_box_before`), and is tried again: begun on such a box, it could only stop
//! after its first piece. It waits as long as a message waits on a draft it cannot clear, and is
//! then written all the same: a box recognised by its next piece takes it whole, and one that is
//! not ends it in the box only in part, never lost (below). That wait is there
//! as the in-place route was measured with each paste taken before the next
//! (`docs/agent-cli-reference.md`, "Images in the order they were placed"), and a path that arrives
//! among keys a terminal handing pastes over as keys has not finished delivering would be read as
//! part of the text. The last text gets the Enter as a pasted message's does
//! ([`super::paste_apart::submit`]). Every wait is bounded by the agent's pace on the slowest host,
//! and a placeholder that is never drawn (a provider that declares images and counts none) ends the
//! message as one written and left in the input box ([`super::paste_apart::NotSubmitted`]): its
//! first paste is in, so it is told to the user as a message not sent, which is the truth of it,
//! and nothing is pressed blind. One that stops before its last piece is left there only in part
//! (`NotSubmitted::in_part`): the prompt the agent reports once what the box holds is sent is not
//! the message, which delivery keeps as not delivered (`crate::messaging::outbox`), and what it
//! left in the box is a draft to the next message, stashed around it or cleared first.
//!
//! **Commands.** The command line is pasted alone and looked at before its Enter. An agent's
//! slash-command completion runs the highlighted command on an Enter, not what was written: Claude
//! Code run `/probecmd` for a pasted `/probe` whose own file was not loaded yet, and Grok Build only
//! completes a pasted prefix and sends nothing. So a completion that offers another command than
//! the one written has the input box cleared and the command refused
//! ([`super::term::CommandNotRecognised`], or [`super::term::CommandNotFound`] where the agent's
//! list says it has no such command); no completion, or the one written, gets its Enter. An
//! agent's own commands report no prompt, so the Enter is confirmed by the box emptying, not by a
//! hook, and a command left in the box is a message not sent. A completion is shown only for a
//! lone `/word`, so a command with arguments has nothing to check. A provider whose first Enter on a
//! lone `/word` takes the completion into the box instead of running it
//! ([`super::screen::ScreenReader::writes_lone_command_with_trailing_space`]) has a space typed
//! after the lone command once its completion has been looked at and its list read up, as a key of
//! its own, and its Enter waits for the provider to read its list closed
//! ([`super::screen::ScreenReader::list_shown`]), which shows the space landed; no list read up
//! before the space, a list still up after it, or one the provider cannot tell of, leaves the
//! command unsent. OpenCode runs `/name ` on one
//! Enter, and loses an Enter written together with the space. A provider with no way to clear its
//! box ([`super::screen::ScreenReader::clears_input_box_with_ctrl_u`], or a key emptying it at the
//! idle prompt, [`super::screen::ScreenReader::input_box_clearing_key`]) is refused such a bare
//! command before anything is written (`coordinator::messages`), since a wrong completion could
//! not be taken back.
//!
//! The first paste goes in through the same check of an empty box, or the draft's preservation, as
//! any message (`LiveSession::write_message_input_finishing`), and the rest of the sequence runs
//! inside that same step ([`Tail`]), so that a draft stashed around the message is restored by
//! the agent only after the submit key, which is when it does. Every later key goes through a
//! write that is refused once anyone else has written since ([`Gated`]). A command is written only
//! into a box found or made empty, never as the box stands beside other text, which would run
//! together with it.

use std::cell::{Cell, RefCell};
use std::time::Duration;

use super::input_box_clear::{clear_allowance, clear_input_box_in, press_timeout, Cleared};
use super::paste_apart::{self, left_in_part, not_submitted, BeforePaste, Target, Timing};
use super::term::Piece;
use super::{wait, LiveSession, Tail, Written};
use crate::platform::term::{self, Input, PartialWrite};

/// A session that is written to only while nobody else writes: the writes of the keys after the
/// first, each refused once the session's input has seen a write that was not this one's.
struct Gated<'a> {
    live: &'a LiveSession,
    expected: Cell<u64>,
    /// The name of the command whose Enter is pressed, for the gate to look at the completion once
    /// more under the input lock: a popup that came up late offers another command.
    command: Option<&'a str>,
    /// The command a completion offered in place of it when the gate refused for that.
    late: RefCell<Option<String>>,
}

impl<'a> Gated<'a> {
    /// Gates writes on the session's input having counted `writes` and no more.
    fn after(live: &'a LiveSession, writes: u64, command: Option<&'a str>) -> Self {
        Self {
            live,
            expected: Cell::new(writes),
            command,
            late: RefCell::new(None),
        }
    }
}

impl Target for Gated<'_> {
    fn session(&self) -> &str {
        &self.live.id
    }

    fn box_rows(&self) -> Option<Vec<String>> {
        Target::box_rows(self.live)
    }

    fn gone(&self) -> bool {
        Target::gone(self.live)
    }

    fn agent(&self) -> Option<crate::protocol::AgentId> {
        Target::agent(self.live)
    }

    fn press(&self, keys: &[Input]) -> Result<bool, PartialWrite> {
        let written = self.live.write_message_keys_if(
            Some(self.expected.get()),
            || {
                let Some(name) = self.command else {
                    return true;
                };
                match self.live.other_completion(name) {
                    Some(offered) => {
                        *self.late.borrow_mut() = Some(offered);
                        false
                    }
                    None => true,
                }
            },
            keys,
        )?;
        if written {
            self.expected.set(self.expected.get() + 1);
        }
        Ok(written)
    }
}

/// The paste of `piece`: its text, or its image's path alone.
fn paste_of(piece: &Piece) -> Input {
    match piece {
        Piece::Text(text) | Piece::Image(text) => Input::Paste(text.clone()),
    }
}

/// Writes `input`, a later key or paste of a message already begun, through `gated`; `written`
/// counts what of the message is in, and takes `input`'s bytes once it is. One not written leaves
/// the message in the box, as it stands.
fn write_later(gated: &Gated<'_>, input: &Input, written: &mut usize) -> Result<(), PartialWrite> {
    let size = term::encode(std::slice::from_ref(input)).len();
    match gated.press(std::slice::from_ref(input)) {
        Ok(true) => {
            *written += size;
            Ok(())
        }
        Ok(false) => {
            tracing::warn!(
                session = %gated.live.id,
                "a later key or paste of a message was not written: someone else wrote into the \
                 session, or it cannot take keys now"
            );
            Err(not_submitted(*written))
        }
        Err(partial) if partial.written == 0 => {
            tracing::warn!(session = %gated.live.id, error = %partial.error, "a later key or paste of a message could not be written");
            Err(not_submitted(*written))
        }
        Err(partial) => Err(PartialWrite {
            written: *written + partial.written,
            error: partial.error,
        }),
    }
}

impl LiveSession {
    /// Writes a message with images, `pieces` in the order they are pasted (each text framed as a
    /// paste of the message, each image the path of a file that exists, at least one image); see
    /// the module header. `id` is the message's id in the queue. A failure is as a message's:
    /// nothing written at all, or [`paste_apart::NotSubmitted`] for one left in the input box.
    /// **Blocks.**
    pub(crate) fn write_images_message(
        &self,
        id: &str,
        pieces: &[Piece],
        past_grace: bool,
    ) -> Result<(), PartialWrite> {
        self.write_images_with(id, pieces, past_grace, paste_apart::timing())
    }

    fn write_images_with(
        &self,
        id: &str,
        pieces: &[Piece],
        past_grace: bool,
        timing: Timing,
    ) -> Result<(), PartialWrite> {
        let first = paste_of(&pieces[0]);
        // The prompt the agent is expected to report is the text alone where it follows every
        // image; an agent that reports it with the images' placeholders before the text matches
        // it without them (`ScreenReader::same_as_submitted`). A message with text before an
        // image, or of images alone, records none. The prompt an agent reports for text with its
        // images' placeholders among it was never measured (only the box and the model's request
        // were, `docs/agent-cli-reference.md`, "Images in the order they were placed"), and each
        // agent draws its own placeholder (Grok Build a space after it, GitHub Copilot CLI the
        // file's name), so no expected prompt can be built for it: such a message written mid-turn
        // and never taken is not told as `message_not_taken`, as one of images alone is not.
        let prompt = match pieces {
            [images @ .., Piece::Text(text)]
                if images.iter().all(|piece| matches!(piece, Piece::Image(_))) =>
            {
                text.as_str()
            }
            _ => "",
        };
        let tail = Tail {
            then: &|written| self.finish_images(&written, pieces, timing),
            records_prompt: !prompt.is_empty(),
            needs_empty_box: false,
            // Every image is waited on as shown beside what the box held before the first paste,
            // and a first text an image follows is told from what it held: a box not
            // recognised then says nothing of either, and a message begun on one could only stop
            // part-way, its first piece in the box. So it waits for one, for a bounded time.
            needs_box_before: true,
            images: pieces
                .iter()
                .filter(|piece| matches!(piece, Piece::Image(_)))
                .count(),
            bytes: pieces
                .iter()
                .map(|piece| term::encode(&[paste_of(piece)]).len())
                .sum(),
        };
        self.write_message_input_finishing(
            id,
            std::slice::from_ref(&first),
            prompt,
            past_grace,
            Some(&tail),
        )
    }

    /// What follows the first piece's paste: each later piece pasted after every image before it
    /// is seen, and after every text before it is shown, and the Enter.
    fn finish_images(
        &self,
        written: &Written,
        pieces: &[Piece],
        timing: Timing,
    ) -> Result<(), PartialWrite> {
        let mut sent = term::encode(&[paste_of(&pieces[0])]).len();
        // What the box showed just before the first paste, so that a placeholder it held already
        // (a draft written as the box stands) is not taken for the image's.
        let baseline = written.box_before.as_deref().map_or(0, |text| {
            crate::adapter::provider(self.agent)
                .screen()
                .image_placeholders(text)
        });
        let images = pieces
            .iter()
            .filter(|piece| matches!(piece, Piece::Image(_)))
            .count();
        let gated = Gated::after(self, written.writes, None);
        let mut shown = 0;
        let mut last_paste = BeforePaste::Unchecked;
        // What the box showed before the paste of a text an image follows, for the text to be told
        // from it; `None` where no box was recognised, which says nothing of what it held. The
        // first piece's is read with its write, which a tail that needs it refuses without one
        // (`Tail::needs_box_before`).
        let mut before: Option<Vec<String>> = written.box_before.clone().map(|text| vec![text]);
        for (at, piece) in pieces.iter().enumerate() {
            // Whether a piece of the message is still to be written after this one: a message that
            // stops before it is left in the box only in part.
            let more = at + 1 < pieces.len();
            let waited_on = matches!(piece, Piece::Text(_)) && more;
            if at > 0 {
                if waited_on {
                    before = paste_apart::box_read(&gated, timing.paste_taken);
                    if before.is_none() {
                        tracing::warn!(
                            session = %self.id,
                            agent = %self.agent.label(),
                            "the input box was not recognised before a text of a message with \
                             images placed in it; the message is left in it unsent"
                        );
                        return Err(left_in_part(not_submitted(sent)));
                    }
                }
                write_later(&gated, &paste_of(piece), &mut sent).map_err(left_in_part)?;
            }
            let path = match piece {
                Piece::Image(path) => path,
                Piece::Text(text) => {
                    let shown = !waited_on
                        || before.as_deref().is_some_and(|before| {
                            paste_apart::paste_shown(&gated, timing, text, before)
                        });
                    if !shown {
                        tracing::warn!(
                            session = %self.id,
                            agent = %self.agent.label(),
                            "a text of a message with images placed in it was not seen whole in \
                             the input box after what it held; the message is left in it unsent"
                        );
                        // Only a text an image follows is waited on.
                        return Err(left_in_part(not_submitted(sent)));
                    }
                    continue;
                }
            };
            let Some(box_text) =
                self.wait_for_image(path, baseline + shown + 1, timing.paste_taken)
            else {
                tracing::warn!(
                    session = %self.id,
                    agent = %self.agent.label(),
                    shown,
                    of = images,
                    "an attached image was not seen in the input box; the message is left in it \
                     unsent"
                );
                return Err(if more {
                    left_in_part(not_submitted(sent))
                } else {
                    not_submitted(sent)
                });
            };
            // A folded final paste beside earlier text cannot be recognised by removing
            // just the image placeholders. Keep the box that precedes that paste.
            if at > shown && matches!(&pieces[at + 1..], [Piece::Text(_)]) {
                last_paste = BeforePaste::AfterImage(box_text);
            }
            shown += 1;
        }
        // A message that ends in text is submitted as a pasted message is.
        let now: Vec<Input> = match pieces.last() {
            Some(last @ Piece::Text(_)) => vec![paste_of(last)],
            _ => Vec::new(),
        };
        paste_apart::submit_checked(
            &gated,
            timing,
            &now,
            &[Input::Enter],
            last_paste,
            !written.stashed,
            |_| Ok(0),
        )
    }

    /// Waits, for `within` at most, until the box shows the image whose path `path` was just
    /// pasted, the `placeholders`th with every image before it in sight
    /// ([`super::screen::ScreenReader::shows_pasted_image`]); returns the box that showed it. A box that
    /// cannot be read shows none yet. Ends early, as not shown, for a session that is gone.
    fn wait_for_image(&self, path: &str, placeholders: usize, within: Duration) -> Option<String> {
        let screen = crate::adapter::provider(self.agent).screen();
        let mut shown = None;
        wait::wait_for(within, || {
            shown = self
                .input_box(&self.box_screen())
                .filter(|text| screen.shows_pasted_image(text, path, placeholders));
            shown.is_some() || Target::gone(self)
        });
        shown
    }

    /// Writes the slash command `command` (one line, stripped) for the agent to run as one of its
    /// own; see the module header. A failure is as a message's, and
    /// [`super::term::CommandNotRecognised`] where the agent would have run another command,
    /// [`super::term::CommandNotFound`] where its list says it has no such command, or
    /// [`super::term::Unwritable`] where the box holds text that could not be cleared. **Blocks.**
    pub(crate) fn write_command(
        &self,
        id: &str,
        command: &str,
        past_grace: bool,
    ) -> Result<(), PartialWrite> {
        self.write_command_with(id, command, past_grace, paste_apart::timing())
    }

    fn write_command_with(
        &self,
        id: &str,
        command: &str,
        past_grace: bool,
        timing: Timing,
    ) -> Result<(), PartialWrite> {
        let guard = crate::adapter::provider(self.agent)
            .screen()
            .completion_guard(command);
        let paste = [Input::Paste(format!("{command}{guard}"))];
        // A command reports no prompt of its own, so none is recorded for it.
        let tail = Tail {
            then: &|written| self.finish_command(&written, command, &paste, past_grace, timing),
            records_prompt: false,
            needs_empty_box: true,
            needs_box_before: false,
            images: 0,
            bytes: term::encode(&paste).len(),
        };
        self.write_message_input_finishing(id, &paste, command, past_grace, Some(&tail))
    }

    /// What follows `paste`, the paste of `command`: the look at the completion, and the Enter.
    fn finish_command(
        &self,
        written: &Written,
        command: &str,
        paste: &[Input],
        past_grace: bool,
        timing: Timing,
    ) -> Result<(), PartialWrite> {
        let name = command
            .trim_start_matches('/')
            .split_whitespace()
            .next()
            .unwrap_or_default();
        let gated = Gated::after(self, written.writes, Some(name));
        let pasted = term::encode(paste).len();
        let alone = self.checks_composer && !past_grace;
        let result = paste_apart::submit_checked(
            &gated,
            timing,
            paste,
            &[Input::Enter],
            BeforePaste::from_empty_check(alone),
            !written.stashed,
            |_| match self.other_completion(name) {
                Some(offered) => Err(self.refuse_command(command, pasted, Some(offered), &gated)),
                None if self.offers_no_command(command) => {
                    Err(self.refuse_command(command, pasted, None, &gated))
                }
                None => self.space_after_lone_command(&gated, command, timing, pasted),
            },
        );
        // A popup that came up after the look refused the Enter itself.
        match (result, gated.late.take()) {
            (Err(_), Some(offered)) => {
                Err(self.refuse_command(command, pasted, Some(offered), &gated))
            }
            (result, _) => result,
        }
    }

    /// For a provider whose first Enter on a lone `/name` takes its completion rather than running
    /// it ([`super::screen::ScreenReader::writes_lone_command_with_trailing_space`]), the space
    /// typed after a lone command once its completion has been looked at and its list read up,
    /// and the wait for the provider's list to be read closed
    /// ([`super::screen::ScreenReader::list_shown`]), which is what shows the space landed, so
    /// that the Enter after it runs the command: no list read up before the space, a list still up
    /// after it, or one the provider cannot tell of, leaves the command in the box unsent. `written` counts
    /// the bytes of the command already in; the answer is the bytes written here. Nothing for any
    /// other command or provider.
    fn space_after_lone_command(
        &self,
        gated: &Gated<'_>,
        command: &str,
        timing: Timing,
        written: usize,
    ) -> Result<usize, PartialWrite> {
        let screen = crate::adapter::provider(self.agent).screen();
        if command.contains(char::is_whitespace)
            || !screen.writes_lone_command_with_trailing_space()
        {
            return Ok(0);
        }
        // The space goes in only over the list seen up for the command: with no list, or one the
        // provider cannot tell of, the space could not be seen to land, and the agent may not
        // know the command; it is left in the box unsent.
        if screen.list_shown(&self.screen_text_undimmed()) != Some(true) {
            tracing::warn!(
                session = %self.id,
                "no list was seen up for a lone command; it was not sent"
            );
            return Err(not_submitted(written));
        }
        let mut sent = written;
        write_later(gated, &Input::Text(" ".to_string()), &mut sent)?;
        let closed = wait::wait_for(timing.submit_taken, || {
            screen.list_shown(&self.screen_text_undimmed()) == Some(false) || Target::gone(self)
        });
        if closed && !Target::gone(self) {
            Ok(sent - written)
        } else {
            tracing::warn!(
                session = %self.id,
                "the list was not seen closed after the space typed after a command"
            );
            Err(not_submitted(sent))
        }
    }

    /// The command the agent's completion offers in place of `name`, the one written, if it offers
    /// another: an Enter would run that one.
    fn other_completion(&self, name: &str) -> Option<String> {
        let offered = crate::adapter::provider(self.agent)
            .screen()
            .command_completion(&self.screen_text_undimmed())?;
        (offered.trim_start_matches('/') != name).then_some(offered)
    }

    /// Whether the agent's list, up for the lone command `command` (`/name`, no arguments), says
    /// it has no such command ([`super::screen::ScreenReader::list_offers_no_command`]).
    fn offers_no_command(&self, command: &str) -> bool {
        !command.contains(char::is_whitespace)
            && crate::adapter::provider(self.agent)
                .screen()
                .list_offers_no_command(&self.screen_text_undimmed())
    }

    /// Refuses the command `command`, whose paste was `written` bytes, with the box cleared, because
    /// `offered` would run in its place, or, with none, because the agent has no such command.
    fn refuse_command(
        &self,
        command: &str,
        written: usize,
        offered: Option<String>,
        gated: &Gated<'_>,
    ) -> PartialWrite {
        let screen = crate::adapter::provider(self.agent).screen();
        let offered = offered.map(|offered| offered.trim_start_matches('/').to_string());
        let cleared = if super::screen::clears_input_box(screen) {
            let mut writes = gated.expected.get();
            // Inside the replacement where the draft was stashed around the command: the clear is
            // the message's own.
            let (cleared, ..) = clear_input_box_in(
                self,
                &mut writes,
                press_timeout(),
                clear_allowance(),
                || self.takes_automatic_keys(),
                true,
            );
            gated.expected.set(writes);
            if cleared == Cleared::Empty {
                // The keys emptied the box: the typing record holds nothing of it any more, told
                // under the input lock, and only if nobody else has written since.
                let _input = self.pty.lock_input();
                if self.input_writes.load(std::sync::atomic::Ordering::Acquire) == writes {
                    self.draft
                        .lock()
                        .expect("draft lock poisoned")
                        .cleared_by_octoboard();
                }
            }
            cleared
        } else {
            Cleared::Left
        };
        tracing::warn!(
            session = %self.id,
            agent = %self.agent.label(),
            cleared = ?cleared,
            offered = offered.is_some(),
            "a slash command would have run another command, or names none; it was not sent"
        );
        let why = match &offered {
            Some(offered) => format!("the agent would run /{offered} instead of {command}"),
            None => format!("the agent has no command {command}"),
        };
        let reason = if cleared == Cleared::Empty {
            format!("{why}; the command was cleared from its input box and not sent")
        } else {
            format!(
                "{why}; it was not sent, but the command could not be cleared from its input box"
            )
        };
        let command = command.to_string();
        let cleared = cleared == Cleared::Empty;
        let error = match offered {
            Some(offered) => std::io::Error::other(super::term::CommandNotRecognised {
                command,
                offered: format!("/{offered}"),
                cleared,
                reason,
            }),
            None => std::io::Error::other(super::term::CommandNotFound {
                command,
                cleared,
                reason,
            }),
        };
        PartialWrite { written, error }
    }
}

#[cfg(all(test, unix))]
pub(crate) mod tests;
