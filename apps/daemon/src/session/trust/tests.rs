use std::path::{Path, PathBuf};

use super::*;
use crate::adapter::claude::screen::TRUST as CLAUDE;
use crate::adapter::codex::screen::TRUST as CODEX;
use crate::adapter::grok::screen::TRUST as GROK;
use crate::platform::term::Input;
use crate::protocol::{Console, ProjectSource, Role, SessionStatus};
use crate::session::spawn_reader_thread;
use crate::session::wait::wait_for;
use crate::state::WriteHold;
use crate::store::LOCAL_HOST_ID;
use crate::test_support::{
    bare_session, disk_root, host_path, printed, watched_live_session, ScratchDir, StandIn,
    PATIENCE,
};

mod on_the_parsed_screen;
mod start_signals;

// What Claude Code 2.1.289 actually printed, captured from a real PTY in a directory it had
// never seen; only the directory's name and the account's plan were replaced. The screen as
// first drawn, the redraw after one Down, and what replaced the screen after Enter.
const SCREEN: &[u8] = include_bytes!("../../../testdata/claude_trust_screen.bin");
const AFTER_DOWN: &[u8] = include_bytes!("../../../testdata/claude_trust_after_down.bin");
const DISMISSED: &[u8] = include_bytes!("../../../testdata/claude_trust_dismissed.bin");

// What Codex 0.161.0 printed in a git repository it had not been told to trust, captured from a
// real PTY; only the user's name, the model's name and the probe's scratch directory were
// replaced, each by text of the same length. The confirmation as first drawn, over the loading
// frame before it (whose redraw left the path with characters missing), the redraw after one
// Down, what replaced it after Enter, and the near miss: the review Codex raises for new hooks
// when it is launched without the hook-trust bypass.
const CODEX_SCREEN: &[u8] = include_bytes!("../../../testdata/codex_trust_screen.bin");
const CODEX_AFTER_DOWN: &[u8] = include_bytes!("../../../testdata/codex_trust_after_down.bin");
const CODEX_DISMISSED: &[u8] = include_bytes!("../../../testdata/codex_trust_dismissed.bin");
const CODEX_HOOK_REVIEW: &[u8] = include_bytes!("../../../testdata/codex_hook_review.bin");
// Visible text transcribed from the user's folder-access screenshot; CLI version unknown.
// Its provenance and the unavailable terminal bytes are recorded beside the fixture.
const CODEX_FOLDER_ACCESS: &[u8] =
    include_bytes!("../../../testdata/codex_folder_access_screen.txt");

// What Grok Build 1.0.50 printed in a folder holding an `AGENTS.md` it had not been told to
// trust: the confirmation as first drawn, and 2 KiB of the logo animation it keeps drawing
// while it waits, cut at escape sequences; only the user's name and the probe's scratch directory
// were replaced, each by text of the same length.
const GROK_SCREEN: &[u8] = include_bytes!("../../../testdata/grok_trust_screen.bin");
const GROK_ANIMATION: &[u8] = include_bytes!("../../../testdata/grok_trust_animation.bin");

/// The bytes the press's keys reach the stand-ins as.
const DOWN: &[u8] = b"\x1b[B";
const ENTER: &[u8] = b"\r";
const YES: &[u8] = b"y";

/// What an answered screen is sent: the Down, then the Enter.
fn answer_keys() -> Vec<u8> {
    [DOWN, ENTER].concat()
}

/// The stand-ins cannot tell a carriage return from a newline (see [`take`]), so the keys are
/// pinned here instead.
#[test]
fn the_keys_are_the_bytes_the_screen_expects() {
    use crate::platform::term::encode;
    assert_eq!(encode(press::DOWN), b"\x1b[B");
    assert_eq!(encode(press::ENTER), b"\r");
    assert_eq!(encode(&press::yes()), b"y");
}

/// Each agent's screen is recognised in its own first drawing and nowhere else: not in what
/// follows a key, not in Codex's hook review, and not in another agent's screen.
#[test]
fn each_agents_screen_is_recognised_in_its_first_drawing_alone() {
    for (screen, output, shown) in [
        (&CLAUDE, SCREEN, true),
        (&CODEX, CODEX_SCREEN, true),
        (&CODEX, CODEX_FOLDER_ACCESS, true),
        (&GROK, GROK_SCREEN, true),
        (&CODEX, CODEX_AFTER_DOWN, false),
        (&CODEX, CODEX_DISMISSED, false),
        (&CODEX, CODEX_HOOK_REVIEW, false),
        (&CODEX, SCREEN, false),
        (&GROK, SCREEN, false),
        (&CLAUDE, CODEX_SCREEN, false),
        (&GROK, GROK_ANIMATION, false),
    ] {
        assert_eq!(
            screen.is_shown_in(output),
            shown,
            "{:?} in {} bytes",
            screen.first_draw,
            output.len()
        );
    }
}

/// The new screen needs its heading, question and complete options in order. Mentioning the
/// choices in prose, or a partly drawn option, must not authorise a key.
#[test]
fn codex_folder_access_needs_its_complete_first_drawing() {
    let screen = std::str::from_utf8(CODEX_FOLDER_ACCESS).unwrap();
    for piece in [
        "Folder access",
        "Trust this folder?",
        "› 1. Trust and continue",
        "2. Back to Agent Command Center",
    ] {
        assert!(
            !CODEX.is_shown_in(screen.replace(piece, "").as_bytes()),
            "{piece}"
        );
    }
    for text in [
        "Folder access: Trust this folder? › 1. Trust and continue or 2. Back to Agent Command Center",
        "Folder access Trust this folder? › 1. Trust all and continue 2. Back to Agent Command Center",
        "Folder access Trust this folder? › 1. Trust and continue 2. Back to Agent Command",
    ] {
        assert!(!CODEX.is_shown_in(text.as_bytes()), "{text}");
    }
}

/// After Octoboard's own Enter the screen is gone once readable text that is not the screen's
/// own is drawn — a later screen may still say "No, exit". After keys the person typed, Codex's
/// screen counts as replaced only once its next screen is drawn after the last drawing of its own.
/// The empty frame Codex 0.161.0 answers an ignored key with (measured) and the redraw after a
/// Down are neither.
#[test]
fn a_screen_is_gone_only_when_something_else_is_drawn_in_its_place() {
    const IGNORED_KEY: &[u8] = b"\x1b[?2026h\x1b[39m\x1b[49m\x1b[0m\x1b[?2026l";
    let other_text = &b"some other text"[..];
    let down_then_enter = [CODEX_AFTER_DOWN, CODEX_DISMISSED].concat();
    let drawn_again = [CODEX_DISMISSED, CODEX_AFTER_DOWN].concat();
    let folder_access_again = [CODEX_DISMISSED, CODEX_FOLDER_ACCESS].concat();
    let back_after_banner = [CODEX_DISMISSED, b"2. Back to Agent Command Center"].concat();
    for (screen, output, gone, replaced) in [
        (&CODEX, CODEX_DISMISSED, true, true),
        (&CODEX, &down_then_enter[..], false, true),
        (&CODEX, &drawn_again[..], false, false),
        (
            &CODEX,
            &[CODEX_DISMISSED, b"2. Quit"].concat()[..],
            true,
            false,
        ),
        (&CODEX, other_text, true, false),
        (&CODEX, IGNORED_KEY, false, false),
        (&CODEX, CODEX_AFTER_DOWN, false, false),
        (&CODEX, CODEX_FOLDER_ACCESS, false, false),
        (&CODEX, &folder_access_again[..], false, false),
        (&CODEX, &back_after_banner[..], true, false),
        (&CODEX, &b"Folder access"[..], false, false),
        (&CLAUDE, DISMISSED, true, true),
        (
            &CLAUDE,
            &b"Bypass mode: No, exit or Yes, I accept"[..],
            true,
            true,
        ),
        (&CLAUDE, AFTER_DOWN, false, false),
    ] {
        assert_eq!(screen.gone_in(output), gone, "{} bytes", output.len());
        assert_eq!(
            screen.replaced_in(output),
            replaced,
            "{} bytes",
            output.len()
        );
    }
}

/// Codex's cursor starts on the option that trusts, and a redraw of only the changed cells
/// moves it; Grok's screen has no cursor to read.
#[test]
fn codexs_cursor_is_read_off_its_latest_redraw_and_grok_has_none() {
    assert_eq!(CODEX.cursor_on(CODEX_SCREEN), Some(Cursor::Accept));
    assert_eq!(CODEX.cursor_on(CODEX_AFTER_DOWN), Some(Cursor::Other));
    assert_eq!(
        CODEX.cursor_on(&[CODEX_SCREEN, CODEX_AFTER_DOWN].concat()),
        Some(Cursor::Other)
    );
    assert_eq!(GROK.cursor_on(GROK_SCREEN), None);
    assert_eq!(CODEX.cursor_on(CODEX_FOLDER_ACCESS), Some(Cursor::Accept));
    let moved = [
        CODEX_FOLDER_ACCESS,
        "› 2. Back to Agent Command Center".as_bytes(),
    ]
    .concat();
    assert_eq!(CODEX.cursor_on(&moved), Some(Cursor::Other));
}

/// A fixture's path as a shell script names it, quoted.
fn fixture(name: &str) -> String {
    format!("'{}/testdata/{name}'", env!("CARGO_MANIFEST_DIR"))
}

/// A path as a shell script names it, quoted.
fn quoted(path: &Path) -> String {
    format!("'{}'", path.display())
}

/// The part of a Grok stand-in's script that saves its trust store as Grok does, by replacing
/// `store` with `wrote`, a file beside it holding the whole store Grok writes. Not by printing the
/// text into `store`: bash's `printf` writes it a line at a time, so the carrier, which polls the
/// session's copy of the store, can read an entry whose `trusted = true` line is there and whose
/// later lines are not yet, and carry that.
fn saves_store(wrote: &Path, store: &Path) -> String {
    format!("mv {} {}", quoted(wrote), quoted(store))
}

/// The start of a stand-in script: reads the three captures into `$SCREEN`, `$AFTER_DOWN` and
/// `$DISMISSED`, so that the conversation can use shell builtins alone. Every exec of the
/// stand-in's shell is a chance for endpoint-security software to stall it for seconds, and a
/// stall in the middle of the conversation lands inside `answer`'s own timeouts, which a test
/// cannot stretch; a stall here only delays the start, which the tests' waits absorb. The one
/// exec left in the conversation is the Grok stand-in's `mv` ([`saves_store`]): a stall there
/// lands inside the carrier's `record_wait`, which is `PATIENCE`. `read -d ''` takes a whole file
/// (the captures hold no NUL), keeping its final newlines.
fn load_captures() -> String {
    load(&[
        ("SCREEN", "claude_trust_screen.bin"),
        ("AFTER_DOWN", "claude_trust_after_down.bin"),
        ("DISMISSED", "claude_trust_dismissed.bin"),
    ])
}

/// [`load_captures`] for any captures, each into the variable named beside it.
fn load(captures: &[(&str, &str)]) -> String {
    captures
        .iter()
        .map(|(var, file)| read_capture(var, &fixture(file)))
        .collect::<Vec<_>>()
        .join("; ")
}

/// The queries in the captures that the daemon answers, each as `$'…'` spells it and as its
/// bytes: the device attributes and the cursor position, unless the host answers those itself
/// (`TermFacts::host_answers_queries`), and the foreground and background colours.
static ANSWERED_QUERIES: [(&str, &[u8]); 4] = [
    ("\\e[c", b"\x1b[c"),
    ("\\e[6n", b"\x1b[6n"),
    ("\\e]10;?\\e\\\\", b"\x1b]10;?\x1b\\"),
    ("\\e]11;?\\e\\\\", b"\x1b]11;?\x1b\\"),
];

fn answered_queries() -> impl Iterator<Item = &'static (&'static str, &'static [u8])> {
    let reports = !crate::platform::term::facts().host_answers_queries;
    ANSWERED_QUERIES
        .iter()
        .filter(move |(_, bytes)| reports || bytes.starts_with(b"\x1b]"))
}

/// Reads the capture at `path`, quoted, into the variable `var`, leaving out the queries the
/// agent printed that the daemon answers ([`ANSWERED_QUERIES`]): the agent reads the answers apart
/// from its keys, and the stand-in, which reads keys alone, would take them for keys.
fn read_capture(var: &str, path: &str) -> String {
    let read = format!("IFS= read -r -d '' {var} < {path}");
    answered_queries().fold(read, |script, (query, _)| {
        format!("{script}; {var}=${{{var}//$'{query}'/}}")
    })
}

/// `capture` as a stand-in that read it with [`read_capture`] prints it.
fn as_printed(capture: &[u8]) -> Vec<u8> {
    answered_queries().fold(capture.to_vec(), |bytes, (_, query)| {
        let mut kept = Vec::with_capacity(bytes.len());
        let mut rest = &bytes[..];
        while !rest.is_empty() {
            if rest.starts_with(query) {
                rest = &rest[query.len()..];
            } else {
                kept.push(rest[0]);
                rest = &rest[1..];
            }
        }
        kept
    })
}

/// Codex's whole conversation: its screen, a read of the Enter, what replaces the screen, and
/// one more read, so that anything sent after the Enter shows up in what was received.
fn codex_script(received: &Path) -> String {
    codex_script_then(received, take(1, &quoted(received)))
}

/// [`codex_script`] reading, once the screen is gone, `typed` bytes the person types and then the
/// message `text` as [`take_message`] does.
fn codex_script_reading(received: &Path, typed: usize, text: &str) -> String {
    let r = quoted(received);
    let message = take_message(&r, text);
    let after = if typed > 0 {
        format!("{}; {message}", take(typed, &r))
    } else {
        message
    };
    codex_script_then(received, after)
}

/// Codex's screen, a read of the Enter, what replaces the screen, and then `after`.
fn codex_script_then(received: &Path, after: String) -> String {
    [
        load(&[
            ("SCREEN", "codex_trust_screen.bin"),
            ("DISMISSED", "codex_trust_dismissed.bin"),
        ]),
        show("SCREEN"),
        take(1, &quoted(received)),
        show("DISMISSED"),
        after,
        "sleep 30".to_string(),
    ]
    .join("; ")
}

/// Reads the message `text` framed for Codex as Codex takes it: the paste first, then its composer
/// drawn showing the message, then the rest of the message, its Enter, then the screen cleared as
/// Codex empties its box on submit (the change `session::paste_apart` waits to see after the
/// Enter). Where the terminal hands Codex a paste as keys (`TermFacts::paste_as_keys`), the daemon
/// writes that Enter only once the composer shows the whole message (`session::paste_apart`), so a
/// stand-in that never drew one would never be sent it. Where the paste and the Enter are written
/// together, the two reads just take them in turn, and the composer is drawn after the bytes it is
/// no use to.
fn take_message(received: &str, text: &str) -> String {
    let framed = crate::session::term::frame_message(AgentId::CODEX, text);
    let pasted = crate::platform::term::encode(&framed[..1]).len();
    let whole = crate::platform::term::encode(&framed).len();
    [
        take(pasted, received),
        composer_showing(text),
        take(whole - pasted, received),
        "printf '\\e[2J\\e[H'".to_string(),
    ]
    .join("; ")
}

/// Draws Codex's composer showing `text` alone (one line, free of `'` and `%`) with its status
/// line below, in the shape `adapter::codex::screen` reads the composer by, over a cleared screen.
/// The raw terminal does not turn a newline into a carriage return, so each row ends in both.
fn composer_showing(text: &str) -> String {
    format!("printf '\\e[2J\\e[H› {text}\\r\\n\\r\\n  gpt-5.5 high · ~/project'")
}

/// Prints one of the captures [`load_captures`] read.
fn show(var: &str) -> String {
    format!("printf '%s' \"${var}\"")
}

/// The parts of a stand-in script that print the capture `var` again, in a single write, as an
/// agent draws a frame, as soon as the stand-in has read the key before: what goes before that
/// key's read, and what goes right after it. The file `drawn` in `dir` is made once it is printed,
/// `failed` if it could not be.
///
/// Git Bash writes to a Windows console in pieces some milliseconds apart, which the daemon reads
/// apart, so there a program prints it at once ([`crate::test_support::console_writer`]). That
/// program is started before the key, with the capture in hand, and prints it once the stand-in
/// makes a file with a builtin after the read: an exec right after the key could land in a short
/// window the test gives the agent to answer it. Only where it matters: the program passes on the
/// escape sequences Git Bash's own console writes leave out, among them the colour queries of
/// Codex's screen, whose answers would then reach a stand-in still reading keys.
fn whole_after_the_key(var: &str, dir: &Path) -> (String, String) {
    let (drawn, failed) = (quoted(&dir.join("drawn")), quoted(&dir.join("failed")));
    #[cfg(windows)]
    {
        let go = quoted(&dir.join("go"));
        (
            format!(
                "{{ {} {go} <<<\"${var}\" && : > {drawn} || : > {failed}; }} & :",
                quoted(crate::test_support::console_writer())
            ),
            format!(": > {go}"),
        )
    }
    #[cfg(unix)]
    (
        ":".to_string(),
        format!("{} && : > {drawn} || : > {failed}", show(var)),
    )
}

/// Reads `count` bytes of what the stand-in is sent and appends them to `received`. `read -n`
/// is the builtin that takes bytes rather than a line; it is bash's, which is what the stand-in
/// runs under. While it reads, bash turns the terminal's `ICRNL`, `ISIG` and `IEXTEN` on,
/// so a carriage return arrives as a newline and the two cannot be told apart: the newline
/// is turned back into a `\r`, and that `DOWN` and `ENTER` are the bytes they should be is
/// pinned by `the_keys_are_the_bytes_the_screen_expects`. For the same reason the tests must
/// send no control character the terminal would act on (^C, ^Z, ^Y, ^T, ^V, ^O).
fn take(count: usize, received: &str) -> String {
    format!(
        "IFS= read -r -n {count} -d '' key; key=${{key//$'\\n'/$'\\r'}}; \
         printf '%s' \"$key\" >> {received}"
    )
}

/// How long a slow agent's stand-in takes to redraw after a key: within the 4 to 7 seconds
/// Claude Code 2.1.322 took to draw its next screen after the Enter on an ARM64 Windows machine
/// (measured).
const SLOW_AGENT: Duration = Duration::from_secs(5);

/// Lets [`SLOW_AGENT`] pass before the stand-in goes on, as an agent slow to redraw would: bash's
/// own `read -t` on its input, so no exec lands in the middle of the conversation, keeping in
/// `received` anything it is sent meanwhile. `key` is emptied first: a read that times out leaves
/// it as it was under the bash macOS ships (3.2), which would append the previous key again.
fn slow(received: &str) -> String {
    format!(
        "key=; IFS= read -r -t {} -n 1 -d '' key; printf '%s' \"$key\" >> {received}",
        SLOW_AGENT.as_secs_f64()
    )
}

/// How long the agent is given to answer a key in a test proving that a wait runs out: nothing
/// answers the key there, so the window only has to run out, and a short one shows that.
const SHORT_PATIENCE: Duration = Duration::from_millis(500);

/// Gives the agent [`SHORT_PATIENCE`] to answer each key of a press started on this thread, for as
/// long as it is held.
struct ShortPatience;

impl ShortPatience {
    fn hold() -> Self {
        RESPONSE_OVERRIDE.with(|patience| patience.set(Some(SHORT_PATIENCE)));
        Self
    }
}

impl Drop for ShortPatience {
    fn drop(&mut self) {
        RESPONSE_OVERRIDE.with(|patience| patience.set(None));
    }
}

/// Gives the screen [`SHORT_PATIENCE`] to go after the Enter of a press started on this thread
/// through `answer`, for as long as it is held, while the waits before the Enter keep the full
/// `PATIENCE`: a test proving that the screen does not go needs those to succeed however slow the
/// host.
struct ShortDismissal;

impl ShortDismissal {
    fn hold() -> Self {
        DISMISS_OVERRIDE.with(|dismissal| dismissal.set(Some(SHORT_PATIENCE)));
        Self
    }
}

impl Drop for ShortDismissal {
    fn drop(&mut self) {
        DISMISS_OVERRIDE.with(|dismissal| dismissal.set(None));
    }
}

#[test]
fn the_screen_is_recognised_although_the_raw_bytes_never_spell_its_words() {
    let raw = String::from_utf8_lossy(SCREEN);
    assert!(
        !raw.contains("trust this folder"),
        "words are cursor-positioned"
    );
    assert!(CLAUDE.is_shown_in(SCREEN));
    assert_eq!(CLAUDE.cursor_on(SCREEN), Some(Cursor::Other));
}

#[test]
fn a_redraw_after_the_cursor_moves_reads_as_the_cursor_on_the_other_option() {
    assert_eq!(CLAUDE.cursor_on(AFTER_DOWN), Some(Cursor::Accept));
    // And the cursor of the whole picture is the latest one drawn, not the first.
    let both = [SCREEN, AFTER_DOWN].concat();
    assert_eq!(CLAUDE.cursor_on(&both), Some(Cursor::Accept));
}

#[test]
fn what_replaces_the_screen_is_not_the_screen() {
    assert!(!CLAUDE.is_shown_in(DISMISSED));
    assert!(CLAUDE.gone_in(DISMISSED));
    assert_eq!(CLAUDE.cursor_on(DISMISSED), None);
}

#[test]
fn quoted_prose_is_not_the_screen() {
    assert!(!CLAUDE.is_shown_in(b"the option is called \"No, exit\" and nothing else"));
    assert!(!CLAUDE.is_shown_in(b"Yes, I trust this folder"));
    assert!(!CLAUDE.is_shown_in(b"Claude Code asks: No, exit, or Yes, I trust this folder?"));
    // Both options in a row, but no cursor in front of the first.
    assert!(!CLAUDE.is_shown_in(b"No, exit\r\nYes, I trust this folder"));
    // The redraw after a Down is not a first draw either.
    assert!(!CLAUDE.is_shown_in(AFTER_DOWN));
}

/// A transcript can quote both options next to a cursor glyph, as a model printing a prompt
/// would; neither a numbered list nor words between them is the screen's first draw.
#[test]
fn a_transcript_quoting_both_options_beside_a_cursor_glyph_is_not_the_screen() {
    let numbered = "\u{276F} 1. No, exit\r\n  2. Yes, I trust this folder\r\n";
    assert!(!CLAUDE.is_shown_in(numbered.as_bytes()));
    let sentence = "\u{276F} No, exit or maybe Yes, I trust this folder";
    assert!(!CLAUDE.is_shown_in(sentence.as_bytes()));
    let reversed = "\u{276F} Yes, I trust this folder\r\n  No, exit\r\n";
    assert!(!CLAUDE.is_shown_in(reversed.as_bytes()));
}

/// Claude Code, Grok and Codex can print a good deal before the screen (Claude Code's onboarding
/// and Codex's login on an account's first launch, a browser login among it); no amount of output
/// ends their watch while they have a start signal to wait for.
#[test]
fn the_watch_for_an_agent_outlasts_any_amount_of_output() {
    for (agent, screen) in [
        (AgentId::CLAUDE, SCREEN),
        (AgentId::GROK, GROK_SCREEN),
        (AgentId::CODEX, CODEX_SCREEN),
    ] {
        let state = TrustState::new(agent, None);
        let mut sightings = state.take_sightings().expect("receiver");
        // Three 64 KiB chunks of output with no screen in them.
        for _ in 0..3 {
            state.feed(&vec![b'.'; 64 * 1024], 0, 0);
        }
        assert!(state.holds_writes(), "{agent:?} still held");
        state.feed(screen, 0, 0);
        assert!(sightings.try_recv().is_ok(), "{agent:?} sighted late");
        assert!(state.waiting());
    }
}

/// The first terminal title Codex writes means its startup is behind it, a screen it showed
/// included, so the watch ends and what was held is let through ([`TrustState::holds_writes`]);
/// whatever else it prints before that, the color queries of its first drawing and a hyperlink
/// among them, does not.
#[test]
fn the_first_title_of_codex_ends_the_watch_with_no_screen() {
    let live = stand_in("s", AgentId::CODEX, "sleep 30");
    let mut sightings = live.trust.take_sightings().expect("receiver");
    live.on_output(b"\x1b]10;?\x1b\\\x1b]11;?\x07\x1b]8;;https://example.com\x07login");
    assert!(
        live.trust.holds_writes(),
        "nothing before the title ends it"
    );
    live.on_output(b"\x1b]0;project\x07");
    assert!(!live.trust.holds_writes());
    live.on_output(CODEX_SCREEN);
    assert!(sightings.try_recv().is_err(), "too late by title");
    assert!(!live.trust.waiting());
}

/// A title that follows a sighting says nothing about the screen: it ends no wait, so the hold
/// stays until the screen is answered. A session notes a title after feeding the chunk it came
/// in, so a chunk that holds the screen and a title is a sighting.
#[test]
fn a_title_in_the_chunk_of_the_screen_does_not_end_the_wait_for_it() {
    let live = stand_in("s", AgentId::CODEX, "sleep 30");
    live.on_output(&[CODEX_SCREEN, b"\x1b]0;project\x07"].concat());
    assert!(live.trust.waiting());
    assert!(live.trust.holds_writes());
}

/// Only Codex's start signal is a title: Claude Code and Grok write one as they draw their
/// screens, and their watch runs on to the first hook.
#[test]
fn a_title_ends_no_watch_but_codexs() {
    for (agent, screen) in [(AgentId::CLAUDE, SCREEN), (AgentId::GROK, GROK_SCREEN)] {
        let state = TrustState::new(agent, None);
        state.note_title();
        assert!(state.holds_writes(), "{agent:?}");
        state.feed(screen, 0, 0);
        assert!(state.waiting(), "{agent:?}");
    }
}

#[test]
fn a_hook_releases_the_window() {
    let state = TrustState::new(AgentId::CLAUDE, None);
    state.feed(b"some output", 0, 0);
    state.note_hook();
    assert_eq!(state.window.lock().unwrap().capacity(), 0);
}

#[test]
fn the_event_is_named_trust_prompt_on_the_wire_and_names_the_agent() {
    let json = serde_json::to_value(Event::TrustPrompt {
        session: "s".into(),
        agent: AgentId::CODEX,
        project: "p".into(),
        path: "/x/y".into(),
        trust_dir: Some("/x".into()),
    })
    .unwrap();
    assert_eq!(json["type"], "trust_prompt");
    assert_eq!(json["agent"], "codex");
    assert_eq!(json["path"], "/x/y");
    assert_eq!(json["trust_dir"], "/x");
}

/// The screen arrives in however many reads the kernel makes of it, cut anywhere — inside an
/// escape sequence, inside a multi-byte character, between the pieces it is matched by.
#[test]
fn the_screen_is_sighted_once_however_it_is_cut_into_reads() {
    for (agent, screen, after) in [
        (AgentId::CLAUDE, SCREEN, AFTER_DOWN),
        (AgentId::CODEX, CODEX_SCREEN, CODEX_AFTER_DOWN),
        (AgentId::CODEX, CODEX_FOLDER_ACCESS, CODEX_AFTER_DOWN),
        (AgentId::GROK, GROK_SCREEN, GROK_ANIMATION),
    ] {
        for size in [1, 3, 7, 200, screen.len()] {
            let state = TrustState::new(agent, None);
            let mut sightings = state.take_sightings().expect("receiver");
            for chunk in screen.chunks(size) {
                state.feed(chunk, 0, 0);
            }
            // The redraws that follow, as a resize or a keypress would produce.
            state.feed(after, 0, 0);
            state.feed(screen, 0, 0);

            assert!(sightings.try_recv().is_ok(), "{agent:?}, reads of {size}");
            assert!(
                sightings.try_recv().is_err(),
                "{agent:?} sighted only once with reads of {size}"
            );
        }
    }
}

#[test]
fn nothing_is_sighted_before_the_screen_is_complete() {
    let state = TrustState::new(AgentId::CLAUDE, None);
    let mut sightings = state.take_sightings().expect("receiver");
    // Everything up to, and including, the first option.
    let cut = SCREEN
        .windows(4)
        .position(|window| window == b"exit")
        .expect("the first option");
    state.feed(&SCREEN[..cut], 0, 0);
    assert!(sightings.try_recv().is_err());
    state.feed(&SCREEN[cut..], 0, 0);
    assert!(sightings.try_recv().is_ok());
}

#[test]
fn each_agent_is_watched_for_its_own_screen_and_a_hook_ends_the_watch() {
    for agent in [AgentId::CODEX, AgentId::GROK] {
        let state = TrustState::new(agent, None);
        let mut sightings = state.take_sightings().expect("receiver");
        state.feed(SCREEN, 0, 0);
        assert!(
            sightings.try_recv().is_err(),
            "{agent:?} does not show Claude Code's screen"
        );
        assert!(!state.claim_answer(), "{agent:?} is not answered for it");
    }

    let state = TrustState::new(AgentId::CLAUDE, None);
    let mut sightings = state.take_sightings().expect("receiver");
    state.feed(DISMISSED, 0, 0);
    state.note_hook();
    // Quoted by a session that is already running normally.
    state.feed(SCREEN, 0, 0);
    assert!(sightings.try_recv().is_err());
    assert!(!state.waiting());
}

/// A provider whose trust screen has not been measured never sights one, whatever it prints, so it
/// is never pressed; its messages are held until a hook, or until the hook fallback lets them
/// through.
#[test]
fn a_provider_with_no_trust_screen_never_sights_one_and_holds_messages_for_a_hook() {
    for screen in [SCREEN, CODEX_SCREEN, GROK_SCREEN] {
        let state = TrustState::new(AgentId::TEST, None);
        let mut sightings = state.take_sightings().expect("receiver");
        state.feed(screen, 0, 0);
        assert!(sightings.try_recv().is_err());
        assert!(!state.waiting());
        assert!(!state.claim_answer());
        assert!(state.holds_writes(), "held for a hook");
        state.note_hook();
        assert!(!state.holds_writes(), "a hook releases them");
    }

    let state = TrustState::new(AgentId::TEST, None);
    assert!(state.holds_writes());
    assert!(
        state.release_without_hook(),
        "the fallback lets them through"
    );
    assert!(!state.holds_writes());
}

#[test]
fn a_session_is_answered_at_most_once_and_only_after_the_screen_was_sighted() {
    let state = TrustState::new(AgentId::CLAUDE, None);
    assert!(!state.claim_answer(), "nothing sighted yet");
    state.feed(SCREEN, 0, 0);
    assert!(state.waiting());
    assert!(state.claim_answer());
    assert!(!state.waiting());
    assert!(!state.claim_answer());
}

fn console() -> Console {
    Console {
        id: "console-1".to_string(),
        name: "Console".to_string(),
        workdir: "/tmp/console-1".to_string(),
        default_agent: AgentId::CLAUDE,
        project_session_agent: None,
        accounts: Default::default(),
        launch: Default::default(),
        project_session_launch: Default::default(),
        icon: None,
        console_session_prompt: None,
        created_at: 0,
        versions: Default::default(),
    }
}

fn project(consent: bool) -> Project {
    Project {
        id: "project-1".to_string(),
        console_id: "console-1".to_string(),
        host_id: LOCAL_HOST_ID.to_string(),
        name: "Project".to_string(),
        path: "/work/project".to_string(),
        default_agent: None,
        source: ProjectSource::Local,
        remote_url: None,
        accounts: Default::default(),
        launch: Default::default(),
        trust_consent: consent,
        pinned: false,
        tags: Vec::new(),
        description: None,
        git_workflow: Default::default(),
        versions: Default::default(),
    }
}

fn session(id: &str, agent: AgentId, kind: SessionKind, project_id: Option<&str>) -> Session {
    Session {
        agent,
        project_id: project_id.map(str::to_string),
        ..bare_session(id, kind)
    }
}

#[tokio::test]
async fn a_console_session_is_always_answered_and_a_project_only_with_the_users_consent() {
    let (state, dir, work) = state_with_real_project("consented-rule");
    let console_session = session("s", AgentId::CLAUDE, SessionKind::Console, None);
    let project_session = session(
        "s",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let mut inside = project(false);
    inside.path = work.join("project").to_string_lossy().into_owned();
    let mut consenting = inside.clone();
    consenting.trust_consent = true;
    let mut elsewhere = project(false);
    std::fs::create_dir_all(dir.join("elsewhere/project")).expect("elsewhere");
    elsewhere.path = text(&dir.join("elsewhere/project"));
    let asks = |session, project| consented(&state, session, project);
    assert!(asks(&console_session, None).await.unwrap());
    // A console's screen is Octoboard's to answer whichever way the provider has its directory
    // trusted, one that comes up although the launch was to trust the directory itself included.
    let per_launch = session("s", AgentId::GROK, SessionKind::Console, None);
    assert!(asks(&per_launch, None).await.unwrap());
    assert!(asks(&project_session, Some(&consenting)).await.unwrap());
    assert!(!asks(&project_session, Some(&inside)).await.unwrap());
    assert!(!asks(&project_session, None).await.unwrap());
    // A trusted directory covers the project under it, one with no consent of its own included.
    state
        .store
        .add_trusted_directory(&work.to_string_lossy())
        .expect("trusted");
    assert!(asks(&project_session, Some(&inside)).await.unwrap());
    assert!(!asks(&project_session, Some(&elsewhere)).await.unwrap());
    assert!(!asks(&project_session, None).await.unwrap());
}

fn scratch(name: &str) -> ScratchDir {
    ScratchDir::new(&format!("trust-{name}"))
}

/// A stand-in for an agent at its trust screen, on a real PTY with its trust watch running:
/// prints what the script says to and records every byte it is sent, so a test sees exactly
/// what reached the terminal.
fn stand_in(id: &str, agent: AgentId, script: &str) -> StandIn {
    // Raw first, so the fixtures reach the terminal as captured and the keys are read as sent.
    let script = format!("stty raw -echo; {script}");
    let live = watched_live_session(id, agent, 120, 32, &script, None);
    spawn_reader_thread(live.clone(), 8 * 1024);
    live
}

/// Every byte the stand-in has been sent so far. The file exists, empty, as soon as the stand-in
/// starts waiting for input.
fn sent(received: &Path) -> Vec<u8> {
    std::fs::read(received).unwrap_or_default()
}

/// Sends a marker through the same PTY after the operation finished. The stand-in reads one
/// extra byte, so the marker is the next recorded byte only if nothing else was sent.
fn assert_input_through_marker(live: &StandIn, received: &Path, expected: &[u8]) {
    const MARKER: &[u8] = b"!";
    live.write_input(MARKER).expect("the input marker");
    assert!(
        wait_for(PATIENCE, || sent(received).len() > expected.len()),
        "the stand-in did not record the extra byte"
    );
    assert_eq!(sent(received), [expected, MARKER].concat());
}

/// The stand-in's whole conversation: the screen, a read of the Down, the redraw, a read of the
/// Enter, the main screen, and then one more read, so that anything sent after the Enter shows
/// up in what was received.
fn full_script(received: &Path) -> String {
    conversation(received, 0)
}

/// [`full_script`] with a read of `held` bytes between the Down and the redraw. The stand-in
/// does not redraw until it has them, so a test that writes them once it sees the Down arrive
/// puts them between the Down and the Enter: the cursor cannot move, and the Enter cannot
/// follow, before they are in. The test still has to write them within the answer's patience
/// (`response_timeout`), after which it gives up waiting for the cursor.
fn conversation(received: &Path, held: usize) -> String {
    let r = quoted(received);
    let held_read = if held == 0 {
        ":".to_string()
    } else {
        take(held, &r)
    };
    [
        load_captures(),
        show("SCREEN"),
        take(3, &r),
        held_read,
        show("AFTER_DOWN"),
        take(1, &r),
        show("DISMISSED"),
        take(1, &r),
        "sleep 30".to_string(),
    ]
    .join("; ")
}

#[test]
fn answering_sends_a_down_and_then_an_enter_and_nothing_else() {
    let dir = scratch("answer");
    let received = dir.join("received");
    let live = stand_in("s", AgentId::CLAUDE, &full_script(&received));
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    answer(&live).expect("answered");

    assert_input_through_marker(&live, &received, &answer_keys());
}

/// With the cursor already on "Yes", a Down would wrap to "No, exit" and the Enter after it
/// would quit the session. Nothing is written at all.
#[test]
fn nothing_is_sent_when_the_cursor_is_not_on_the_first_option() {
    let dir = scratch("cursor-on-yes");
    let received = dir.join("received");
    let script = [
        load_captures(),
        show("SCREEN"),
        show("AFTER_DOWN"),
        take(1, &quoted(&received)),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    let err = answer(&live).expect_err("refused");
    assert!(err.to_string().contains("starts on"), "{err}");

    assert!(sent(&received).is_empty(), "no key may have been sent");
}

/// The Down goes in and the cursor does not move, so the Enter that would follow is withheld.
#[test]
fn enter_is_withheld_when_the_cursor_does_not_move() {
    let _patience = ShortPatience::hold();
    let dir = scratch("no-move");
    let received = dir.join("received");
    let r = quoted(&received);
    let script = [
        load_captures(),
        show("SCREEN"),
        take(3, &r),
        take(1, &r),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    let err = answer(&live).expect_err("not confirmed");
    assert!(err.to_string().contains("did not move"), "{err}");
    let coded = err.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::TRUST_ANSWER_FAILED);
    assert_eq!(
        coded.params["reason_code"],
        trust_reason::CURSOR_DID_NOT_MOVE
    );

    // The Down may still be on its way through the PTY when the short wait runs out.
    assert!(wait_for(PATIENCE, || sent(&received) == DOWN));
    assert_input_through_marker(&live, &received, DOWN);
}

/// An agent slow to redraw after the Down, as on a slow machine, is waited for: the Enter follows
/// once the cursor is seen on the option that trusts.
#[test]
fn an_agent_slow_to_move_its_cursor_is_still_answered() {
    let dir = scratch("slow-move");
    let received = dir.join("received");
    let r = quoted(&received);
    let script = [
        load_captures(),
        show("SCREEN"),
        take(3, &r),
        slow(&r),
        show("AFTER_DOWN"),
        take(1, &r),
        show("DISMISSED"),
        take(1, &r),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    answer(&live).expect("answered");

    // The stand-in recorded the Enter before it drew the screen the answer waited for.
    assert_eq!(sent(&received), answer_keys());
}

/// The agent's first hook after the Enter says it is past the screen, which counts the press
/// though nothing has been drawn in the screen's place yet.
#[test]
fn the_agents_first_hook_after_the_enter_counts_the_press() {
    let dir = scratch("hook-after-enter");
    let received = dir.join("received");
    let r = quoted(&received);
    // Nothing is drawn after the Enter.
    let script = [
        load_captures(),
        show("SCREEN"),
        take(3, &r),
        show("AFTER_DOWN"),
        take(1, &r),
        take(1, &r),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    let answering = {
        let live = live.clone();
        std::thread::spawn(move || answer(&live))
    };
    assert!(wait_for(PATIENCE, || sent(&received) == answer_keys()));
    live.trust.end_watch();

    answering.join().unwrap().expect("pressed");
}

/// A hook seen before the Enter shows the agent past the screen already, so the Enter would land
/// in whatever it shows now: the press ends as not waiting, with nothing to tell the user, and
/// of the press's keys only the Down has gone in.
#[test]
fn a_hook_seen_before_the_enter_ends_the_press_without_sending_it() {
    let dir = scratch("hook-before-enter");
    let received = dir.join("received");
    let chatter: &[u8] = b"\x1b[I";
    // The stand-in holds its redraw until the chatter is in, so the cursor cannot move, and the
    // Enter cannot follow, before the hook is raised.
    let script = conversation(&received, chatter.len());
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    let answering = {
        let live = live.clone();
        std::thread::spawn(move || answer(&live))
    };
    assert!(wait_for(PATIENCE, || sent(&received) == DOWN));
    live.trust.end_watch();
    live.write_input(chatter).expect("the terminal's traffic");

    let err = answering.join().unwrap().expect_err("not waiting");
    assert!(is_not_waiting(&err), "{err}");
    assert!(!live.trust.pressed.load(Ordering::Acquire));
    assert_input_through_marker(&live, &received, &[DOWN, chatter].concat());
}

/// What [`not_dismissed_after_the_enter`] leaves for the test to look at.
struct NotDismissed {
    live: StandIn,
    /// How much the stand-in had printed once the press had failed.
    printed_by_then: u64,
    dir: ScratchDir,
}

/// Presses a stand-in that plays the shell command `before_enter` before it reads the Enter and
/// `after_enter` once it has it, and sends no hook, and asserts that the press fails as the
/// confirmation not having gone away, giving it a short wait to go, and is not counted.
/// `script_parts` makes the two parts, given the scratch directory for the files they name.
fn not_dismissed_after_the_enter(
    scratch_name: &str,
    script_parts: impl FnOnce(&Path) -> (String, String),
) -> NotDismissed {
    let _dismissal = ShortDismissal::hold();
    let dir = scratch(scratch_name);
    let received = dir.join("received");
    let r = quoted(&received);
    let (before_enter, after_enter) = script_parts(&dir);
    let script = [
        load_captures(),
        before_enter,
        show("SCREEN"),
        take(3, &r),
        show("AFTER_DOWN"),
        take(1, &r),
        after_enter,
        "sleep 30".to_string(),
    ]
    .join("; ");
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    let err = answer(&live).expect_err("not dismissed");
    let printed_by_then = live.output_total();
    let coded = err.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::TRUST_ANSWER_FAILED);
    assert_eq!(
        coded.params["reason_code"],
        trust_reason::SCREEN_NOT_DISMISSED
    );
    assert!(!live.trust.pressed.load(Ordering::Acquire));
    // The Enter may still be on its way through the PTY when the short wait runs out.
    assert!(wait_for(PATIENCE, || sent(&received) == answer_keys()));
    NotDismissed {
        live,
        printed_by_then,
        dir,
    }
}

/// A screen cleared and nothing drawn in its place, with no hook, is not the agent seen past the
/// screen: the press failed, and the screen is left to the person.
#[test]
fn a_cleared_screen_with_nothing_drawn_and_no_hook_fails_the_press() {
    not_dismissed_after_the_enter("cleared-after-enter", |_| {
        (":".to_string(), "printf '\\033[2J\\033[H'".to_string())
    });
}

/// The same confirmation drawn again after the Enter means the key did not act on it. The stand-in
/// draws it in one write, as an agent draws a frame ([`whole_after_the_key`]): drawn in pieces, its
/// first could show the screen gone, and the press would fail as the screen drawn again, or pass
/// if the rest came after its second look. A drawing that reached the daemon only after the short
/// window the press gives the screen to go tested nothing, as nothing drawn at all fails the same
/// way, so once the drawing has reached the daemon (its cursor back on the option that declines,
/// as the press reads the terminal) the test checks that nothing came after the press gave up;
/// where something did, it runs the scenario again until `PATIENCE` has passed, though always at
/// least once more.
#[test]
fn the_same_screen_drawn_again_after_the_enter_fails_the_press() {
    let deadline = std::time::Instant::now() + PATIENCE;
    for attempt in 0.. {
        let pressed =
            not_dismissed_after_the_enter(&format!("redrawn-after-enter-{attempt}"), |dir| {
                whole_after_the_key("SCREEN", dir)
            });
        let live = &pressed.live;
        let (failed, drawn) = (pressed.dir.join("failed"), pressed.dir.join("drawn"));
        assert!(
            wait_for(PATIENCE, || drawn.exists() || failed.exists()),
            "the stand-in never drew the screen again"
        );
        assert!(
            !failed.exists(),
            "the stand-in could not draw the screen again"
        );
        assert!(
            wait_for(PATIENCE, || CLAUDE.cursor_on(&as_the_press_reads(live))
                == Some(Cursor::Other)),
            "the screen drawn again never reached the daemon"
        );
        assert!(crate::session::wait::wait_quiet(live, PATIENCE));
        if live.output_total() == pressed.printed_by_then {
            return;
        }
        assert!(
            attempt == 0 || std::time::Instant::now() < deadline,
            "the screen was never drawn again within the press's window"
        );
    }
}

/// The terminal as a press reads it: the parsed screen where the host renders what is drawn
/// (`TrustState::reads_screen`), the recent output otherwise.
fn as_the_press_reads(live: &LiveSession) -> Vec<u8> {
    if live.trust.reads_screen() {
        live.screen_text().into_bytes()
    } else {
        live.recent_output(WINDOW)
    }
}

/// The screen seen gone after the Enter and then drawn again before the press looks a second time
/// fails the press as the confirmation drawn again, and it is not counted. The stand-in shows the
/// screen that follows it once it has the Enter, and once all of that has been read, the screen is
/// put back on the terminal at the moment the press has seen it gone.
#[test]
fn the_screen_seen_gone_and_then_drawn_again_fails_the_press_as_redrawn() {
    let dir = scratch("gone-then-redrawn");
    let received = dir.join("received");
    let shown = dir.join("shown");
    let r = quoted(&received);
    let script = [
        load_captures(),
        show("SCREEN"),
        take(3, &r),
        show("AFTER_DOWN"),
        take(1, &r),
        show("DISMISSED"),
        format!(": > {}", quoted(&shown)),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));
    let redraw = live.clone();
    press::ON_SEEN_GONE.with(|hook| {
        *hook.borrow_mut() = Some(Box::new(move || {
            // Git Bash prints the next screen in pieces, and a host that renders what it is drawn
            // repaints the rest over a screen put back after the first. So the screen is put back
            // once the stand-in has printed all of it, the press can read its last line, and the
            // stand-in has gone quiet: its reader thread is idle then, so the screen put back
            // here, as output the stand-in printed (`on_output` takes each chunk under the
            // terminal's lock), comes last.
            assert!(wait_for(PATIENCE, || shown.exists()));
            assert!(wait_for(PATIENCE, || {
                String::from_utf8_lossy(&as_the_press_reads(&redraw)).contains("auto mode on")
            }));
            assert!(crate::session::wait::wait_quiet(&redraw, PATIENCE));
            redraw.on_output(&as_printed(SCREEN));
        }));
    });

    let err = answer(&live).expect_err("drawn again");
    let coded = err.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::TRUST_ANSWER_FAILED);
    assert_eq!(coded.params["reason_code"], trust_reason::SCREEN_REDRAWN);
    assert!(!live.trust.pressed.load(Ordering::Acquire));
    assert!(press::ON_SEEN_GONE.with(|hook| hook.borrow().is_none()));
    assert_eq!(sent(&received), answer_keys());
}

/// An attached terminal reports focus and answers the agent's queries on its own, which says
/// nothing about the cursor: the answer still completes.
#[test]
fn a_terminals_own_traffic_does_not_stop_the_answer() {
    let dir = scratch("terminal-traffic");
    let received = dir.join("received");
    let chatter: &[u8] = b"\x1b[I\x1b[O\x1b[?1;2c";
    // The stand-in holds its redraw until the chatter is in.
    let script = conversation(&received, chatter.len());
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    let answering = {
        let live = live.clone();
        std::thread::spawn(move || answer(&live))
    };
    // After the Down, before the Enter: where a counted write would stop the answer.
    assert!(wait_for(PATIENCE, || sent(&received) == DOWN));
    live.write_input(chatter).expect("the terminal's traffic");
    answering.join().unwrap().expect("answered");

    assert_input_through_marker(&live, &received, &[DOWN, chatter, ENTER].concat());
}

/// The count of foreign writes and the refusal that rests on it: a terminal's own traffic is not
/// counted, a typed byte is, and a key offered against a stale count is refused and never
/// reaches the terminal.
#[test]
fn a_key_is_written_only_while_nothing_else_has_written() {
    let dir = scratch("if-untouched");
    let received = dir.join("received");
    // The stand-in asks for focus reports, as an agent sent them does: the Windows console host
    // takes a report for itself while the program on it has not asked for them.
    let script = format!(
        "printf 'ready\\e[?1004h'; {}; sleep 30",
        take(6, &quoted(&received))
    );
    let live = stand_in("s", AgentId::CLAUDE, &script);
    // Input written before the stand-in has set its terminal up would be thrown away.
    assert!(wait_for(PATIENCE, || printed(&live, 64)
        .starts_with(b"ready\x1b[?1004h")));

    let before = live.input_writes();
    live.write_input(b"\x1b[I").expect("focus report");
    assert_eq!(
        live.input_writes(),
        before,
        "protocol traffic is not counted"
    );
    live.write_input(b"x").expect("typed");
    assert_eq!(live.input_writes(), before + 1);
    assert!(!live
        .write_input_if_untouched(before, &[Input::Text("Z".into())])
        .unwrap());
    assert!(live
        .write_input_if_untouched(live.input_writes(), &[Input::Enter])
        .unwrap());

    // The focus report, the typed byte and the key are followed by only the marker.
    assert_input_through_marker(&live, &received, b"\x1b[Ix\r");
}

/// Someone else types into the session after the Down went in — the user pressing a key in the
/// terminal, a message leaving the queue — so the cursor may no longer be where the Enter would
/// assume. The Enter is not sent.
#[test]
fn enter_is_withheld_when_something_else_writes_into_the_session_meanwhile() {
    let dir = scratch("foreign-write");
    let received = dir.join("received");
    // The stand-in holds its redraw until the stray byte is in.
    let script = conversation(&received, 1);
    let live = stand_in("s", AgentId::CLAUDE, &script);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    let answering = {
        let live = live.clone();
        std::thread::spawn(move || answer(&live))
    };
    assert!(wait_for(PATIENCE, || sent(&received) == DOWN));
    live.write_input(b"x").expect("the foreign write");

    let err = answering.join().unwrap().expect_err("withheld");
    assert!(err.to_string().contains("something else wrote"), "{err}");
    assert_input_through_marker(&live, &received, &[DOWN, b"x"].concat());
}

/// A session that never showed its screen, or showed another agent's, is never typed at.
#[test]
fn nothing_is_sent_to_a_session_that_never_showed_its_own_screen() {
    let dir = scratch("never");
    let received = dir.join("received");
    let claude = stand_in(
        "a",
        AgentId::CLAUDE,
        &format!("echo hello; {}; sleep 30", take(1, &quoted(&received))),
    );
    let codex_received = dir.join("codex-received");
    let script = format!(
        "echo hello; {}; sleep 30",
        take(1, &quoted(&codex_received))
    );
    assert!(answer(&claude).is_err());

    let codex = stand_in("b", AgentId::CODEX, &script);
    codex.trust.feed(SCREEN, 0, 0);
    assert!(answer(&codex).is_err());

    assert!(wait_for(PATIENCE, || printed(&claude, 64).starts_with(b"hello")));
    assert!(wait_for(PATIENCE, || printed(&codex, 64).starts_with(b"hello")));
    assert_input_through_marker(&claude, &received, b"");
    assert_input_through_marker(&codex, &codex_received, b"");
}

/// A stand-in that shows the screen and takes the Down but never redraws, so the cursor never
/// moves. For [`start`], which fills in where it records what it is sent.
fn never_moves_script() -> String {
    [
        load_captures(),
        show("SCREEN"),
        take(3, "'%RECEIVED%'"),
        "sleep 30".to_string(),
    ]
    .join("; ")
}

fn state_with_project(name: &str) -> (Arc<AppState>, ScratchDir) {
    let (state, dir) = crate::test_support::app_state(&format!("trust-{name}"));
    state.store.insert_console(&console()).expect("console");
    state
        .store
        .insert_project(&project(false))
        .expect("project");
    (state, dir)
}

/// As [`state_with_project`], with the project at a directory that exists, `project` inside the
/// returned `work` directory, for what is decided on the file system: which trusted directories
/// cover it, and which folder its prompt offers.
fn state_with_real_project(name: &str) -> (Arc<AppState>, ScratchDir, PathBuf) {
    let (state, dir) = crate::test_support::app_state(&format!("trust-{name}"));
    state.store.insert_console(&console()).expect("console");
    let work = dir.join("work");
    std::fs::create_dir_all(work.join("project")).expect("project directory");
    let mut real = project(false);
    real.path = work.join("project").to_string_lossy().into_owned();
    state.store.insert_project(&real).expect("project");
    (state, dir, work)
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Starts a stand-in session of the given kind under a stored record and registers it, as a
/// launch would; the caller decides whether it is supervised.
fn start(state: &Arc<AppState>, dir: &Path, record: Session, script: &str) -> (StandIn, PathBuf) {
    let received = dir.join(format!("received-{}", record.id));
    state.store.insert_session(&record).expect("session");
    let live = stand_in(
        &record.id,
        record.agent,
        &script.replace("%RECEIVED%", &received.to_string_lossy()),
    );
    state.register_live(live.clone());
    (live, received)
}

/// Waits until the stand-in has printed the trust screen. Feeding the screen to `live.trust`
/// only makes the session look like it is waiting; `answer` reads the screen from what the
/// stand-in printed, and starts looking `SETTLE` after it is called, which a stand-in whose
/// shell is slow to start can miss.
async fn screen_printed(live: &StandIn) {
    let seen = Arc::clone(live);
    assert!(
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || {
            seen.trust.screen.is_shown_in(&seen.recent_output(WINDOW))
        }))
        .await
        .unwrap(),
        "the stand-in never printed the trust screen"
    );
}

/// Waits until a stand-in whose script starts by printing `ready` has printed it, which it does
/// once it reads raw ([`stand_in`]). A Windows console takes what is written into it before then as
/// typed keys, a paste's markers lost, so a message the test lets through has to wait for this:
/// written in that window, it would never reach the stand-in as sent.
async fn stand_in_ready(live: &StandIn) {
    let ready = Arc::clone(live);
    assert!(
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || {
            printed(&ready, WINDOW).starts_with(b"ready")
        }))
        .await
        .unwrap(),
        "the stand-in never became ready"
    );
}

/// Waits until the stand-in has been sent the Down and the Enter and has printed the screen
/// that replaces the trust screen. A test that ended at the Enter would drop the stand-in
/// while an answer running in the background was still waiting for that screen, and the
/// runtime would then wait out the answer's patience (`response_timeout`).
///
/// The screen is told by the end of it, [`DISMISSED_END`] bytes, anywhere in the recent output:
/// the bundled Windows console host rewrites some of the mode changes it starts with (it asks
/// again for the focus reports and input records a program turns off, and has left out a reset of
/// the keyboard's modifier encoding), and follows a program's screen with output of its own (a
/// cursor position query, and a cursor move once that is answered).
async fn answered(live: &StandIn, received: &Path) {
    let seen = Arc::clone(live);
    let received = received.to_path_buf();
    let dismissed = as_printed(DISMISSED);
    let end = dismissed[dismissed.len() - DISMISSED_END..].to_vec();
    assert!(
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || {
            sent(&received) == answer_keys()
                && seen
                    .recent_output(WINDOW)
                    .windows(end.len())
                    .any(|window| window == end)
        }))
        .await
        .unwrap(),
        "the keys must have been sent and the screen dismissed"
    );
}

/// How much of the end of [`DISMISSED`] tells it: its last row of drawing, past every mode change.
const DISMISSED_END: usize = 200;

#[tokio::test]
async fn a_console_sessions_screen_is_answered_without_asking() {
    let (state, dir) = state_with_project("console-session");
    let mut events = state.subscribe();
    let record = session(
        "console-session-1",
        AgentId::CLAUDE,
        SessionKind::Console,
        None,
    );
    let (live, received) = start(&state, &dir, record, &full_script(Path::new("%RECEIVED%")));
    supervise(&state, &live);

    answered(&live, &received).await;
    while let Ok(event) = events.try_recv() {
        assert!(
            !matches!(event, Event::TrustPrompt { .. }),
            "a console session is not asked about"
        );
    }
}

/// Every provider answers how a console's directory comes to be trusted, and only a provider with
/// a way of the launch's own says the launch does it.
#[test]
fn each_released_provider_says_how_a_consoles_directory_is_trusted() {
    assert_eq!(console_trust_of(AgentId::CLAUDE), ConsoleTrust::Answered);
    assert_eq!(console_trust_of(AgentId::CODEX), ConsoleTrust::Answered);
    assert_eq!(console_trust_of(AgentId::GROK), ConsoleTrust::PerLaunch);
}

#[tokio::test]
async fn a_project_without_consent_is_asked_about_and_nothing_is_sent_until_confirmed() {
    let (state, dir) = state_with_project("ask");
    let mut events = state.subscribe();
    let record = session(
        "project-session-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, received) = start(&state, &dir, record, &full_script(Path::new("%RECEIVED%")));
    supervise(&state, &live);

    let prompt = tokio::time::timeout(PATIENCE, async {
        loop {
            if let Event::TrustPrompt {
                session,
                project,
                path,
                ..
            } = events.recv().await.expect("event")
            {
                return (session, project, path);
            }
        }
    })
    .await
    .expect("the prompt");
    assert_eq!(
        prompt,
        (
            "project-session-1".to_string(),
            "project-1".to_string(),
            "/work/project".to_string()
        )
    );
    assert_eq!(
        state
            .wire_session(state.session_record(&live.id).unwrap())
            .status,
        SessionStatus::WaitingUser,
        "the trust prompt raises the hand, including after reconnect"
    );
    // The stand-in cannot report whether its supervisor attempted an automatic answer.
    const PENDING_CONSENT_WINDOW: Duration = Duration::from_millis(600);
    tokio::time::sleep(PENDING_CONSENT_WINDOW).await;
    assert!(
        sent(&received).is_empty(),
        "nothing is sent before the user agrees"
    );

    confirm(&state, "project-session-1", true, false)
        .await
        .expect("confirmed");

    assert_eq!(sent(&received), answer_keys());
    assert!(
        state
            .store
            .get_project("project-1")
            .unwrap()
            .unwrap()
            .trust_consent
    );
    let mut upserted = false;
    let mut lowered = false;
    while let Ok(event) = events.try_recv() {
        match event {
            Event::ProjectUpserted { project } => upserted |= project.trust_consent,
            Event::SessionUpserted { session } => lowered |= session.status == SessionStatus::Idle,
            _ => {}
        }
    }
    assert!(upserted, "clients are told the project is now consented");
    assert!(
        lowered,
        "accepting the screen publishes the restored status"
    );
    assert_eq!(
        state.session_record(&live.id).unwrap().status,
        SessionStatus::Idle
    );

    // Answered once: a second confirmation of the same screen is stale.
    assert!(confirm(&state, "project-session-1", true, false)
        .await
        .is_err());
}

#[tokio::test]
async fn a_consented_project_is_answered_without_a_prompt() {
    let (state, dir) = state_with_project("consented");
    state
        .store
        .set_project_trust_consent("project-1", true)
        .expect("consent");
    let mut events = state.subscribe();
    let record = session(
        "project-session-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, received) = start(&state, &dir, record, &full_script(Path::new("%RECEIVED%")));
    supervise(&state, &live);

    answered(&live, &received).await;
    while let Ok(event) = events.try_recv() {
        assert!(!matches!(event, Event::TrustPrompt { .. }));
    }
}

/// The screenshot's first drawing enters the same consent flow as the captured older screen:
/// a project without consent raises its hand and asks; a consented project is pressed directly.
#[tokio::test]
async fn codex_folder_access_asks_and_raises_the_hand_only_without_consent() {
    for consent in [false, true] {
        let (state, dir) = state_with_project("codex-folder-access");
        state
            .store
            .set_project_trust_consent("project-1", consent)
            .unwrap();
        let mut events = state.subscribe();
        let mut record = session("s", AgentId::CODEX, SessionKind::Project, Some("project-1"));
        record.status = SessionStatus::Working;
        let script = codex_script(Path::new("%RECEIVED%"))
            .replace("codex_trust_screen.bin", "codex_folder_access_screen.txt");
        let (live, received) = start(&state, &dir, record, &script);
        screen_printed(&live).await;
        on_sighting(&state, &live).await.unwrap();

        let mut prompted = false;
        while let Ok(event) = events.try_recv() {
            prompted |= matches!(event, Event::TrustPrompt { session, agent: AgentId::CODEX, .. } if session == "s");
        }
        assert_eq!(prompted, !consent, "consent {consent}");
        if !consent {
            assert_eq!(
                state
                    .wire_session(state.session_record("s").unwrap())
                    .status,
                SessionStatus::WaitingUser
            );
            assert!(live.trust.holds_writes());
            assert!(!live.trust.answered.load(Ordering::Acquire));
            assert!(sent(&received).is_empty());
            confirm(&state, "s", false, false).await.expect("confirmed");
        }
        assert_eq!(sent(&received), ENTER);
        assert!(!live.trust.holds_writes());
        assert_eq!(
            state
                .wire_session(state.session_record("s").unwrap())
                .status,
            SessionStatus::Working
        );
    }
}

/// A cursor redraw onto the new decline option stops an automatic press and leaves the hand up.
#[tokio::test]
async fn codex_folder_access_on_the_decline_option_is_never_pressed() {
    let (state, dir) = state_with_project("codex-folder-access-decline");
    let script = [
        load(&[("SCREEN", "codex_folder_access_screen.txt")]),
        show("SCREEN"),
        "printf '\n› 2. Back to Agent Command Center'".to_string(),
        take(1, "'%RECEIVED%'"),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let record = session("s", AgentId::CODEX, SessionKind::Project, Some("project-1"));
    let (live, received) = start(&state, &dir, record, &script);
    screen_printed(&live).await;
    let err = answer_off_the_runtime(&state, live.clone())
        .await
        .expect_err("decline is not pressed");
    let coded = err.downcast_ref::<CodedError>().unwrap();
    assert_eq!(coded.code, error_code::TRUST_ANSWER_FAILED);
    assert_eq!(
        coded.params["reason_code"],
        trust_reason::CURSOR_NOT_AT_START
    );
    assert!(sent(&received).is_empty());
    assert_eq!(
        state
            .wire_session(state.session_record("s").unwrap())
            .status,
        SessionStatus::WaitingUser
    );
    assert!(live.trust.holds_writes());
}

/// A go-ahead that names a session which is not a running project session at its own screen
/// records no consent and sends nothing.
#[tokio::test]
async fn a_confirmation_for_a_stale_or_foreign_session_changes_nothing() {
    let (state, dir) = state_with_project("refused");

    // Unknown.
    assert!(confirm(&state, "nobody", true, false).await.is_err());

    // Holding another agent's screen, which is not its own.
    let codex = session(
        "codex-1",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let (codex_live, codex_received) = start(&state, &dir, codex, "sleep 30");
    codex_live.trust.feed(SCREEN, 0, 0);
    let err = confirm(&state, "codex-1", true, false)
        .await
        .expect_err("refused");
    assert!(err.to_string().contains("any more"), "{err}");

    // Claude Code's, but not running.
    let gone = session(
        "gone-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    state.store.insert_session(&gone).expect("session");
    let err = confirm(&state, "gone-1", true, false)
        .await
        .expect_err("refused");
    assert!(err.to_string().contains("not running"), "{err}");

    // Running, but its screen is not up.
    let quiet = session(
        "quiet-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (_quiet_live, quiet_received) = start(&state, &dir, quiet, "sleep 30");
    let err = confirm(&state, "quiet-1", true, false)
        .await
        .expect_err("refused");
    assert!(err.to_string().contains("any more"), "{err}");

    // A console session's screen is not the user's to confirm.
    let console_session = session(
        "console-session-1",
        AgentId::CLAUDE,
        SessionKind::Console,
        None,
    );
    let (console_session_live, _) = start(&state, &dir, console_session, "sleep 30");
    console_session_live.trust.feed(SCREEN, 0, 0);
    let err = confirm(&state, "console-session-1", true, false)
        .await
        .expect_err("refused");
    assert!(err.to_string().contains("console session"), "{err}");
    assert_eq!(
        err.downcast_ref::<CodedError>().map(|coded| coded.code),
        Some(error_code::CONSOLE_SESSION_TRUST_NOT_ASKED),
        "a console's confirmation is pressed without asking, so there is no go-ahead to give"
    );

    assert!(
        !state
            .store
            .get_project("project-1")
            .unwrap()
            .unwrap()
            .trust_consent
    );
    assert!(sent(&codex_received).is_empty() && sent(&quiet_received).is_empty());
}

fn consented_in_store(state: &AppState) -> bool {
    state
        .store
        .get_project("project-1")
        .unwrap()
        .unwrap()
        .trust_consent
}

/// A go-ahead without `remember` answers the screen and records nothing.
#[tokio::test]
async fn without_remember_the_screen_is_answered_and_no_consent_is_recorded() {
    let (state, dir) = state_with_project("no-remember");
    let record = session(
        "project-session-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, received) = start(&state, &dir, record, &full_script(Path::new("%RECEIVED%")));
    live.trust.feed(SCREEN, 0, 0);
    screen_printed(&live).await;

    confirm(&state, "project-session-1", false, false)
        .await
        .expect("confirmed");
    assert_eq!(sent(&received), answer_keys());
    assert!(!consented_in_store(&state));
}

/// Consent follows the answer: a screen that could not be answered leaves nothing recorded, and
/// the user is told, whether or not the dialog they confirmed in is still open.
#[tokio::test]
async fn a_failed_answer_records_no_consent_and_tells_the_user() {
    let _patience = ShortPatience::hold();
    let (state, dir) = state_with_project("failed-confirm");
    let mut events = state.subscribe();
    // The stand-in never moves its cursor.
    let script = never_moves_script();
    let record = session(
        "project-session-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, _) = start(&state, &dir, record, &script);
    live.trust.feed(SCREEN, 0, 0);
    screen_printed(&live).await;

    let err = confirm(&state, "project-session-1", true, false)
        .await
        .expect_err("failed");
    assert!(err.to_string().contains("did not move"), "{err}");
    assert!(!consented_in_store(&state));
    assert_eq!(
        state
            .wire_session(state.session_record(&live.id).unwrap())
            .status,
        SessionStatus::WaitingUser,
        "a failed press leaves the hand up"
    );
    let mut told = false;
    while let Ok(event) = events.try_recv() {
        told |= matches!(event, Event::SessionNotice { session, message, .. }
            if session == "project-session-1" && message.contains("Answer it in the conversation view"));
    }
    assert!(told, "a notice, for a dialog that may be closed");
}

/// An automatic answer that fails is not silent either.
#[tokio::test]
async fn an_automatic_answer_that_fails_leaves_a_notice() {
    let _patience = ShortPatience::hold();
    let (state, dir) = state_with_project("failed-auto");
    let mut events = state.subscribe();
    let script = never_moves_script();
    let record = session(
        "console-session-1",
        AgentId::CLAUDE,
        SessionKind::Console,
        None,
    );
    let (live, _) = start(&state, &dir, record, &script);
    supervise(&state, &live);

    let notice = tokio::time::timeout(PATIENCE, async {
        loop {
            if let Event::SessionNotice {
                session, message, ..
            } = events.recv().await.expect("event")
            {
                return (session, message);
            }
        }
    })
    .await
    .expect("the notice");
    assert_eq!(notice.0, "console-session-1");
    assert!(
        notice.1.contains("Answer it in the conversation view"),
        "{}",
        notice.1
    );
}

/// A client that was not there when the prompt was broadcast, or whose snapshot replaced it, is
/// told again about exactly the screens still waiting for a go-ahead.
#[tokio::test]
async fn a_snapshot_is_followed_by_the_prompts_still_waiting() {
    let (state, dir, work) = state_with_real_project("replay");
    let waiting = session(
        "waiting-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (waiting_live, _) = start(&state, &dir, waiting, "sleep 30");
    let console_session = session(
        "console-session-1",
        AgentId::CLAUDE,
        SessionKind::Console,
        None,
    );
    let (console_session_live, _) = start(&state, &dir, console_session, "sleep 30");
    let quiet = session(
        "quiet-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (_quiet_live, _) = start(&state, &dir, quiet, "sleep 30");
    let answered = session(
        "answered-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (answered_live, _) = start(&state, &dir, answered, "sleep 30");
    let also = session(
        "waiting-2",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let (also_live, _) = start(&state, &dir, also, "sleep 30");
    waiting_live.trust.feed(SCREEN, 0, 0);
    console_session_live.trust.feed(SCREEN, 0, 0);
    answered_live.trust.feed(SCREEN, 0, 0);
    also_live.trust.feed(CODEX_SCREEN, 0, 0);
    assert!(answered_live.trust.claim_answer());

    let prompts = pending_prompts(&state).await;
    assert_eq!(prompts.len(), 2, "{prompts:?}");
    // Each prompt of the project offers its folder, the second as well as the first.
    for id in ["waiting-1", "waiting-2"] {
        assert!(
            prompts.iter().any(|prompt| matches!(prompt,
                Event::TrustPrompt { session, project, path, trust_dir, .. }
                if session == id && project == "project-1"
                    && *path == text(&work.join("project"))
                    && trust_dir.as_deref() == Some(text(&work).as_str()))),
            "{id}: {prompts:?}"
        );
    }

    // Once the project has consented the screen is answered, not asked about.
    state
        .store
        .set_project_trust_consent("project-1", true)
        .expect("consent");
    assert!(pending_prompts(&state).await.is_empty());
}

fn trusted_in_store(state: &AppState) -> Vec<String> {
    state.store.trusted_directories().unwrap()
}

/// Whether the `trusted` directory covers the `project` path, as every trust decision asks it.
async fn covers(state: &AppState, project: &str, trusted: &str) -> bool {
    let projects = [project.to_string()];
    covered(state, &projects, &[trusted.to_string()])
        .await
        .contains(project)
}

/// A trusted directory covers what really lies in it, at any depth, judged on the file system:
/// never a text prefix, never through a link that leads out of it, and never where either side
/// cannot be resolved — there is no fallback to the text, which would let the link back in.
#[tokio::test]
async fn a_trusted_directory_covers_what_really_lies_in_it_and_nothing_else() {
    let (state, dir) = crate::test_support::app_state("trust-covers");
    for directory in [
        "work/project/nested/deep",
        "workshop/project",
        "elsewhere/repo",
    ] {
        std::fs::create_dir_all(dir.join(directory)).expect("directory");
    }
    let at = |relative: &str| text(&dir.join(relative));
    let work = at("work");
    crate::test_support::symlink(dir.join("elsewhere/repo"), dir.join("work/link")).expect("link");
    crate::test_support::symlink(dir.join("work/project"), dir.join("into")).expect("link");
    crate::test_support::symlink(dir.join("work"), dir.join("work-link")).expect("link");

    assert!(covers(&state, &work, &work).await, "itself");
    assert!(covers(&state, &at("work/project"), &work).await, "a child");
    assert!(
        covers(&state, &at("work/project/nested/deep"), &work).await,
        "a descendant"
    );
    assert!(
        covers(&state, &at("work/./project/nested/../"), &work).await,
        "spelled with `.`, `..` and a trailing slash"
    );
    assert!(
        covers(&state, &at("work/project"), &at("work/")).await,
        "a trusted path with a trailing slash"
    );
    assert!(
        covers(&state, &at("into"), &work).await,
        "a link that leads into it"
    );
    assert!(
        covers(&state, &at("work/project"), &at("work-link")).await,
        "a trusted path that is a link to the directory"
    );

    assert!(
        !covers(&state, &at("work/link"), &work).await,
        "a link inside it that leads out"
    );
    assert!(!covers(&state, &at("elsewhere/repo"), &work).await);
    assert!(
        !covers(&state, &at("workshop/project"), &work).await,
        "a sibling sharing its name as a prefix"
    );
    assert!(!covers(&state, &text(&dir), &work).await, "above it");
    assert!(
        !covers(&state, &at("work/missing"), &work).await,
        "a project with nothing at it"
    );
    assert!(
        !covers(&state, &at("gone/project"), &at("gone")).await,
        "nothing at either side, however the text lines up"
    );
    assert!(
        !covers(&state, &at("work/project"), &at("missing")).await,
        "a trusted directory with nothing at it"
    );
    assert!(
        !covers(&state, "relative/project", "relative").await,
        "a relative path"
    );
    let projects = [at("work/project")];
    assert!(covered(&state, &projects, &[]).await.is_empty());

    // Another letter case names the same directory where the file system ignores case, on
    // either side; where it does not, the respelling is not there and covers nothing.
    let folds_case = dir.join("WORK/PROJECT").exists();
    assert_eq!(covers(&state, &at("WORK/PROJECT"), &work).await, folds_case);
    assert_eq!(
        covers(&state, &at("work/project"), &at("Work")).await,
        folds_case
    );
}

/// A trusted path whose directory is the filesystem root, the home directory or one above it —
/// as a link that was repointed there would be — covers nothing, while one below the home
/// directory still covers what lies in it, unless the home directory cannot be looked at.
#[tokio::test]
async fn a_trusted_directory_that_is_the_root_or_holds_the_home_directory_covers_nothing() {
    let (state, dir) = crate::test_support::app_state("trust-broad");
    let home = dir.join("people/me");
    std::fs::create_dir_all(home.join("work/project")).expect("home");
    for (link, target) in [
        ("to-home", home.clone()),
        ("to-above", dir.join("people")),
        ("to-root", disk_root()),
    ] {
        crate::test_support::symlink(target, dir.join(link)).expect("link");
    }
    let project = text(&home.join("work/project"));
    let covers = |trusted: PathBuf| {
        let state = &state;
        let (project, home) = (project.clone(), home.clone());
        async move {
            let projects = [project.clone()];
            covered_with_home(state, &projects, &[text(&trusted)], &home)
                .await
                .contains(&project)
        }
    };
    for broad in ["to-home", "to-above", "to-root"] {
        assert!(!covers(dir.join(broad)).await, "{broad}");
    }
    assert!(!covers(home.clone()).await, "the home directory as written");
    assert!(!covers(disk_root()).await, "the root as written");
    assert!(covers(home.join("work")).await, "a directory below home");

    // While the home directory cannot be looked at, which directories are too broad is not known,
    // so no trusted directory covers anything.
    let stuck = Arc::new(());
    state
        .directory_looks
        .record(crate::hostfs::lexical_key(&home), Arc::downgrade(&stuck));
    assert!(
        !covers(home.join("work")).await,
        "nothing while home is stuck"
    );
    drop(stuck);
}

#[test]
fn the_parent_to_trust_is_never_the_root_the_home_directory_or_above_it() {
    let home = PathBuf::from(host_path("/Users/me"));
    let home = home.as_path();
    assert_eq!(
        trustable_parent(&host_path("/Users/me/Coding/app"), home).unwrap(),
        PathBuf::from(host_path("/Users/me/Coding"))
    );
    assert_eq!(
        trustable_parent(&host_path("/Users/me/Coding/app/"), home).unwrap(),
        PathBuf::from(host_path("/Users/me/Coding")),
        "a trailing slash"
    );
    // Directly in the home directory, in the root, and the root itself.
    for project in ["/Users/me/app", "/app", "/", "/Users/app"].map(host_path) {
        let project = project.as_str();
        let err = trustable_parent(project, home).expect_err(project);
        let coded = err.downcast_ref::<CodedError>().expect("a coded error");
        assert_eq!(
            coded.code,
            error_code::TRUST_DIRECTORY_TOO_BROAD,
            "{project}"
        );
        assert!(err.to_string().contains("too broad"), "{err}");
    }
    assert!(trustable_parent("relative/app", home).is_err());
}

/// A go-ahead that asks for the parent directory answers this screen and, once that worked,
/// records the parent directory — and leaves the project's own consent unset.
#[tokio::test]
async fn confirming_for_the_parent_directory_records_it_after_the_answer() {
    let (state, dir, work) = state_with_real_project("confirm-parent");
    let mut events = state.subscribe();
    let record = session(
        "project-session-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, received) = start(&state, &dir, record, &full_script(Path::new("%RECEIVED%")));
    live.trust.feed(SCREEN, 0, 0);
    screen_printed(&live).await;

    confirm(&state, "project-session-1", false, true)
        .await
        .expect("confirmed");
    assert_eq!(sent(&received), answer_keys());
    assert_eq!(trusted_in_store(&state), [text(&work)]);
    assert!(
        !consented_in_store(&state),
        "the project's own consent is separate"
    );
    let mut told = false;
    while let Ok(event) = events.try_recv() {
        told |= matches!(event, Event::TrustedDirectoriesUpdated { trusted_directories }
            if trusted_directories == [text(&work)]);
    }
    assert!(told, "clients are told");
}

#[tokio::test]
async fn nothing_is_trusted_when_the_answer_fails_or_is_refused() {
    let _patience = ShortPatience::hold();
    let (state, dir) = state_with_project("confirm-parent-refused");
    // The stand-in never moves its cursor.
    let script = never_moves_script();
    let record = session(
        "project-session-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, _) = start(&state, &dir, record, &script);
    live.trust.feed(SCREEN, 0, 0);
    screen_printed(&live).await;
    assert!(confirm(&state, "project-session-1", false, true)
        .await
        .is_err());
    assert!(trusted_in_store(&state).is_empty());

    // The same refusals as for one project: unknown, not at its own screen, not running, a
    // console session's.
    let codex = session(
        "codex-1",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let (_codex_live, _) = start(&state, &dir, codex, "sleep 30");
    let console_session = session(
        "console-session-1",
        AgentId::CLAUDE,
        SessionKind::Console,
        None,
    );
    let (console_session_live, _) = start(&state, &dir, console_session, "sleep 30");
    console_session_live.trust.feed(SCREEN, 0, 0);
    let gone = session(
        "gone-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    state.store.insert_session(&gone).expect("session");
    for id in ["nobody", "codex-1", "console-session-1", "gone-1"] {
        assert!(confirm(&state, id, true, true).await.is_err(), "{id}");
    }
    assert!(trusted_in_store(&state).is_empty());
}

/// A project directly under the home directory has nothing narrower to trust, so the request is
/// refused before anything is answered or sent.
#[tokio::test]
async fn a_parent_that_is_the_home_directory_is_refused_before_the_screen_is_answered() {
    let (state, dir) = state_with_project("confirm-home");
    let home = paths::home_dir();
    let mut broad = project(false);
    broad.id = "broad".to_string();
    broad.path = home.join("app").to_string_lossy().into_owned();
    state.store.insert_project(&broad).expect("project");
    let record = session(
        "project-session-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("broad"),
    );
    let (live, received) = start(&state, &dir, record, &full_script(Path::new("%RECEIVED%")));
    live.trust.feed(SCREEN, 0, 0);
    screen_printed(&live).await;

    let err = confirm(&state, "project-session-1", false, true)
        .await
        .expect_err("refused");
    assert_eq!(
        err.downcast_ref::<CodedError>().map(|coded| coded.code),
        Some(error_code::TRUST_DIRECTORY_TOO_BROAD)
    );
    assert!(trusted_in_store(&state).is_empty());
    assert!(live.trust.waiting(), "the screen is still waiting");
    assert!(sent(&received).is_empty());
}

/// A go-ahead with the folder ticked for a project whose directory cannot be looked at in time —
/// its look still stuck from before, as on a mount that does not answer — is refused with the
/// daemon's own reason before anything is pressed, and nothing is recorded.
#[tokio::test]
async fn a_folder_go_ahead_for_a_project_that_cannot_be_looked_at_is_refused() {
    let (state, dir, work) = state_with_real_project("confirm-stalled");
    let record = session(
        "project-session-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, received) = start(&state, &dir, record, &full_script(Path::new("%RECEIVED%")));
    live.trust.feed(SCREEN, 0, 0);
    screen_printed(&live).await;
    let stuck = Arc::new(());
    state.directory_looks.record(
        crate::hostfs::lexical_key(&work.join("project")),
        Arc::downgrade(&stuck),
    );

    let err = confirm(&state, "project-session-1", false, true)
        .await
        .expect_err("refused");
    assert_eq!(
        err.downcast_ref::<CodedError>().map(|coded| coded.code),
        Some(error_code::TRUST_DIRECTORY_UNREACHABLE)
    );
    assert!(err.to_string().contains("did not respond in time"), "{err}");
    assert!(trusted_in_store(&state).is_empty());
    assert!(!consented_in_store(&state));
    assert!(live.trust.waiting(), "the screen is still waiting");
    assert!(sent(&received).is_empty());
    drop(stuck);
}

#[tokio::test]
async fn a_directory_can_be_removed_again_and_each_projects_own_consent_stays() {
    let (state, _dir) = state_with_project("remove");
    state
        .store
        .set_project_trust_consent("project-1", true)
        .expect("consent");
    state
        .store
        .add_trusted_directory(&host_path("/work"))
        .expect("trusted");
    let mut events = state.subscribe();

    remove_trusted_directory(&state, &host_path("/work/")).expect("removed");
    remove_trusted_directory(&state, &host_path("/work")).expect("a repeat");
    assert!(trusted_in_store(&state).is_empty());
    assert!(consented_in_store(&state));

    let mut updates = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let Event::TrustedDirectoriesUpdated {
            trusted_directories,
        } = event
        {
            updates.push(trusted_directories);
        }
    }
    assert_eq!(updates, [Vec::<String>::new()], "a repeat is not announced");
}

/// A screen of a project under a directory is answered without a prompt, and trusting the
/// directory answers the screens already waiting under it — and only those.
#[tokio::test]
async fn trusting_a_directory_answers_the_screens_waiting_under_it_and_no_others() {
    let (state, dir, work) = state_with_real_project("fan-out");
    let mut elsewhere = project(false);
    elsewhere.id = "project-2".to_string();
    std::fs::create_dir_all(dir.join("other/project")).expect("other project");
    elsewhere.path = text(&dir.join("other/project"));
    state.store.insert_project(&elsewhere).expect("project");
    let mut events = state.subscribe();

    let under = session(
        "under-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (under_live, under_received) =
        start(&state, &dir, under, &full_script(Path::new("%RECEIVED%")));
    supervise(&state, &under_live);
    let beside = session(
        "beside-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-2"),
    );
    let (beside_live, beside_received) =
        start(&state, &dir, beside, &full_script(Path::new("%RECEIVED%")));
    supervise(&state, &beside_live);
    let mut asked = 0;
    tokio::time::timeout(PATIENCE, async {
        while asked < 2 {
            if let Event::TrustPrompt { .. } = events.recv().await.expect("event") {
                asked += 1;
            }
        }
    })
    .await
    .expect("both are asked about");

    add_trusted_directory(&state, &work).await.expect("trusted");
    answered(&under_live, &under_received).await;
    // The other session has no completion signal because no answer is scheduled for it.
    const OTHER_DIRECTORY_INPUT_WINDOW: Duration = Duration::from_millis(600);
    tokio::time::sleep(OTHER_DIRECTORY_INPUT_WINDOW).await;
    assert!(
        sent(&beside_received).is_empty(),
        "the one beside it is not"
    );
    assert_eq!(
        pending_prompts(&state).await.len(),
        1,
        "and is still asked about"
    );

    // A screen that comes up later under the directory is answered with no prompt.
    let later = session(
        "later-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (later_live, later_received) =
        start(&state, &dir, later, &full_script(Path::new("%RECEIVED%")));
    supervise(&state, &later_live);
    answered(&later_live, &later_received).await;
}

/// The folder offered in the prompt for `session`, once it comes.
async fn offered_in_prompt(
    events: &mut tokio::sync::broadcast::Receiver<Event>,
    session: &str,
) -> Option<String> {
    tokio::time::timeout(PATIENCE, async {
        loop {
            if let Event::TrustPrompt {
                session: asked,
                trust_dir,
                ..
            } = events.recv().await.expect("event")
            {
                if asked == session {
                    return trust_dir;
                }
            }
        }
    })
    .await
    .expect("the prompt")
}

/// A project reached through a link inside a trusted directory that leads out of it is not under
/// that directory, so its screen is asked about rather than pressed: trusting the directory does
/// not press the one already waiting, and a later one is asked about too, with no folder offered,
/// since trusting the link's parent would not cover it either.
#[tokio::test]
async fn a_project_linked_out_of_a_trusted_directory_is_asked_about_and_not_pressed() {
    let (state, dir, work) = state_with_real_project("linked-out");
    std::fs::create_dir_all(dir.join("elsewhere/repo")).expect("elsewhere");
    crate::test_support::symlink(dir.join("elsewhere/repo"), work.join("link")).expect("link");
    let mut linked = project(false);
    linked.id = "project-2".to_string();
    linked.path = text(&work.join("link"));
    state.store.insert_project(&linked).expect("project");
    let mut events = state.subscribe();

    let waiting = session(
        "waiting-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-2"),
    );
    let (waiting_live, waiting_received) =
        start(&state, &dir, waiting, &full_script(Path::new("%RECEIVED%")));
    supervise(&state, &waiting_live);
    assert_eq!(
        offered_in_prompt(&mut events, "waiting-1").await,
        None,
        "no folder is offered"
    );

    add_trusted_directory(&state, &work).await.expect("trusted");
    let later = session(
        "later-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-2"),
    );
    let (later_live, later_received) =
        start(&state, &dir, later, &full_script(Path::new("%RECEIVED%")));
    supervise(&state, &later_live);
    assert_eq!(offered_in_prompt(&mut events, "later-1").await, None);
    // Neither supervisor signals when it declines to send an automatic answer.
    const UNTRUSTED_DIRECTORY_INPUT_WINDOW: Duration = Duration::from_millis(600);
    tokio::time::sleep(UNTRUSTED_DIRECTORY_INPUT_WINDOW).await;
    assert!(sent(&waiting_received).is_empty(), "the waiting one");
    assert!(sent(&later_received).is_empty(), "the later one");
    assert_eq!(pending_prompts(&state).await.len(), 2);
}

/// Whether the refusal is one of the codes that leave the dialog open.
fn is_not_offerable(result: &Result<PathBuf>) -> bool {
    result.as_ref().is_err_and(|err| {
        err.downcast_ref::<CodedError>().is_some_and(|coded| {
            [
                error_code::TRUST_DIRECTORY_TOO_BROAD,
                error_code::TRUST_PATH_NOT_ABSOLUTE,
                error_code::TRUST_HOME_UNKNOWN,
            ]
            .contains(&coded.code)
        })
    })
}

/// The guard is not fooled by a spelling of the home directory the text comparison cannot see:
/// a symlink to it, a symlink to something containing it, or — on a volume that ignores letter
/// case, which a temporary directory here may or may not be on — the same name in another case.
#[test]
fn the_guard_sees_through_symlinks_and_letter_case() {
    let dir = scratch("guard");
    let home = dir.join("Home");
    std::fs::create_dir_all(home.join("app")).expect("home");
    crate::test_support::symlink(&home, dir.join("link-to-home")).expect("link");
    crate::test_support::symlink(&dir, dir.join("link-to-above")).expect("link");
    let under = |parent: PathBuf| parent.join("app").to_string_lossy().into_owned();

    // As written, for the baseline.
    assert!(is_not_offerable(&trustable_parent(
        &under(home.clone()),
        &home
    )));
    // A link to the home directory, and a link to a directory above it.
    assert!(is_not_offerable(&trustable_parent(
        &under(dir.join("link-to-home")),
        &home
    )));
    assert!(is_not_offerable(&trustable_parent(
        &under(dir.join("link-to-above")),
        &home
    )));
    // A sibling that is neither is still offered.
    std::fs::create_dir_all(dir.join("Elsewhere")).expect("sibling");
    assert!(trustable_parent(&under(dir.join("Elsewhere")), &home).is_ok());

    // Another letter case. On a volume that ignores case it is the home directory and is
    // refused; on one that does not it is a different folder, which is offered.
    let flipped = dir.join("hOME");
    if flipped.exists() {
        assert!(is_not_offerable(&trustable_parent(&under(flipped), &home)));
    } else {
        std::fs::create_dir_all(flipped.join("app")).expect("a different folder");
        assert!(trustable_parent(&under(flipped), &home).is_ok());
    }
}

/// The home directory may itself be given through a link whose real location lies under the
/// parent being offered: `/home -> /data/home`, `HOME=/home/me`, a project at `/data/app`.
#[test]
fn the_guard_sees_a_home_directory_reached_through_a_link() {
    let dir = scratch("guard-home-link");
    std::fs::create_dir_all(dir.join("data/home/me")).expect("real home");
    std::fs::create_dir_all(dir.join("data/app")).expect("project");
    crate::test_support::symlink(dir.join("data/home"), dir.join("home")).expect("link");
    let home = dir.join("home/me");

    let project = dir.join("data/app").to_string_lossy().into_owned();
    assert!(
        is_not_offerable(&trustable_parent(&project, &home)),
        "`data` contains the real home"
    );
    // A folder that does not contain it is still offered.
    std::fs::create_dir_all(dir.join("other/app")).expect("other");
    let other = dir.join("other/app").to_string_lossy().into_owned();
    assert!(trustable_parent(&other, &home).is_ok());
}

/// With no usable home directory nothing can be checked against it, so nothing is offered —
/// and a project path that is not absolute says so rather than blaming the root or home.
#[test]
fn an_odd_home_directory_or_a_relative_project_path_offers_nothing() {
    let root = disk_root().to_string_lossy().into_owned();
    for home in ["", "relative/home", root.as_str()] {
        let err = trustable_parent(&host_path("/work/project"), Path::new(home)).expect_err(home);
        assert!(err.to_string().contains("home directory"), "{err}");
        assert!(is_not_offerable(&Err::<PathBuf, _>(err)), "{home:?}");
    }
    let home = PathBuf::from(host_path("/Users/me"));
    let err = trustable_parent("work/project", &home).expect_err("relative");
    assert!(err.to_string().contains("not an absolute path"), "{err}");
    assert!(!err.to_string().contains("too broad"), "{err}");
    // Still a refusal the dialog stays open for.
    assert!(is_not_offerable(&Err::<PathBuf, _>(err)));
}

#[test]
fn dot_dot_in_a_project_path_is_folded_before_a_parent_is_offered() {
    let home = PathBuf::from(host_path("/Users/me"));
    assert_eq!(
        trustable_parent(&host_path("/work/other/../project"), &home).unwrap(),
        PathBuf::from(host_path("/work"))
    );
}

/// The prompt carries the directory its button would trust, and none when that would be too
/// broad, or would not cover the project because the project is reached through a link that
/// leads out of it, or when the project cannot be resolved.
#[tokio::test]
async fn a_prompt_offers_the_parent_only_where_trusting_it_would_cover_the_project() {
    let (state, dir, work) = state_with_real_project("offered");
    std::fs::create_dir_all(dir.join("elsewhere/repo")).expect("elsewhere");
    crate::test_support::symlink(dir.join("elsewhere/repo"), work.join("link")).expect("link");
    let inside = text(&work.join("project"));
    let through_a_link = text(&work.join("link"));
    let missing = text(&work.join("missing"));
    let at_home = text(&paths::home_dir().join("app"));

    let offered = offered(
        &state,
        vec![
            inside.clone(),
            through_a_link.clone(),
            missing.clone(),
            at_home.clone(),
        ],
    )
    .await;
    assert_eq!(offered.get(&inside), Some(&work));
    for none in [&through_a_link, &missing, &at_home] {
        assert!(!offered.contains_key(none), "{none}");
    }

    let mut project = project(false);
    project.path = inside;
    let asking = session("s", AgentId::GROK, SessionKind::Project, Some("project-1"));
    assert!(matches!(prompt(&asking, &project, Some(work.clone())),
        Event::TrustPrompt { trust_dir, .. } if trust_dir == Some(text(&work))));
    assert!(matches!(
        prompt(&asking, &project, None),
        Event::TrustPrompt {
            trust_dir: None,
            ..
        }
    ));
}

/// The replay after a snapshot leaves out a screen whose project sits under a trusted
/// directory, as it does one whose project has consented.
#[tokio::test]
async fn the_replay_leaves_out_a_screen_under_a_trusted_directory() {
    let (state, dir, work) = state_with_real_project("replay-trusted");
    let record = session(
        "waiting-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, _) = start(&state, &dir, record, "sleep 30");
    live.trust.feed(SCREEN, 0, 0);
    assert_eq!(pending_prompts(&state).await.len(), 1);

    state
        .store
        .add_trusted_directory(&text(&work))
        .expect("trusted");
    assert!(
        live.trust.waiting(),
        "still waiting; only the question is moot"
    );
    assert!(pending_prompts(&state).await.is_empty());
}

/// Trusting the directory from one session's dialog answers every other session's screen
/// waiting under it, whichever agent's it is; a repeat neither announces nor answers anything
/// again; a console session is left to its own rule.
#[tokio::test]
async fn one_sessions_go_ahead_answers_the_others_waiting_under_the_directory() {
    let (state, dir, work) = state_with_real_project("fan-out-end-to-end");
    let mut events = state.subscribe();
    let a = session(
        "a-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (a_live, a_received) = start(&state, &dir, a, &full_script(Path::new("%RECEIVED%")));
    a_live.trust.feed(SCREEN, 0, 0);
    screen_printed(&a_live).await;
    let b = session(
        "b-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (b_live, b_received) = start(&state, &dir, b, &full_script(Path::new("%RECEIVED%")));
    b_live.trust.feed(SCREEN, 0, 0);
    screen_printed(&b_live).await;
    let console_session = session(
        "console-session-1",
        AgentId::CLAUDE,
        SessionKind::Console,
        None,
    );
    let (console_session_live, console_session_received) = start(
        &state,
        &dir,
        console_session,
        &full_script(Path::new("%RECEIVED%")),
    );
    console_session_live.trust.feed(SCREEN, 0, 0);
    screen_printed(&console_session_live).await;
    // Another agent's, at its own screen: the permission is the same for every agent.
    let codex = session(
        "codex-1",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let (codex_live, codex_received) =
        start(&state, &dir, codex, &codex_script(Path::new("%RECEIVED%")));
    screen_printed(&codex_live).await;

    confirm(&state, "a-1", false, true)
        .await
        .expect("confirmed");
    assert_eq!(sent(&a_received), answer_keys());
    answered(&b_live, &b_received).await;
    let pressed = tokio::task::spawn_blocking(move || {
        wait_for(PATIENCE, || {
            sent(&codex_received) == ENTER
                && codex_live.recent_output(CODEX_DISMISSED.len()) == CODEX_DISMISSED
        })
    });
    assert!(pressed.await.unwrap(), "Codex's own screen is pressed too");
    assert!(
        sent(&console_session_received).is_empty(),
        "a console session is not the fan-out's"
    );

    // A repeat: nothing announced, and nothing more is answered.
    let c = session(
        "c-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (c_live, c_received) = start(&state, &dir, c, &full_script(Path::new("%RECEIVED%")));
    c_live.trust.feed(SCREEN, 0, 0);
    screen_printed(&c_live).await;
    add_trusted_directory(&state, &work)
        .await
        .expect("a repeat");
    // Ineligible sessions on the PTY provide no completion event for a repeated grant.
    const REPEATED_CONSENT_WINDOW: Duration = Duration::from_millis(800);
    tokio::time::sleep(REPEATED_CONSENT_WINDOW).await;
    assert!(sent(&c_received).is_empty());
    let mut announced = 0;
    while let Ok(event) = events.try_recv() {
        if matches!(event, Event::TrustedDirectoriesUpdated { .. }) {
            announced += 1;
        }
    }
    assert_eq!(announced, 1);
}

/// Codex's cursor starts on the option that trusts, so its screen is pressed with an Enter
/// alone, and nothing else is sent.
#[test]
fn codex_is_pressed_with_an_enter_and_nothing_else() {
    let dir = scratch("codex");
    let received = dir.join("received");
    let live = stand_in("s", AgentId::CODEX, &codex_script(&received));
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));

    answer(&live).expect("pressed");

    assert_input_through_marker(&live, &received, ENTER);
}

/// Codex runs no hook after its screen is answered in the terminal, so the person's own key is
/// what ends the wait: the prompt is not put to a client again, and a go-ahead for it is
/// refused as stale rather than tried and reported as a failure.
#[tokio::test]
async fn codex_answered_in_the_terminal_is_no_longer_waiting() {
    let (state, dir) = state_with_project("codex-in-terminal");
    let record = session(
        "codex-1",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, received) = start(&state, &dir, record, &codex_script(Path::new("%RECEIVED%")));
    assert!(wait_for(PATIENCE, || live.trust.waiting()));
    let mut events = state.subscribe();
    supervise(&state, &live);
    tokio::time::timeout(PATIENCE, async {
        loop {
            if matches!(events.recv().await.unwrap(), Event::TrustPrompt { .. }) {
                break;
            }
        }
    })
    .await
    .expect("prompt");
    assert_eq!(pending_prompts(&state).await.len(), 1);
    assert_eq!(
        state
            .wire_session(state.session_record(&live.id).unwrap())
            .status,
        SessionStatus::WaitingUser
    );

    live.write_input(b"\r").expect("the person's Enter");

    assert!(pending_prompts(&state).await.is_empty());
    let err = confirm(&state, "codex-1", true, false)
        .await
        .expect_err("stale");
    assert_eq!(
        err.downcast_ref::<CodedError>().map(|coded| coded.code),
        Some(error_code::TRUST_NOT_WAITING)
    );
    assert!(!consented_in_store(&state));
    assert_input_through_marker(&live, &received, ENTER);
    tokio::time::timeout(PATIENCE, async {
        loop {
            if let Event::SessionUpserted { session } = events.recv().await.unwrap() {
                if session.status == SessionStatus::Idle {
                    break;
                }
            }
        }
    })
    .await
    .expect("the dismissed screen lowers the hand without a hook");
}

/// A message for a Codex session at its screen is held, since its trailing Enter would accept
/// the screen, and goes in once the press has.
#[tokio::test]
async fn a_message_waits_while_codex_is_at_its_screen_and_follows_the_press() {
    let (state, dir) = state_with_project("held-message");
    let message = crate::platform::term::encode(&crate::session::term::frame_message(
        AgentId::CODEX,
        "hello",
    ));
    let record = session(
        "codex-1",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let script = codex_script_reading(Path::new("%RECEIVED%"), 0, "hello");
    let (live, received) = start(&state, &dir, record, &script);
    assert!(wait_for(PATIENCE, || live.trust.waiting()));

    let delivery = crate::messaging::delivery::write_message(
        &state,
        "codex-1",
        "hello",
        crate::messaging::delivery::WhenBlocked::Queue,
    )
    .expect("accepted");
    assert!(matches!(
        delivery,
        crate::messaging::delivery::Delivery::Queued
    ));

    assert!(sent(&received).is_empty(), "nothing reaches the screen");

    confirm(&state, "codex-1", false, false)
        .await
        .expect("pressed");
    let expected = [ENTER, &message].concat();
    let delivered =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || sent(&received) == expected));
    assert!(delivered.await.unwrap(), "the message follows the press");
}

/// "Trust and continue" in one session's dialog presses the screens already waiting in the same
/// project, whichever agent shows them, and none in another project.
#[tokio::test]
async fn trusting_a_project_presses_its_other_waiting_screens_and_no_others() {
    let (state, dir) = state_with_project("project-fan-out");
    let mut elsewhere = project(false);
    elsewhere.id = "project-2".to_string();
    elsewhere.path = "/other/project".to_string();
    state.store.insert_project(&elsewhere).expect("project");
    let a = session(
        "a-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let (a_live, a_received) = start(&state, &dir, a, &full_script(Path::new("%RECEIVED%")));
    let same = session(
        "codex-1",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let (same_live, same_received) =
        start(&state, &dir, same, &codex_script(Path::new("%RECEIVED%")));
    let other = session(
        "codex-2",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-2"),
    );
    let (other_live, other_received) =
        start(&state, &dir, other, &codex_script(Path::new("%RECEIVED%")));
    for live in [&a_live, &same_live, &other_live] {
        assert!(wait_for(PATIENCE, || live.trust.waiting()));
    }

    confirm(&state, "a-1", true, false)
        .await
        .expect("confirmed");
    assert_eq!(sent(&a_received), answer_keys());
    let pressed =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || sent(&same_received) == ENTER));
    assert!(
        pressed.await.unwrap(),
        "the other agent's screen in the project"
    );
    // The other project has no answer task to await.
    const OTHER_PROJECT_INPUT_WINDOW: Duration = Duration::from_millis(600);
    tokio::time::sleep(OTHER_PROJECT_INPUT_WINDOW).await;
    assert!(sent(&other_received).is_empty(), "not another project's");
}

/// A Codex session that shows no trust screen writes its terminal title as it starts, which ends
/// its watch, and what was queued for it is let through then.
#[tokio::test]
async fn a_message_for_codex_is_let_through_at_its_first_title_with_no_screen() {
    let (state, dir) = state_with_project("title-ends");
    let message = crate::platform::term::encode(&crate::session::term::frame_message(
        AgentId::CODEX,
        "hello",
    ));
    let record = session(
        "codex-1",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let script = format!(
        "printf 'ready'; {}; sleep 30",
        take_message("'%RECEIVED%'", "hello")
    );
    let (live, received) = start(&state, &dir, record, &script);
    stand_in_ready(&live).await;
    supervise(&state, &live);

    let delivery = crate::messaging::delivery::write_message(
        &state,
        "codex-1",
        "hello",
        crate::messaging::delivery::WhenBlocked::Queue,
    )
    .expect("accepted");
    assert!(matches!(
        delivery,
        crate::messaging::delivery::Delivery::Queued
    ));

    assert!(sent(&received).is_empty(), "held while there is no title");

    live.on_output(b"\x1b]0;project\x07");
    let delivered =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || sent(&received) == message));
    assert!(delivered.await.unwrap());
}

/// A Codex screen the person answers in the terminal lets the messages held for the session
/// through once it is seen to go, even when they type on into the next screen at once; a Down,
/// which only moves the cursor, keeps them held.
#[tokio::test]
async fn codex_answered_in_the_terminal_lets_held_messages_through_once_the_screen_goes() {
    let (state, dir) = state_with_project("codex-released");
    let message = crate::platform::term::encode(&crate::session::term::frame_message(
        AgentId::CODEX,
        "hello",
    ));
    let r = "'%RECEIVED%'";
    let answered = session(
        "codex-1",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let (answered_live, answered_received) = start(
        &state,
        &dir,
        answered,
        &codex_script_reading(Path::new("%RECEIVED%"), 3, "hello"),
    );
    let moved = session(
        "codex-2",
        AgentId::CODEX,
        SessionKind::Project,
        Some("project-1"),
    );
    let moved_script = [
        load(&[
            ("SCREEN", "codex_trust_screen.bin"),
            ("AFTER_DOWN", "codex_trust_after_down.bin"),
        ]),
        show("SCREEN"),
        take(3, r),
        show("AFTER_DOWN"),
        take(1, r),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let (moved_live, moved_received) = start(&state, &dir, moved, &moved_script);
    for live in [&answered_live, &moved_live] {
        assert!(wait_for(PATIENCE, || live.trust.waiting()));
        supervise(&state, live);
        let delivery = crate::messaging::delivery::write_message(
            &state,
            &live.id,
            "hello",
            crate::messaging::delivery::WhenBlocked::Queue,
        )
        .expect("accepted");
        assert!(matches!(
            delivery,
            crate::messaging::delivery::Delivery::Queued
        ));
    }

    // Enter, and typing on into the next screen at once.
    answered_live
        .write_input(ENTER)
        .expect("the person's Enter");
    answered_live
        .write_input(b"abc")
        .expect("the person's typing");
    moved_live.write_input(DOWN).expect("the person's Down");

    let expected = [ENTER, b"abc", &message].concat();
    let delivered = tokio::task::spawn_blocking(move || {
        wait_for(PATIENCE, || sent(&answered_received) == expected)
    });
    assert!(delivered.await.unwrap(), "released once the screen went");
    assert_eq!(sent(&moved_received), DOWN, "still held at the screen");
}

/// Grok's screen pressed, but its entry never written: the go-ahead fails as not carried over,
/// the user is told, and no permission of Octoboard's is recorded.
#[tokio::test]
async fn a_grok_entry_that_never_appears_is_reported_and_records_nothing() {
    let (state, dir) = state_with_project("grok-not-carried");
    let mut events = state.subscribe();
    let received = dir.join("received");
    let user_store = dir.join("trusted_folders.toml");
    let script = [
        load(&[("SCREEN", "grok_trust_screen.bin")]),
        show("SCREEN"),
        take(1, &quoted(&received)),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let record = session(
        "grok-1",
        AgentId::GROK,
        SessionKind::Project,
        Some("project-1"),
    );
    state.store.insert_session(&record).expect("session");
    let live = watched_live_session(
        "grok-1",
        AgentId::GROK,
        120,
        32,
        &format!("stty raw -echo; {script}"),
        Some(Arc::new(crate::adapter::grok::trust::CarriedTrust {
            session_store: dir.join("session-store.toml"),
            user_store: user_store.clone(),
            folder: "/work/project".to_string(),
            // Nothing is ever written, so the wait runs out whatever its length.
            record_wait: Duration::from_millis(500),
        })),
    );
    spawn_reader_thread(live.clone(), 8 * 1024);
    state.register_live(live.clone());
    assert!(wait_for(PATIENCE, || live.trust.waiting()));
    // Grok's `SessionStart`, right after the press, with nothing written to its store.
    let hook = {
        let (state, live, received) = (state.clone(), live.clone(), received.clone());
        tokio::task::spawn_blocking(move || {
            assert!(wait_for(PATIENCE, || sent(&received) == YES));
            on_hook(&state, &live);
        })
    };

    let err = confirm(&state, "grok-1", true, false)
        .await
        .expect_err("not carried over");
    hook.await.unwrap();
    assert_eq!(
        err.downcast_ref::<CodedError>().map(|coded| coded.code),
        Some(error_code::TRUST_NOT_CARRIED_OVER)
    );
    assert!(!consented_in_store(&state));
    assert!(trusted_in_store(&state).is_empty());
    assert!(!user_store.exists());
    let mut told = false;
    while let Ok(event) = events.try_recv() {
        told |= matches!(event, Event::SessionNotice { session, code, .. }
            if session == "grok-1" && code == notice_code::TRUST_NOT_CARRIED_OVER);
    }
    assert!(told, "the user is told");
}

/// A Grok console session whose launch could not trust the console's directory itself shows
/// Grok's confirmation after all. It is pressed without asking, as any console's is, with nothing
/// carried anywhere: the press counts once Grok's hook has come.
#[tokio::test]
async fn a_grok_console_sessions_screen_is_pressed_and_nothing_is_carried() {
    let (state, dir) = state_with_project("grok-console");
    let mut events = state.subscribe();
    let received = dir.join("received");
    let script = [
        load(&[("SCREEN", "grok_trust_screen.bin")]),
        show("SCREEN"),
        take(1, &quoted(&received)),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let record = session("grok-console-1", AgentId::GROK, SessionKind::Console, None);
    state.store.insert_session(&record).expect("session");
    let live = watched_live_session(
        "grok-console-1",
        AgentId::GROK,
        120,
        32,
        &format!("stty raw -echo; {script}"),
        None,
    );
    spawn_reader_thread(live.clone(), 8 * 1024);
    state.register_live(live.clone());
    supervise(&state, &live);
    // Grok's `SessionStart`, right after the press.
    let hook = {
        let (state, live, received) = (state.clone(), live.clone(), received.clone());
        tokio::task::spawn_blocking(move || {
            assert!(wait_for(PATIENCE, || sent(&received) == YES));
            on_hook(&state, &live);
        })
    };
    hook.await.unwrap();
    let pressed = live.clone();
    assert!(
        tokio::task::spawn_blocking(move || {
            wait_for(PATIENCE, || pressed.trust.pressed.load(Ordering::Acquire))
        })
        .await
        .unwrap(),
        "the press counts once the hook has come"
    );
    assert_eq!(sent(&received), YES);
    while let Ok(event) = events.try_recv() {
        assert!(
            !matches!(
                event,
                Event::TrustPrompt { .. } | Event::SessionNotice { .. }
            ),
            "nobody is asked and nothing failed: {event:?}"
        );
    }
}

/// A Grok stand-in at its confirmation that takes one key and then does nothing: no hook, and the
/// screen stays up.
fn grok_that_never_answers(
    state: &Arc<AppState>,
    dir: &Path,
    id: &str,
    kind: SessionKind,
) -> (StandIn, PathBuf) {
    let received = dir.join(format!("{id}-received"));
    let script = [
        load(&[("SCREEN", "grok_trust_screen.bin")]),
        show("SCREEN"),
        take(1, &quoted(&received)),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let project = (kind == SessionKind::Project).then_some("project-1");
    let record = session(id, AgentId::GROK, kind, project);
    state.store.insert_session(&record).expect("session");
    let live = watched_live_session(
        id,
        AgentId::GROK,
        120,
        32,
        &format!("stty raw -echo; {script}"),
        None,
    );
    spawn_reader_thread(live.clone(), 8 * 1024);
    state.register_live(live.clone());
    assert!(wait_for(PATIENCE, || live.trust.waiting()));
    (live, received)
}

/// A press that carries nothing waits for the agent to get past its screen, and fails when
/// neither a hook comes nor the screen goes: the key was sent, and the confirmation is left for
/// the person.
#[tokio::test]
async fn a_press_that_carries_nothing_fails_when_the_screen_does_not_go() {
    let (state, dir) = state_with_project("grok-console-stuck");
    let (live, received) =
        grok_that_never_answers(&state, &dir, "grok-console-1", SessionKind::Console);
    // What the sighting says of a console session whose launch was to trust its directory.
    live.trust.carries_nothing.store(true, Ordering::Release);

    let pressing = live.clone();
    let err = tokio::task::spawn_blocking(move || answer_within(&pressing, SHORT_PATIENCE))
        .await
        .unwrap()
        .expect_err("the screen never went");
    let coded = err.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::TRUST_ANSWER_FAILED);
    assert_eq!(
        coded.params["reason_code"],
        trust_reason::SCREEN_NOT_DISMISSED
    );
    assert_eq!(sent(&received), YES);
    assert!(!live.trust.pressed.load(Ordering::Acquire));
}

/// A session that has lost its carrier is not pressed as if it carried nothing: a Grok project
/// session whose trust record has nowhere to go fails before any key is sent, since a press would
/// leave the record in the session's own home and Grok would ask again at the next launch.
#[tokio::test]
async fn a_project_session_that_lost_its_carrier_is_not_pressed() {
    let (state, dir) = state_with_project("grok-project-no-carrier");
    let (live, received) =
        grok_that_never_answers(&state, &dir, "grok-project-1", SessionKind::Project);

    let pressing = live.clone();
    let err = tokio::task::spawn_blocking(move || answer_within(&pressing, SHORT_PATIENCE))
        .await
        .unwrap()
        .expect_err("nowhere to carry");
    assert!(err.to_string().contains("nowhere to carry"), "{err}");
    assert!(sent(&received).is_empty(), "no key was sent");
    assert!(!live.trust.pressed.load(Ordering::Acquire));
}

/// Grok answered by the person in the terminal: the entry Grok wrote reaches the user's own
/// store all the same, and no permission of Octoboard's is recorded.
#[tokio::test]
async fn grok_answered_in_the_terminal_still_has_its_entry_carried() {
    struct ObservedCarry {
        inner: crate::adapter::grok::trust::CarriedTrust,
        started: AtomicBool,
        outcome: Mutex<Option<(Duration, Result<(), CarryFailure>)>>,
    }
    impl TrustCarrier for ObservedCarry {
        fn carry(&self) -> Result<(), CarryFailure> {
            let started = std::time::Instant::now();
            self.started.store(true, Ordering::Release);
            let outcome = self.inner.carry();
            *self.outcome.lock().expect("carry observation") =
                Some((started.elapsed(), outcome.clone()));
            outcome
        }

        fn longest(&self) -> Duration {
            self.inner.longest()
        }

        fn user_store(&self) -> &Path {
            self.inner.user_store()
        }
    }

    let (state, dir) = state_with_project("grok-in-terminal");
    let received = dir.join("received");
    let session_store = dir.join("session-store.toml");
    let user_store = dir.join("trusted_folders.toml");
    let entry = "[folders.\"/work/project\"]\ntrusted = true\ndecided_at = 1791531653\n";
    let wrote = dir.join("grok-wrote");
    std::fs::write(&wrote, entry).expect("what Grok writes");
    let script = [
        load(&[("SCREEN", "grok_trust_screen.bin")]),
        show("SCREEN"),
        take(1, &quoted(&received)),
        saves_store(&wrote, &session_store),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let record = session(
        "grok-1",
        AgentId::GROK,
        SessionKind::Project,
        Some("project-1"),
    );
    state.store.insert_session(&record).expect("session");
    let carrier = Arc::new(ObservedCarry {
        inner: crate::adapter::grok::trust::CarriedTrust {
            session_store: session_store.clone(),
            user_store: user_store.clone(),
            folder: "/work/project".to_string(),
            record_wait: PATIENCE,
        },
        started: AtomicBool::new(false),
        outcome: Mutex::new(None),
    });
    let live = watched_live_session(
        "grok-1",
        AgentId::GROK,
        120,
        32,
        &format!("stty raw -echo; {script}"),
        Some(carrier.clone()),
    );
    spawn_reader_thread(live.clone(), 8 * 1024);
    state.register_live(live.clone());
    assert!(wait_for(PATIENCE, || live.trust.waiting()));

    live.write_input(YES).expect("the person's key");
    on_hook(&state, &live);

    let observed_user_store = user_store.clone();
    let carried = tokio::task::spawn_blocking(move || {
        wait_for(PATIENCE, || {
            std::fs::read_to_string(&user_store).is_ok_and(|text| text == entry)
        })
    });
    assert!(
        carried.await.unwrap(),
        "the entry reaches the user's store; received: {:?}; session store: {:?}; user store: {:?}; carry started: {}; carry outcome: {:?}; PTY tail: {:?}",
        std::fs::read(&received),
        std::fs::read_to_string(&session_store),
        std::fs::read_to_string(&observed_user_store),
        carrier.started.load(Ordering::Acquire),
        *carrier.outcome.lock().expect("carry observation"),
        String::from_utf8_lossy(&live.recent_output(4096))
    );
    assert!(!consented_in_store(&state));
    assert!(trusted_in_store(&state).is_empty());
}

/// Grok's first drawing leaves the recent output behind its logo animation, and the terminal
/// never goes quiet: it is still pressed, with `y`, and the entry Grok then writes into the
/// session's copy of its store is carried to the user's own as Grok wrote it, by the hook Grok
/// runs right after the press.
#[tokio::test]
async fn grok_is_pressed_behind_its_animation_and_its_entry_reaches_the_users_store() {
    let (state, dir) = state_with_project("grok-press");
    let received = dir.join("received");
    let session_store = dir.join("session-store.toml");
    let user_store = dir.join("trusted_folders.toml");
    let users = "[folders.\"/somewhere/else\"]\ntrusted = true\ndecided_at = 1789520034\n";
    std::fs::write(&user_store, users).expect("the user's store");
    std::fs::write(&session_store, users).expect("the session's copy");
    // As Grok 1.0.50 saves it: the whole store again, with the folder's new table last.
    let entry = "[folders.\"/work/project\"]\ntrusted = true\ndecided_at = 1791531653\n";
    let wrote = dir.join("grok-wrote");
    std::fs::write(&wrote, format!("{users}\n{entry}")).expect("what Grok writes");
    let script = [
        load(&[
            ("SCREEN", "grok_trust_screen.bin"),
            ("ANIMATION", "grok_trust_animation.bin"),
        ]),
        show("SCREEN"),
        "for frame in 1 2 3 4 5 6 7 8 9 10; do printf '%s' \"$ANIMATION\"; done".to_string(),
        take(1, &quoted(&received)),
        saves_store(&wrote, &session_store),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let carried = crate::adapter::grok::trust::CarriedTrust {
        session_store,
        user_store: user_store.clone(),
        folder: "/work/project".to_string(),
        record_wait: PATIENCE,
    };
    let live = watched_live_session(
        "s",
        AgentId::GROK,
        120,
        32,
        &format!("stty raw -echo; {script}"),
        Some(Arc::new(carried)),
    );
    spawn_reader_thread(live.clone(), 8 * 1024);
    let mut sightings = live.trust.take_sightings().expect("receiver");
    assert!(wait_for(PATIENCE, || sightings.try_recv().is_ok()));
    assert!(wait_for(PATIENCE, || {
        live.output_total() as usize >= GROK_SCREEN.len() + 10 * GROK_ANIMATION.len()
    }));
    assert!(!GROK.is_shown_in(&live.recent_output(WINDOW)));
    // Grok's `SessionStart`, right after the key.
    let hook = {
        let (state, live, received) = (state.clone(), live.clone(), received.clone());
        tokio::task::spawn_blocking(move || {
            assert!(wait_for(PATIENCE, || sent(&received) == YES));
            on_hook(&state, &live);
        })
    };

    let pressing = live.clone();
    tokio::task::spawn_blocking(move || answer(&pressing))
        .await
        .unwrap()
        .expect("pressed");
    hook.await.unwrap();

    assert_eq!(sent(&received), YES);
    assert_eq!(
        std::fs::read_to_string(&user_store).expect("the user's store"),
        format!("{users}\n{entry}")
    );
}

/// A session held up by the folder-trust confirmation is waiting for the user, and its owner is
/// told so, whether the confirmation was sighted or an automatic answer to it failed.
#[tokio::test]
async fn an_owner_is_told_that_its_session_waits_on_a_trust_confirmation() {
    for answer_fails in [false, true] {
        let (state, dir) = state_with_project("owner-told");
        let hub = Session {
            project_id: None,
            ..session("hub", AgentId::CLAUDE, SessionKind::Console, None)
        };
        state.store.insert_session(&hub).unwrap();
        let hub = crate::test_support::running(&state, "hub");
        let mut record = session(
            "s",
            AgentId::CLAUDE,
            SessionKind::Project,
            Some("project-1"),
        );
        record.bound_to = Some("hub".to_string());
        record.role = Role::Worker;
        let (live, _) = start(&state, &dir, record, "sleep 30");

        if answer_fails {
            // No trust screen is up to answer, which leaves the person to.
            assert!(answer_off_the_runtime(&state, live.clone()).await.is_err());
        } else {
            live.trust.feed(SCREEN, 0, 0);
            on_sighting(&state, &live).await.unwrap();
        }

        let heard = tokio::task::spawn_blocking(move || {
            crate::test_support::output_containing(&hub, "is waiting for the user")
        })
        .await
        .unwrap();
        assert!(
            heard.contains("is waiting for the user"),
            "answer_fails {answer_fails}: {heard}"
        );
    }
}

#[tokio::test]
async fn trust_waiting_preserves_the_agent_status_and_ends_only_when_the_screen_is_gone() {
    for agent in [AgentId::CLAUDE, AgentId::CODEX, AgentId::GROK] {
        let (state, dir) = state_with_project("trust-status");
        let mut record = session("s", agent, SessionKind::Project, Some("project-1"));
        record.status = SessionStatus::Working;
        let (live, _) = start(&state, &dir, record, "read -r value");
        live.trust.needs_user.store(true, Ordering::Release);
        // A claimed press and a cursor key are not evidence that the screen has gone.
        live.trust.answered.store(true, Ordering::Release);
        live.write_input(b"x").unwrap();
        let record = state.session_record("s").unwrap();
        assert_eq!(
            state.wire_session(record.clone()).status,
            SessionStatus::WaitingUser
        );
        assert_eq!(record.status, SessionStatus::Working);
        for status in [SessionStatus::Interrupted, SessionStatus::Archived] {
            let mut ended = record.clone();
            ended.status = status;
            assert_eq!(state.wire_session(ended).status, status);
        }
        on_hook(&state, &live);
        assert_eq!(state.wire_session(record).status, SessionStatus::Working);
    }
}

/// A Grok session whose hook never comes (a managed policy that runs none of Octoboard's) has its
/// held messages let through once the bound has passed, with no screen sighted and no dialog up.
#[tokio::test]
async fn grok_messages_are_let_through_when_no_hook_comes_within_the_bound() {
    let (state, dir) = state_with_project("hook-fallback");
    let message =
        crate::platform::term::encode(&crate::session::term::frame_message(AgentId::GROK, "hello"));
    let record = session(
        "grok-1",
        AgentId::GROK,
        SessionKind::Project,
        Some("project-1"),
    );
    let script = format!(
        "printf 'ready'; {}; sleep 30",
        take(message.len(), "'%RECEIVED%'")
    );
    let (live, received) = start(&state, &dir, record, &script);
    stand_in_ready(&live).await;
    tokio::time::pause();
    release_when_no_hook_comes(&state, &live, Duration::from_millis(600));

    let delivery = crate::messaging::delivery::write_message(
        &state,
        "grok-1",
        "hello",
        crate::messaging::delivery::WhenBlocked::Queue,
    )
    .expect("accepted");
    assert!(matches!(
        delivery,
        crate::messaging::delivery::Delivery::Queued
    ));
    // Register the fallback timer before advancing it; the PTY uses the real clock.
    tokio::task::yield_now().await;
    tokio::time::advance(Duration::from_millis(200)).await;
    assert!(live.trust.holds_writes(), "held before the bound");
    assert!(sent(&received).is_empty());

    tokio::time::advance(Duration::from_millis(400)).await;
    tokio::task::yield_now().await;
    tokio::time::resume();
    let delivered =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || sent(&received) == message));
    assert!(delivered.await.unwrap(), "released after the bound");
    assert!(!live.trust.holds_writes());
}

/// A sighted screen stays held past the bound, and a Grok that then shows a screen after a release
/// is held again.
#[tokio::test]
async fn the_hook_fallback_never_lets_a_sighted_trust_screen_through() {
    let (state, dir) = state_with_project("hook-fallback-screen");
    let record = session(
        "grok-1",
        AgentId::GROK,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, _) = start(&state, &dir, record, "sleep 30");
    live.on_output(GROK_SCREEN);
    assert!(live.trust.waiting());
    let fallback = Duration::from_millis(50);
    release_when_no_hook_comes(&state, &live, fallback);
    crate::test_support::runtime_advanced(fallback + RELEASE_POLL).await;
    assert!(live.trust.holds_writes());
    assert!(!live.trust.released_without_hook.load(Ordering::Acquire));

    let watch = TrustState::new(AgentId::GROK, None);
    assert!(watch.release_without_hook());
    assert!(!watch.holds_writes());
    watch.feed(GROK_SCREEN, 0, 0);
    assert!(
        watch.holds_writes(),
        "a screen after the release holds again"
    );
}

/// With no hook ever (a managed policy that allows only managed hooks), a sighted screen that is
/// seen to be gone from the rendered screen ends the hold, whoever answered it; the animation Grok
/// keeps drawing at the screen is not mistaken for the screen going.
#[tokio::test]
async fn a_grok_screen_seen_to_go_with_no_hook_releases_what_it_held() {
    let (state, dir) = state_with_project("grok-screen-gone");
    let record = session(
        "grok-1",
        AgentId::GROK,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, _) = start(&state, &dir, record, "sleep 30");
    live.on_output(GROK_SCREEN);
    live.trust.needs_user.store(true, Ordering::Release);
    assert!(live.trust.waiting() && live.trust.holds_writes() && live.trust.needs_user());
    release_when_the_sighted_screen_goes(&state, &live);

    live.on_output(GROK_ANIMATION);
    crate::test_support::runtime_advanced(RELEASE_POLL * 2).await;
    assert!(live.trust.holds_writes(), "the screen is still up");

    live.on_output(b"\x1b[2J\x1b[HGrok is ready\r\n");
    let seen = Arc::clone(&live);
    let released =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || !seen.trust.holds_writes()));
    assert!(released.await.unwrap(), "released once the screen is gone");
    assert!(live.trust.dismissed.load(Ordering::Acquire));
    assert!(!live.trust.needs_user());
    assert!(!live.trust.waiting());
}

/// A screen sighted after the fallback has let the messages through is held for, and released,
/// the same way.
#[tokio::test]
async fn a_grok_screen_sighted_after_the_fallback_is_released_when_it_goes() {
    let (state, dir) = state_with_project("grok-screen-late");
    let record = session(
        "grok-1",
        AgentId::GROK,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, _) = start(&state, &dir, record, "sleep 30");
    assert!(live.trust.release_without_hook());
    release_when_the_sighted_screen_goes(&state, &live);
    live.on_output(GROK_SCREEN);
    assert!(live.trust.holds_writes());

    live.on_output(b"\x1b[2J\x1b[HGrok is ready\r\n");
    let seen = Arc::clone(&live);
    let released =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || !seen.trust.holds_writes()));
    assert!(released.await.unwrap(), "released once the screen is gone");
}

/// Claude Code's hold ends with its hook alone: a screen seen to go does not end it.
#[test]
fn a_dismissed_screen_ends_no_hold_of_an_agent_without_the_fallback() {
    let watch = TrustState::new(AgentId::CLAUDE, None);
    watch.dismissed.store(true, Ordering::Release);
    assert!(watch.holds_writes());
}

/// The fallback lets the messages through whatever is on the screen; a dialog then holds them as
/// any other, and its going lets them through.
#[tokio::test]
async fn the_hook_fallback_leaves_a_dialog_to_hold_the_writes_itself() {
    let (state, dir) = state_with_project("hook-fallback-dialog");
    let record = session(
        "grok-1",
        AgentId::GROK,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, _) = start(&state, &dir, record, "sleep 30");
    live.on_output(
        b"You hit your weekly limit.\r\n1 (o) Upgrade tier\r\n2 (o) Buy more credits\r\n\
          3 (o) Try Again\r\nEnter :submit\r\n",
    );
    assert!(live.look_for_dialog().current.is_some());
    assert_eq!(state.write_hold("grok-1"), Some(WriteHold::Starting));
    release_when_no_hook_comes(&state, &live, Duration::from_millis(50));
    let seen = Arc::clone(&live);
    let released =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || !seen.trust.holds_writes()));
    assert!(released.await.unwrap(), "released at the bound");
    assert!(matches!(
        state.write_hold("grok-1"),
        Some(WriteHold::AgentDialog(_))
    ));

    live.on_output(b"\x1b[2J\x1b[H");
    assert_eq!(state.write_hold("grok-1"), None);
}

/// A provider whose trust screen has not been measured (the test-only provider) has its output
/// neither kept nor read for one, so nothing in it is ever sighted, and with no option text of its
/// own it reads no cursor and no screen of its own in anything; its messages are held for a hook
/// up to the fallback.
#[test]
fn an_unmeasured_trust_screen_is_never_looked_for() {
    let trust = TrustState::new(AgentId::TEST, None);
    assert!(!trust.screen.can_be_sighted());
    assert_eq!(trust.screen.hook_fallback, Some(HOOK_FALLBACK));
    for chunk in [&b"Yes, I trust this folder"[..], CODEX_SCREEN, GROK_SCREEN] {
        trust.feed(chunk, 0, chunk.len() as u64);
        assert!(trust.window.lock().unwrap().is_empty());
        assert!(!trust.sighted.load(Ordering::Acquire));
        assert_eq!(trust.screen.cursor_on(chunk), None);
        assert!(trust.screen.gone_in(chunk));
        assert!(trust.screen.replaced_in(chunk));
    }
    assert!(!trust.screen.gone_in(b"\x1b[2J"));
}

/// A hook before the bound releases as it always has, and the fallback then does nothing; Claude
/// Code has no fallback at all.
#[tokio::test]
async fn a_hook_before_the_bound_releases_and_claude_code_has_no_fallback() {
    assert!(CLAUDE.hook_fallback.is_none());
    assert!(CODEX.hook_fallback.is_none());
    assert_eq!(GROK.hook_fallback, Some(HOOK_FALLBACK));

    let (state, dir) = state_with_project("hook-fallback-hook");
    let record = session(
        "grok-1",
        AgentId::GROK,
        SessionKind::Project,
        Some("project-1"),
    );
    let (live, _) = start(&state, &dir, record, "sleep 30");
    release_when_no_hook_comes(&state, &live, Duration::from_millis(300));
    assert!(live.trust.holds_writes());
    on_hook(&state, &live);
    assert!(!live.trust.holds_writes());
    // The clock runs past the bound, so the fallback's timer fires and what it sets off runs to
    // its end before this returns: the absence below is the fallback having looked and refused.
    crate::test_support::runtime_advanced(Duration::from_millis(700)).await;
    assert!(!live.trust.released_without_hook.load(Ordering::Acquire));
}

/// A Grok press the rendered screen alone confirmed has had nothing carried, so the first hook to
/// come after it still carries Grok's entry; a later hook carries nothing more.
#[test]
fn a_hook_after_a_press_the_screen_confirmed_still_carries_the_entry() {
    let watch = TrustState::new(
        AgentId::GROK,
        Some(Arc::new(crate::adapter::grok::trust::CarriedTrust {
            session_store: PathBuf::from("/nonexistent/session/trusted_folders.toml"),
            user_store: PathBuf::from("/nonexistent/user/trusted_folders.toml"),
            folder: "/nonexistent/project".to_string(),
            record_wait: PATIENCE,
        })),
    );
    watch.sighted.store(true, Ordering::Release);
    watch.dismissed.store(true, Ordering::Release);
    watch.pressed.store(true, Ordering::Release);
    assert!(watch.note_hook().carry);
    assert!(!watch.note_hook().carry);
}

/// Claude Code's fullscreen renderer runs `SessionStart` before it reads its input, and a message
/// written in between is lost: the hook alone does not release the messages held for it, turning
/// bracketed paste on afterwards does, and writes out what was queued.
#[tokio::test]
async fn claude_messages_wait_for_bracketed_paste_after_the_first_hook() {
    let (state, dir) = state_with_project("paste-after-hook");
    let message = crate::platform::term::encode(&crate::session::term::frame_message(
        AgentId::CLAUDE,
        "hello",
    ));
    let record = session(
        "claude-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let script = format!(
        "printf 'ready'; {}; sleep 30",
        take(message.len(), "'%RECEIVED%'")
    );
    let (live, received) = start(&state, &dir, record, &script);
    stand_in_ready(&live).await;
    release_when_paste_mode_comes(&state, &live);

    let delivery = crate::messaging::delivery::write_message(
        &state,
        "claude-1",
        "hello",
        crate::messaging::delivery::WhenBlocked::Queue,
    )
    .expect("accepted");
    assert!(matches!(
        delivery,
        crate::messaging::delivery::Delivery::Queued
    ));
    on_hook(&state, &live);
    crate::test_support::runtime_advanced(RELEASE_POLL * 2).await;
    assert!(live.trust.holds_writes(), "the hook alone is not enough");
    assert_eq!(state.write_hold("claude-1"), Some(WriteHold::Starting));
    assert!(sent(&received).is_empty());

    // Split across two reads: the parsed state is what counts. Turning it off later changes
    // nothing.
    live.on_output(b"\x1b[?20");
    assert!(live.trust.holds_writes());
    live.on_output(b"04h");
    live.on_output(b"\x1b[?2004l");
    assert!(!live.trust.holds_writes());
    assert_eq!(state.write_hold("claude-1"), None);
    let delivered =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || sent(&received) == message));
    assert!(
        delivered.await.unwrap(),
        "released when bracketed paste is on"
    );
}

/// The inline renderer turns bracketed paste on before `SessionStart`, so the first hook releases
/// at once and there is nothing left to wait for.
#[test]
fn claude_messages_are_released_by_the_first_hook_when_bracketed_paste_came_first() {
    let watch = TrustState::new(AgentId::CLAUDE, None);
    assert!(watch.holds_writes());
    watch.note_paste_mode(true);
    assert!(watch.holds_writes(), "still before the hook");
    assert!(watch.note_hook().released);
    assert!(!watch.holds_writes());
}

/// Claude Code turns bracketed paste on and straight off again while it probes the terminal at
/// start, before it reads its input. When a read ends between the two, the sighting is undone by
/// the off, so the hook that follows does not release what is held; bracketed paste on again does.
#[test]
fn claude_bracketed_paste_turned_off_before_the_hook_does_not_count() {
    let watch = TrustState::new(AgentId::CLAUDE, None);
    watch.note_paste_mode(true);
    watch.note_paste_mode(false);
    assert!(
        !watch.note_hook().released,
        "the probe's toggle is not reading input"
    );
    assert!(watch.holds_writes());
    watch.note_paste_mode(true);
    assert!(!watch.holds_writes());
    assert!(!watch.follows_paste_mode(), "latched from here on");
    watch.note_paste_mode(false);
    assert!(!watch.holds_writes());
}

/// The same through the session's own output: the probe's toggle split across two reads, then the
/// hook, then the prompt's bracketed paste.
#[tokio::test]
async fn claude_messages_are_not_released_by_the_start_probes_bracketed_paste() {
    let (state, dir) = state_with_project("paste-probe");
    let message = crate::platform::term::encode(&crate::session::term::frame_message(
        AgentId::CLAUDE,
        "hello",
    ));
    let record = session(
        "claude-1",
        AgentId::CLAUDE,
        SessionKind::Project,
        Some("project-1"),
    );
    let script = format!(
        "printf 'ready'; {}; sleep 30",
        take(message.len(), "'%RECEIVED%'")
    );
    let (live, received) = start(&state, &dir, record, &script);
    stand_in_ready(&live).await;
    release_when_paste_mode_comes(&state, &live);

    let delivery = crate::messaging::delivery::write_message(
        &state,
        "claude-1",
        "hello",
        crate::messaging::delivery::WhenBlocked::Queue,
    )
    .expect("accepted");
    assert!(matches!(
        delivery,
        crate::messaging::delivery::Delivery::Queued
    ));
    // Long enough between the two for the release's poll to see bracketed paste on.
    live.on_output(b"\x1b[?2004h\x1b[?2031h");
    crate::test_support::runtime_advanced(RELEASE_POLL * 3).await;
    live.on_output(b"\x1b[?2031l\x1b[?2004l");
    on_hook(&state, &live);
    crate::test_support::runtime_advanced(RELEASE_POLL * 2).await;
    assert!(
        live.trust.holds_writes(),
        "the probe's toggle is not enough"
    );
    assert_eq!(state.write_hold("claude-1"), Some(WriteHold::Starting));
    assert!(sent(&received).is_empty());

    live.on_output(b"\x1b[?2004h");
    assert!(!live.trust.holds_writes());
    let delivered =
        tokio::task::spawn_blocking(move || wait_for(PATIENCE, || sent(&received) == message));
    assert!(
        delivered.await.unwrap(),
        "released when bracketed paste is on"
    );
}

/// Codex and Grok Build do not wait for bracketed paste: their first hook releases them, with the
/// terminal never having turned it on.
#[test]
fn codex_and_grok_are_released_by_the_first_hook_without_bracketed_paste() {
    let codex = TrustState::new(AgentId::CODEX, None);
    assert!(!codex.follows_paste_mode());
    assert!(codex.note_hook().released);
    assert!(!codex.holds_writes());

    let grok = TrustState::new(AgentId::GROK, None);
    assert!(grok.note_hook().released);
    assert!(!grok.holds_writes());
}

/// The input box of an agent's screen as the bytes that draw it over a cleared screen.
fn drawn_input_box() -> Vec<u8> {
    use crate::session::input_box::captures::CLEARED;
    let mut bytes = b"\x1b[2J\x1b[H".to_vec();
    bytes.extend(CLEARED.trim_end().replace('\n', "\r\n").into_bytes());
    bytes
}

/// A Claude session adopted from a holder, whose record is `s`, with a message queued for it.
fn adopted_with_a_message(name: &str) -> (Arc<AppState>, ScratchDir, StandIn) {
    let (state, dir) = crate::test_support::app_state(name);
    crate::state::test_support::insert_record(&state, &dir, "s", SessionStatus::Working);
    let live = watched_live_session("s", AgentId::CLAUDE, 140, 45, "sleep 30", None);
    live.trust.note_adopted();
    state.register_live(live.clone());
    state.queue_message("s", "peer message");
    (state, dir, live)
}

/// The message [`adopted_with_a_message`] queues reported as Claude Code reports one it queues,
/// since the session is working when the release writes it.
fn reported_as_queued(state: &Arc<AppState>, live: &StandIn) -> std::thread::JoinHandle<()> {
    crate::test_support::report_prompts_once_written(state, live, &["peer message"], None)
}

/// An adopted agent that draws its input box only after the adoption, as one the daemon found
/// running does, has what is held for it released by a poll that finds the box on the screen. The
/// screen is looked at once output has moved, so output that shows no box keeps the hold, and the
/// box drawn after it ends it, within a poll. The clock is paused, so the polls come in a few
/// milliseconds of real time.
#[tokio::test(start_paused = true)]
async fn an_adopted_agent_that_draws_its_input_box_later_has_its_held_messages_released() {
    let (state, _dir, live) = adopted_with_a_message("trust-adopted-later");
    let queued = reported_as_queued(&state, &live);
    release_when_the_adopted_agent_reads_input(&state, &live);

    live.on_output(b"\x1b[2J\x1b[HStarting up...\r\n");
    crate::test_support::tasks_idle().await;
    tokio::time::advance(RELEASE_POLL * 3).await;
    crate::test_support::tasks_idle().await;
    assert!(live.trust.awaits_adopted_start());
    assert!(live.trust.holds_writes());
    assert_eq!(state.outbox.len("s"), 1, "no input box is on the screen");

    live.on_output(&drawn_input_box());
    tokio::time::advance(RELEASE_POLL * 2).await;
    crate::test_support::tasks_idle().await;
    assert!(!live.trust.awaits_adopted_start(), "the box was seen");
    assert!(!live.trust.holds_writes());
    // The release's write runs in a blocking task, which holds the clock still until it is done.
    for _ in 0..4 {
        if state.outbox.len("s") == 0 {
            break;
        }
        tokio::time::sleep(RELEASE_POLL).await;
    }
    assert_eq!(
        state.outbox.len("s"),
        0,
        "the box drawn after the adoption did not release the held message"
    );
    queued.join().unwrap();
}

/// A box already on the screen when the session is adopted, as one restored from a saved screen
/// that nothing will redraw, is looked at straight away and releases what is held, before the
/// first poll comes.
#[tokio::test(start_paused = true)]
async fn an_adopted_session_whose_box_is_already_drawn_is_released_at_the_first_look() {
    let (state, _dir, live) = adopted_with_a_message("trust-adopted-restored");
    let queued = reported_as_queued(&state, &live);
    live.on_output(&drawn_input_box());
    release_when_the_adopted_agent_reads_input(&state, &live);

    tokio::time::sleep(Duration::from_millis(1)).await;
    assert!(!live.trust.awaits_adopted_start());
    assert!(!live.trust.holds_writes());
    for _ in 0..4 {
        if state.outbox.len("s") == 0 {
            break;
        }
        tokio::time::sleep(RELEASE_POLL).await;
    }
    assert_eq!(state.outbox.len("s"), 0);
    queued.join().unwrap();
}
