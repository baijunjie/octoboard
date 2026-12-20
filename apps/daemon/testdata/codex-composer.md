# Codex composer captures and footer shapes

The first captures below were taken from Codex 0.163.0 in a 45-row, 140-column PTY, with an isolated configuration
directory, no initial task and a local model provider. Each binary capture contains all raw output from startup. The
footer shapes Codex 0.166.0's source gives are recorded after them.

- `codex_fresh_empty.bin`: ready at its first empty composer; the placeholder is faint.
- `codex_hooked_empty.bin`: empty after a submitted turn under command-line overrides and injected hooks; its footer includes warnings.
- `codex_fresh_draft.bin`: two pasted lines, `FRESH_DRAFT_ONE` and `FRESH_DRAFT_TWO`, without Enter.
- `codex_blank_first_draft.bin`: a draft with an empty first line and text on the following two lines.
- `codex_blank_first_no_status_draft.bin`: three empty leading rows and two text rows with `tui.status_line=[]`; the context and warnings footer remains.

These captures check the empty-composer gate before PTY message delivery.

The two captures below were taken from Codex 0.166.0 (`codex-cli 0.166.0`, the standalone install) on macOS in a
40-row PTY with `TERM=xterm-256color`, a scratch `HOME` and `CODEX_HOME` holding only the folder's trust entry and a
symlinked `auth.json`, in a git repository under `/private/tmp`, with no model request: Enter at the folder-trust
screen, then `draft line one` typed without Enter. Both show Codex's default two-row footer, the status line cut with
`…` inside its absolute directory, above `← for agents · ? for shortcuts`, which goes blank once the draft is typed.

- `codex_0166_macos_120x40.bin`: 120 columns; the first 12769 bytes end at the empty composer, the whole 12922 with
  the draft.
- `codex_0166_macos_44x40.bin`: 44 columns; the first 6009 bytes end at the empty composer, the whole 6162 with the
  draft.

The four captures below were taken from Codex 0.167.1 (`codex-cli 0.167.1`, the standalone install) on macOS in a
40-row PTY with `TERM=xterm-256color`, a scratch `HOME` and `CODEX_HOME` holding only the folder's trust entry and a
model provider at an unreachable local address, with no sign-in, in a git repository under `/private/tmp`, so no model
request could be made. The transcript was filled by running `!seq 1 30` twice, then scrolled back with two SGR mouse
wheel-up reports (`ESC [ < 64 ; 5 ; 5 M`; Codex turns on mouse reporting 1000, 1002, 1003 and 1006 and turns off
alternate scroll, 1007), and stays scrolled back while a draft is pasted. Each ends after fifteen wheel-down reports
back at the bottom. The offsets in each are where the transcript is filled at an idle composer, scrolled back at an
empty composer, with `draft line one` pasted, and with it replaced by `draft line one` and `draft line two` pasted as
two rows; the whole capture ends back at the bottom with those two rows.

- `codex_0167_scrolled_120x40.bin`: 120 columns, launched with `-c` overrides as Octoboard launches Codex, which give
  the warning `⚠ 1 warning · f2 to view` (running without the shared background server); 10924, 12431, 12601 and
  13157 bytes.
- `codex_0167_scrolled_36x40.bin`: the same at 36 columns, the warning as `⚠ 1 · f2`; 7873, 9259, 9394 and 9857 bytes.
- `codex_0167_scrolled_no_warnings_120x40.bin`: 120 columns without `-c` overrides and so without warnings; 11212,
  12762, 12906 and 13436 bytes.
- `codex_0167_scrolled_no_warnings_28x40.bin`: the same at 28 columns; 8316, 9637, 9781 and 10251 bytes.

`grok_user_prompt_submit.json` captures a Grok Build 1.0.70 `UserPromptSubmit` hook for a 181-line prompt.
Its `prompt` is plain text, with all 180 LF separators preserved.

`codex_user_prompt_submit.json` captures a Codex 0.163.0 `UserPromptSubmit` hook for a long multiline
paste under command-line configuration overrides. Its `prompt` trims leading and trailing whitespace
and preserves internal line breaks.

## The status line wrapped

The four captures below were taken from Codex 0.175.0 (`codex-cli 0.175.0`, the standalone install) on macOS in a
40-row PTY with `TERM=xterm-256color`, a scratch `CODEX_HOME` holding only the folders' trust entries and a model
provider at an unreachable local address, with no sign-in and no `-c` overrides, so without warnings, in git
repositories under `/private/tmp`. The PTY answered Codex's foreground and background colour queries (`OSC 10` and
`OSC 11`), as Octoboard's terminal does: Codex then draws the composer on a shaded block whose top and bottom rows read
blank, as 0.167.1's does. Where they go unanswered, Codex 0.175.0 draws a rule of `─` from the first column above and
below the composer instead, with no blank row between the lower rule and the footer; the reader takes such a rule as
it takes the blank row.

Codex 0.175.0 no longer cuts a status line too long for its row: it wraps it, breaking at a blank, which it drops, or
after a `/` inside a word whose rest does not fit in what is left of the row, and indents each row by two columns. The
footer takes at most four rows: at an empty composer the status line takes up to three, its last cut with `…`, above
the hints row; with a draft, where the hints row goes blank, it takes all four. The offsets in each are where the
composer is empty, and with `draft line one` typed; the first two also where `/sta` is typed, with the slash commands
listed above the composer.

- `codex_0175_120x40.bin`: 120 columns in `/private/tmp/codex-idle-capture`, the status line on one row; 7393, 7783 and
  11666 bytes (the whole capture).
- `codex_0175_wrapped_36x40.bin`: 36 columns, the same directory, the status line wrapped after `/private/tmp/` onto a
  second row; 3266, 3418 and 4129 bytes (the whole capture).
- `codex_0175_spaces_36x40.bin`: 36 columns in `/private/tmp/codex capture with spaces/inner`, wrapped at the blank
  after `codex`; 3172 and 3324 bytes, after which Codex is quit.
- `codex_0175_spaces_24x40.bin`: 24 columns in the same directory, wrapped after `/`, then at blanks: three rows cut
  with `…` above `← for agents` at the empty composer, four rows with the draft; 2974 and 3164 bytes, after which Codex
  is quit.
- `codex_0175_ruled_120x40.bin` and `codex_0175_ruled_36x40.bin`: 120 and 36 columns in
  `/private/tmp/codex-idle-capture`, with the colour queries unanswered, so the composer between rules, and launched
  with a `-c` override, which gives the warning `⚠ 1 warning · f2 to view` (`⚠ 1 · f2` at the empty composer at 36
  columns, where the status line wraps onto two rows); the composer empty, with `draft line one` typed, and with it
  replaced by `draft line one` and `draft line two` pasted as two rows, at 6972, 7416 and 10021 bytes and at 3369, 3605
  and 4238 bytes.

## Footer shapes from Codex 0.166.0's source

Read from the `rust-v0.166.0` tag of `openai/codex` (`codex-rs/tui/src`) and its insta snapshots, for the shapes the
captures above do not show. The composer reader (`src/adapter/codex/screen.rs`) takes them with Codex's default keys
and default status line items (`model-with-reasoning`, `current-dir`, `thread-name`; `chatwidget.rs`) on any host,
with an absolute or home-relative directory (`/…`, `~`, `~/…`) on any host and a Windows one only where the host's
paths are Windows ones. The queue hint under the status line and a thread's name on it are not captured on macOS.

- Two layouts. With the fullscreen transcript (`tui.fullscreen_transcript`, on by default, and the alternate screen),
  the footer is two rows: the status line, then a hint row (`chatwidget/rendering.rs` sets `separate_status_line`;
  `chat_composer/status_surface.rs`). In the terminal's own scrollback it is one row (the Codex 0.163.0 captures above).
- A status line wider than its row is cut at its end with `…` (`truncate_line_with_ellipsis_if_overflow`), so the
  thread's name goes first, then the directory, the separator and the model. No item is left out whole.
- The hint row holds `? for shortcuts` at an empty composer (`← for agents · ? for shortcuts` with agents to switch
  to), nothing at an idle draft, `tab to queue message` while a turn runs and the composer holds a draft, and
  `esc esc to edit previous message`, `esc again to edit previous message` or `ctrl+c again to quit` (`⌃c` on macOS,
  `^c` on Linux; Ctrl-D alike) for a moment after those keys (`bottom_pane/footer.rs`). The hint is clipped at the
  row's edge, not cut with `…`; the reader takes a clipped hint of at least three characters.
- The warnings stand at the right, one column from the edge, only in a passive footer (an empty composer, or a draft
  while no turn runs): `⚠ N warnings · f2 to view` (`⚠ 1 warning · …`) where that takes at most half the row, else
  `⚠ N · f2`, which happens under 53 columns (`chat_composer/warning_notice.rs`). The hint is clipped two columns
  before them.
- A one-row footer with no status line (configured off, or while a turn runs and the composer holds a draft) has the
  hint at the left and the context window left (`N% context left`, or `12K used` without a known window) at the right
  (`single_line_footer_layout`; snapshots `footer_collapse_queue_*`, `footer_collapse_empty_*`). As the row narrows,
  the queue hint is shortened to `tab to queue` beside the context; once even that does not fit, the context goes and
  the whole `tab to queue message` comes back, down to about 22 columns, below which only `tab to queue` is left. The
  shortcuts hint goes before the context.
- The collaboration mode (`Plan mode`, `Plan mode (⇧tab to cycle)` on macOS, `Plan mode (shift+tab to cycle)`
  elsewhere), the goal's status (`Pursuing goal`, `Goal paused (/goal resume)`, `Goal unmet (…)`, …) and
  `IDE context` stand right-aligned on the status line's row (`status_line_right_indicator_line`).
- Not footers: `1 background terminal running · /ps to view · /stop to close` and `esc to interrupt` are drawn above
  the composer (`unified_exec_footer.rs`, the status indicator).

The reader still gives no composer for:

- where the host's paths are Unix ones, a Windows directory (a drive, a UNC path, `~\…`);
- a remapped key, or a status line of the user's own;
- the vim mode indicator, or the collaboration mode on the left of a row without the status line;
- a flash or a hint override in the hint row, a hint of the transcript scrolled back other than those measured below
  (`New activity`), or one of those without the badge above the composer, the shortcut overlay, or history search;
- `? for shortcuts` alone on one row, which Codex draws only while the context window is pending, and which may as
  well be the second row of an unknown footer;
- a model cut to one word, or, on one row, a status line cut before the model's separator;
- a status line wrapped onto rows where the next row's first word would have fitted on the row above, or a footer of
  more than eight rows (Codex 0.175.0 draws at most four; the reader leaves room for more);
- the labels Codex sets at the right of its status line (the plan mode, a goal's state) on a wrapped line, which no
  capture shows.

## The transcript scrolled back

While its fullscreen transcript is scrolled back, Codex 0.167.1 draws `↓ Back to bottom · esc` centred two rows
above the composer's first row, a blank row between, keeps the status line, and draws in place of the hint:

- at an empty composer, `enter/esc latest · ? shortcuts`, with the warnings at the right as at the bottom; at 36
  columns beside `⚠ 1 · f2`, and at 28 without warnings, `enter/esc latest` alone;
- with a draft, `esc latest`.

`latest` is drawn faint, so the screen the reader is given shows `enter/esc        · ? shortcuts` and `esc`. The
reader takes these hints, whole or clipped to at least three characters, only with the badge two rows above the
composer's first row; a bare `esc` might otherwise be a key hint clipped short.

Measured alongside, on a resumed thread signed in, with no model request and no capture kept: Esc and Enter at an
empty composer go back to the bottom, the Esc leaving `esc again to edit previous message` as at an idle composer;
typing or pasting does not; Enter on a draft (`/diff`) submits it. The transcript's hint when output arrives while it
is scrolled back was not captured, since that needs a model turn.

Measured on 2026-12-18 on 0.167.1 set up as the four captures above (40 rows, 120 and 36 columns, no warnings, the
transcript filled with `!seq 1 30` twice and scrolled back with two wheel-up reports), with no model request and no
capture kept, since every screen took a shape the captures above already give; replaying each through the reader read
the box as drawn:

- Ctrl-U clears as at the bottom (under "Keys that clear the composer" in `docs/agent-cli-reference.md`): a line a
  press, at the start of a line the line break before it, so `draft line one` went in one press, two rows in three, and
  `[Image #1] [Image #2] compare these` in one. The transcript stays scrolled back, the badge in place, and once the box
  is empty the hint is the empty composer's again; at an empty composer a press does nothing.
- An image path pasted on its own as a bracketed paste shows as `[Image #<n>]` followed by a space, alone or after text
  (`look at [Image #1]`), and the transcript stays scrolled back under `esc latest`. A second path gave `[Image #2]`;
  after Ctrl-U had emptied the box, a path pasted again gave `[Image #1]`, so the images cleared are not counted.
- A box grown to two rows keeps the badge two rows above its first row, the transcript giving up a row. Esc with
  `[Image #1]` in the box went back to the bottom and kept it.
