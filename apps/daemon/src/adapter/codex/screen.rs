//! How Codex's screens read: its dialogs, its composer above its status footer, its folder-trust
//! confirmation, its terminal title, and its interrupt key. The measurements are in
//! `docs/agent-cli-reference.md`, section "Codex".

use crate::platform::names::PathStyle;
use crate::session::dialogs::{DialogKind, DialogPattern, WrittenMessage};
use crate::session::screen::{Interrupt, InterruptKey, ScreenReader};
use crate::session::title_activity::{spinner_activity, Shown};
use crate::session::trust::{Press, Screen, StartSignal};
use unicode_width::UnicodeWidthStr;

pub(super) struct CodexScreen;

impl ScreenReader for CodexScreen {
    fn dialogs(&self) -> &'static [DialogPattern] {
        DIALOGS
    }

    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        composer(screen, crate::platform::names::PATH_STYLE)
    }

    fn input_placeholder(&self, row: &str) -> bool {
        // Written faint in an empty composer (0.163.0; `testdata/codex-composer.md`).
        row == "Ask Codex to do anything"
    }

    /// Codex reports a prompt without the whitespace at its ends (0.163.0), and its hook's
    /// prompt is read the same way (`super::hooks`).
    fn same_as_submitted(&self, typed: &str, reported: &str) -> bool {
        typed.trim() == reported
    }

    /// A space where the last word begins with `$` or `@`: Codex 0.175.0 opens its list of skills or
    /// files for such a word, and an Enter picks from it. A space in the paste keeps the list closed,
    /// and Codex takes it off the prompt (under "A message that ends in a name Codex completes" in
    /// `docs/agent-cli-reference.md`).
    fn completion_guard(&self, text: &str) -> &'static str {
        match text.rsplit(char::is_whitespace).next() {
            Some(word) if word.starts_with(['$', '@']) => " ",
            _ => "",
        }
    }

    /// `[Pasted Content <n> chars]`, as Codex 0.167.1 draws a long paste in its composer (under
    /// "Keys that clear the composer" in `docs/agent-cli-reference.md`).
    fn collapsed_paste(&self, text: &str) -> bool {
        text.strip_prefix("[Pasted Content ")
            .and_then(|rest| rest.strip_suffix(" chars]"))
            .is_some_and(|count| {
                !count.is_empty() && count.bytes().all(|byte| byte.is_ascii_digit())
            })
    }

    /// Measured on 0.167.1 under "Keys that clear the composer" in `docs/agent-cli-reference.md`:
    /// a press deletes back to the start of the line, at its start the line break before it, idle
    /// and mid-turn alike, with no interrupt and no exit.
    fn clears_input_box_with_ctrl_u(&self) -> bool {
        true
    }

    /// Codex 0.180.0 keeps each pasted image's number in the text sent to the model.
    fn keeps_pasted_images_in_place(&self) -> bool {
        true
    }

    /// `[Image #<n>]`, which Codex 0.167.1 draws in the composer for each image path pasted on
    /// its own (`testdata/codex-interaction-captures.md`).
    fn image_placeholders(&self, text: &str) -> usize {
        crate::session::screen::count_image_placeholders(text)
    }

    fn without_image_placeholders(&self, text: &str) -> String {
        crate::session::screen::strip_image_placeholders(text)
    }

    /// The entry the slash popup highlights, which an Enter runs in place of the typed partial
    /// (`/sta` runs `/status`; `testdata/codex-interaction-captures.md`). The popup is the rows
    /// right above the composer row (one blank row may lie between), each `/name`, then two spaces
    /// and its description where it is shown (it comes blanked where Codex draws it faint, as it
    /// does for an entry that is not highlighted), the highlighted one led by `›`. A past message
    /// of the transcript has single spaces after its first word.
    /// Unmeasured: a popup taller than the screen, scrolled so the highlight is not in view.
    fn command_completion(&self, screen: &str) -> Option<String> {
        let rows: Vec<&str> = screen.lines().map(str::trim_end).collect();
        let composer = rows.iter().rposition(|row| row.starts_with('›'))?;
        let mut end = composer;
        if end > 0 && rows[end - 1].trim().is_empty() {
            end -= 1;
        }
        rows[..end]
            .iter()
            .rev()
            .map_while(|row| {
                let (marked, rest) = match row.strip_prefix('›') {
                    Some(rest) => (true, rest.trim_start()),
                    None => (false, row.strip_prefix("  ")?),
                };
                let entry = rest.strip_prefix('/')?;
                // The screen comes with faint cells blanked: Codex draws the description of an
                // entry that is not highlighted faint, so it may be missing.
                let name = entry.split_whitespace().next()?;
                let description = &entry[name.len()..];
                (description.is_empty() || description.starts_with("  ")).then_some((marked, name))
            })
            .find_map(|(marked, name)| marked.then(|| name.to_string()))
    }

    fn trust_screen(&self) -> &'static Screen {
        &TRUST
    }

    /// Its paste burst: 0.166.0 on a Windows console, which hands it a paste as keys, drew a
    /// message whose Enter came in the same write as the paste with that Enter as a line break
    /// in the composer, and a further Enter sent it.
    fn joins_enter_to_key_paste(&self) -> bool {
        true
    }

    fn title_activity(&self, glyph: Option<char>) -> Option<Shown> {
        // A title with no spinner is its project or thread name.
        spinner_activity(glyph)
    }

    fn title_needs_user(&self, title: &str) -> bool {
        super::action_required_title(title)
    }

    fn user_action_title(&self) -> Option<&'static str> {
        Some("Action Required")
    }

    fn interrupt(&self) -> Option<&'static Interrupt> {
        Some(&INTERRUPT)
    }
}

/// Esc stops a turn. Ctrl-C is never sent, since at an idle Codex it exits, nor a second Esc,
/// since at an idle Codex two open its transcript rewind. Codex does not restore the prompt after
/// a cancel: its composer is read for delivery only.
const INTERRUPT: Interrupt = Interrupt {
    key: InterruptKey::Esc,
    restores_prompt: false,
    written_during_turn,
    queued_waiting: Some(queued_waiting),
};

/// A message written into a Codex turn through its terminal, or steered into it through the
/// session's private server, is part of that turn, which the cancel throws away with it unless the
/// turn had acted on it already: the server drops steered input the turn has not handed to the
/// model yet (0.167.1).
fn written_during_turn(written: usize) -> String {
    format!(
        " Octoboard wrote about {written} message(s) into the session during that turn. Codex \
         steers such messages into the turn the cancel threw away, so unless the turn had already \
         acted on them they were not acted on: resend whatever still matters."
    )
}

/// A message Codex's own queue took is no part of the turn a cancel throws away, and Codex leaves
/// it queued past the cancel; Octoboard starts the queue, which runs one message a turn, unless
/// something someone else queued is ahead of Octoboard's there.
fn queued_waiting(started: &crate::session::term::QueueStart) -> Option<String> {
    use crate::session::term::QueueStart;
    Some(match started {
        QueueStart::Nothing => return None,
        QueueStart::Started(waiting) => format!(
            " {waiting} message(s) Octoboard put into Codex's own queue were waiting there. They \
             were not part of the turn the cancel threw away, and now run as turns of their own, \
             one after another: do not send them again."
        ),
        QueueStart::BehindOthers(waiting) => format!(
            " {waiting} message(s) Octoboard put into Codex's own queue wait there behind messages \
             someone else queued, so Octoboard did not start them ahead of those; they were not \
             part of the turn the cancel threw away. Check the session with `get_session` before \
             sending them again."
        ),
        QueueStart::Failed(_) => " Messages Octoboard put into Codex's own queue may still be \
             waiting there: Octoboard could not tell, nor start them. Check the session with \
             `get_session` before sending any again."
            .to_string(),
    })
}

/// Codex draws no border around the composer that the screen keeps. Its last visible row is a
/// measured status footer, separated from the composer by one blank row, or by a rule
/// ([`is_separator`]). Unknown footer shapes hold delivery instead of guessing
/// where a draft ends; empty lines inside the composer remain text.
///
/// The footer may also take two rows, a model and directory row and then a hints row, as Codex
/// 0.166.0 was captured drawing it by default on Windows and on macOS
/// (`testdata/conhost-captures.md`, `testdata/codex-composer.md`). Its directory may be named
/// from the home directory on any host, and the Windows way only where the host's paths are
/// Windows ones (`style`). Either layout is read in each shape Codex 0.166.0's source gives it at
/// narrower widths and in other states (`testdata/codex-composer.md`, section "Footer shapes from
/// Codex 0.166.0's source"). The hints row of two also takes the hints Codex 0.167.1 draws while
/// its transcript is scrolled back, but only below the badge it draws above the composer then
/// (`testdata/codex-composer.md`, section "The transcript scrolled back"). Codex 0.175.0 wraps
/// its status line onto several rows where one is too narrow for it ([`wrapped_footer`]), which is
/// told apart from other rows by the terminal's width: every row of `screen` must run to the
/// terminal's edge, as the terminal snapshot gives them.
pub(super) fn composer(screen: &str, style: PathStyle) -> Option<Vec<String>> {
    let rows: Vec<&str> = screen.lines().map(str::trim_end).collect();
    let last = rows.iter().rposition(|row| !row.trim().is_empty())?;
    // A footer is only taken under a separator: the last row of a wrapped status line can read as
    // a footer of its own, such as the agents hint alone.
    let under_separator = |footer: usize| footer >= 2 && is_separator(rows[footer - 1]);
    let two_rows =
        last >= 1 && under_separator(last - 1) && is_footer(rows[last - 1].trim(), style, true);
    // Checked ahead of the other hints: `esc` alone, as a draft's scrolled-back hint reads with
    // its faint word blanked, would also pass for a key hint clipped to three characters.
    let (footer, scrolled_back) = if two_rows && is_scrolled_back_hints(rows[last].trim()) {
        (last - 1, true)
    } else if two_rows && is_hints(rows[last].trim()) {
        (last - 1, false)
    } else if under_separator(last) && is_footer(rows[last].trim(), style, false) {
        (last, false)
    } else {
        let width = screen.lines().map(UnicodeWidthStr::width).max()?;
        wrapped_footer(&rows, last, style, width)?
    };
    if footer < 2 || !is_separator(rows[footer - 1]) {
        return None;
    }
    let start = rows[..footer - 1]
        .iter()
        .rposition(|row| row.starts_with('›'))?;
    if scrolled_back
        && !(start >= 2
            && rows[start - 1].trim().is_empty()
            && rows[start - 2].trim() == BACK_TO_BOTTOM)
    {
        return None;
    }
    let mut composer = rows[start..footer - 1]
        .iter()
        .map(|row| row.trim().to_string())
        .collect::<Vec<_>>();
    composer[0] = composer[0].trim_start_matches('›').trim().to_string();
    Some(composer)
}

/// The most rows a footer is read from. Codex 0.175.0 gives its footer four, which a status line
/// wrapped onto several rows fills: with a draft, all of them; at an empty composer, all but the
/// hints row below it (`testdata/codex-composer.md`, section "The status line wrapped"). The bound
/// leaves room for a later version to give it more; each row doubles the joins
/// [`is_wrapped_status_line`] tries.
const FOOTER_ROWS_MAX: usize = 8;

/// Whether `row`, trimmed at its end only, separates the composer from what is around it: blank,
/// or a rule of `─` from the screen's first column, as Codex 0.175.0 draws above and below the
/// composer where the terminal does not answer its colour queries (`testdata/codex-composer.md`,
/// section "The status line wrapped"). A draft's rows are indented, so a draft row of `─` is
/// never taken for a rule.
fn is_separator(row: &str) -> bool {
    row.trim().is_empty() || row.starts_with('─') && row.chars().all(|c| c == '─')
}

/// The footer from the row after the last separator ([`is_separator`]) above `last`, where it is
/// the status line wrapped onto several rows, alone or above a hints row, as Codex 0.175.0 draws
/// it in a terminal too narrow for the line (`testdata/codex-composer.md`, section "The status
/// line wrapped"): the row it begins at, and whether its hints are the scrolled-back ones. `rows`
/// are trimmed at their end only, and `width` is the screen's, whose rows run to its edge.
fn wrapped_footer(
    rows: &[&str],
    last: usize,
    style: PathStyle,
    width: usize,
) -> Option<(usize, bool)> {
    let start = rows[..last].iter().rposition(|row| is_separator(row))? + 1;
    let footer = &rows[start..=last];
    if footer.len() < 2 || footer.len() > FOOTER_ROWS_MAX {
        return None;
    }
    let wrapped = |status: &[&str], bare_model: bool| {
        status
            .windows(2)
            .all(|pair| wraps_before(pair[0], pair[1], width))
            && is_wrapped_status_line(
                &status.iter().map(|row| row.trim()).collect::<Vec<_>>(),
                style,
                bare_model,
            )
    };
    if wrapped(footer, false) {
        return Some((start, false));
    }
    let (status, hints) = footer.split_at(footer.len() - 1);
    let hints = hints[0].trim();
    let scrolled_back = is_scrolled_back_hints(hints);
    (status.len() >= 2 && (scrolled_back || is_hints(hints)) && wrapped(status, true))
        .then_some((start, scrolled_back))
}

/// Whether Codex would have broken a line between `row` and `next`: only where the next word,
/// with the blank before it, does not fit on `row` within `width`, all counted in terminal
/// columns, which a wide character takes two of. Codex also breaks after a `/` inside a word
/// whose rest does not fit; measuring the whole word only lets more breaks through. A short row
/// above another is not a wrapped line, however the two read joined.
fn wraps_before(row: &str, next: &str, width: usize) -> bool {
    let word = next.trim().split(' ').next().unwrap_or_default();
    row.width() + 1 + word.width() > width
}

/// Whether `rows`, each trimmed, are the status line wrapped onto them. Codex breaks the line at a
/// blank, which it drops, or inside a word, as after a `/` of the directory, so each break is
/// tried both ways. `bare_model` is as for [`is_status_line`].
fn is_wrapped_status_line(rows: &[&str], style: PathStyle, bare_model: bool) -> bool {
    (0..1u32 << (rows.len() - 1)).any(|blanks| {
        let mut line = rows[0].to_string();
        for (index, row) in rows[1..].iter().enumerate() {
            if blanks & (1 << index) != 0 {
                line.push(' ');
            }
            line.push_str(row);
        }
        split_warnings(&line)
            .is_some_and(|(body, _)| is_status_line(without_indicator(body), style, bare_model))
    })
}

/// The shortcuts hint at an empty composer, with Codex's default keys.
const SHORTCUTS_HINTS: [&str; 2] = ["? for shortcuts", "← for agents · ? for shortcuts"];

/// The queue hint while a turn runs and the composer holds a draft, whole and shortened.
const QUEUE_HINTS: [&str; 2] = ["tab to queue message", "tab to queue"];

/// The hints for a moment after an Esc, a Ctrl-C or a Ctrl-D at an idle composer, the key named as
/// each platform's Codex names it.
const KEY_HINTS: [&str; 8] = [
    "esc esc to edit previous message",
    "esc again to edit previous message",
    "ctrl+c again to quit",
    "ctrl+d again to quit",
    "⌃c again to quit",
    "⌃d again to quit",
    "^c again to quit",
    "^d again to quit",
];

/// The hints row while the transcript is scrolled back (0.167.1), at an empty composer and with a
/// draft: Enter or Esc goes back to the latest output, and only Esc with a draft.
const SCROLLED_BACK_HINTS: [&str; 2] = ["enter/esc latest · ? shortcuts", "esc latest"];

/// The word of [`SCROLLED_BACK_HINTS`] Codex draws faint, which is blanked in the screen the
/// composer is read from (`ScreenReader::input_box_screen`).
const SCROLLED_BACK_FAINT: &str = "latest";

/// The badge Codex draws centred on the row above the composer's blank top row while its
/// transcript is scrolled back (0.167.1).
const BACK_TO_BOTTOM: &str = "↓ Back to bottom · esc";

/// The agents hint Codex appends to its status line at an empty composer.
const AGENTS_HINT: &str = "← for agents";

/// The fewest characters of a clipped hint taken as one: fewer say too little to tell a hint
/// from the last row of a draft.
const CLIPPED_HINT_MIN: usize = 3;

/// Whether `warning`, what follows the `⚠` of a footer row, counts the warnings as Codex does: in
/// full, or as the count and its key alone where the full count would take more than half the
/// row.
fn is_warning_count(warning: &str) -> bool {
    let warning = warning.trim();
    let parsed = |number: &str| number.trim().parse::<u32>().ok();
    if let Some(one) = warning.strip_suffix(" warning · f2 to view") {
        return one.trim() == "1";
    }
    if let Some(many) = warning.strip_suffix(" warnings · f2 to view") {
        return parsed(many).is_some_and(|total| total > 1);
    }
    warning
        .strip_suffix(" · f2")
        .and_then(parsed)
        .is_some_and(|total| total > 0)
}

/// A footer row split at the warnings at its right: what comes before them, its trailing spaces
/// trimmed, and whether there were any; the whole row where there are none. `None` where what
/// follows the last `⚠` does not count warnings as Codex does ([`is_warning_count`]), which no
/// footer row shows.
fn split_warnings(row: &str) -> Option<(&str, bool)> {
    match row.rsplit_once('⚠') {
        Some((rest, warning)) if is_warning_count(warning) => Some((rest.trim_end(), true)),
        Some(_) => None,
        None => Some((row, false)),
    }
}

/// Whether `hint` is `full` as Codex clips a hint at the edge of the room it has: whole, or its
/// beginning of at least [`CLIPPED_HINT_MIN`] characters.
fn clipped_prefix_of(full: &str, hint: &str) -> bool {
    hint.chars().count() >= CLIPPED_HINT_MIN && full.starts_with(hint)
}

/// The second row of a two-row footer: a hint and the warnings, either of them alone (the
/// shortcuts hint is gone while a draft is typed). Codex clips the hint, unlike its status line,
/// at the edge of the room the warnings leave it, so a narrow row shows only its beginning. Only
/// the shortcuts hint shares the row with the warnings, which Codex shows only at a passive
/// composer.
fn is_hints(row: &str) -> bool {
    let Some((hint, warned)) = split_warnings(row) else {
        return false;
    };
    if hint.is_empty() {
        return true;
    }
    let clipped = |full: &&str| clipped_prefix_of(full, hint);
    SHORTCUTS_HINTS.iter().any(clipped)
        || !warned && (QUEUE_HINTS.iter().any(clipped) || KEY_HINTS.iter().any(clipped))
}

/// The second row of a two-row footer while the transcript is scrolled back: a hint of
/// [`SCROLLED_BACK_HINTS`], its faint word there or blanked, clipped as the other hints are, and
/// the warnings at the right, if any.
fn is_scrolled_back_hints(row: &str) -> bool {
    let Some((hint, _)) = split_warnings(row) else {
        return false;
    };
    let blank = " ".repeat(SCROLLED_BACK_FAINT.len());
    SCROLLED_BACK_HINTS.iter().any(|full| {
        clipped_prefix_of(full, hint)
            || clipped_prefix_of(&full.replace(SCROLLED_BACK_FAINT, &blank), hint)
    })
}

/// A one-row footer, or the first row of two (`first_of_two`), which is only ever the status
/// line. A one-row footer is the status line with the warnings at its right, or a row without it
/// ([`is_hint_row`]).
fn is_footer(row: &str, style: PathStyle, first_of_two: bool) -> bool {
    let Some((body, warned)) = split_warnings(row) else {
        return false;
    };
    let body = if warned {
        // A live spinner can remain between the directory and its warnings while startup settles.
        match body.rsplit_once(" · ") {
            Some((body, spinner))
                if !spinner.is_empty()
                    && spinner
                        .chars()
                        .all(crate::terminal::title::is_braille_spinner_glyph) =>
            {
                body
            }
            _ => body,
        }
    } else {
        body
    };
    is_status_line(without_indicator(body), style, first_of_two)
        || !first_of_two && is_hint_row(body, warned)
}

/// Whether `body` is Codex's status line with its default items: the model with its reasoning
/// effort, the directory, and the thread's name once the thread has one; at an empty composer the
/// agents hint follows them.
///
/// A row too narrow for the line ends it with `…` where it was cut, so a cut directory need only
/// begin like one, and the line may be cut right after the model's separator. `bare_model`, for
/// the first row of two, where the hints row below confirms the footer, also takes the model
/// alone: cut, or whole and naming a reasoning effort, as the inbox console host was seen drawing
/// that row in a narrow terminal.
fn is_status_line(body: &str, style: PathStyle, bare_model: bool) -> bool {
    let (body, cut, separated) = match body.strip_suffix('…') {
        Some(kept) => {
            let kept = kept.trim_end();
            let line = kept.trim_end_matches('·').trim_end();
            (line, true, line.len() < kept.len())
        }
        None => (body, false, false),
    };
    let mut segments: Vec<&str> = body.split(" · ").collect();
    let mut last_cut = cut;
    if segments.len() > 2 {
        let last = segments[segments.len() - 1];
        if last == AGENTS_HINT || cut && last.starts_with('←') && AGENTS_HINT.starts_with(last) {
            segments.pop();
            last_cut = false;
        }
    }
    let Some((model, rest)) = segments.split_first() else {
        return false;
    };
    if model.split_whitespace().count() < 2 {
        return false;
    }
    match rest {
        [] => separated || bare_model && (cut || names_effort(model)),
        [directory] => {
            shows_directory(directory, style) || last_cut && begins_directory(directory, style)
        }
        [directory, thread @ ..] => {
            shows_directory(directory, style) && thread.iter().any(|part| !part.is_empty())
        }
    }
}

/// Whether `model`, the model as the status line names it, names a reasoning effort after the
/// model's own name, as Codex names the efforts it knows ("default" where none is set).
fn names_effort(model: &str) -> bool {
    const EFFORTS: [&str; 9] = [
        "default",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
        "persistent",
    ];
    model
        .split_whitespace()
        .skip(1)
        .any(|word| EFFORTS.contains(&word))
}

/// The labels Codex right-aligns on its status line's row: the collaboration mode or the goal's
/// status, then "IDE context", joined by " · ".
const INDICATORS: [&str; 9] = [
    "Plan mode",
    "Plan mode (⇧tab to cycle)",
    "Plan mode (shift+tab to cycle)",
    "Pursuing goal",
    "Goal paused (/goal resume)",
    "Goal stalled (/goal resume)",
    "Goal hit usage limits (/goal resume)",
    "Goal abandoned",
    "Goal achieved",
];

/// The goal statuses that name the goal's usage in parentheses after them.
const GOAL_USAGE_INDICATORS: [&str; 3] = ["Pursuing goal (", "Goal unmet (", "Goal achieved ("];

/// `body` without the labels at its right ([`INDICATORS`]), which stand at least one blank after
/// some text of the line; `body` itself where it has none.
fn without_indicator(body: &str) -> &str {
    // "IDE context" after a separator follows a mode or a goal status.
    let (head, ide_alone) = match body.strip_suffix("IDE context") {
        Some(left) => match left.strip_suffix(" · ") {
            Some(head) => (head, false),
            None => (left, true),
        },
        None => (body, false),
    };
    let left = if ide_alone {
        Some(head)
    } else {
        INDICATORS
            .iter()
            .find_map(|label| head.strip_suffix(label))
            .or_else(|| {
                let usage = head.strip_suffix(')')?;
                GOAL_USAGE_INDICATORS.iter().find_map(|label| {
                    let at = usage.rfind(label)?;
                    (!usage[at + label.len()..].contains(['(', ')'])).then(|| &head[..at])
                })
            })
    };
    match left {
        Some(left) if left.ends_with(' ') && !left.trim().is_empty() => left.trim_end(),
        _ => body,
    }
}

/// Whether `body` is a one-row footer that shows no status line (configured off, or while a turn
/// runs and the composer holds a draft): a hint at the left and the context window left at the
/// right, or the context alone. Without the context a row shows only the queue hint, once the
/// context no longer fits beside it, or a hint after a key ([`KEY_HINTS`]). Neither is drawn
/// beside the warnings (`warned`).
fn is_hint_row(body: &str, warned: bool) -> bool {
    let hint = if let Some(head) = body.strip_suffix("% context left") {
        let (hint, percent) = head.rsplit_once(' ').unwrap_or(("", head));
        if !percent.parse::<u8>().is_ok_and(|percent| percent <= 100) {
            return false;
        }
        hint.trim_end()
    } else if let Some(head) = body.strip_suffix(" used") {
        let (hint, tokens) = head.rsplit_once(' ').unwrap_or(("", head));
        if !is_token_count(tokens) {
            return false;
        }
        hint.trim_end()
    } else {
        return !warned && (QUEUE_HINTS.contains(&body) || KEY_HINTS.contains(&body));
    };
    hint.is_empty()
        || hint == AGENTS_HINT
        || SHORTCUTS_HINTS.contains(&hint)
        || !warned && QUEUE_HINTS.contains(&hint)
}

/// Whether `tokens` is a count of tokens as Codex writes it compactly when it knows no context
/// window to take a percentage of: a whole number under a thousand, or a number of up to three
/// digits, maybe with decimals, and K, M, B or T.
fn is_token_count(tokens: &str) -> bool {
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    let Some(number) = tokens.strip_suffix(['K', 'M', 'B', 'T']) else {
        return tokens.len() <= 3 && digits(tokens);
    };
    match number.split_once('.') {
        Some((whole, fraction)) => whole.len() <= 3 && digits(whole) && digits(fraction),
        None => number.len() <= 3 && digits(number),
    }
}

/// Whether `directory`, as Codex's footer prints it, names a directory: an absolute Unix path or
/// one from the home directory (`~`, `~/…`), as Codex prints them on a Unix host, on any host (a
/// macOS capture replayed on Windows shows them), and on a host whose paths are Windows ones
/// (`style`) also a drive or UNC path or one from the home directory the Windows way (`~\…`).
fn shows_directory(directory: &str, style: PathStyle) -> bool {
    if directory.starts_with('/') || directory == "~" || directory.starts_with("~/") {
        return true;
    }
    if style != PathStyle::Windows {
        return false;
    }
    let bytes = directory.as_bytes();
    directory.starts_with("\\\\")
        || directory.starts_with("~\\")
        || (bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'\\' | b'/'))
}

/// Whether `prefix`, the part of a directory left before a cut, can begin one that
/// [`shows_directory`] takes.
fn begins_directory(prefix: &str, style: PathStyle) -> bool {
    if prefix.starts_with('/') || prefix == "~" || prefix.starts_with("~/") {
        return true;
    }
    if style != PathStyle::Windows {
        return false;
    }
    match prefix.as_bytes() {
        [b'~', b'\\', ..] | [b'\\'] | [b'\\', b'\\', ..] => true,
        [drive] | [drive, b':'] | [drive, b':', b'\\' | b'/', ..] => drive.is_ascii_alphabetic(),
        _ => false,
    }
}

/// Codex trust screens offer "› 1. Trust and continue" and either "2. Quit" (0.161.0) or
/// "2. Back to Agent Command Center" (the folder-access form). Codex redraws only
/// the cells that changed, so its text can lose characters wherever the frame before held the
/// same one; only phrases measured intact in its first drawing are matched. Its hook-review modal
/// ("Trust all and continue") holds neither piece.
pub(crate) const TRUST: Screen = Screen {
    first_draw: &[
        &["Trustthisfolder?", "\u{203A}1.Trustandcontinue2.Quit"],
        &[
            "Folderaccess",
            "Trustthisfolder?",
            "\u{203A}1.Trustandcontinue2.BacktoAgentCommandCenter",
        ],
    ],
    accept: Some("1.Trustandcontinue"),
    others: &["2.Quit", "2.BacktoAgentCommandCenter"],
    cursor: Some('\u{203A}'),
    press: Press::Enter,
    // Its banner, ">_ OpenAI Codex (v…)", drawn whole over the screen it replaces.
    next_screen: Some("OpenAICodex"),
    // Codex runs no hook until its first prompt, so an Enter pressed in the terminal would
    // otherwise leave the screen looking unanswered until then.
    input_ends_wait: true,
    start_signal: StartSignal::TerminalTitle,
    hook_fallback: None,
    waits_for_paste_mode: false,
};

const DIALOGS: &[DialogPattern] = &[
    DialogPattern::all_of(
        "codex_sign_in",
        WrittenMessage::Discarded,
        &[
            "WelcometoCodex",
            "SigninwithChatGPT",
            "Pressentertocontinue",
        ],
    ),
    DialogPattern::all_of(
        "codex_resume_cwd",
        WrittenMessage::Discarded,
        &[
            "Usesessiondirectory",
            "Usecurrentdirectory",
            "escusesession",
        ],
    ),
    DialogPattern::all_of(
        "codex_model_migration",
        WrittenMessage::Discarded,
        &["Trynewmodel", "Useexistingmodel", "enter/escconfirm"],
    ),
    DialogPattern::all_of(
        "codex_rate_limit_nudge",
        WrittenMessage::Discarded,
        &["Approachingratelimits", "Keepcurrentmodel"],
    ),
    // The prompt Codex raises once a workspace account's turn has failed on its usage limit,
    // offering to ask the workspace's owner for more. Its options and the sentence on when usage
    // resets vary with what the server sends, so only its title and the sentence naming the owner
    // are matched; the error a failed turn prints in the transcript asks the owner "to refill",
    // never "to add more", and does not match. No configuration key of 0.167.0 hides it.
    DialogPattern::all_of(
        CODEX_USAGE_LIMIT,
        WrittenMessage::Discarded,
        &[
            "reachedyourworkspacecreditlimit",
            "Askyourworkspaceownertoaddmore",
        ],
    )
    .of_kind(DialogKind::UsageLimit),
    DialogPattern::all_of(
        CODEX_USAGE_LIMIT,
        WrittenMessage::Discarded,
        &["Usagelimitreached", "Requestalimitincreasefromyourowner"],
    )
    .of_kind(DialogKind::UsageLimit),
];

/// The name of the prompt Codex raises when a workspace account's usage limit stops a turn, in
/// either of its forms.
const CODEX_USAGE_LIMIT: &str = "codex_usage_limit";

#[cfg(test)]
mod tests {
    use super::{composer, CodexScreen};
    use crate::platform::names::PathStyle;
    use crate::session::screen::ScreenReader;

    /// The footer's directory is the agent's text: an absolute Unix path or one from the home
    /// directory (`~`, `~/…`) ends the composer on any host, in a footer of one row or two and
    /// followed by the thread's name; a Windows one only where the host's paths are Windows ones.
    #[test]
    fn codex_s_footer_ends_the_composer_in_the_shapes_of_the_host() {
        let hints = "  ? for shortcuts                ⚠ 2 warnings · f2 to view";
        let one_row = |directory: &str| format!("› draft\n\n  probe default · {directory}\n");
        let two_rows =
            |directory: &str| format!("› draft\n\n  probe default · {directory}\n{hints}\n");
        for style in [PathStyle::Unix, PathStyle::Windows] {
            for directory in ["/tmp/project", "~/project", "~"] {
                assert!(
                    composer(&one_row(directory), style).is_some(),
                    "{directory}"
                );
                assert!(
                    composer(&two_rows(directory), style).is_some(),
                    "{directory}"
                );
                let named = format!("{directory} · Say hi");
                assert!(composer(&one_row(&named), style).is_some(), "{named}");
                assert!(composer(&two_rows(&named), style).is_some(), "{named}");
            }
        }
        for directory in ["~\\project", "C:\\project", "\\\\host\\share"] {
            assert!(composer(&one_row(directory), PathStyle::Windows).is_some());
            assert!(composer(&one_row(directory), PathStyle::Unix).is_none());
            assert!(composer(&two_rows(directory), PathStyle::Windows).is_some());
            assert!(composer(&two_rows(directory), PathStyle::Unix).is_none());
        }
        let named = "› draft\n\n  probe default · ~\\project · Say hi\n";
        assert!(composer(named, PathStyle::Windows).is_some());
        assert!(composer(named, PathStyle::Unix).is_none());
        for screen in [
            "› draft\n\n  probe default · project\n",
            "› draft\n\n  probe default · ~project\n",
            "› draft\n\n  probe default · /tmp/project\n  more of the draft\n",
            "› draft\n\n  ? for shortcuts\n",
            "› draft\n  probe default · /tmp/project\n  ? for shortcuts\n",
        ] {
            // A real screen runs to the terminal's width, which tells a wrapped line from a row
            // that merely sits under another.
            let screen = padded_to(screen, 80);
            for style in [PathStyle::Unix, PathStyle::Windows] {
                assert!(composer(&screen, style).is_none(), "{screen:?}");
            }
        }
    }

    #[test]
    fn terminal_images_keep_their_positions_and_only_trailing_text_needs_the_completion_guard() {
        use crate::protocol::AgentId;
        use crate::session::term::{terminal_pieces, Piece};

        let first = Piece::Text("use @first".to_string());
        let image = Piece::Image("/pasted/a.png".to_string());
        let last = Piece::Text(" with @second".to_string());
        assert_eq!(
            terminal_pieces(AgentId::CODEX, &[first.clone(), image.clone(), last]),
            [first, image, Piece::Text(" with @second ".to_string())]
        );
    }

    /// The Codex 0.167.1 rows with `[Image #n]` in the composer, and the slash popup
    /// (`testdata/codex-interaction-captures.md`).
    #[test]
    fn codex_s_image_placeholders_are_counted() {
        let text = include_str!("../../../testdata/codex_interaction_images.txt");
        let rows = composer(text, PathStyle::Unix).unwrap().join("\n");
        assert_eq!(rows, "[Image #1] [Image #2]  compare these two");
        assert_eq!(CodexScreen.image_placeholders(&rows), 2);
        assert_eq!(
            CodexScreen.image_placeholders("[Image #] [Image #x] text"),
            0
        );
        assert_eq!(CodexScreen.image_placeholders("no images"), 0);
    }

    #[test]
    fn codex_s_highlighted_slash_completion_is_read() {
        let partial = include_str!("../../../testdata/codex_interaction_slash_partial.txt");
        assert_eq!(
            CodexScreen.command_completion(partial).as_deref(),
            Some("status")
        );
        let bare = include_str!("../../../testdata/codex_interaction_slash_bare.txt");
        assert_eq!(
            CodexScreen.command_completion(bare).as_deref(),
            Some("model")
        );
        // No popup: the composer back after `/status` ran, and a past message in the rows above.
        let none = include_str!("../../../testdata/codex_interaction_slash_none.txt");
        assert_eq!(CodexScreen.command_completion(none), None);
    }

    /// The screen the composer's readers are given has faint cells blanked
    /// (`ScreenReader::command_completion`), which Codex's popup draws its descriptions of the
    /// entries not highlighted in (`testdata/codex-interaction-captures.md`).
    #[test]
    fn codex_s_slash_completion_is_read_with_faint_cells_blanked() {
        let replay = |capture: &[u8]| {
            let mut screen = crate::terminal::snapshot::TerminalSnapshot::new(40, 120);
            screen.process(capture);
            screen.visible_text_undimmed()
        };
        let typed = replay(include_bytes!(
            "../../../testdata/codex_interaction_slash_status.bin"
        ));
        assert!(typed.contains("/statusline"), "{typed}");
        assert_eq!(
            CodexScreen.command_completion(&typed).as_deref(),
            Some("status")
        );
        let run = replay(include_bytes!(
            "../../../testdata/codex_interaction_slash_none.bin"
        ));
        assert_eq!(CodexScreen.command_completion(&run), None);
    }

    /// The inbox console host's captures of Codex 0.166.0 (`testdata/conhost-captures.md`): the
    /// composer is read where the host's paths are Windows ones, before the first turn and after
    /// it, when the footer's model row ends with the thread's name.
    #[test]
    fn codex_s_composer_reads_through_the_inbox_console_host_s_repaint() {
        for (capture, draft) in [
            (
                &include_bytes!("../../../testdata/conhost_codex_fresh_empty.bin")[..],
                "",
            ),
            (
                include_bytes!("../../../testdata/conhost_codex_fresh_draft.bin"),
                "say hi in two words",
            ),
            (
                include_bytes!("../../../testdata/conhost_codex_turn_finished.bin"),
                "",
            ),
            (
                include_bytes!("../../../testdata/conhost_codex_interrupted.bin"),
                "",
            ),
        ] {
            let mut screen = crate::terminal::snapshot::TerminalSnapshot::new(40, 120);
            screen.process(capture);
            let rows = composer(&screen.visible_text_undimmed(), PathStyle::Windows)
                .unwrap_or_else(|| panic!("a composer in\n{}", screen.visible_text()));
            let text = rows.join("\n");
            assert_eq!(text.trim_start_matches('›').trim(), draft, "{rows:?}");
        }
    }

    /// Codex 0.166.0's default two-row footer as a macOS terminal recorded it at 120 and at 44
    /// columns (`testdata/codex-composer.md`): the empty composer after the folder-trust screen,
    /// then the same screen once `draft line one` is typed.
    #[test]
    fn codex_s_two_row_footer_is_read_from_a_macos_recording() {
        for (capture, columns, empty_at) in [
            (
                &include_bytes!("../../../testdata/codex_0166_macos_120x40.bin")[..],
                120,
                12769,
            ),
            (
                include_bytes!("../../../testdata/codex_0166_macos_44x40.bin"),
                44,
                6009,
            ),
        ] {
            for (bytes, draft) in [(&capture[..empty_at], ""), (capture, "draft line one")] {
                let mut screen = crate::terminal::snapshot::TerminalSnapshot::new(40, columns);
                screen.process(bytes);
                let rows = composer(&screen.visible_text_undimmed(), PathStyle::Unix)
                    .unwrap_or_else(|| panic!("a composer in\n{}", screen.visible_text()));
                assert_eq!(rows, [draft], "{columns}");
            }
        }
    }

    /// Codex 0.167.1 with its transcript scrolled back by the mouse wheel
    /// (`testdata/codex-composer.md`, section "The transcript scrolled back"), with the warnings
    /// Codex shows under command-line overrides and without them, wide and narrow: each capture
    /// is read at an idle composer, scrolled back at an empty composer, with a draft of one row
    /// and of two, then back at the bottom. Without the badge above the composer, the
    /// scrolled-back hints give no composer.
    #[test]
    fn codex_s_composer_is_read_with_its_transcript_scrolled_back() {
        let one = "draft line one";
        let two = "draft line one\ndraft line two";
        for (capture, columns, marks) in [
            (
                &include_bytes!("../../../testdata/codex_0167_scrolled_120x40.bin")[..],
                120,
                [10924, 12431, 12601, 13157],
            ),
            (
                include_bytes!("../../../testdata/codex_0167_scrolled_36x40.bin"),
                36,
                [7873, 9259, 9394, 9857],
            ),
            (
                include_bytes!("../../../testdata/codex_0167_scrolled_no_warnings_120x40.bin"),
                120,
                [11212, 12762, 12906, 13436],
            ),
            (
                include_bytes!("../../../testdata/codex_0167_scrolled_no_warnings_28x40.bin"),
                28,
                [8316, 9637, 9781, 10251],
            ),
        ] {
            let [idle, scrolled, drafted, two_rows] = marks;
            for (end, draft, scrolled_back) in [
                (idle, "", false),
                (scrolled, "", true),
                (drafted, one, true),
                (two_rows, two, true),
                (capture.len(), two, false),
            ] {
                let mut screen = crate::terminal::snapshot::TerminalSnapshot::new(40, columns);
                screen.process(&capture[..end]);
                let text = screen.visible_text_undimmed();
                let rows = composer(&text, PathStyle::Unix)
                    .unwrap_or_else(|| panic!("a composer at {end} in\n{text}"));
                assert_eq!(rows.join("\n"), draft, "{columns} at {end}");
                let badge = text
                    .lines()
                    .filter(|row| row.trim() == super::BACK_TO_BOTTOM)
                    .count();
                assert_eq!(badge, usize::from(scrolled_back), "{text}");
                let unbadged = text
                    .lines()
                    .map(|row| {
                        if row.trim() == super::BACK_TO_BOTTOM {
                            ""
                        } else {
                            row
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                assert_eq!(
                    composer(&unbadged, PathStyle::Unix).is_some(),
                    !scrolled_back,
                    "{unbadged}"
                );
            }
        }
    }

    /// The hints of a scrolled-back transcript, as the reader is given them (`latest` blanked, or
    /// still drawn), whole or clipped, alone or with the warnings at the right, give a composer
    /// only where the badge is the second row above its first, a blank row between; with no badge,
    /// with it further up, directly above or with anything but a blank row under it, they give
    /// none (`testdata/codex-composer.md`, section "The transcript scrolled back").
    #[test]
    fn the_scrolled_back_hints_are_read_only_under_the_badge_two_rows_above_the_composer() {
        let status = "  GPT-6.1-Sol default · ~/project";
        let badge = format!("{:^60}", super::BACK_TO_BOTTOM);
        let badge = badge.as_str();
        let hints = [
            "  enter/esc latest · ? shortcuts",
            "  enter/esc        · ? shortcuts",
            "  enter/esc        · ? shortcuts           ⚠ 1 · f2",
            "  enter/esc latest",
            "  enter/esc        ",
            "  enter/es",
            "  esc latest",
            "  esc",
        ];
        for hint in hints {
            let under = |above: &[&str]| {
                let above = above.join("\n");
                format!("older output\n{above}\n› draft\n\n{status}\n{hint}\n")
            };
            let screen = under(&[badge, ""]);
            let rows = composer(&screen, PathStyle::Unix)
                .unwrap_or_else(|| panic!("a composer under the badge: {screen}"));
            assert_eq!(rows, ["draft"], "{screen}");
            for (what, above) in [
                ("no badge", vec!["", ""]),
                ("the badge a row further up", vec![badge, "", ""]),
                ("the badge directly above", vec![badge]),
                ("text between", vec![badge, "  some output"]),
            ] {
                let screen = under(&above);
                assert!(
                    composer(&screen, PathStyle::Unix).is_none(),
                    "{what}: {screen}"
                );
            }
        }
    }

    /// `text` cut with `…` to `room` columns, as Codex 0.166.0 cuts its status line
    /// (`truncate_line_with_ellipsis_if_overflow`).
    fn ellipsized(text: &str, room: usize) -> String {
        if text.chars().count() <= room {
            return text.to_string();
        }
        let kept: String = text.chars().take(room.saturating_sub(1)).collect();
        format!("{kept}…")
    }

    /// `text` clipped to `room` columns, as the paragraph Codex 0.166.0 draws a hint in clips it.
    fn clipped(text: &str, room: usize) -> String {
        text.chars().take(room).collect()
    }

    /// A footer row `width` columns wide: `left` after the two-column indent, and `right` ending
    /// `pad` columns before the edge: one for the warnings (`warning_notice_layout`), two for
    /// the context and the status line's labels (`render_context_right`).
    fn laid_out(width: usize, left: &str, right: &str, pad: usize) -> String {
        let left = format!("  {left}");
        if right.is_empty() {
            return left;
        }
        let at = width - right.chars().count() - pad;
        assert!(left.chars().count() < at, "{left:?} runs into {right:?}");
        format!("{left:<at$}{right}")
    }

    /// `count` warnings, none for none, at the right of a footer `width` columns wide
    /// (`warning_notice_layout`): in full where they take at most half the row, the count and its
    /// key otherwise.
    fn warnings(width: usize, count: usize) -> String {
        if count == 0 {
            return String::new();
        }
        let available = width - 3;
        let budget = (available / 2).max(14).min(available);
        let full = format!("⚠ {count} warnings · f2 to view");
        if full.chars().count() <= budget {
            full
        } else {
            format!("⚠ {count} · f2")
        }
    }

    /// The room a footer row `width` columns wide leaves its left part, after the indent and
    /// before the warnings, if any, and the two columns kept clear of them.
    fn room(width: usize, warning: &str) -> usize {
        match warning.chars().count() {
            0 => width - 2,
            taken => (width - 2).saturating_sub(taken + 3),
        }
    }

    /// The two rows Codex 0.166.0 draws below its composer where it owns the screen
    /// (`chat_composer/status_surface.rs`, `render_with_options`): the status line, cut to the
    /// row, and the hint, clipped before the `warned` warnings.
    fn two_row_footer(width: usize, status: &str, hint: &str, warned: usize) -> String {
        let warning = warnings(width, warned);
        let status = format!("  {}", ellipsized(status, width - 2));
        let hint = laid_out(width, &clipped(hint, room(width, &warning)), &warning, 1);
        format!("{status}\n{hint}")
    }

    /// The one row Codex 0.166.0 draws below its composer in the terminal's own scrollback at a
    /// passive composer: the status line, cut before the `warned` warnings.
    fn status_row(width: usize, status: &str, warned: usize) -> String {
        let warning = warnings(width, warned);
        laid_out(
            width,
            &ellipsized(status, room(width, &warning)),
            &warning,
            1,
        )
    }

    /// The one row Codex 0.166.0 draws there while a turn runs and the composer holds a draft
    /// (`single_line_footer_layout`): the queue hint, shortened, then without the context.
    fn queue_row(width: usize, context: &str) -> String {
        let fits_beside = |hint: &str| 2 + hint.len() < width - context.len() - 2;
        match ["tab to queue message", "tab to queue"]
            .into_iter()
            .find(|hint| fits_beside(hint))
        {
            Some(hint) => laid_out(width, hint, context, 2),
            None if width >= 22 => "  tab to queue message".to_string(),
            None => "  tab to queue".to_string(),
        }
    }

    /// The layouts above give Codex 0.166.0's own snapshots of them.
    #[test]
    fn codex_s_footer_layouts_match_its_snapshots() {
        // `footer_collapse_queue_*` (`bottom_pane/snapshots/`), at their widths.
        for (width, snapshot) in [
            (120, "  tab to queue message                                                                                98% context left"),
            (50, "  tab to queue message          98% context left"),
            (40, "  tab to queue        98% context left"),
            (30, "  tab to queue message"),
            (20, "  tab to queue"),
        ] {
            assert_eq!(queue_row(width, "98% context left"), snapshot, "{width}");
        }
        // `warning_notice_styles` (`chat_composer/snapshots/`), 80 columns, a draft.
        assert_eq!(
            two_row_footer(80, "MODEL · ~/project", "", 3),
            "  MODEL · ~/project\n                                                      ⚠ 3 warnings · f2 to view"
        );
    }

    /// The footer of two rows Codex 0.166.0 draws where it owns the screen, read on either host,
    /// with a directory of its kind, at every width that leaves the model whole: the shortcuts
    /// hint or the queue hint, clipped; the warnings in full or as their count; the status line
    /// whole or cut, or the model alone, as the inbox console host was seen drawing it.
    #[test]
    fn codex_s_two_row_footer_is_read_at_every_width() {
        for (style, directory) in [
            (PathStyle::Windows, "~\\code\\codex-trust"),
            (PathStyle::Unix, "~/code/codex-trust"),
        ] {
            two_row_footer_is_read_at_every_width(style, directory);
        }
        // The VM's captures: the queue hint below the model row, and the narrow row's warnings.
        for footer in [
            "  GPT-6.1-Sol default · ~\\code\\codex-trust\n  tab to queue message",
            "  GPT-6.1-Sol default\n  ? for shortcuts                 ⚠ 2 · f2",
        ] {
            let screen = format!("› draft\n\n{footer}\n");
            assert!(composer(&screen, PathStyle::Windows).is_some(), "{screen}");
        }
    }

    /// The two-row footer read where the host's paths are `style` ones, with `directory` on its
    /// status line, at every width, hint and warnings count above.
    fn two_row_footer_is_read_at_every_width(style: PathStyle, directory: &str) {
        let status = format!("GPT-6.1-Sol default · {directory}");
        let named = format!("{status} · Say hi");
        for width in [120, 80, 52, 44, 30, 24, 16] {
            for status in [&status, &named, "GPT-6.1-Sol default"] {
                for (draft, hint, warned) in [
                    ("", "? for shortcuts", 2),
                    ("", "? for shortcuts", 0),
                    ("", "← for agents · ? for shortcuts", 2),
                    ("say hi in two words", "", 12),
                    ("say hi in two words", "tab to queue message", 0),
                ] {
                    let screen = format!(
                        "› {draft}\n\n{}\n",
                        two_row_footer(width, status, hint, warned)
                    );
                    let rows = composer(&screen, style)
                        .unwrap_or_else(|| panic!("a composer in\n{screen}"));
                    assert_eq!(rows.join("\n"), draft, "{screen}");
                }
            }
        }
    }

    /// The footer of one row Codex 0.166.0 draws in the terminal's own scrollback, read on any
    /// host at every width that leaves the model and its separator whole: the status line whole
    /// or cut, with the agents hint at an empty composer and the warnings in full or as their
    /// count; the queue hint with the context while a turn runs and the composer holds a draft.
    #[test]
    fn codex_s_one_row_footer_is_read_at_every_width() {
        for style in [PathStyle::Unix, PathStyle::Windows] {
            for width in [140, 80, 52, 44, 30] {
                for (draft, footer) in [
                    (
                        "",
                        status_row(width, "probe default · /tmp/project · ← for agents", 2),
                    ),
                    (
                        "",
                        status_row(width, "probe default · /tmp/project · ← for agents", 0),
                    ),
                    (
                        "draft",
                        status_row(width, "probe default · /tmp/project", 3),
                    ),
                    (
                        "draft",
                        status_row(width, "probe default · /tmp/project", 0),
                    ),
                    ("draft", queue_row(width, "100% context left")),
                    ("draft", queue_row(width, "1.2K used")),
                ] {
                    let screen = format!("› {draft}\n\n{footer}\n");
                    let rows = composer(&screen, style)
                        .unwrap_or_else(|| panic!("a composer in\n{screen}"));
                    assert_eq!(rows.join("\n"), draft, "{screen}");
                }
            }
            for footer in [
                // `footer_collapse_empty_*` and `footer_mode_hidden_while_typing`: no status line.
                "  ? for shortcuts                        100% context left",
                "       100% context left",
                // `footer_mode_esc_hint_*` and `footer_mode_ctrl_c_quit`.
                "  esc esc to edit previous message",
                "  esc again to edit previous message",
                "  ⌃c again to quit",
                "  ctrl+c again to quit",
                // An agents hint beside the context, with the shortcuts hint and without it.
                "  ← for agents · ? for shortcuts         100% context left",
                "  ← for agents                           100% context left",
                // The labels at the right of the status line (`status_line_right_indicator_line`).
                "  probe default · /tmp/project                       Plan mode (⇧tab to cycle)",
                "  probe default · /tmp/project                  Plan mode (shift+tab to cycle)",
                "  probe default · /tmp/project                                     IDE context",
                "  probe default · /tmp/project             Goal unmet (63.9K / 50K tokens)",
                "  probe default · /tmp/project · ← for agents    Goal achieved (12K tokens)",
                "  probe default · /tmp/pr… Goal paused (/goal resume) · IDE context",
                "  probe default · /tmp/project       Pursuing goal (12K / 50K)   ⚠ 2 warnings · f2 to view",
            ] {
                let screen = format!("› draft\n\n{footer}\n");
                assert!(composer(&screen, style).is_some(), "{screen}");
            }
        }
    }

    /// Shapes Codex does not draw, or draws only with keys or settings of the user's own, still
    /// hold delivery: no guess is made where a draft ends.
    #[test]
    fn codex_s_unknown_footers_give_no_composer() {
        for (style, directory) in [
            (PathStyle::Windows, "~\\code\\codex-trust"),
            (PathStyle::Unix, "~/code/codex-trust"),
        ] {
            unknown_two_row_footers_give_no_composer(style, directory);
        }
        for style in [PathStyle::Unix, PathStyle::Windows] {
            for footer in [
                // One row: the model alone, or cut before its separator.
                "  GPT-6.1-Sol default".to_string(),
                status_row(26, "probe default · /tmp/project", 2),
                // A status line of the user's own (`footer_status_line_with_active_agent_label`).
                "  Status line content · Robie [explorer]".to_string(),
                "  tab to queue message            ⚠ 2 · f2".to_string(),
                "  tab to queue message   Context 20% used".to_string(),
                "  tab to queue message   1000 used".to_string(),
                "  tab to queue message   1.K used".to_string(),
                "  tab to queue message   12X used".to_string(),
                "  tab to queue message   1000K used".to_string(),
                // Codex draws the shortcuts hint alone only while the context window is pending;
                // a row that may as well be the second of an unknown footer of two is not read.
                "  ? for shortcuts".to_string(),
            ] {
                let screen = format!("› draft\n\n{footer}\n");
                assert!(composer(&screen, style).is_none(), "{screen}");
            }
        }
    }

    /// Two-row footers Codex does not draw with its default keys, with `directory` on the status
    /// line, give no composer where the host's paths are `style` ones.
    fn unknown_two_row_footers_give_no_composer(style: PathStyle, directory: &str) {
        let two_rows =
            |hints: &str| format!("› draft\n\n  GPT-6.1-Sol default · {directory}\n{hints}\n");
        for screen in [
            // A hint of the transcript scrolled back that is not measured, and a measured one
            // without the badge above the composer.
            two_rows("  New activity"),
            two_rows("  esc"),
            // A remapped warnings key, or queue key.
            two_rows("  ? for shortcuts                 ⚠ 2 · f3"),
            two_rows("  ctrl+q to queue message"),
            // The queue hint is never drawn beside the warnings.
            two_rows("  tab to queue message            ⚠ 2 · f2"),
            // The model cut to one word.
            format!(
                "› draft\n\n{}\n",
                two_row_footer(12, "GPT-6.1-Sol default", "", 2)
            ),
        ] {
            let screen = padded_to(&screen, 80);
            assert!(composer(&screen, style).is_none(), "{screen}");
        }
    }

    /// A one-row footer cut inside a directory from the home directory is read on any host, and
    /// one cut inside a Windows directory where the host's paths are Windows ones, from wherever
    /// the cut leaves the directory's beginning.
    #[test]
    fn codex_s_one_row_footer_is_read_cut_inside_a_home_or_windows_directory() {
        for directory in ["~…", "~/co…"] {
            let screen = format!("› draft\n\n  GPT-6.1-Sol default · {directory}\n");
            for style in [PathStyle::Unix, PathStyle::Windows] {
                assert!(composer(&screen, style).is_some(), "{screen}");
            }
        }
        for directory in ["C:…", "C:\\Us…", "~\\co…", "\\…", "\\\\h…"] {
            let screen = format!("› draft\n\n  GPT-6.1-Sol default · {directory}\n");
            assert!(composer(&screen, PathStyle::Windows).is_some(), "{screen}");
            assert!(composer(&screen, PathStyle::Unix).is_none(), "{screen}");
        }
        for directory in ["project…", "C\\…", "~project…"] {
            let screen = format!("› draft\n\n  GPT-6.1-Sol default · {directory}\n");
            assert!(composer(&screen, PathStyle::Windows).is_none(), "{screen}");
        }
    }

    /// A draft whose first row is empty and whose last rows look like a footer, above a footer
    /// Codex left blank, is not read as an empty box: the first of two rows is only ever a status
    /// line, a model alone names a reasoning effort, and a hint clipped to fewer than three
    /// characters is no hint.
    #[test]
    fn codex_s_draft_that_looks_like_a_footer_is_not_an_empty_box() {
        for tail in [
            "  50% context left\n  ? for shortcuts",
            "  tab to queue message\n  esc",
            "  esc again to edit previous message\n  ? for shortcuts",
            "  hello world\n  ? for shortcuts",
            "  hello world\n  ?",
            "  hello world\n  ta",
        ] {
            let screen = format!("›\n\n{tail}\n\n\n\n");
            for style in [PathStyle::Unix, PathStyle::Windows] {
                assert_ne!(
                    composer(&screen, style).map(|rows| rows.join("\n")),
                    Some(String::new()),
                    "{screen}"
                );
            }
        }
    }

    /// `screen` with every row padded with blanks to `width` columns, as the terminal's snapshot
    /// gives a screen: each row runs to the terminal's edge.
    fn padded_to(screen: &str, width: usize) -> String {
        let mut padded = screen
            .lines()
            .map(|row| {
                assert!(
                    row.chars().count() <= width,
                    "{row:?} is wider than {width}"
                );
                format!("{row:<width$}")
            })
            .collect::<Vec<_>>()
            .join("\n");
        padded.push('\n');
        padded
    }

    /// The width the wrapped status lines below are laid out for.
    const WRAPPED_WIDTH: usize = 40;

    /// A screen `WRAPPED_WIDTH` columns wide: output, the composer's rows, its blank bottom row,
    /// then the `footer`'s rows.
    fn wrapped_screen(composer_rows: &[&str], footer: &[&str]) -> String {
        let mut rows = vec!["older output"];
        rows.extend(composer_rows);
        rows.push("");
        rows.extend(footer);
        padded_to(&rows.join("\n"), WRAPPED_WIDTH)
    }

    /// The status line `GPT-6.1-Sol default · /tmp/project/workspace/sub · Say hi there friends ok
    /// let us see what happens next time around here` as Codex 0.175.0 wraps it in a terminal
    /// `WRAPPED_WIDTH` columns wide, from its first row to the `rows`th.
    fn wrapped_status(rows: usize) -> Vec<&'static str> {
        [
            "  GPT-6.1-Sol default ·",
            "  /tmp/project/workspace/sub · Say hi",
            "  there friends ok let us see what",
            "  happens next time around here",
            "  wonderfully",
        ][..rows]
            .to_vec()
    }

    /// Codex 0.175.0's captures of its status line wrapped (`testdata/codex-composer.md`, section
    /// "The status line wrapped"), at the offsets the section gives: the composer is read at the
    /// empty composer, with the draft, and with `/sta` typed above the slash commands it lists.
    #[test]
    fn codex_s_wrapped_status_line_is_read_from_its_recordings() {
        for (capture, columns, marks) in [
            (
                &include_bytes!("../../../testdata/codex_0175_120x40.bin")[..],
                120,
                &[(7393, ""), (7783, "draft line one"), (11666, "/sta")][..],
            ),
            (
                include_bytes!("../../../testdata/codex_0175_wrapped_36x40.bin"),
                36,
                &[(3266, ""), (3418, "draft line one"), (4129, "/sta")],
            ),
            (
                include_bytes!("../../../testdata/codex_0175_spaces_36x40.bin"),
                36,
                &[(3172, ""), (3324, "draft line one")],
            ),
            (
                include_bytes!("../../../testdata/codex_0175_spaces_24x40.bin"),
                24,
                &[(2974, ""), (3164, "draft line one")],
            ),
        ] {
            for &(end, draft) in marks {
                let mut screen = crate::terminal::snapshot::TerminalSnapshot::new(40, columns);
                screen.process(&capture[..end]);
                let text = screen.visible_text_undimmed();
                let rows = composer(&text, PathStyle::Unix)
                    .unwrap_or_else(|| panic!("a composer at {end} in {columns} columns\n{text}"));
                assert_eq!(rows, [draft], "{columns} at {end}\n{text}");
            }
        }
    }

    /// A status line wrapped onto two, three and four rows, broken at a blank or inside a word,
    /// or cut with `…` on its last row, ends the composer on its own where a draft is typed, and
    /// above a hints row at an empty composer, whose warnings may sit at its right.
    #[test]
    fn a_wrapped_status_line_ends_the_composer_on_two_to_four_rows() {
        let warned = laid_out(
            WRAPPED_WIDTH,
            "? for shortcuts",
            &warnings(WRAPPED_WIDTH, 2),
            1,
        );
        let queue = "  tab to queue message";
        for (what, status) in [
            ("two rows, broken at a blank", wrapped_status(2)),
            ("three rows", wrapped_status(3)),
            ("four rows", wrapped_status(4)),
            (
                "two rows, broken inside a word",
                vec![
                    "  GPT-6.1-Sol default · /tmp/project/",
                    "  subdirectory-name",
                ],
            ),
            (
                "two rows, cut with an ellipsis",
                vec![
                    "  GPT-6.1-Sol default · /tmp/project/",
                    "  workspace/subdirectory/anoth…",
                ],
            ),
            (
                "three rows, cut with an ellipsis",
                vec![
                    "  GPT-6.1-Sol default ·",
                    "  /tmp/project/workspace/sub · Say hi",
                    "  there fri…",
                ],
            ),
            (
                "the agents hint broken from its arrow",
                vec!["  GPT-6.1-Sol default · /tmp/project · ←", "  for agents"],
            ),
        ] {
            for style in [PathStyle::Unix, PathStyle::Windows] {
                let screen = wrapped_screen(&["› draft"], &status);
                let rows = composer(&screen, style)
                    .unwrap_or_else(|| panic!("{what}: a composer in\n{screen}"));
                assert_eq!(rows, ["draft"], "{what}\n{screen}");
                let screen = wrapped_screen(&["› draft", "  more"], &status);
                let rows = composer(&screen, style)
                    .unwrap_or_else(|| panic!("{what}: a composer in\n{screen}"));
                assert_eq!(rows, ["draft", "more"], "{what}\n{screen}");
                if what.starts_with("the agents hint") {
                    continue;
                }
                for hints in [
                    "  ? for shortcuts",
                    "  ← for agents",
                    "  ← for agents · ? for shortcuts",
                    warned.as_str(),
                    queue,
                ] {
                    let mut footer = status.clone();
                    footer.push(hints);
                    if footer.len() > super::FOOTER_ROWS_MAX {
                        continue;
                    }
                    let screen = wrapped_screen(&["›"], &footer);
                    let rows = composer(&screen, style)
                        .unwrap_or_else(|| panic!("{what}, {hints:?}: a composer in\n{screen}"));
                    assert_eq!(rows, [""], "{what}, {hints:?}\n{screen}");
                }
            }
        }
    }

    /// A status line of `rows` rows (at least two), wrapped as `wrapped_status` is, with filler
    /// rows each too long to take the next row's first word.
    fn long_wrapped_status(rows: usize) -> Vec<&'static str> {
        let mut status = wrapped_status(2);
        status.resize(rows, "  wonderfully wonderfully wonderful");
        status
    }

    /// A wrapped status line longer than the four rows Codex 0.175.0 draws it on is read all the
    /// same, so that a later version may draw it longer.
    #[test]
    fn a_wrapped_status_line_longer_than_codex_draws_it_is_read() {
        let five = wrapped_screen(&["› draft"], &wrapped_status(5));
        assert_eq!(
            composer(&five, PathStyle::Unix),
            Some(vec!["draft".to_string()]),
            "{five}"
        );
        let most = super::FOOTER_ROWS_MAX;
        for (composer_rows, hints) in [
            (vec!["› draft"], None),
            (vec!["›"], Some("  ? for shortcuts")),
        ] {
            let draft = if hints.is_some() { "" } else { "draft" };
            let mut footer = long_wrapped_status(most - usize::from(hints.is_some()));
            footer.extend(hints);
            let screen = wrapped_screen(&composer_rows, &footer);
            assert_eq!(
                composer(&screen, PathStyle::Unix),
                Some(vec![draft.to_string()]),
                "{screen}"
            );
        }
    }

    /// The screen the terminal snapshot gives for `rows` drawn from the top of a 40-column
    /// terminal: wide characters take two columns, so a padded row holding some has fewer
    /// characters than columns.
    fn drawn_in_a_terminal(rows: &[&str]) -> String {
        let mut screen = crate::terminal::snapshot::TerminalSnapshot::new(40, WRAPPED_WIDTH as u16);
        screen.process(format!("\x1b[2J\x1b[H{}", rows.join("\r\n")).as_bytes());
        screen.visible_text_undimmed()
    }

    /// A wrapped status line whose directory or thread name holds wide characters is broken where
    /// its next word does not fit in columns, which a count of characters would have taken for a
    /// fit; a row that fits in columns is no wrapped line.
    #[test]
    fn a_wrapped_status_line_with_wide_characters_is_measured_in_columns() {
        let in_directory = ["  GPT-6.1-Sol default · /Users/me/", "  项目/很长 · Say hi"];
        let in_thread = ["  GPT-6.1-Sol default · /tmp/xyz ·", "  很长目录名"];
        for footer in [in_directory, in_thread] {
            let rows = ["older output", "› draft", "", footer[0], footer[1]];
            let screen = drawn_in_a_terminal(&rows);
            // The first row is 34 columns and 34 characters. The next word is 5 characters
            // (`项目/很长`, 9 columns; `很长目录名`, 10): 34 + 1 + 5 = 40 characters, which fit,
            // but 44 and 45 columns, which do not.
            assert!(
                screen
                    .lines()
                    .any(|row| row.chars().count() < WRAPPED_WIDTH),
                "the snapshot leaves a wide character's spacer out: {screen}"
            );
            assert_eq!(
                composer(&screen, PathStyle::Unix),
                Some(vec!["draft".to_string()]),
                "{screen}"
            );
            let hinted = [
                "older output",
                "›",
                "",
                footer[0],
                footer[1],
                "  ? for shortcuts",
            ];
            let screen = drawn_in_a_terminal(&hinted);
            assert_eq!(
                composer(&screen, PathStyle::Unix),
                Some(vec![String::new()]),
                "{screen}"
            );
        }
        for footer in [
            // The next word fits in columns. Beside the first case's 23-column first row, `项目`
            // (4 columns) takes 23 + 1 + 4 = 28; beside the second's 34 columns, `项目x`
            // (5 columns) takes 34 + 1 + 5 = 40, exactly the width.
            ["  GPT-6.1-Sol default ·", "  项目"],
            ["  GPT-6.1-Sol default · /Users/me/", "  项目x · Say hi"],
        ] {
            let rows = ["older output", "› draft", "", footer[0], footer[1]];
            let screen = drawn_in_a_terminal(&rows);
            assert!(composer(&screen, PathStyle::Unix).is_none(), "{screen}");
        }
    }

    /// `rows`, with a rule of `─` from the first column above and below the composer, and no
    /// blank row between the lower rule and the footer, as Codex 0.175.0 draws it where the
    /// terminal does not answer its colour queries.
    fn ruled_screen(composer_rows: &[&str], footer: &[&str]) -> String {
        let rule = "─".repeat(WRAPPED_WIDTH);
        let mut rows = vec!["older output", rule.as_str()];
        rows.extend(composer_rows);
        rows.push(rule.as_str());
        rows.extend(footer);
        padded_to(&rows.join("\n"), WRAPPED_WIDTH)
    }

    /// Codex 0.175.0's captures with the composer between rules (`testdata/codex-composer.md`,
    /// section "The status line wrapped"): empty, with a draft of one row, and with one of two.
    #[test]
    fn codex_s_ruled_composer_is_read_from_its_recordings() {
        for (capture, columns, marks) in [
            (
                &include_bytes!("../../../testdata/codex_0175_ruled_120x40.bin")[..],
                120,
                [6972, 7416, 10021],
            ),
            (
                include_bytes!("../../../testdata/codex_0175_ruled_36x40.bin"),
                36,
                [3369, 3605, 4238],
            ),
        ] {
            for (end, draft) in marks.into_iter().zip([
                vec![""],
                vec!["draft line one"],
                vec!["draft line one", "draft line two"],
            ]) {
                let mut screen = crate::terminal::snapshot::TerminalSnapshot::new(40, columns);
                screen.process(&capture[..end]);
                let text = screen.visible_text_undimmed();
                let rows = composer(&text, PathStyle::Unix)
                    .unwrap_or_else(|| panic!("a composer at {end} in {columns} columns\n{text}"));
                assert_eq!(rows, draft, "{columns} at {end}\n{text}");
            }
        }
    }

    /// A composer between rules is read above a footer of one row, of two and of a wrapped status
    /// line, with a draft of one row or two and at an empty composer.
    #[test]
    fn a_composer_between_rules_is_read_above_every_footer_shape() {
        let wrapped = wrapped_status(3);
        let mut wrapped_hints = wrapped.clone();
        wrapped_hints.push("  ? for shortcuts");
        for (what, footer, empty) in [
            ("one row", vec!["  GPT-6.1-Sol default · /tmp/x"], false),
            (
                "two rows",
                vec!["  GPT-6.1-Sol default · /tmp/x", "  ? for shortcuts"],
                true,
            ),
            ("wrapped", wrapped, false),
            ("wrapped with hints", wrapped_hints, true),
        ] {
            for (composer_rows, expected) in [
                (vec!["› draft"], vec!["draft"]),
                (vec!["› draft", "  more"], vec!["draft", "more"]),
                (vec!["›"], vec![""]),
            ] {
                if expected == [""] && !empty {
                    continue;
                }
                let screen = ruled_screen(&composer_rows, &footer);
                assert_eq!(
                    composer(&screen, PathStyle::Unix),
                    Some(expected.iter().map(|row| row.to_string()).collect()),
                    "{what}\n{screen}"
                );
            }
        }
    }

    /// A rule is a separator only from the screen's first column: a draft row of `─` is indented
    /// like the others, so right above the footer, with no blank row, it is no separator; the same
    /// row from the first column is. A rule that is not the draft's last row stays draft text.
    #[test]
    fn a_rule_is_a_separator_only_from_the_first_column() {
        let footer = ["  GPT-6.1-Sol default · /tmp/x"];
        let indented = wrapped_screen(&["› draft", "  ────"], &[]);
        let indented = format!("{indented}{}", padded_to(footer[0], WRAPPED_WIDTH));
        assert!(composer(&indented, PathStyle::Unix).is_none(), "{indented}");
        let from_the_edge = indented.replace("  ────", "────");
        assert_eq!(
            composer(&from_the_edge, PathStyle::Unix),
            Some(vec!["draft".to_string()]),
            "{from_the_edge}"
        );
        for separator in ["", "─".repeat(WRAPPED_WIDTH).as_str()] {
            let screen = padded_to(
                &[
                    "older output",
                    "› draft",
                    "  ────",
                    "  more",
                    separator,
                    footer[0],
                ]
                .join("\n"),
                WRAPPED_WIDTH,
            );
            assert_eq!(
                composer(&screen, PathStyle::Unix),
                Some(vec![
                    "draft".to_string(),
                    "────".to_string(),
                    "more".to_string()
                ]),
                "{screen}"
            );
        }
    }

    /// A break between two rows counts only where the next word would not have fitted on the row
    /// above: a short status line with a row under it is not a wrapped line, however the two read
    /// joined.
    #[test]
    fn a_row_that_would_have_fitted_above_is_not_a_wrapped_status_line() {
        for footer in [
            vec!["  GPT-6.1-Sol default ·", "  /tmp/project"],
            vec!["  GPT-6.1-Sol default · /tmp/x", "  more of the draft"],
            vec![
                "  GPT-6.1-Sol default ·",
                "  /tmp/project/workspace · Say",
                "  hi",
            ],
        ] {
            for composer_rows in [vec!["› draft"], vec!["› draft", "  more"]] {
                let screen = wrapped_screen(&composer_rows, &footer);
                assert!(composer(&screen, PathStyle::Unix).is_none(), "{screen}");
            }
            let mut with_hints = footer.clone();
            with_hints.push("  ? for shortcuts");
            let screen = wrapped_screen(&["›"], &with_hints);
            assert!(composer(&screen, PathStyle::Unix).is_none(), "{screen}");
        }
    }

    /// Rows that no status line makes up, even where each is broken as a wrapped line would be,
    /// give no composer.
    #[test]
    fn rows_that_are_no_status_line_give_no_composer() {
        for footer in [
            // No model, directory or separator in any of them.
            vec![
                "  one two three four five six seven",
                "  eight nine ten eleven twelve",
                "  thirteen",
            ],
            // A row in the middle that no footer shows.
            vec![
                "  GPT-6.1-Sol default · /tmp/project/",
                "  ⚠⚠⚠ unrelated warning",
                "  extraordinarily-long-path",
            ],
            // The directory is not one.
            vec![
                "  GPT-6.1-Sol default · project-with-a-",
                "  long-directory-name",
            ],
        ] {
            let screen = wrapped_screen(&["› draft"], &footer);
            assert!(composer(&screen, PathStyle::Unix).is_none(), "{screen}");
        }
    }

    /// The Windows directory of a wrapped status line is read only where the host's paths are
    /// Windows ones.
    #[test]
    fn a_wrapped_windows_directory_is_read_only_on_a_windows_host() {
        for footer in [
            vec![
                "  GPT-6.1-Sol default · ~\\code\\codex-",
                "  trust\\deeper\\dir",
            ],
            vec![
                "  GPT-6.1-Sol default · C:\\Users\\",
                "  someone\\project-directory",
            ],
        ] {
            let screen = wrapped_screen(&["› draft"], &footer);
            assert_eq!(
                composer(&screen, PathStyle::Windows),
                Some(vec!["draft".to_string()]),
                "{screen}"
            );
            assert!(composer(&screen, PathStyle::Unix).is_none(), "{screen}");
        }
    }

    /// Hints that are not Codex's, below a wrapped status line, give no composer: nothing says
    /// where the draft ends.
    #[test]
    fn a_wrapped_status_line_above_unknown_hints_gives_no_composer() {
        let two = ["  GPT-6.1-Sol default ·", "  /tmp/project/workspace"];
        let remapped = format!("{:<27}{}", "  ? for shortcuts", "⚠ 2 · f3");
        for hints in [
            "  New activity",
            "  ctrl+q to queue message",
            "  tab to queue message  ⚠ 2 · f2",
            remapped.as_str(),
        ] {
            let mut footer = two.to_vec();
            footer.push(hints);
            for composer_rows in [vec!["› draft"], vec!["›"]] {
                let screen = wrapped_screen(&composer_rows, &footer);
                assert!(composer(&screen, PathStyle::Unix).is_none(), "{screen}");
            }
        }
    }

    /// The hints of a scrolled-back transcript below a wrapped status line give a composer only
    /// under the badge, as they do below a status line of one row.
    #[test]
    fn scrolled_back_hints_below_a_wrapped_status_line_need_the_badge() {
        let badge = format!("{:^WRAPPED_WIDTH$}", super::BACK_TO_BOTTOM);
        for (composer_rows, hints, draft) in [
            (vec!["› draft"], "  esc latest", "draft"),
            (vec!["›"], "  enter/esc latest · ? shortcuts", ""),
            (vec!["›"], "  enter/esc        · ? shortcuts", ""),
        ] {
            let footer = ["  GPT-6.1-Sol default ·", "  /tmp/project/workspace", hints];
            let mut rows = vec!["older output", badge.as_str(), ""];
            rows.extend(&composer_rows);
            rows.push("");
            rows.extend(&footer);
            let badged = padded_to(&rows.join("\n"), WRAPPED_WIDTH);
            assert_eq!(
                composer(&badged, PathStyle::Unix),
                Some(vec![draft.to_string()]),
                "{badged}"
            );
            let bare = wrapped_screen(&composer_rows, &footer);
            assert!(composer(&bare, PathStyle::Unix).is_none(), "{bare}");
        }
    }
}
