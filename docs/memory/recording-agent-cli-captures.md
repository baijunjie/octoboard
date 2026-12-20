# Recording agent CLI captures

Rules for recording an agent CLI's output or screen as a committed fixture, or as the model of what Octoboard sees.

## Probe in a neutral directory so a capture holds no local path

A capture that becomes a committed test fixture must name no machine-local path (a home directory, an external volume, a
user name; `docs/standards/comments.md`, "Content"). Probe in a neutral directory (`/tmp/probe/...`) so what the agent
prints names only that, and where a capture already holds one, rewrite it consistently, together with any test that
asserts on it.

## Record an agent's screen in a PTY that answers what Octoboard's terminal answers

An agent's TUI lays itself out by what its terminal answers, so a screen recorded in a PTY that leaves queries
unanswered can show a layout Octoboard never sees, and code written against it fixes nothing: with its foreground and
background colour queries (`OSC 10 ; ?`, `OSC 11 ; ?`) unanswered, Codex 0.175.0 draws rules of `─` around its composer
in place of the shaded block it draws in Octoboard, and a fix built on such a capture had to be reverted. When recording
a screen to build or check a reader of it (composer, footer, dialogs) or a fixture for one, have the recorder answer
every query in "Queries Octoboard answers itself" in `docs/product/terminal-queries.md` — at the least the cursor
position report (`CSI 6 n`), the device attributes and the `OSC 10`/`11`/`12` colours — and where a capture is
deliberately taken with a query unanswered, say so beside it rather than present it as what Octoboard shows.

Record and check a reader at a narrow width (24 to 40 columns) as well as a wide one: wrapping, cutting with `…` and a
footer's shortened forms appear only there. The old composer reader still read every 120-column screen of Codex 0.175.0
and failed only at narrow widths, where the status line wraps over several rows, so checking at 120 columns alone would
have hidden the failure.
