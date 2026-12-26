# Account quotas

How much of an account's plan quota is left: the plan an account is on, and for each of the plan's usage windows how
much remains and when it resets. Octoboard shows it for every account of an agent — the agent's default account and
every account the user owns (see `docs/product/agent-accounts.md`) — when the agent reports a plan quota. An
agent whose plan quota Octoboard does not read shows none (see "Agents whose quota Octoboard does not read" below). It is
shown in Settings' **Agent accounts** section, in the rail's account quota panel (see
`docs/product/account-quota-panel.md`), in a compact indicator for the selected session (see "The selected session's
quota indicator" below) and, in the macOS application, on the menu bar icon and in its quota submenus (see "The icon's
menu" in `docs/product/menu-bar-icon.md`). See "A used-up account" below for how quota affects account choices.
At the user's choice Octoboard can start a window that has reset but not begun counting (see
`docs/product/starting-usage-windows.md`). For Codex it shows the usage limit resets the account holds and lets the
user redeem one (see `docs/product/usage-limit-resets.md`).

How and when a quota is read, and what a reading leaves behind, is in `docs/product/account-quota-readings.md`; how a
session reads quotas is in `docs/product/listing-agents-from-a-session.md`.

## Which accounts have a quota

Every account of an **available** agent — one whose binary was found on the login shell's `PATH` — is read, the
default account included. The accounts of an agent that is not available, or whose availability is not yet
determined, are not read, and nothing about a quota is shown for them. A reading belongs to the account and to the
directory it points at: removing an account discards its reading at once, and so does pointing it at another
directory, after which it is read afresh from the new one; renaming it keeps the reading.

An account the user turned off is not read either, by any trigger, unless a session is running on it (starting,
working, waiting for the user or awaiting instructions): that account keeps being read, except when a session asks for
fresh readings, so that the indicator below and the automatic account switch keep working for it. Otherwise it shows no
reading and no failure: turning it off discards the reading held, the poller's next look discards that of an account
whose last running session has stopped, and turning it back on reads it at once with no failures held against it.

## Agents whose quota Octoboard does not read

Each agent the daemon serves declares the kinds of quota window it reports (`quota_windows.kinds`); an agent that
declares none is one Octoboard reads no plan quota for: today Pi and Qwen Code. Pi has no plan quota of its own because
each model provider bills the selected key or subscription. Qwen Code’s `/usage` shows local statistics for API-key
accounts, and its subscription quota is not read. See "Quota windows" below for the quotas Octoboard reads. The window
tells such an agent by that declaration, never by a reading. Its accounts are read,
on the same occasions and under the same rules as above, for their sign-in alone (see "Reading the sign-in of an agent
whose quota is not read" in `docs/product/account-quota-readings.md`), and nothing about usage is shown for them:

- Settings' accounts table has no **Usage** column for that agent, and the account details dialog has no **Usage**
  part (see "The accounts table" and "The account details dialog" in `docs/product/agent-accounts.md`);
- the rail's account quota panel has no tab for it (see "What the panel shows" in
  `docs/product/account-quota-panel.md`);
- the account pickers and a session row's **Switch account** submenu draw no usage bar before its accounts' names and
  state no remainder in their descriptions; the submenu keeps the bar's space empty, so the names still line up;
- the selected session's quota indicator, and the menu bar icon's bars, show nothing for a session of that agent (see
  "The selected session's quota indicator" below);
- the menu bar icon's menu has no quota submenu for it (see "The icon's menu" in `docs/product/menu-bar-icon.md`);
- a session's `list_agents` lists its accounts with no plan and no windows (see
  `docs/product/listing-agents-from-a-session.md`).

Having no windows, its accounts are never used up (see "A used-up account" below), and nothing weighs one against
another by quota. A new session that names no account finds none that ranks, so it takes the usable account inherited
from the project or workspace, then the first usable account in the saved display order (see "Which account a session
uses" in `docs/product/opening-sessions.md`); the automatic switch at a usage limit takes the first usable account in
the saved display order (see "Which account it is switched to" in `docs/product/automatic-account-switch.md`); no usage
window is ever started on them (see `docs/product/starting-usage-windows.md`). Whether an account is logged in counts
as for any other agent, going by its sign-in reading (see "An account that is not logged in" below).

## Quota windows

What each agent reports, and what each window is called. A window is named the way the agent's own interface names
it, so the same kind of window can carry a different name for different agents:

| Agent | Windows |
|---|---|
| Claude Code | The **five-hour window**, called **Session**; the **account-wide weekly window**, called **Weekly · all models** when the same reading also has a model's own weekly window, and **Weekly** when it has none; and one weekly window per model that has a weekly limit of its own, named after the model (for example "Fable weekly") |
| Codex | The **five-hour window**, called **5h**, and the **account-wide weekly window**, called **Weekly** |
| Grok Build | One credit pool, named after its current period: **Weekly** for a period of about a week (6 to 8 days), **Monthly** for one of about a month (28 to 31 days), and **Credits** when the period is anything else or not given |
| Antigravity CLI | Model-specific windows only, one set per model group, named after the group: a weekly window on every plan (**Gemini Models weekly**, **Claude and GPT models weekly**), and on Google AI Pro and Ultra a five-hour window too (for example **Gemini Models 5h**). A bucket the CLI reports as disabled is not shown. AI credits are not shown. |
| GitHub Copilot CLI | The plan's monthly budget, called **Plan**, with its fixed reset date: AI credits on the free plan, premium requests (or the AI credits that replace them) on a paid plan. Besides it, the five-hour window, called **Session**, and the weekly window, called **Weekly**, when the CLI reports those limits. A budget or limit the plan gives as unlimited is not shown, and neither is a used-up paid budget while the plan allows additional paid usage past it, so an account GitHub keeps serving never reads as used up. A reply that names no plan, no budget and no limit has no quota to report. |
| OpenCode | For an account whose OpenCode credentials hold an OpenCode Go key, the Go plan's three windows, model-specific windows named after the plan: **OpenCode Go 5h**, **OpenCode Go weekly** and **OpenCode Go monthly** (its length taken as 30 days). An account with other credentials and no Go key has no quota to report (see "How a quota is read" in `docs/product/account-quota-readings.md`). |

Octoboard starts none of Antigravity CLI's, GitHub Copilot CLI's or OpenCode's windows (see
`docs/product/starting-usage-windows.md`). GitHub Copilot CLI's paid-plan readings and Antigravity CLI's five-hour
windows follow the CLIs' own output formats and have not yet been confirmed with a paid account.

A **model-specific** window is one that belongs to one model, model group or plan rather than to the whole account:
Claude Code's per-model weekly windows, Antigravity CLI's windows and OpenCode Go's. Each is named after what its
`label` names, and the account goes on serving everything else when one is used up.

Inside a sentence — a used-up account's reason, an alert — a window is named the same way, as a limit: Claude Code's
"session limit", Codex's "5h limit", "weekly limit" ("weekly limit for all models" where the name above is **Weekly ·
all models**), "Fable weekly limit", "monthly limit", and a credit pool named **Credits** as "credit limit". Every place
that names a window follows this: the meters in Settings and the rail's quota panel, the account pickers' and the Switch
account submenu's descriptions of an account, the selected session's quota indicator, the menu bar icon and its quota
submenus and quota errors for scheduled runs and automatic switches. The UI's other languages name the windows by the
same rule, in their own words.

In Settings, the rail's quota panel and the native menu's account details, windows appear in this order: the
five-hour window, then the account-wide weekly window, then a credit pool, then the **model-specific** windows.
Windows within the same kind keep the order the agent reported. The model-specific windows keep it among themselves
whatever their length: model by model, each model's five-hour window, then its weekly one, then its monthly one.

The plan is shown as the agent names it, with each word capitalised (`max` as **Max**, `plus` as **Plus**, `pro_lite`
as **Pro Lite**); a name that already has capitals inside it keeps its own casing (**SuperGrok**). Codex's exact plan
identifier `self_serve_business_prolite` is displayed as **Business Pro Lite**; the quota reading and session tools retain
the source identifier. Only the plan, these windows and a Codex account's usage limit resets (see
`docs/product/usage-limit-resets.md`) are shown: extra usage, spend, credit balances and pace estimates are not.

## How an account's quota is shown

In Settings and in the rail's panel, the account's plan sits beside its name as a small badge, absent when the agent
does not name one; in Settings a badge in the accounts table's Status column, and beside the name in the account's
account details dialog, says whether the account is logged in (see "The accounts table" in
`docs/product/agent-accounts.md`). Each window shows:

- what remains of the window, as a whole percent from 0 to 100 (a window the agent reports as more than fully used
  shows 0%);
- when it resets, "resets in <countdown>": days and hours from a day away ("2d 3h"), hours and minutes from an hour
  away ("1h 57m"), minutes below that ("12m"), always rounded up to the next minute. It counts down by itself, moving
  at least every 30 seconds, and reads "resets now" once the reset time has passed and a newer reading has not arrived
  yet. A window the agent gives no reset time for has no countdown, and neither has one that successive readings
  show is not counting (see "Starting a usage window that has not begun counting" in
  `docs/product/starting-usage-windows.md`);
- a bar of what remains, full when nothing is used. The bar has one colour per agent: an orange for Claude Code, a
  blue for Codex, and the text colour for Grok Build, each set off against the bar's track in both light and dark
  appearance. In the rail's panel, in Settings' accounts table, in the account pickers and the Switch account submenu,
  and in the menu bar icon's quota submenus a used-up account's bars are a neutral grey instead (see "A used-up account"
  below);
- across the bar, a thin **time-left tick** in the text colour, standing a little proud of the track above and below:
  it marks how much of the window's time is left until it resets, on the same scale as the bar's fill, so a fill that
  ends past the tick has quota to spare for the time left. It moves with the countdown. A window whose length or reset
  time is unknown has no tick, and neither has one whose reset time has passed. The tick is not read by assistive
  technology: the countdown in the bar's value says the same in words. It is drawn on the bars of the rail's panel and
  the account details dialog, the thin weekly bar of a two-layer meter included, and on the rows of the menu bar icon's
  quota submenus (see "The icon's menu" in `docs/product/menu-bar-icon.md`); the compact usage bars — the account
  pickers', the Switch account submenu's, Settings' accounts table's, the selected session's quota indicator and the
  menu bar icon's own bars and its submenus' opening lines — have none.

Settings shows an account's quota in two places (see "The accounts table" and "The account details dialog" in
`docs/product/agent-accounts.md`):

- the accounts table's **Usage** cell holds the account's compact usage bar, the one an account picker shows (see "In
  an account picker" below), with no numbers, and assistive technology reads what remains of its windows in words.
  Windows kept after a newer reading failed are drawn the same way, followed by the out-of-date mark. With no window to
  draw — none read, only model-specific windows, not logged in, or a failed reading with nothing read before — the
  cell holds a dash, followed by the failure mark when the reading failed (see "Quota states" below). A used-up
  account's cell is marked as "A used-up account" below says;
- the account's details dialog draws its quota as the rail's panel does, every window included.

In the rail's panel, and in the account details dialog, each window has a line reading "<window> N% remaining", with
the countdown at the end of the same line, above its bar. The line never wraps, and the remaining percentage is never
cut. Where the line is too short, its parts give way in turn, each fading at its end with its full text as a tooltip
while it is cut: first the model's name in a model-specific window's name, then the countdown, last the rest of the
window's name.

How long ago the windows shown were read is shown in small muted text — at the end of the **Usage** heading in an
account's details dialog in Settings (the table does not show it), at the end of its name line in the rail's panel
(which shows no directories), and at the end of its header in the menu bar icon's quota submenu: "Updated just now"
under a minute, otherwise "Updated 3 minutes ago" (in hours or days once it is that old). It is shown whenever the
account has windows to show, including windows kept after a newer reading failed, which a warning mark after it says are
out of date (see "Quota states" below; the submenu says so in a note under its header instead).

**A window whose reset time has passed** is shown as **100% remaining**, its bar full, until a newer reading arrives,
while its countdown reads "resets now". This holds wherever a quota is drawn or stated: Settings, the rail's panel, the
selected session's indicator and its accessible name, the account pickers' and the Switch account submenu's usage bars
and their descriptions, and, in the macOS application, the menu bar icon, its quota submenus and their opening lines.
Each notices the reset passing on its own clock: within 30 seconds in Settings, the rail's panel and an open dialog,
at the reset time itself on the rail's button, as of its opening in the Switch account submenu, and in the menu bar
as "The icon's menu" in `docs/product/menu-bar-icon.md` says.

In the rail's panel and the account details dialog, an account with both a five-hour and an account-wide weekly window
shows the two as **one meter**: the five-hour window's line and its bar, directly beneath it a thinner bar for the
weekly window, and beneath that the weekly window's line, in the muted text colour. Every other window — Grok Build's
credit pool, a model-specific window, an account-wide weekly window with no five-hour window beside it — keeps a
meter of its own, and the meters sit one to a row. For assistive technology each bar, the thin weekly one included, is
named by its window and carries the remaining percent and the countdown as its value, and the drawn text is not read
separately.

### In an account picker

Wherever the account a session runs on is chosen — in the session dialog (see the **Agent** field in "The session
dialog" in `docs/product/opening-sessions.md`), the handoff dialog, a scheduled task's form and the forms in which the
user approves a session's request to switch an account or hand a session off — each account in the picker carries a
compact, wordless usage bar before its name, in the agent's colour (none for an agent whose quota Octoboard does not
read; see "Agents whose quota Octoboard does not read" above): what remains of the five-hour window, with the
account-wide weekly window's thin bar beneath it, or, for an account without a five-hour window, one bar for its
account-wide weekly window or its credit pool. An account with nothing to draw — not read yet, with only model-specific
windows, not logged in, unavailable, or whose latest reading failed so that its windows are out of date — shows an empty
track. The tracks of a picker's or menu's bars have a hairline edge (a Settings table cell's have none), and the thin
weekly bar is three quarters as tall as the main one, as everywhere a two-layer bar is drawn. In a right-to-left UI
language the bars fill from the right. The same bar fills the Usage cell of Settings' accounts table, wider, where
out-of-date windows are drawn rather than the empty track (see "How an account's quota is shown" above). The bar is not
read by assistive technology; the account's option states what remains of those windows in words instead, or, for a
used-up account, that it is used up and when it resets, and for one that is not logged in, why it cannot be chosen (see
"A used-up account" and "An account that is not logged in" below). A used-up account's bar is drawn in a neutral grey
instead of the agent's colour, as in the rail's panel.

A session row's **Switch account** submenu shows its accounts the same way: the same bar before each account's name,
and the same words for assistive technology as the item's description, while its name stays the account's name (see
"Session rows" in `docs/product/sidebar-session-rows.md`). The account pickers of the workspace and project dialogs, which
set a default account, show no usage bar.

The session and handoff dialogs show the account picker even for an agent with only its default account (see the
**Agent** field in "The session dialog" in `docs/product/opening-sessions.md`), so that account carries its usage bar,
and its note when used up, in the picker like any other.

### In the iOS app's account pickers

The iOS app shows the same bars in the pickers named in "In an account picker" above, both in the open menu and in the
collapsed row, and in its **Switch account** dialog, which stands in for the submenu. They differ from the desktop's in
these ways:

- The bar is **26 pt** wide, against 32 px on the desktop: the system menu centres it beside the checkmark, and a wider
  bar crowds the checkmark on iPad.
- In a scheduled task's form, the key icon of the account picker's **Automatic** is centred over the column of bars, and
  the names of Automatic and of the accounts line up.
- In the menu VoiceOver reads the account's name followed by what remains, or, for a used-up account, by which limit it
  reached and, when known, when that resets. Where the note under the name says something else — that the account is not
  logged in or is turned off, or that a change under way keeps it from being chosen — VoiceOver reads that note instead.
  For the account the session is on, in the form approving a request to switch, it reads the name, then "Current", then
  what remains.
- In the menu, the bar of an account that cannot be chosen is faded along with its name.
- The collapsed row shows no note, so a chosen account that is used up has its note under the field.

## Quota states

This is what Settings and the rail's panel show; the menu bar icon's menu differs as "The icon's menu" in
`docs/product/menu-bar-icon.md` says.

| State | What the account shows |
|---|---|
| Its agent is not available, or not yet determined | Nothing about a quota, no plan either; in Settings, a dash in the table's Usage cell and in the account details dialog's Usage. |
| Not read yet | "Reading usage…" in place of the windows, in the table's Usage cell and in the account details dialog. |
| Read | The plan, the windows and how long ago they were read. |
| Never read successfully, and the last reading failed | No windows, and a red failure mark named "Usage unavailable" on the account's name line — in Settings, after the dash in the table's Usage cell and on the account details dialog's first line, after the account's name and its badges; it opens a popover with the reason (see "Why a quota is unavailable" below, and "Failures, warnings and notes marked at their point" in `docs/product/error-alerts.md` for how the popover opens). |
| Read before, but the latest reading failed | The last good plan and windows stay, and "Updated …" still says how long ago they were read, followed by an amber warning mark named as out of date and when they were last read ("Out of date: last read 12 minutes ago"); it opens a popover with the reason the newer reading failed. The next successful reading clears it. In Settings the account details dialog shows them so; the table's Usage cell draws them as its bar, followed by the out-of-date mark. |
| Not logged in: its directory does not exist, or the agent says it holds no credential there (see "How a quota is read" in `docs/product/account-quota-readings.md`) | Any windows read before are dropped, and the agent's own message is not shown. In the rail's panel, a single line saying the account is not logged in yet and pointing to logging in to use it stands in place of the windows. In Settings the table's Usage cell holds a dash and the account's **Not logged in** badge says why (see "The accounts table" in `docs/product/agent-accounts.md`); its account details dialog says, in place of the windows, that it is not logged in yet and to log in to use it. |

## Why a quota is unavailable

The reason is one of these, in the UI's language:

- the agent's binary was not found on the shell's `PATH`;
- the shell environment the CLI runs in could not be read;
- the CLI gave no reply within 60 seconds;
- the CLI could not be run, stopped without replying, wrote too much output, or refused the request — for one that
  stopped without replying, with its exit status and the last line of the part of its error output that is kept (its
  first 4 KiB, so for a longer error output a line from that part, possibly cut short), and for a refusal, the error
  it gave, or, for a refusal for want of a sign-in, that it did not say whether it is signed in;
- the CLI replied, but not with a quota that could be read;
- the CLI replied that the account has no quota to report, as for an account without a subscription or one signed in
  with an API key or a provider other than the agent's own plan (see "How a quota is read" in
  `docs/product/account-quota-readings.md`). This one is not tried less often the way a failed reading is (see "When
  quotas are read" in `docs/product/account-quota-readings.md`), but windows read before stay, out of date, as they do
  after a failed reading.

## A used-up account

An account is **used up** while the reading held for it has a five-hour, account-wide weekly or credit-pool window
that is 100% used or more and whose reset time is still to come or not given. The daemon and the window judge it the
same way:

- A **model-specific window** (see "Quota windows" above) never makes an account used up: the account still serves
  the other models. So OpenCode Go's windows never do either: OpenCode goes on working on other keys and free models
  when the Go plan's limit is reached.
- A window whose reset time has passed no longer counts, even before a newer reading arrives.
- An account with **no windows** — never read, still being read, not logged in, or unavailable with nothing read
  before — is never used up.
- Windows kept **out of date** after a failed reading (see "Quota states" above) still count, by what they say.
- It is judged on the reading already held, at the moment it matters: nothing reads the quota afresh for it or waits
  for a reading.
- With several windows used up, the one named is the one that resets last, since the agent enforces all usage limits. A
  window with no reset time counts as resetting last.

An account at its limit can be chosen when opening, switching or handing off a session, including when approving an
owner's request. The agent still enforces its usage limit. The pickers and the **Switch account** submenu show the
limit and any known reset time. A new session that names no account prefers an account of its agent with quota left and
opens on a used-up one when there is no other (see "Which account a session uses" in
`docs/product/opening-sessions.md`). Automatic switches after a usage limit check the target account's quota (see "Which
account it is switched to" in `docs/product/automatic-account-switch.md`). A scheduled task's run never starts on a
used-up account (see "The agent and account of a run" in `docs/product/scheduled-tasks.md`).

Where it is said in short, under an account's name in a picker or a menu, it is shown on two lines: "Limit reached", and
beneath it the countdown to the window's reset as in "How an account's quota is shown" above ("resets in 1h 57m"), with
"Limit reached" alone when the agent gives no reset time. The iOS app shows both on one line. The short form is only
drawn; assistive technology reads the full form, as the account's description. It names the limit reached and when it
resets. The note the iOS app shows under a field is read as it stands. In an open dialog the quota status updates within
30 seconds of the reset, using the held reading. The new-session dialog and the handoff dialog use that same clock when
they show the account whose weekly quota resets soonest (see "Which account a session uses" in
`docs/product/opening-sessions.md`): for up to one tick after a weekly reset, either can still show an account whose
reset has passed, and a session opened or handed off from the dialog while it still shows that account runs on it. A
session opened with defaults, and a session an agent starts, are judged at the moment they are opened.

In the rail's account quota panel (see "What the panel shows" in `docs/product/account-quota-panel.md`) a used-up
account stays listed in its place and recedes, so that the accounts still usable stand out: its name is in the muted
text colour, a warning-coloured **Limit reached** badge follows its neutral, bordered plan badge on the name line, its
windows' lines are in the muted text colour, and its bars are a neutral grey instead of the agent's colour. A usable
account looks as usual. Assistive technology reads the badge as part of the account's name line, like the plan badge;
the panel adds no full sentence, and each bar's value still gives the window's countdown (see "How an account's quota is
shown" above).

In Settings' accounts table (see "The accounts table" in `docs/product/agent-accounts.md`) a used-up account's row
recedes the same way: its name in the **Account** column is in the muted text colour, and its **Usage** cell draws the
usage bar in the same neutral grey, followed by a warning-coloured **Limit reached** badge (and by the out-of-date mark
when the windows are out of date). There assistive technology does not read the badge: in place of what remains, the
cell's words say which limit the account has reached and, when known, when it resets ("Reached session limit · resets in
42m"). The account details dialog does not mark a used-up account.

In the macOS menu bar icon's quota submenus a used-up account's bars are drawn in the same neutral grey (see "The
icon's menu" in `docs/product/menu-bar-icon.md`), and so is a used-up account's compact bar in an account picker and
in the Switch account submenu (see "In an account picker" above); no other usage bar turns grey. The account the session
is on is the exception in the Switch account submenu and in the form in which the user approves a session's request to
switch an account: its bar keeps the agent's colour and it is not said to be used up, and that form does not say it is
turned off either.

The panel and the table judge on the clock as an open dialog does, so the account returns to its usual look within 30
seconds of its reset time passing, without waiting for a newer reading.

## An account that is not logged in

An account is **not logged in** while the last reading held for it, under the directory it points at now, found the
agent not signed in there or its directory missing (the reading's `unavailable` code is `quota_not_signed_in` or
`quota_config_dir_missing`; see "Quota states" above). For an agent whose quota Octoboard does not read, that reading
is its sign-in reading, which reads as signed out in the same way (see "Agents whose quota Octoboard does not read"
above). It is judged on the reading already held, as a used-up account is. A reading that failed for any other reason
— a timeout, a CLI that could not be run — says nothing about the sign-in, nor does a sign-in reading that cannot tell,
and neither does an account not read yet: such an account can still be chosen and opened on. So until a
reading of an account is held — after the daemon starts, after the account is added, turned back on or pointed at
another directory (see "When quotas are read" in `docs/product/account-quota-readings.md`) — the daemon accepts and
launches a session opened on it even when the account is in fact not logged in, and refuses a new one only once that
reading is held. A session opened before the reading arrives is not refused or ended when it does.

An account that is not logged in is treated as unusable wherever nobody may be at the conversation view to log in, and as
usable with a warning for a session the user opens:

- **The daemon refuses to hand a session off to it, switch a session onto it, or open a session on it for anyone
  else** (a session's `open_session` tool, an approved session request), the user's own handoff and switch included,
  with `account_not_signed_in` (see "When the agent or the account cannot open a session" in
  `docs/product/opening-sessions.md`). A session already on it keeps running, and resuming, restarting or reopening a
  session is never refused for this.
- **A session the user opens from a window opens on it all the same**, the banner over its conversation view saying that the account
  was last read as logged out (`account_sign_in_unconfirmed`), until a later reading finds it logged in (see the same
  section).
- **A new session that names no account passes over it** (see "Which account a session uses" in
  `docs/product/opening-sessions.md`), and so does a session started by another session where it would otherwise run on
  its caller's own account (see "The agent and account of a session a session starts" in
  `docs/product/hub-orchestration.md`). A scheduled task's run is refused on it where the task names it (see "The agent
  and account of a run" in `docs/product/scheduled-tasks.md`). So does the automatic account switch (see "Which account
  it is switched to" in `docs/product/automatic-account-switch.md`).
- **The window lists it but does not let it be chosen**: in the account pickers of the handoff dialog and the forms in
  which the user approves a session's request, and in a session row's **Switch account** submenu, it is listed,
  disabled, with "Not logged in" under its name and, for assistive technology, the full reason as its description —
  that it is unavailable until it is logged in. A choice that ends on it is marked invalid with the reason that the
  account is not logged in, so a session cannot use it, and to choose another account or log in to it. The session
  dialog lists it the same way but lets it be chosen, with a warning under the field in place of the reason (see "The
  session dialog" in `docs/product/opening-sessions.md`). An account that is turned off is described as turned off
  instead. The workspace and project dialogs' account pickers do not mark
  it, since a workspace's or project's account is a lasting preference.
- **For an agent Octoboard cannot log in**, what the window says of such an account tells how to log in with the
  agent's own CLI instead of to log in to it (see "Agents Octoboard cannot log in" in
  `docs/product/logging-accounts-in.md`).
- **Opening a session with defaults passes over it**, and is unavailable when it cannot (see "Opening a session with
  defaults" in `docs/product/opening-sessions.md`).

## The selected session's quota indicator

The rail's Account usage button shows the **remaining** quota of the selected session's own agent and account,
including the default account, as a compact indicator beneath its gauge, inside the same 32 px button. The gauge is
16 px with or without an indicator. With one, the gauge is raised from the button's centre — 2 px above one capsule,
4 px above two — and the indicator sits beneath it, so that the two stay together near the button's middle.

The indicator is drawn in the button's text colour, as one or two outlined capsules 18 px wide, centred, each with
fully round ends. What remains of a window is a solid fill from the reading direction's start (the right under a
right-to-left language), its end square where it stops short of the capsule's round end; the rest of the capsule is
hollow inside its outline:

- **Two layers** when the account has both a five-hour and an account-wide weekly window: a capsule 4 px tall for
  the five-hour window and, 1 px beneath it, one 3 px tall for the weekly window.
- **One capsule** otherwise, 5 px tall.

It follows session selection, a session's account switch and new quota readings, and fills a window's capsule once
its reset time passes (see "How an account's quota is shown" above); the workspace's or project's account preference
does not choose this reading.

The macOS menu bar icon shows the same session's quota using the same window selection and hiding rules below.
Its appearance and update timing are described in "The icon's look" in `docs/product/menu-bar-icon.md`.

The windows drawn are those of an account picker's usage bar (see "In an account picker" above): the five-hour window,
with the account-wide weekly window beneath it when the account has one; for an account without a five-hour window, one
bar for its account-wide weekly window, or else its credit pool, each named as in "Quota windows" above. A
model-specific window is never used. The button's accessible name identifies the agent and account name and, for
each window drawn, the window and its whole remaining percent; the bars are not read separately. The button has no
tooltip (see "Tooltips on icon-only controls" in `docs/product/labels-and-tooltips.md`).

The indicator is absent when no session is selected, its agent is unavailable or its availability is not yet determined,
its agent is one whose quota Octoboard does not read (see "Agents whose quota Octoboard does not read" above), the
account has no reading or no eligible window, or the latest reading failed. A failed reading hides it even when
Settings and the quota panel retain the last good windows as out of date. It is absent, too, for an account the user
turned off, unless the selected session is running on it — starting, working, waiting for the user or awaiting
instructions (see "Turning an account off" in `docs/product/agent-accounts.md`). Without an indicator the button's
accessible name is plain "Account usage". Whether the session's agent is added plays no part: a session whose agent has
been removed from the added agents (see "Reordering and removing an agent" in `docs/product/agent-accounts.md`) keeps
its indicator.

An account removed from Settings or belonging to another agent cannot supply the indicator. Sessions retain their
launch configuration directory: if it differs from the named account's current directory, or a session refers to
the default account but retains an explicit directory, the indicator is hidden. An older session without a recorded
launch directory can still show an existing named account's quota.

The button opens the account quota panel described in `docs/product/account-quota-panel.md`, on the tab of the agent
whose quota the indicator shows (see "What the panel shows" in `docs/product/account-quota-panel.md`). Selecting a
session does not itself request a fresh quota reading; the indicator uses the readings described in "When quotas are
read" in `docs/product/account-quota-readings.md`.
