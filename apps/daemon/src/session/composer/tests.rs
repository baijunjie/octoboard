//! The composer requests written into a stand-in agent that draws the test provider's made-up
//! input box (`crate::adapter::test_provider::TestScreen`) and logs what it was given.

use std::time::{Duration, Instant};

use super::super::BoxIs;
use super::*;
use crate::adapter::test_provider::TestScreen;
use crate::session::paste_apart::NotSubmitted;
use crate::session::term::{self, CommandNotFound, CommandNotRecognised, Shape};
use crate::test_support::composer_agent::{agent, agent_with, Agent, AgentOptions};
use crate::test_support::PATIENCE;

/// Short caps, for a test of a wait that is meant to run out.
const QUICK: Timing = Timing {
    paste_taken: Duration::from_millis(600),
    unread: Duration::from_millis(900),
    submit_taken: Duration::from_millis(600),
    settle: Duration::from_millis(60),
};

fn images(names: &[&str]) -> Vec<String> {
    names
        .iter()
        .map(|name| format!("/pasted/{name}.png"))
        .collect()
}

/// `images`, then `text` where it is not empty: a message with its images first.
fn images_then_text(images: &[String], text: &str) -> Vec<term::Piece> {
    let mut pieces: Vec<term::Piece> = images.iter().cloned().map(term::Piece::Image).collect();
    if !text.is_empty() {
        pieces.push(term::Piece::Text(text.to_string()));
    }
    pieces
}

/// The images named, then `text` where given: a message with its images first.
fn pieces(names: &[&str], text: Option<&str>) -> Vec<term::Piece> {
    images_then_text(&images(names), text.unwrap_or(""))
}

/// Each image is pasted alone and the next paste waits for its placeholder to show; the text comes
/// after the last one, and the Enter after it.
#[test]
fn images_are_pasted_apart_each_after_the_one_before_shows_then_the_text_then_enter() {
    let agent = agent("composer-sequence", "yes", "0.4", "");
    agent
        .live
        .write_images_message("m", &pieces(&["a", "b"], Some("describe")), false)
        .unwrap();
    until_sent(&agent);
    assert_eq!(
        agent.logged(),
        [
            "PASTE /pasted/a.png",
            "PASTE /pasted/b.png",
            "PASTE describe",
            "SENT [Image #1][Image #2]describe",
        ],
        "no paste came while a placeholder was still to show"
    );
}

/// A message of images alone has no text paste.
#[test]
fn a_message_of_images_alone_is_sent_without_a_text_paste() {
    let agent = agent("composer-images-only", "yes", "0.1", "");
    agent
        .live
        .write_images_message("m", &pieces(&["a"], None), false)
        .unwrap();
    assert_eq!(agent.logged(), ["PASTE /pasted/a.png", "SENT [Image #1]"]);
}

/// A provider that declares images but never draws a placeholder does not hang the message: every
/// wait is bounded, and it ends as one written and left in the input box.
#[test]
fn placeholders_that_never_show_end_the_message_as_one_left_in_the_box() {
    let agent = agent("composer-no-placeholder", "no", "0", "");
    let started = Instant::now();
    let failure = agent
        .live
        .write_images_with("m", &pieces(&["a", "b"], Some("hi")), false, QUICK)
        .unwrap_err();
    assert!(failure
        .error
        .get_ref()
        .and_then(|error| error.downcast_ref::<NotSubmitted>())
        .is_some_and(|left| left.in_part));
    assert!(started.elapsed() < Duration::from_secs(10));
    let logged = agent.logged();
    assert_eq!(
        logged,
        ["PASTE /pasted/a.png"],
        "nothing past the first paste"
    );
}

/// A message whose last image never shows its placeholder is in the box whole, only its Enter
/// held back: it is left there, but not in part.
#[test]
fn a_last_placeholder_that_never_shows_leaves_the_message_whole() {
    let agent = agent("composer-no-last-placeholder", "no", "0", "");
    let failure = agent
        .live
        .write_images_with("m", &pieces(&["a"], None), false, QUICK)
        .unwrap_err();
    assert!(failure
        .error
        .get_ref()
        .and_then(|error| error.downcast_ref::<NotSubmitted>())
        .is_some_and(|left| !left.in_part));
    assert_eq!(agent.logged(), ["PASTE /pasted/a.png"]);
}

/// How many characters of what the box holds [`ShowsItsEnd`] reads: fewer than two image paths.
const END_SHOWN: usize = 20;

/// The test provider's made-up input box, read as a box that shows only the end of what it holds,
/// as a box that scrolls does once its text outgrows it, and that shows an image as its pasted path
/// (the stand-in agent drawing no placeholders): the paths in sight count as the images, and the
/// image just pasted is seen by its own path.
struct ShowsItsEnd;

impl crate::session::screen::ScreenReader for ShowsItsEnd {
    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        let text: Vec<char> = TestScreen
            .input_box_rows(screen)?
            .concat()
            .chars()
            .collect();
        let start = text.len().saturating_sub(END_SHOWN);
        Some(vec![text[start..].iter().collect()])
    }
    fn image_placeholders(&self, text: &str) -> usize {
        text.matches("/pasted/").count()
    }
    fn shows_pasted_image(&self, text: &str, path: &str, _placeholders: usize) -> bool {
        text.contains(path)
    }
}

static SHOWS_ITS_END: ShowsItsEnd = ShowsItsEnd;

/// A box that scrolls the images pasted before out of sight never counts them all, and a message
/// of more images than it shows is still sent whole: each image is waited on as the provider sees
/// the one just pasted.
#[test]
fn more_images_than_the_box_shows_are_each_seen_as_pasted_and_sent() {
    let _reader = crate::test_support::test_provider::declaring_screen(&SHOWS_ITS_END);
    let agent = agent("composer-scrolled-images", "no", "0", "");
    agent
        .live
        .write_images_with(
            "m",
            &pieces(&["a", "b", "c"], Some("describe")),
            false,
            QUICK,
        )
        .unwrap();
    until_sent(&agent);
    assert_eq!(
        agent.logged(),
        [
            "PASTE /pasted/a.png",
            "PASTE /pasted/b.png",
            "PASTE /pasted/c.png",
            "PASTE describe",
            "SENT /pasted/a.png/pasted/b.png/pasted/c.pngdescribe",
        ]
    );
}

/// A box that shows only the start of what it holds, where an image just pasted would be at the
/// end: the first image is in sight, no later one ever is.
struct ShowsItsStart;

impl crate::session::screen::ScreenReader for ShowsItsStart {
    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        let text: Vec<char> = TestScreen
            .input_box_rows(screen)?
            .concat()
            .chars()
            .collect();
        Some(vec![text[..text.len().min(END_SHOWN)].iter().collect()])
    }
    fn shows_pasted_image(&self, text: &str, path: &str, _placeholders: usize) -> bool {
        text.contains(path)
    }
}

static SHOWS_ITS_START: ShowsItsStart = ShowsItsStart;

/// An image the box never shows is waited on for a bounded time and then leaves the message in the
/// box unsent, however many images the box shows of the rest: in part where more pieces were to be
/// pasted after it, whole where it was the last.
#[test]
fn an_image_a_scrolling_box_never_shows_leaves_the_message_unsent() {
    let _reader = crate::test_support::test_provider::declaring_screen(&SHOWS_ITS_START);
    for (names, text, in_part, pasted) in [
        (
            &["a", "b", "c"][..],
            Some("describe"),
            true,
            &["PASTE /pasted/a.png", "PASTE /pasted/b.png"][..],
        ),
        (
            &["a", "b"][..],
            None,
            false,
            &["PASTE /pasted/a.png", "PASTE /pasted/b.png"][..],
        ),
    ] {
        let agent = agent("composer-unseen-image", "no", "0", "");
        let failure = agent
            .live
            .write_images_with("m", &pieces(names, text), false, QUICK)
            .unwrap_err();
        let left = failure
            .error
            .get_ref()
            .and_then(|error| error.downcast_ref::<NotSubmitted>())
            .expect("the message is left in the box");
        assert_eq!(left.in_part, in_part, "{names:?}");
        assert_eq!(
            agent.logged(),
            pasted,
            "{names:?}: no Enter, no further piece"
        );
    }
}

/// A message with images, whatever its first piece, is not written while no input box is
/// recognised and its wait for one lasts: each image is counted as a placeholder more than the box
/// held before the first paste, so begun on such a box it could only stop after its first piece.
/// Nothing is written, and the refusal is one to try again later.
#[test]
fn a_message_with_images_is_not_begun_while_no_box_is_recognised() {
    let agent = agent("composer-image-first-no-box", "yes", "0", "");
    agent.live.on_output(b"\x1b[2J\x1b[H\r\nBUSY\r\n");
    let writes = agent.live.input_writes();
    let failure = agent
        .live
        .write_images_with("m", &pieces(&["a"], Some("look")), true, QUICK)
        .unwrap_err();
    assert_eq!(failure.written, 0);
    assert_eq!(failure.error.kind(), std::io::ErrorKind::WouldBlock);
    assert_eq!(failure.error.to_string(), Tail::UNREAD_BOX_BEFORE);
    assert_eq!(agent.live.input_writes(), writes);
    assert!(agent.logged().is_empty());
}

/// A message with images waits for an input box only as long as a message waits on a draft no key
/// can clear: then it is written all the same, its placeholders counted from none, and a box the
/// agent shows again once the first paste is in takes the rest of it.
#[test]
fn a_message_with_images_is_written_once_its_wait_for_a_box_is_over() {
    let agent = agent("composer-image-first-no-box-over", "yes", "0", "");
    agent.live.on_output(b"\x1b[2J\x1b[H\r\nBUSY\r\n");
    let message = pieces(&["a"], Some("look"));
    let failure = agent
        .live
        .write_images_with("m", &message, true, QUICK)
        .unwrap_err();
    assert_eq!(failure.error.to_string(), Tail::UNREAD_BOX_BEFORE);
    assert!(agent.logged().is_empty());
    {
        let mut since = agent.live.unclearable_since.lock().unwrap();
        let (_, at) = since.as_mut().expect("the message waits on the box");
        *at = at
            .checked_sub(crate::session::draft_clear::UNCLEARABLE_DRAFT_WAIT)
            .expect("a clock that reaches back that far");
    }
    agent
        .live
        .write_images_with("m", &message, true, QUICK)
        .unwrap();
    until_sent(&agent);
    assert_eq!(
        agent.logged(),
        ["PASTE /pasted/a.png", "PASTE look", "SENT [Image #1]look"]
    );
}

/// Nothing is pasted after someone else has written into the session since the message began.
#[test]
fn a_later_paste_is_refused_once_someone_else_has_written() {
    let agent = agent("composer-gated", "yes", "0.8", "");
    let live = agent.live.clone();
    let typist = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        live.write_terminal_input(b"x").unwrap();
    });
    let failure = agent
        .live
        .write_images_message("m", &pieces(&["a", "b"], None), false)
        .unwrap_err();
    typist.join().unwrap();
    assert!(failure
        .error
        .get_ref()
        .is_some_and(|error| error.is::<NotSubmitted>()));
    assert!(!agent
        .logged()
        .iter()
        .any(|line| line.contains("b.png") || line.starts_with("SENT")));
}

/// A command is pasted as it is, stripped of control and invisible characters and with no guard
/// before its slash, and run by its own Enter.
#[test]
fn a_command_is_written_unguarded_and_sent() {
    let agent = agent("composer-command", "yes", "0", "");
    let route = term::send_shaped_with_id(
        &agent.live,
        "\u{200B}/status\u{1}",
        &Shape::Command,
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    assert_eq!(route, term::Route::Terminal);
    assert_eq!(agent.logged(), ["PASTE /status", "SENT /status"]);
}

/// A completion that offers the one written, or none, lets the Enter go.
#[test]
fn a_command_whose_completion_is_itself_or_absent_is_sent() {
    let agent = agent("composer-complete-same", "yes", "0", "status");
    agent.live.write_command("m", "/status", false).unwrap();
    assert_eq!(agent.logged(), ["PASTE /status", "SENT /status"]);
    // An argument shows no completion, and the one offered is not looked at against it.
    let agent = self::agent("composer-no-complete", "yes", "0", "");
    agent.live.write_command("m", "/model fast", false).unwrap();
    assert_eq!(agent.logged(), ["PASTE /model fast", "SENT /model fast"]);
}

/// A completion that offers another command than the one written would have the Enter run that
/// one: the box is cleared and the command refused, naming what was offered.
#[test]
fn a_command_whose_completion_is_another_is_cleared_and_refused() {
    let agent = agent("composer-complete-other", "yes", "0", "probecmd");
    let failure = agent.live.write_command("m", "/probe", false).unwrap_err();
    let refused = failure
        .error
        .get_ref()
        .and_then(|error| error.downcast_ref::<CommandNotRecognised>())
        .expect("a command not recognised");
    assert_eq!(refused.command, "/probe");
    assert_eq!(refused.offered, "/probecmd");
    assert_eq!(agent.logged(), ["PASTE /probe", "CLEARED"]);
    assert_eq!(
        agent.live.input_box(&agent.live.screen_text_undimmed()),
        Some(String::new())
    );
}

/// The test provider's made-up input box, read by a provider that writes a lone command with a
/// space after it.
struct SpacedLoneCommand;

impl crate::session::screen::ScreenReader for SpacedLoneCommand {
    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        TestScreen.input_box_rows(screen)
    }
    fn command_completion(&self, screen: &str) -> Option<String> {
        TestScreen.command_completion(screen)
    }
    fn clears_input_box_with_ctrl_u(&self) -> bool {
        TestScreen.clears_input_box_with_ctrl_u()
    }
    fn list_shown(&self, screen: &str) -> Option<bool> {
        TestScreen.list_shown(screen)
    }
    fn writes_lone_command_with_trailing_space(&self) -> bool {
        true
    }
}

static SPACED_LONE_COMMAND: SpacedLoneCommand = SpacedLoneCommand;

/// The test provider's made-up input box, read by a provider that completes a last word beginning
/// with `$` unless a space follows it.
struct CompletesLastWord;

impl crate::session::screen::ScreenReader for CompletesLastWord {
    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        TestScreen.input_box_rows(screen)
    }
    fn command_completion(&self, screen: &str) -> Option<String> {
        TestScreen.command_completion(screen)
    }
    fn clears_input_box_with_ctrl_u(&self) -> bool {
        TestScreen.clears_input_box_with_ctrl_u()
    }
    fn completion_guard(&self, text: &str) -> &'static str {
        match text.split(' ').next_back() {
            Some(word) if word.starts_with('$') => " ",
            _ => "",
        }
    }
}

static COMPLETES_LAST_WORD: CompletesLastWord = CompletesLastWord;

/// A command whose last argument the provider would complete is pasted with what keeps the list
/// closed and seen in the box with it, so its one Enter runs it; any other is pasted as it is.
#[test]
fn a_command_ending_in_a_word_the_provider_completes_is_pasted_with_its_guard() {
    let _reader = crate::test_support::test_provider::declaring_screen(&COMPLETES_LAST_WORD);
    let agent = self::agent("composer-guarded-arg", "yes", "0", "");
    agent
        .live
        .write_command("m", "/plan use $name", false)
        .unwrap();
    assert_eq!(
        agent.logged(),
        ["PASTE /plan use $name ", "SENT /plan use $name "]
    );
    let agent = self::agent("composer-unguarded-arg", "yes", "0", "");
    agent
        .live
        .write_command("m", "/plan $name it", false)
        .unwrap();
    assert_eq!(
        agent.logged(),
        ["PASTE /plan $name it", "SENT /plan $name it"]
    );
}

/// A guarded command that is refused names the command as it was given, and counts the bytes of the
/// paste as it was written.
#[test]
fn a_refused_command_with_a_guard_counts_the_paste_as_written() {
    let _reader = crate::test_support::test_provider::declaring_screen(&COMPLETES_LAST_WORD);
    let agent = agent("composer-guarded-refused", "yes", "0", "planner");
    let failure = agent
        .live
        .write_command("m", "/plan $name", false)
        .unwrap_err();
    let refused = failure
        .error
        .get_ref()
        .and_then(|error| error.downcast_ref::<CommandNotRecognised>())
        .expect("a command not recognised");
    assert_eq!(refused.command, "/plan $name");
    let paste = crate::platform::term::encode(&[Input::Paste("/plan $name ".to_string())]).len();
    assert_eq!(failure.written, paste);
    assert_eq!(agent.logged(), ["PASTE /plan $name ", "CLEARED"]);
}

/// [`SpacedLoneCommand`], reading its list as `shown` whatever the screen.
struct SpacedListReadAs {
    shown: Option<bool>,
}

impl crate::session::screen::ScreenReader for SpacedListReadAs {
    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        TestScreen.input_box_rows(screen)
    }
    fn command_completion(&self, screen: &str) -> Option<String> {
        TestScreen.command_completion(screen)
    }
    fn clears_input_box_with_ctrl_u(&self) -> bool {
        TestScreen.clears_input_box_with_ctrl_u()
    }
    fn list_shown(&self, _screen: &str) -> Option<bool> {
        self.shown
    }
    fn writes_lone_command_with_trailing_space(&self) -> bool {
        true
    }
}

static LIST_STAYS_UP: SpacedListReadAs = SpacedListReadAs { shown: Some(true) };
static LIST_UNREAD: SpacedListReadAs = SpacedListReadAs { shown: None };

/// The space after a lone command goes in only over its list read up: with no list drawn, or one
/// the provider cannot tell of, the command is left in the box unsent, no space typed, its failure
/// counting the paste alone.
#[test]
fn a_lone_command_gets_no_space_without_its_list_read_up() {
    for (name, reader) in [
        (
            "composer-spaced-no-list",
            &SPACED_LONE_COMMAND as &dyn crate::session::screen::ScreenReader,
        ),
        ("composer-spaced-unread", &LIST_UNREAD),
    ] {
        let _reader = crate::test_support::test_provider::declaring_screen(reader);
        let agent = agent(name, "yes", "0", "");
        let failure = agent
            .live
            .write_command_with("m", "/status", false, QUICK)
            .unwrap_err();
        assert!(
            failure
                .error
                .get_ref()
                .is_some_and(|error| error.is::<NotSubmitted>()),
            "{name}"
        );
        let paste = crate::platform::term::encode(&[Input::Paste("/status".to_string())]).len();
        assert_eq!(failure.written, paste, "{name}");
        assert_eq!(agent.logged(), ["PASTE /status"], "{name}");
        assert_eq!(
            agent.live.input_box(&agent.live.box_screen()).as_deref(),
            Some("/status"),
            "{name}"
        );
    }
}

/// The Enter after a lone command's space follows only once the list is read closed: a list still
/// up leaves the command with its space in the box unsent, its failure counting the paste and the
/// space.
#[test]
fn a_lone_commands_enter_waits_for_its_list_to_be_read_closed() {
    let _reader = crate::test_support::test_provider::declaring_screen(&LIST_STAYS_UP);
    let agent = agent("composer-spaced-stays", "yes", "0", "");
    let failure = agent
        .live
        .write_command_with("m", "/status", false, QUICK)
        .unwrap_err();
    assert!(failure
        .error
        .get_ref()
        .is_some_and(|error| error.is::<NotSubmitted>()));
    let paste = crate::platform::term::encode(&[Input::Paste("/status".to_string())]).len();
    assert_eq!(failure.written, paste + 1);
    assert_eq!(agent.logged(), ["PASTE /status"]);
}

/// A provider that takes a lone command with a space after it has `/name` pasted, the space typed
/// once the completion is looked at and the list read up, and `/name ` run by its Enter; a command
/// with arguments is pasted as it is and gets no space.
#[test]
fn a_lone_command_gets_a_space_typed_after_it_where_the_provider_declares_it() {
    let _reader = crate::test_support::test_provider::declaring_screen(&SPACED_LONE_COMMAND);
    // A completion offering the command itself is closed by the space before the Enter.
    let agent = self::agent("composer-spaced-same", "yes", "0", "status");
    agent.live.write_command("m", "/status", false).unwrap();
    assert_eq!(agent.logged(), ["PASTE /status", "SENT /status "]);
    let agent = self::agent("composer-spaced-args", "yes", "0", "");
    agent.live.write_command("m", "/model fast", false).unwrap();
    assert_eq!(agent.logged(), ["PASTE /model fast", "SENT /model fast"]);
}

/// The completion is looked at before the space: one that offers another command is cleared and the
/// command refused under the name written, with no space typed.
#[test]
fn a_lone_command_whose_completion_is_another_is_refused_before_its_space() {
    let _reader = crate::test_support::test_provider::declaring_screen(&SPACED_LONE_COMMAND);
    let agent = agent("composer-spaced-other", "yes", "0", "probecmd");
    let failure = agent.live.write_command("m", "/probe", false).unwrap_err();
    let refused = failure
        .error
        .get_ref()
        .and_then(|error| error.downcast_ref::<CommandNotRecognised>())
        .expect("a command not recognised");
    assert_eq!(refused.command, "/probe");
    assert_eq!(refused.offered, "/probecmd");
    assert_eq!(agent.logged(), ["PASTE /probe", "CLEARED"]);
}

/// A server of the session's own that takes images, and keeps what it was offered with them.
struct ImagesServer {
    offered: std::sync::Mutex<Vec<Vec<term::Piece>>>,
}

impl term::MessageTransport for ImagesServer {
    fn send(&self, _: &str, _: &str, _: bool) -> Result<term::Sent, PartialWrite> {
        panic!("a message with images or a command is not offered as plain text");
    }
    fn send_with_images(
        &self,
        pieces: &[term::Piece],
        _: &str,
        _: bool,
    ) -> Result<term::Sent, PartialWrite> {
        self.offered.lock().unwrap().push(pieces.to_vec());
        Ok(term::Sent::Queued)
    }
    fn attach(&self, _: term::TransportEvents) {}
    fn start_queue(&self) -> term::QueueStart {
        term::QueueStart::Nothing
    }
    fn stop(&self) {}
}

/// Files that exist under `agent`'s scratch, as the paths of saved images.
fn image_files(agent: &Agent, names: &[&str]) -> Vec<String> {
    names
        .iter()
        .map(|name| {
            let path = agent.dir.join(format!("{name}.png"));
            std::fs::write(&path, b"\x89PNG\r\n\x1a\n").unwrap();
            path.to_string_lossy().into_owned()
        })
        .collect()
}

/// A command is never offered to the session's own server, whose queue would hand it to the model
/// as text: the terminal takes it.
#[test]
fn a_command_never_goes_through_the_agents_own_server() {
    let server = crate::test_support::AcceptingServer::new();
    let agent = agent_with(
        "composer-command-server",
        AgentOptions {
            transport: Some(server.clone()),
            ..AgentOptions::default()
        },
    );
    let route = term::send_shaped_with_id(
        &agent.live,
        "/status",
        &Shape::Command,
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    assert_eq!(route, term::Route::Terminal);
    assert!(server.offered().is_empty(), "{:?}", server.offered());
    assert_eq!(agent.logged(), ["PASTE /status", "SENT /status"]);
}

/// A message with images goes to a server that takes them, as its images and its text, and writes
/// nothing into the terminal; with no text, the text is empty.
#[test]
fn a_message_with_images_goes_to_a_server_that_takes_them() {
    let server = std::sync::Arc::new(ImagesServer {
        offered: Default::default(),
    });
    let agent = agent_with(
        "composer-images-server",
        AgentOptions {
            transport: Some(server.clone()),
            ..AgentOptions::default()
        },
    );
    let files = image_files(&agent, &["a", "b"]);
    for text in ["look", ""] {
        let route = term::send_shaped_with_id(
            &agent.live,
            text,
            &Shape::Images(images_then_text(&files, text)),
            "m",
            term::Writing::default(),
            &|| false,
        )
        .unwrap();
        assert_eq!(route, term::Route::Queued);
    }
    assert_eq!(
        *server.offered.lock().unwrap(),
        [
            images_then_text(&files, "look"),
            images_then_text(&files, ""),
        ]
    );
    assert!(
        agent.logged().is_empty(),
        "nothing was written to the terminal"
    );
}

/// A server of the session's own that steers every message into the turn the agent is running.
struct SteeringServer;

impl term::MessageTransport for SteeringServer {
    fn send(&self, _: &str, _: &str, _: bool) -> Result<term::Sent, PartialWrite> {
        Ok(term::Sent::Steered)
    }
    fn attach(&self, _: term::TransportEvents) {}
    fn start_queue(&self) -> term::QueueStart {
        term::QueueStart::Nothing
    }
    fn stop(&self) {}
}

/// A message the agent's own server steered into its running turn is reported as such, not as
/// queued, and nothing is written into the terminal for it.
#[test]
fn a_message_steered_by_the_agents_server_is_routed_as_steered() {
    let agent = agent_with(
        "composer-steering-server",
        AgentOptions {
            transport: Some(std::sync::Arc::new(SteeringServer)),
            ..AgentOptions::default()
        },
    );
    let route =
        term::send_message_with_id(&agent.live, "hello", "m", term::Writing::default(), &|| {
            false
        })
        .unwrap();
    assert_eq!(route, term::Route::Steered);
    assert!(
        agent.logged().is_empty(),
        "nothing was written to the terminal"
    );
}

/// A server of the session's own that queues every message, and keeps whether each write was told
/// the agent was mid-turn, and as which kind of message.
#[derive(Default)]
struct TurnRecordingServer {
    told: std::sync::Mutex<Vec<(&'static str, bool)>>,
}

impl term::MessageTransport for TurnRecordingServer {
    fn send(&self, _: &str, _: &str, mid_turn: bool) -> Result<term::Sent, PartialWrite> {
        self.told.lock().unwrap().push(("text", mid_turn));
        Ok(term::Sent::Queued)
    }
    fn send_with_images(
        &self,
        _: &[term::Piece],
        _: &str,
        mid_turn: bool,
    ) -> Result<term::Sent, PartialWrite> {
        self.told.lock().unwrap().push(("images", mid_turn));
        Ok(term::Sent::Queued)
    }
    fn attach(&self, _: term::TransportEvents) {}
    fn start_queue(&self) -> term::QueueStart {
        term::QueueStart::Nothing
    }
    fn stop(&self) {}
}

/// Whether the agent read as mid-turn reaches the session's own server as it was given, for a
/// plain message and for one with images alike, whatever the grace period says.
#[test]
fn the_server_is_told_whether_the_agent_read_as_mid_turn() {
    let server = std::sync::Arc::new(TurnRecordingServer::default());
    let agent = agent_with(
        "composer-mid-turn-server",
        AgentOptions {
            transport: Some(server.clone()),
            ..AgentOptions::default()
        },
    );
    let files = image_files(&agent, &["a"]);
    let mut expected = Vec::new();
    for (past_grace, mid_turn) in [(false, true), (true, false), (true, true), (false, false)] {
        let writing = term::Writing {
            past_grace,
            mid_turn,
        };
        let route = term::send_message_with_id(&agent.live, "hello", "m", writing, &|| false);
        assert_eq!(route.unwrap(), term::Route::Queued);
        let route = term::send_shaped_with_id(
            &agent.live,
            "look",
            &Shape::Images(images_then_text(&files, "look")),
            "m",
            writing,
            &|| false,
        );
        assert_eq!(route.unwrap(), term::Route::Queued);
        expected.extend([("text", mid_turn), ("images", mid_turn)]);
    }
    assert_eq!(*server.told.lock().unwrap(), expected);
}

/// A server that does not take images leaves the message to the terminal, written as images.
#[test]
fn a_message_with_images_a_server_declines_is_written_into_the_terminal() {
    let server = crate::test_support::AcceptingServer::new();
    let agent = agent_with(
        "composer-images-declined",
        AgentOptions {
            transport: Some(server.clone()),
            ..AgentOptions::default()
        },
    );
    let files = image_files(&agent, &["a"]);
    let route = term::send_shaped_with_id(
        &agent.live,
        "look",
        &Shape::Images(images_then_text(&files, "look")),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    assert_eq!(route, term::Route::Terminal);
    assert!(server.offered().is_empty());
    assert_eq!(
        agent.logged(),
        [
            format!("PASTE {}", files[0]),
            "PASTE look".to_string(),
            "SENT [Image #1]look".to_string()
        ]
    );
}

/// A message with images placed in its text, as `look at <a> and <b> done`.
fn placed(files: &[String]) -> Vec<term::Piece> {
    vec![
        term::Piece::Text("look at ".to_string()),
        term::Piece::Image(files[0].clone()),
        term::Piece::Text(" and ".to_string()),
        term::Piece::Image(files[1].clone()),
        term::Piece::Text(" done".to_string()),
    ]
}

/// Where the provider keeps an image where it was pasted, the terminal takes the message in its
/// order: each text and each image path pasted in turn, each later paste after the placeholders
/// before it show, then the Enter.
#[test]
fn a_provider_that_keeps_images_in_place_takes_the_pieces_in_their_order() {
    let _in_place = crate::test_support::test_provider::declaring_images_in_place();
    let agent = agent("composer-images-in-place", "yes", "0.2", "");
    let files = image_files(&agent, &["a", "b"]);
    let route = term::send_shaped_with_id(
        &agent.live,
        "look at  and  done",
        &Shape::Images(placed(&files)),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    assert_eq!(route, term::Route::Terminal);
    assert_eq!(
        agent.logged(),
        [
            "PASTE look at ".to_string(),
            format!("PASTE {}", files[0]),
            "PASTE  and ".to_string(),
            format!("PASTE {}", files[1]),
            "PASTE  done".to_string(),
            "SENT look at [Image #1] and [Image #2] done".to_string(),
        ]
    );
}

/// An image's path placed after a text is pasted only once the box shows that text, even where the
/// agent is slow to draw it: a path pasted among keys it has not taken yet would join the text.
#[test]
fn an_image_placed_after_a_text_waits_for_the_text_to_show() {
    let _in_place = crate::test_support::test_provider::declaring_images_in_place();
    let agent = agent_with(
        "composer-images-after-text",
        AgentOptions {
            text_delay: "0.3",
            ..AgentOptions::default()
        },
    );
    let files = image_files(&agent, &["a", "b"]);
    term::send_shaped_with_id(
        &agent.live,
        "look at  and  done",
        &Shape::Images(placed(&files)),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    let logged = agent.logged();
    assert!(!logged.iter().any(|line| line == "EARLY"), "{logged:?}");
    assert_eq!(
        logged.last().map(String::as_str),
        Some("SENT look at [Image #1] and [Image #2] done")
    );
}

/// An image paste or Enter following repeated text waits until that occurrence appears.
#[test]
fn repeated_text_among_images_is_seen_before_the_next_image_or_enter() {
    let _in_place = crate::test_support::test_provider::declaring_images_in_place();
    let agent = agent_with(
        "composer-images-repeated-text",
        AgentOptions {
            text_delay: "0.3",
            ..AgentOptions::default()
        },
    );
    let files = image_files(&agent, &["a", "b"]);
    let pieces = vec![
        term::Piece::Text("look".to_string()),
        term::Piece::Image(files[0].clone()),
        term::Piece::Text("look".to_string()),
        term::Piece::Image(files[1].clone()),
        term::Piece::Text("look".to_string()),
    ];
    term::send_shaped_with_id(
        &agent.live,
        "looklooklook",
        &Shape::Images(pieces),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    let logged = agent.logged();
    assert!(!logged.iter().any(|line| line == "EARLY"), "{logged:?}");
    assert_eq!(
        logged.last().map(String::as_str),
        Some("SENT look[Image #1]look[Image #2]look")
    );
}

/// A space between two images, which shows nothing to look for, is pasted between them and the
/// message sent in its order.
#[test]
fn a_space_between_two_images_is_pasted_between_them() {
    let _in_place = crate::test_support::test_provider::declaring_images_in_place();
    let agent = agent("composer-images-space", "yes", "0", "");
    let files = image_files(&agent, &["a", "b"]);
    let pieces = vec![
        term::Piece::Image(files[0].clone()),
        term::Piece::Text(" ".to_string()),
        term::Piece::Image(files[1].clone()),
    ];
    term::send_shaped_with_id(
        &agent.live,
        " ",
        &Shape::Images(pieces),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    assert_eq!(
        agent.logged(),
        [
            format!("PASTE {}", files[0]),
            "PASTE  ".to_string(),
            format!("PASTE {}", files[1]),
            "SENT [Image #1] [Image #2]".to_string(),
        ]
    );
}

/// Sends `pieces` to a stand-in agent that draws a multi-line paste as its own placeholder, and
/// answers what it logged.
fn send_collapsed(name: &str, pieces: impl FnOnce(&[String]) -> Vec<term::Piece>) -> Vec<String> {
    let _in_place = crate::test_support::test_provider::declaring_images_in_place();
    let agent = agent_with(
        name,
        AgentOptions {
            collapse: true,
            ..AgentOptions::default()
        },
    );
    let files = image_files(&agent, &["a", "b"]);
    term::send_shaped_with_id(
        &agent.live,
        "message",
        &Shape::Images(pieces(&files)),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    agent.logged()
}

/// A long text the agent folds into its placeholder is shown by the placeholder the box adds, and
/// the image after it is pasted then.
#[test]
fn a_folded_text_an_image_follows_is_seen_by_its_placeholder() {
    let logged = send_collapsed("composer-images-folded", |files| {
        vec![
            term::Piece::Text("one\ntwo".to_string()),
            term::Piece::Image(files[0].clone()),
        ]
    });
    assert_eq!(
        logged.last().map(String::as_str),
        Some("SENT [Pasted text #1 +2 lines][Image #1]")
    );
}

/// A placeholder the box held already from an earlier fold is not taken for the next one: the
/// second text is seen by the placeholder it adds.
#[test]
fn a_second_folded_text_is_seen_by_its_own_placeholder() {
    let logged = send_collapsed("composer-images-folded-twice", |files| {
        vec![
            term::Piece::Text("one\ntwo".to_string()),
            term::Piece::Image(files[0].clone()),
            term::Piece::Text("three\nfour\nfive".to_string()),
            term::Piece::Image(files[1].clone()),
        ]
    });
    assert_eq!(
        logged.last().map(String::as_str),
        Some("SENT [Pasted text #1 +2 lines][Image #1][Pasted text #2 +3 lines][Image #2]")
    );
}

#[test]
fn a_folded_final_paste_submits_after_inline_text_and_an_image() {
    let logged = send_collapsed("composer-image-before-final-fold", |files| {
        vec![
            term::Piece::Text("compare ".to_string()),
            term::Piece::Image(files[0].clone()),
            term::Piece::Text("one\ntwo\nthree".to_string()),
        ]
    });
    assert!(logged.iter().any(|line| line == r"PASTE one\ntwo\nthree"));
    assert_eq!(
        logged.last().map(String::as_str),
        Some("SENT compare [Image #1][Pasted text #1 +3 lines]")
    );
}

/// A separate attachment list leaves the text with a reference to each displaced image.
#[test]
fn images_sent_as_separate_attachments_keep_their_references_in_text() {
    let agent = agent("composer-images-first", "yes", "0", "");
    let files = image_files(&agent, &["a", "b"]);
    term::send_shaped_with_id(
        &agent.live,
        "look at  and  done",
        &Shape::Images(placed(&files)),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    assert_eq!(
        agent.logged(),
        [
            format!("PASTE {}", files[0]),
            format!("PASTE {}", files[1]),
            "PASTE look at [Image #1] and [Image #2] done".to_string(),
            "SENT [Image #1][Image #2]look at [Image #1] and [Image #2] done".to_string(),
        ]
    );
}

/// A server of the session's own is offered the pieces in their order, whatever the terminal
/// would do with them: its own provider builds its input from them.
#[test]
fn a_server_is_offered_the_pieces_in_their_order() {
    let server = std::sync::Arc::new(ImagesServer {
        offered: Default::default(),
    });
    let agent = agent_with(
        "composer-images-server-order",
        AgentOptions {
            transport: Some(server.clone()),
            ..AgentOptions::default()
        },
    );
    let files = image_files(&agent, &["a", "b"]);
    term::send_shaped_with_id(
        &agent.live,
        "look at  and  done",
        &Shape::Images(placed(&files)),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    assert_eq!(*server.offered.lock().unwrap(), [placed(&files)]);
}

/// The text of a message with images is a message's: stripped, and a leading slash guarded so it
/// reaches the model as text rather than runs as a command.
#[test]
fn the_text_of_a_message_with_images_has_its_leading_slash_guarded() {
    let agent = agent("composer-images-slash", "yes", "0", "");
    let files = image_files(&agent, &["a"]);
    term::send_shaped_with_id(
        &agent.live,
        "\u{1}/status",
        &Shape::Images(images_then_text(&files, "\u{1}/status")),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap();
    assert!(
        agent.logged().contains(&"PASTE  /status".to_string()),
        "{:?}",
        agent.logged()
    );
}

/// An image whose file is gone is refused as a message that could not be written, before anything
/// is offered to the server or written to the terminal.
#[test]
fn a_message_whose_image_file_is_gone_is_refused_before_anything_is_written() {
    let server = std::sync::Arc::new(ImagesServer {
        offered: Default::default(),
    });
    let agent = agent_with(
        "composer-images-gone",
        AgentOptions {
            transport: Some(server.clone()),
            ..AgentOptions::default()
        },
    );
    let mut files = image_files(&agent, &["a"]);
    files.push(agent.dir.join("gone.png").to_string_lossy().into_owned());
    let failure = term::send_shaped_with_id(
        &agent.live,
        "look",
        &Shape::Images(images_then_text(&files, "look")),
        "m",
        term::Writing::default(),
        &|| false,
    )
    .unwrap_err();
    assert_eq!(failure.written, 0);
    assert!(failure
        .error
        .get_ref()
        .is_some_and(|error| error.is::<term::Unwritable>()));
    assert!(server.offered.lock().unwrap().is_empty());
    assert!(agent.logged().is_empty());
}

/// Polls `done` until it holds, failing with what `failure` says once [`PATIENCE`] has passed.
fn poll_until(mut done: impl FnMut() -> bool, failure: impl Fn() -> String) {
    assert!(
        crate::session::wait::wait_for(PATIENCE, &mut done),
        "{}",
        failure()
    );
}

/// Waits until the stand-in agent has logged a prompt sent.
fn until_sent(agent: &Agent) {
    poll_until(
        || agent.logged().iter().any(|line| line.starts_with("SENT")),
        || format!("{:?}", agent.logged()),
    );
}

/// Typing into the box, as the user does, so that it holds a draft.
fn draft(agent: &Agent, text: &str) {
    agent.live.write_terminal_input(text.as_bytes()).unwrap();
    poll_until(
        || {
            agent
                .live
                .input_box(&agent.live.screen_text_undimmed())
                .as_deref()
                == Some(text)
        },
        || "the draft was not drawn".to_string(),
    );
    agent.live.settle_input();
}

/// A message with images written over a draft the agent can stash goes in with the draft set
/// aside, and is waited on for the draft's restore only once its Enter is written: the agent puts
/// the draft back after the prompt it sends, not after the first paste.
#[test]
fn a_message_with_images_over_a_stashed_draft_is_submitted_before_the_restore_is_waited_for() {
    let agent = agent_with(
        "composer-stash-images",
        AgentOptions {
            stash: true,
            ..AgentOptions::default()
        },
    );
    draft(&agent, "hello");
    agent
        .live
        .write_images_message("m", &pieces(&["a"], Some("describe")), false)
        .unwrap();
    assert_eq!(
        agent.logged(),
        [
            "STASHKEY",
            "PASTE /pasted/a.png",
            "PASTE describe",
            "SENT [Image #1]describe",
        ]
    );
    assert_eq!(
        agent
            .live
            .input_box(&agent.live.screen_text_undimmed())
            .as_deref(),
        Some("hello"),
        "the draft is back"
    );
    assert!(!agent.live.input_swap_active());
    assert!(
        !agent.live.stash_unsettled(),
        "the restore was seen, so the stash stays on"
    );
}

/// The same for a command: its Enter is written before the restore is waited for.
#[test]
fn a_command_over_a_stashed_draft_is_run_before_the_restore_is_waited_for() {
    let agent = agent_with(
        "composer-stash-command",
        AgentOptions {
            stash: true,
            ..AgentOptions::default()
        },
    );
    draft(&agent, "hello");
    agent.live.write_command("m", "/status", false).unwrap();
    assert_eq!(
        agent.logged(),
        ["STASHKEY", "PASTE /status", "SENT /status"]
    );
    assert!(!agent.live.stash_unsettled());
}

/// A long text after the images shows in the box as the provider's placeholder for a long paste,
/// which counts as the text shown: the Enter goes.
#[test]
fn a_long_text_the_agent_collapses_is_taken_as_shown_after_the_image_placeholders() {
    let agent = agent_with(
        "composer-collapse",
        AgentOptions {
            collapse: true,
            ..AgentOptions::default()
        },
    );
    agent
        .live
        .write_images_message("m", &pieces(&["a"], Some("one\ntwo\nthree")), false)
        .unwrap();
    assert_eq!(
        agent.logged().last().map(String::as_str),
        Some("SENT [Image #1][Pasted text #1 +3 lines]")
    );
}

/// Placeholders the box held before the first image are not taken for the images'.
#[test]
fn a_placeholder_the_box_held_already_is_not_taken_for_an_image_s() {
    let agent = agent("composer-baseline", "yes", "0", "");
    let first = Input::Paste(images(&["a"])[0].clone());
    agent
        .live
        .write_message_input_as("m", std::slice::from_ref(&first), "", false)
        .unwrap();
    let writes = agent.live.input_writes();
    let held = Written {
        writes,
        box_before: Some("[Image #7]".to_string()),
        stashed: false,
    };
    let failure = agent
        .live
        .finish_images(&held, &pieces(&["a"], None), QUICK)
        .unwrap_err();
    assert!(failure
        .error
        .get_ref()
        .is_some_and(|error| error.is::<NotSubmitted>()));
    let empty = Written {
        box_before: Some(String::new()),
        ..held
    };
    agent
        .live
        .finish_images(&empty, &pieces(&["a"], None), QUICK)
        .unwrap();
}

/// A popup that comes up between the look at the completion and the Enter has the Enter refused
/// under the input lock, and nothing is pressed.
#[test]
fn an_enter_is_refused_when_a_completion_has_come_up_for_another_command() {
    let agent = agent("composer-late-popup", "yes", "0", "");
    agent
        .live
        .on_output(b"\x1b[2J\x1b[H\r\nINPUT> /probe\r\nCOMPLETE probecmd\r\n");
    let writes = agent.live.input_writes();
    let gated = Gated::after(&agent.live, writes, Some("probe"));
    assert!(!gated.press(&[Input::Enter]).unwrap());
    assert_eq!(gated.late.take().as_deref(), Some("probecmd"));
    assert_eq!(agent.live.input_writes(), writes);
    assert!(agent.logged().is_empty());
    // The command itself offered, or nothing, lets it through.
    agent
        .live
        .on_output(b"\x1b[2J\x1b[H\r\nINPUT> /probe\r\nCOMPLETE probe\r\n");
    assert!(gated.press(&[Input::Enter]).unwrap());
}

/// A command is never written as the box stands beside other text: where the box cannot be
/// emptied for it, it is refused to its sender, and nothing is written.
#[test]
fn a_command_is_never_written_into_a_box_as_it_stands() {
    let agent = agent("composer-beside-text", "yes", "0", "");
    draft(&agent, "hello");
    let tail = Tail {
        then: &|_| unreachable!("nothing was written"),
        records_prompt: false,
        needs_empty_box: true,
        needs_box_before: false,
        images: 0,
        bytes: 0,
    };
    let writes = agent.live.input_writes();
    let failure = agent
        .live
        .write_message_into_box(
            &[Input::Paste("/status".into())],
            "/status",
            true,
            BoxIs::Unclearable { read_before: None },
            Some(&tail),
        )
        .unwrap_err();
    assert_eq!(failure.written, 0);
    assert!(failure
        .error
        .get_ref()
        .is_some_and(|error| error.is::<term::Unwritable>()));
    assert_eq!(agent.live.input_writes(), writes);
    assert!(agent.logged().is_empty());
}

/// A message whose first piece is a text an image follows is not written while no input box is
/// recognised, on the ordinary route past the grace with nothing typed: what the box held before
/// it is what the text is told from. Nothing is written while its wait for a box lasts, and the
/// refusal is one to try again later.
#[test]
fn a_first_text_is_not_written_while_no_box_is_recognised() {
    let agent = agent("composer-images-no-box", "yes", "0", "");
    agent.live.on_output(b"\x1b[2J\x1b[H\r\nBUSY\r\n");
    let tail = Tail {
        then: &|_| unreachable!("nothing was written"),
        records_prompt: false,
        needs_empty_box: false,
        needs_box_before: true,
        images: 1,
        bytes: 0,
    };
    let writes = agent.live.input_writes();
    let failure = agent
        .live
        .write_message_into_box(
            &[Input::Paste("look".into())],
            "",
            true,
            BoxIs::Read,
            Some(&tail),
        )
        .unwrap_err();
    assert_eq!(failure.written, 0);
    assert_eq!(failure.error.kind(), std::io::ErrorKind::WouldBlock);
    assert_eq!(failure.error.to_string(), Tail::UNREAD_BOX_BEFORE);
    assert_eq!(agent.live.input_writes(), writes);
    assert!(agent.logged().is_empty());
}

/// A command the agent's completion would run as another, written over a stashed draft: the clear
/// is allowed inside the replacement, the command is refused to its sender whole, and the stash is
/// restored with one key, instead of the command staying in the box and the draft in the stash.
#[test]
fn a_wrong_completion_over_a_stashed_draft_is_cleared_and_the_draft_restored() {
    let agent = agent_with(
        "composer-stash-wrong-completion",
        AgentOptions {
            stash: true,
            complete: "probecmd",
            ..AgentOptions::default()
        },
    );
    draft(&agent, "hello");
    let failure = agent.live.write_command("m", "/probe", false).unwrap_err();
    let refused = failure
        .error
        .get_ref()
        .and_then(|error| error.downcast_ref::<CommandNotRecognised>())
        .expect("a command not recognised, not a fragment");
    assert!(refused.cleared);
    assert_eq!(
        agent.logged(),
        ["STASHKEY", "PASTE /probe", "CLEARED", "STASHKEY"]
    );
    assert_eq!(
        agent
            .live
            .input_box(&agent.live.screen_text_undimmed())
            .as_deref(),
        Some("hello"),
        "the draft is back"
    );
    assert!(!agent.live.input_swap_active());
    assert!(!agent.live.stash_unsettled());
}

/// Whether a box shows the message written, as opposed to a draft the agent put back late, decides
/// whether an unconfirmed restore means the message was left unsent.
#[test]
fn only_a_box_showing_the_message_itself_is_taken_for_an_unsent_one() {
    let agent = agent("composer-shows-message", "yes", "0", "");
    draft(&agent, "hello");
    assert!(
        !agent.live.box_shows_the_message(0),
        "a draft is not the message"
    );
    let agent = self::agent("composer-shows-message-2", "yes", "0", "");
    agent
        .live
        .write_message_input_as("m", &[Input::Paste("/status".into())], "/status", false)
        .unwrap();
    poll_until(
        || agent.live.box_shows_the_message(0),
        || "the message was not seen".to_string(),
    );
}

/// The test provider's made-up input box, read by a provider with no Ctrl-U of its own that
/// declares Ctrl-U as the key emptying its whole box at the idle prompt, as the stand-in's Ctrl-U
/// does.
struct ClearsWithKey;

impl crate::session::screen::ScreenReader for ClearsWithKey {
    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        TestScreen.input_box_rows(screen)
    }
    fn command_completion(&self, screen: &str) -> Option<String> {
        TestScreen.command_completion(screen)
    }
    fn input_box_clearing_key(&self) -> Option<Input> {
        Some(Input::Ctrl('u'))
    }
}

static CLEARS_WITH_KEY: ClearsWithKey = ClearsWithKey;

/// A provider whose box is cleared by a key of its own at the idle prompt has a wrong completion
/// cleared with that key while the session is at its idle prompt, and never while a turn runs,
/// where such a key may interrupt it.
#[test]
fn a_providers_clearing_key_clears_a_wrong_completion_only_at_the_idle_prompt() {
    let _reader = crate::test_support::test_provider::declaring_screen(&CLEARS_WITH_KEY);
    assert!(crate::session::screen::clears_input_box(&CLEARS_WITH_KEY));
    for (name, status, logged) in [
        (
            "composer-key-idle",
            crate::protocol::SessionStatus::Idle,
            &["PASTE /probe", "CLEARED"][..],
        ),
        (
            "composer-key-working",
            crate::protocol::SessionStatus::Working,
            &["PASTE /probe"][..],
        ),
    ] {
        let agent = agent(name, "yes", "0", "probecmd");
        let (state, dir) = crate::test_support::app_state(name);
        crate::state::test_support::insert_record(&state, &dir, &agent.live.id, status);
        state.register_live(agent.live.clone());
        let failure = agent.live.write_command("m", "/probe", false).unwrap_err();
        assert!(
            failure
                .error
                .get_ref()
                .is_some_and(|error| error.is::<CommandNotRecognised>()),
            "{name}"
        );
        assert_eq!(agent.logged(), logged, "{name}");
    }
}

/// A provider's clearing key is pressed only while the box still holds text, read again under the
/// input lock: a box that empties between the read the clear starts from and the press is left
/// alone, since the key may mean something else on an empty box.
#[test]
fn a_providers_clearing_key_is_not_pressed_on_a_box_emptied_before_the_press() {
    let _reader = crate::test_support::test_provider::declaring_screen(&CLEARS_WITH_KEY);
    let name = "composer-key-emptied";
    let agent = agent_with(
        name,
        AgentOptions {
            forget: "2",
            ..AgentOptions::default()
        },
    );
    let (state, dir) = crate::test_support::app_state(name);
    crate::state::test_support::insert_record(
        &state,
        &dir,
        &agent.live.id,
        crate::protocol::SessionStatus::Idle,
    );
    state.register_live(agent.live.clone());
    draft(&agent, "hello");
    let live = &agent.live;
    let mut writes = live.input_writes();
    // Called under the input lock: holds the press back until the agent has emptied its box.
    let allowed = || {
        crate::session::wait::wait_for(PATIENCE, || {
            live.input_box(&live.box_screen()).as_deref() == Some("")
        })
    };

    let (cleared, presses, ..) = crate::session::input_box_clear::clear_input_box(
        live,
        &mut writes,
        PATIENCE,
        crate::session::input_box_clear::clear_allowance(),
        allowed,
    );

    assert_eq!((cleared, presses), (Cleared::Refused, 0));
    assert_eq!(agent.logged(), ["FORGOT"]);
}

/// [`SpacedLoneCommand`], whose list says no command matches while the stand-in's completion
/// line reads `none`: it offers no completion then, as OpenCode's `No matching items` does.
struct ListsNoCommand;

impl crate::session::screen::ScreenReader for ListsNoCommand {
    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        TestScreen.input_box_rows(screen)
    }
    fn command_completion(&self, screen: &str) -> Option<String> {
        TestScreen
            .command_completion(screen)
            .filter(|offered| offered != "none")
    }
    fn list_offers_no_command(&self, screen: &str) -> bool {
        TestScreen.command_completion(screen).as_deref() == Some("none")
    }
    fn clears_input_box_with_ctrl_u(&self) -> bool {
        TestScreen.clears_input_box_with_ctrl_u()
    }
    fn list_shown(&self, screen: &str) -> Option<bool> {
        TestScreen.list_shown(screen)
    }
    fn writes_lone_command_with_trailing_space(&self) -> bool {
        true
    }
}

static LISTS_NO_COMMAND: ListsNoCommand = ListsNoCommand;

/// A lone command the agent's list says it has no command for is refused as not found, with no
/// command offered, its box cleared, and gets neither its space nor its Enter; a command with
/// arguments is not looked at so, and goes in.
#[test]
fn a_lone_command_the_list_offers_nothing_for_is_refused_and_cleared() {
    let _reader = crate::test_support::test_provider::declaring_screen(&LISTS_NO_COMMAND);
    let agent = agent("composer-no-command", "yes", "0", "none");
    let failure = agent.live.write_command("m", "/zzz", false).unwrap_err();
    let refused = failure
        .error
        .get_ref()
        .and_then(|error| error.downcast_ref::<CommandNotFound>())
        .expect("a command not found");
    assert_eq!(refused.command, "/zzz");
    assert!(refused.cleared);
    assert!(
        refused.reason.contains("has no command /zzz"),
        "{}",
        refused.reason
    );
    assert_eq!(agent.logged(), ["PASTE /zzz", "CLEARED"]);
    let agent = self::agent("composer-no-command-args", "yes", "0", "none");
    agent.live.write_command("m", "/zzz now", false).unwrap();
    assert_eq!(agent.logged(), ["PASTE /zzz now", "SENT /zzz now"]);
}
