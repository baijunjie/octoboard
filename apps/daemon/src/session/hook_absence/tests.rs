//! The watch on a launch's hooks, run on a paused clock with the bound taken from the production
//! constant and the provider's behaviour from the test-only provider.

use std::sync::Arc;
use std::time::Duration;

use super::*;
use crate::adapter::FirstHook;
use crate::protocol::{AgentId, SessionStatus};
use crate::session::screen::ScreenReader;
use crate::session::title_activity::{spinner_activity, Shown};
use crate::session::trust::{Press, Screen, StartSignal, NO_SCREEN};
use crate::session::ReportedSignals;
use crate::state::AppState;
use crate::test_support::test_provider::{
    declaring_first_hook, declaring_reported_signals, declaring_trust_screen,
};
use crate::test_support::{watched_live_session, ScratchDir, StandIn};

/// A provider whose start hook holds its messages with no fallback of its own, so that only the
/// hooks' absence can release them.
static HELD_FOR_THE_HOOK: Screen = Screen {
    hook_fallback: None,
    ..NO_SCREEN
};

/// How long a poll on the paused clock waits for work handed to a blocking task.
const POLL: Duration = Duration::from_millis(250);

/// The test-only provider's input box, drawn over a cleared screen.
const INPUT_BOX: &[u8] = b"\x1b[2J\x1b[HINPUT> \r\n";

/// A session `s` of the test-only provider, registered and watched as a launch is, with a message
/// queued for it. The provider's status comes from its hooks, its start hook holds its messages,
/// and its first hook is due as `first` says.
fn launched(name: &str, first: FirstHook, adopted: bool) -> (Arc<AppState>, ScratchDir, StandIn) {
    launched_showing(name, first, adopted, &HELD_FOR_THE_HOOK)
}

/// [`launched`], for a provider whose trust screen is `screen`.
fn launched_showing(
    name: &str,
    first: FirstHook,
    adopted: bool,
    screen: &'static Screen,
) -> (Arc<AppState>, ScratchDir, StandIn) {
    let _screen = declaring_trust_screen(screen);
    let _signals = declaring_reported_signals(ReportedSignals::NONE);
    let _first = declaring_first_hook(first);
    let (state, dir) = crate::test_support::app_state(name);
    crate::state::test_support::insert_record(&state, &dir, "s", SessionStatus::Idle);
    let mut record = state.session_record("s").expect("record");
    record.agent = AgentId::TEST;
    state.store.delete_session("s").expect("delete");
    state.store.insert_session(&record).expect("record");
    let live = watched_live_session("s", AgentId::TEST, 120, 40, "sleep 30", None);
    assert!(!live.status_from_reports(), "the hooks give the status");
    if adopted {
        live.trust.note_adopted();
        live.hooks.note_adopted();
    }
    state.register_live(live.clone());
    crate::session::trust::supervise(&state, &live);
    watch(&state, &live, adopted);
    state.queue_message("s", "peer message");
    (state, dir, live)
}

fn notices(state: &AppState) -> Vec<String> {
    state
        .standing_notices_of("s")
        .into_iter()
        .map(|notice| notice.code)
        .collect()
}

/// Polls on the paused clock until `done`, for work handed to a blocking task, which holds the
/// clock still until it ends.
async fn until(done: impl Fn() -> bool) -> bool {
    for _ in 0..20 {
        if done() {
            return true;
        }
        tokio::time::sleep(POLL).await;
    }
    done()
}

/// A launch whose start hook does not come within the bound is read as without hooks: its held
/// message goes in at its input box with no trust screen up, its status follows the program's
/// reports from the report it made before, and the user is told, also that the conversation has
/// no id. A hook arriving later withdraws the first notice, and the id recorded the second.
#[tokio::test(start_paused = true)]
async fn a_start_hook_that_does_not_come_is_read_as_no_hooks() {
    let (state, _dir, live) = launched("hooks-absent-at-start", FirstHook::AtStart, false);
    live.on_output(b"\x1b]7501;state=working\x07");
    live.on_output(INPUT_BOX);
    crate::test_support::tasks_idle().await;
    tokio::time::advance(HOOK_FALLBACK - Duration::from_secs(1)).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Expected);
    assert!(
        live.trust.holds_writes(),
        "held for the hook before the bound"
    );
    assert_eq!(state.outbox.len("s"), 1);
    assert!(notices(&state).is_empty());
    assert_eq!(
        state.session_record("s").unwrap().status,
        SessionStatus::Idle,
        "a report gives no status while hooks are expected"
    );

    tokio::time::advance(Duration::from_secs(2)).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Absent);
    assert!(live.status_from_reports());
    assert_eq!(
        notices(&state),
        [
            notice_code::HOOKS_NOT_RECEIVED.as_str(),
            notice_code::CONVERSATION_ID_UNKNOWN.as_str()
        ]
    );
    assert!(
        until(|| state.outbox.len("s") == 0).await,
        "the held message went in at the input box"
    );
    assert!(!live.trust.holds_writes());
    assert!(
        until(|| state.session_record("s").unwrap().status == SessionStatus::Working).await,
        "the report made before is the status now"
    );

    on_hook(&state, &live);
    assert_eq!(live.hooks.state(), Hooks::Present);
    assert!(
        !live.status_from_reports(),
        "the hooks give the status again"
    );
    assert_eq!(
        notices(&state),
        [notice_code::CONVERSATION_ID_UNKNOWN.as_str()]
    );
    state.set_agent_session_id("s", "conversation-1").unwrap();
    assert!(notices(&state).is_empty());
}

/// A trust screen the agent shows before its start hook, as Claude Code, Grok Build and Pi do,
/// with no fallback of its own.
static TRUST_SCREEN: Screen = Screen {
    first_draw: &[&["Trustthisfolder?", "1.Yes,trustit"]],
    accept: Some("1.Yes,trustit"),
    others: &["2.No,exit"],
    cursor: None,
    press: Press::Yes,
    next_screen: None,
    input_ends_wait: false,
    start_signal: StartSignal::Hook,
    hook_fallback: None,
    waits_for_paste_mode: false,
};

/// The test screen's trust confirmation, drawn over a cleared screen.
const TRUST_CONFIRMATION: &[u8] =
    b"\x1b[2J\x1b[HTrust this folder?\r\n1. Yes, trust it\r\n2. No, exit\r\n";

/// A trust screen left unanswered past the bound raises nothing, since the agent runs no hook
/// while it waits: the bound starts once the screen has gone, and only then runs out. The screen
/// answered in the terminal with no hook ever coming does not keep the held message wedged: once
/// the hooks are found absent it goes in at the input box drawn with no screen up.
#[tokio::test(start_paused = true)]
async fn the_bound_waits_for_an_unanswered_trust_screen() {
    let (state, _dir, live) = launched_showing(
        "hooks-behind-trust-screen",
        FirstHook::AtStart,
        false,
        &TRUST_SCREEN,
    );
    live.on_output(TRUST_CONFIRMATION);
    assert!(crate::session::trust::screen_up(&live), "the screen is up");
    crate::test_support::tasks_idle().await;
    tokio::time::advance(HOOK_FALLBACK * 2).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Expected);
    assert!(notices(&state).is_empty());

    // Answered in the terminal: the screen goes, and the bound starts.
    live.on_output(INPUT_BOX);
    assert!(!crate::session::trust::screen_up(&live));
    tokio::time::advance(HOOK_FALLBACK - Duration::from_secs(1)).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Expected);
    assert!(notices(&state).is_empty());

    assert_eq!(
        state.outbox.len("s"),
        1,
        "held for the hook before the bound"
    );

    tokio::time::advance(Duration::from_secs(2)).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Absent);
    assert!(notices(&state).contains(&notice_code::HOOKS_NOT_RECEIVED.as_str().to_string()));
    assert!(
        until(|| state.outbox.len("s") == 0).await,
        "the held message went in at the input box"
    );
    assert!(!live.trust.holds_writes());
}

/// A hook within the bound leaves the launch with its hooks: nothing is told, and the message
/// stays for the hook's own release rules.
#[tokio::test(start_paused = true)]
async fn a_hook_within_the_bound_keeps_the_hooks() {
    let (state, _dir, live) = launched("hooks-in-time", FirstHook::AtStart, false);
    tokio::time::advance(Duration::from_secs(1)).await;
    on_hook(&state, &live);
    tokio::time::advance(HOOK_FALLBACK * 2).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Present);
    assert!(notices(&state).is_empty());
    assert!(!live.status_from_reports());
}

/// A reader of the test-only provider's terminal that reads a braille spinner at the start of a
/// title as a turn running, as Codex's does.
struct SpinnerTitles;

impl ScreenReader for SpinnerTitles {
    fn title_activity(&self, glyph: Option<char>) -> Option<Shown> {
        spinner_activity(glyph)
    }
}

static SPINNER_TITLES: SpinnerTitles = SpinnerTitles;

/// What the program draws for a turn running: its status report, or a title with a spinner.
#[derive(Clone, Copy, Debug)]
enum Running {
    Report,
    Title,
}

const ALL_RUNNING: [Running; 2] = [Running::Report, Running::Title];

impl Running {
    fn draw(self, live: &LiveSession) {
        live.on_output(match self {
            Running::Report => b"\x1b]7501;state=working\x07".as_slice(),
            Running::Title => "\x1b]0;\u{280B} thinking\x07".as_bytes(),
        });
    }
}

/// The program drawing its title with no spinner, as it does once it is up.
const SHOWN_TITLE: &[u8] = b"\x1b]0;project\x07";

/// Lets the bound pass `times` over and settles what ran meanwhile.
async fn pass(times: u32) {
    crate::test_support::tasks_idle().await;
    tokio::time::advance(HOOK_FALLBACK * times).await;
    crate::test_support::tasks_idle().await;
}

fn raised_hooks_not_received(state: &AppState) -> bool {
    notices(state).contains(&notice_code::HOOKS_NOT_RECEIVED.as_str().to_string())
}

/// [`launched`] for a first hook that comes with the first turn, with no message queued: a
/// message Octoboard writes into the session is a prompt that makes the hook due by itself, which
/// these cases keep out of the way of what a person's typing and the program's signs do.
fn launched_first_turn(name: &str, adopted: bool) -> (Arc<AppState>, ScratchDir, StandIn) {
    let launched = launched(name, FirstHook::WithFirstTurn, adopted);
    launched.0.outbox.forget("s");
    launched
}

/// A program that shows itself busy as it starts, with nothing typed into it and no hook running
/// (Codex booting its MCP servers), is not at its first turn: an idle launch raises nothing
/// however long it sits, whether the busy sign is a status report or a spinner title.
#[tokio::test(start_paused = true)]
async fn a_program_busy_as_it_starts_is_not_read_as_without_hooks() {
    let _screen = crate::test_support::test_provider::declaring_screen(&SPINNER_TITLES);
    for running in ALL_RUNNING {
        let (state, _dir, live) = launched_first_turn("hooks-busy-start", false);
        pass(3).await;
        assert_eq!(live.hooks.state(), Hooks::Expected);
        assert!(notices(&state).is_empty());

        running.draw(&live);
        assert!(live.startup.has_shown(), "{running:?}");
        pass(3).await;
        assert!(!live.hooks.is_due(), "{running:?}");
        assert_eq!(live.hooks.state(), Hooks::Expected, "{running:?}");
        assert!(notices(&state).is_empty(), "{running:?}");
    }
}

/// Once the program has shown itself and a person has ended a line in it, a turn it shows running
/// is the first turn: the hook is due, and with none within the bound the launch is read as
/// without hooks and the user is told.
#[tokio::test(start_paused = true)]
async fn a_turn_running_after_a_submitted_line_is_due_and_bounded() {
    let _screen = crate::test_support::test_provider::declaring_screen(&SPINNER_TITLES);
    for running in ALL_RUNNING {
        let (state, _dir, live) = launched_first_turn("hooks-first-turn", false);
        live.on_output(SHOWN_TITLE);
        assert!(live.startup.has_shown());
        live.write_terminal_input(b"hello\r").unwrap();
        assert!(!live.hooks.is_due(), "typing alone is not a turn");
        pass(3).await;
        assert_eq!(live.hooks.state(), Hooks::Expected, "{running:?}");
        assert!(notices(&state).is_empty(), "{running:?}");

        running.draw(&live);
        assert!(live.hooks.is_due(), "{running:?}");
        crate::test_support::tasks_idle().await;
        tokio::time::advance(HOOK_FALLBACK - Duration::from_secs(1)).await;
        crate::test_support::tasks_idle().await;
        assert_eq!(live.hooks.state(), Hooks::Expected, "{running:?}");
        assert!(notices(&state).is_empty(), "{running:?}");

        tokio::time::advance(Duration::from_secs(2)).await;
        crate::test_support::tasks_idle().await;
        assert_eq!(live.hooks.state(), Hooks::Absent, "{running:?}");
        assert!(raised_hooks_not_received(&state), "{running:?}");
    }
}

/// A line ended before the program has shown anything (an Enter at a screen of its start) is not
/// a submitted turn: a turn shown running afterwards does not make the hook due.
#[tokio::test(start_paused = true)]
async fn a_line_ended_before_the_program_showed_itself_does_not_count() {
    let _screen = crate::test_support::test_provider::declaring_screen(&SPINNER_TITLES);
    for running in ALL_RUNNING {
        let (state, _dir, live) = launched_first_turn("hooks-early-enter", false);
        assert!(!live.startup.has_shown());
        live.write_terminal_input(b"\r").unwrap();
        running.draw(&live);
        pass(3).await;
        assert!(!live.hooks.is_due(), "{running:?}");
        assert_eq!(live.hooks.state(), Hooks::Expected, "{running:?}");
        assert!(notices(&state).is_empty(), "{running:?}");
    }
}

/// Typing without ending a line submits nothing: a turn shown running afterwards does not make
/// the hook due.
#[tokio::test(start_paused = true)]
async fn typing_without_a_line_end_does_not_count() {
    let _screen = crate::test_support::test_provider::declaring_screen(&SPINNER_TITLES);
    for running in ALL_RUNNING {
        let (state, _dir, live) = launched_first_turn("hooks-no-submit", false);
        live.on_output(SHOWN_TITLE);
        live.write_terminal_input(b"hello").unwrap();
        running.draw(&live);
        pass(3).await;
        assert!(!live.hooks.is_due(), "{running:?}");
        assert_eq!(live.hooks.state(), Hooks::Expected, "{running:?}");
        assert!(notices(&state).is_empty(), "{running:?}");
    }
}

/// A line ended while the agent's trust screen is up, after the program has already shown itself
/// (some agents report before their trust screen), answers the screen and starts no turn: a turn
/// shown running afterwards does not make the hook due.
#[tokio::test(start_paused = true)]
async fn a_line_ended_at_the_trust_screen_does_not_count() {
    let (state, _dir, live) = launched_showing(
        "hooks-enter-at-trust-screen",
        FirstHook::WithFirstTurn,
        false,
        &TRUST_SCREEN,
    );
    state.outbox.forget("s");
    live.on_output(SHOWN_TITLE);
    live.on_output(TRUST_CONFIRMATION);
    assert!(live.startup.has_shown());
    assert!(crate::session::trust::screen_up(&live), "the screen is up");
    live.write_terminal_input(b"\r").unwrap();
    Running::Report.draw(&live);
    assert!(!live.hooks.is_due());
    assert_eq!(live.hooks.state(), Hooks::Expected);
}

/// A newline ends a line as a carriage return does.
#[tokio::test(start_paused = true)]
async fn a_newline_ends_a_submitted_line() {
    let (_state, _dir, live) = launched_first_turn("hooks-newline", false);
    live.on_output(SHOWN_TITLE);
    live.write_terminal_input(b"hello\n").unwrap();
    Running::Report.draw(&live);
    assert!(live.hooks.is_due());
}

/// What was typed before a daemon adopted the launch is unknown, so there a turn shown running is
/// the first turn with nothing typed since.
#[tokio::test(start_paused = true)]
async fn an_adopted_launch_is_due_at_a_turn_running_without_typing() {
    let (state, _dir, live) = launched_first_turn("hooks-adopted-running", true);
    pass(3).await;
    assert_eq!(live.hooks.state(), Hooks::Expected);
    assert!(notices(&state).is_empty());

    Running::Report.draw(&live);
    assert!(live.hooks.is_due());
    crate::test_support::tasks_idle().await;
    tokio::time::advance(HOOK_FALLBACK + Duration::from_secs(1)).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Absent);
    assert!(raised_hooks_not_received(&state));
}

/// A prompt on the launch's command line makes the first hook due by itself, with nothing typed
/// and nothing shown running.
#[tokio::test(start_paused = true)]
async fn a_launch_prompt_makes_the_first_hook_due_by_itself() {
    let (state, _dir, live) = launched("hooks-launch-prompt", FirstHook::WithFirstTurn, false);
    assert!(!live.hooks.is_due());
    live.note_launch_prompt("hello".to_string());
    assert!(live.hooks.is_due());
    crate::test_support::tasks_idle().await;
    tokio::time::advance(HOOK_FALLBACK + Duration::from_secs(1)).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Absent);
    assert!(raised_hooks_not_received(&state));
}

/// The presence on its own: adopting a launch whose start hook is expected defers it to the next
/// turn shown, and a launch whose first hook never comes is not moved by anything.
#[test]
fn adopting_defers_the_start_hook_and_a_launch_with_none_is_never_due() {
    use crate::adapter::LaunchTier;
    use crate::session::integration::{HookPresence, Integration};
    let presence = |first_hook| {
        HookPresence::of(&Integration {
            tier: LaunchTier::Enhanced,
            first_hook,
            ..Integration::unasked()
        })
    };

    let at_start = presence(FirstHook::AtStart);
    assert!(at_start.is_due());
    at_start.note_adopted();
    assert!(
        !at_start.is_due(),
        "adopting defers the start hook to the next turn"
    );
    at_start.note_turn_shown();
    assert!(at_start.is_due());

    let never = presence(FirstHook::Never);
    never.note_submitted();
    never.note_turn_shown();
    assert!(!never.is_due());
}

/// An adopted launch ran its start hook, if ever, before this daemon: an idle one raises nothing.
#[tokio::test(start_paused = true)]
async fn an_adopted_idle_launch_is_not_read_as_without_hooks() {
    let (state, _dir, live) = launched("hooks-adopted", FirstHook::AtStart, true);
    tokio::time::advance(HOOK_FALLBACK * 3).await;
    crate::test_support::tasks_idle().await;
    assert_eq!(live.hooks.state(), Hooks::Expected);
    assert!(notices(&state).is_empty());
}

/// A launch that expects no hook is never read as without them, and a bare launch is from its
/// start.
#[test]
fn the_starting_state_follows_the_tier_and_the_first_hook() {
    use crate::adapter::LaunchTier;
    use crate::session::integration::{HookPresence, Integration};
    let of = |tier, first_hook| {
        HookPresence::of(&Integration {
            tier,
            first_hook,
            ..Integration::unasked()
        })
        .state()
    };
    assert_eq!(
        of(LaunchTier::Enhanced, FirstHook::Never),
        Hooks::NotExpected
    );
    assert_eq!(
        of(LaunchTier::Enhanced, FirstHook::AtStart),
        Hooks::Expected
    );
    assert_eq!(
        of(LaunchTier::Reduced, FirstHook::WithFirstTurn),
        Hooks::Expected
    );
    assert_eq!(of(LaunchTier::Bare, FirstHook::Never), Hooks::Absent);
    assert_eq!(of(LaunchTier::Bare, FirstHook::AtStart), Hooks::Absent);
    let never = HookPresence::of(&Integration::unasked());
    assert!(!never.enter_absent(), "nothing expected, nothing absent");
}

/// An integrated launch that expects no hook and records no conversation id of its own is told
/// that its conversation id is unknown; one that resumes or was given a preallocated id, one that
/// expects a hook, and a bare one (told after its spawn) are not.
#[test]
fn an_integrated_launch_with_no_hook_and_no_id_is_told_the_id_is_unknown() {
    use crate::adapter::LaunchTier;
    use crate::session::integration::Integration;
    let of = |tier, first_hook, records_an_id| {
        unreported_id_notice(
            AgentId::TEST,
            &Integration {
                tier,
                first_hook,
                ..Integration::unasked()
            },
            records_an_id,
        )
        .map(|notice| (notice.code, notice.standing))
    };
    assert_eq!(
        of(LaunchTier::Reduced, FirstHook::Never, false),
        Some((notice_code::CONVERSATION_ID_UNKNOWN, true))
    );
    assert!(of(LaunchTier::Enhanced, FirstHook::Never, false).is_some());
    assert_eq!(of(LaunchTier::Reduced, FirstHook::Never, true), None);
    assert_eq!(
        of(LaunchTier::Enhanced, FirstHook::WithFirstTurn, false),
        None
    );
    assert_eq!(of(LaunchTier::Enhanced, FirstHook::AtStart, false), None);
    assert_eq!(of(LaunchTier::Bare, FirstHook::Never, false), None);
}

/// The two notices of a launch without hooks name the agent and say what the user can expect, and
/// never name the product.
#[test]
fn the_notices_of_a_launch_without_hooks_name_the_agent_and_not_the_product() {
    for notice in [
        hooks_not_received(AgentId::TEST),
        conversation_id_unknown(AgentId::TEST),
    ] {
        assert!(
            notice.message.contains(AgentId::TEST.label()),
            "{}",
            notice.message
        );
        assert!(!notice.message.contains("Octoboard"), "{}", notice.message);
        assert!(notice.standing);
    }
}
