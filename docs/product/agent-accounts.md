# Agent accounts

Settings' **Agent accounts** section (see "Agent accounts" in `docs/product/settings.md`): the agents the user has
added, and every account of each, grouped by agent. The section opens with a paragraph saying what an account is — a
named config directory of an agent, where it keeps its login and conversation history — and that an agent has to be on
the user's `PATH` for its accounts to be usable. Below that paragraph sit **Automatically select an account**, then
**Automatically switch accounts at the usage limit**, then **Start usage windows automatically** (see "Automatically
select an account" in `docs/product/opening-sessions.md`, "Automatically switch accounts at the usage limit" in
`docs/product/automatic-account-switch.md` and "Start usage windows automatically" in
`docs/product/starting-usage-windows.md`), switches for the whole application, not controls on one agent's tab. They stay there while agents are listed, while the
added-agent list is still undecided, and while no agent is added. Below the switches sits the agent strip, which ends in
the **Add agent** and **Add account** buttons (Add account not on the tab of an agent that has only its default account;
see "The accounts the user owns" below), with the selected agent's accounts under it. What an account is and how
workspaces, projects and sessions use one are in "Agent config directories" in `docs/product/workspaces.md`; signing an
account in from this section is in `docs/product/logging-accounts-in.md`; the settings that apply to every account of
an agent, opened from the agent's menu, are in `docs/product/per-agent-settings.md`, and the version of the agent's CLI
and its update in `docs/product/agent-cli-updates.md`.

## Added agents

Antigravity CLI and OpenCode offer just their default accounts. Antigravity CLI uses the same system credential-store login even when `--gemini_dir` changes. OpenCode stores its credentials and conversations together under `XDG_DATA_HOME` and has no agent-specific override for that directory.

Octoboard keeps a list of the agents the user has **added**, in an order the user sets. It is kept by the daemon with
the other application settings, so every window shows the same list. A configuration export that includes the
accounts carries it, and an import appends the agents it names that are not on the list yet (see "The accounts" and
"Importing accounts" in `docs/product/configuration-export-and-import.md`).

The list decides which agents this section shows, and in what order: the agent strip and the Add account form's agent
picker. Every other place that lists agents follows it too, in its order: the workspace, project, session and handoff
dialogs' agent pickers and the workspace dialog's per-agent sections (see "Which agents the agent pickers list" in
`docs/product/workspaces.md`), the rail's account quota panel (see "What the panel shows" in
`docs/product/account-quota-panel.md`), the menu bar icon's quota submenus (see "The icon's menu" in
`docs/product/menu-bar-icon.md`) and a session's `list_agents` tool (see
`docs/product/listing-agents-from-a-session.md`); so does whether a new session of an agent can be opened, or a
session handed off to it, at all — from the window or by an agent's tool (see "When the agent or the account cannot
open a session" in `docs/product/opening-sessions.md`). Only this section's Add agent dialog and the welcome screen's
supported CLI tools list (see "What the welcome screen shows" in `docs/product/welcome-screen.md`) list an agent that
was never added.

**How the list starts.** The list is decided once, as soon as Octoboard has determined which agents are installed: it
is filled with every agent that is installed plus every agent the user owns an account of, in the order Claude Code,
Codex, Grok Build. A fresh installation owns no accounts, and so starts with the installed agents. From then on only the
user changes it; a list the user has emptied stays empty.

**While the list is undecided** — before Octoboard has determined which agents are installed, and for the whole run when
the user's login shell environment could not be read (until Octoboard next starts) — the section lists every agent, in
the order in “The agents and their order” in `docs/product/supported-agents.md`. The agents then have no menu and no actions button and cannot be dragged, and
the Add agent list adds nothing; the Add agent and Add account buttons are still there. Meanwhile every other place that
follows the list treats every agent as added, in that same order.

## The agent strip

Each added agent has a tab of its own, in the list's order, each tab showing the agent's icon and name and as wide as
its content, the tabs starting at the strip's start; only the selected agent's accounts are shown, in its tab's panel.
The agent tabs are an underlined strip, set apart from the list of Settings' sections, and scroll sideways when they do
not fit. Once the section is scrolled far enough for the
strip to reach the top of the section's area, at any window width, the strip stays pinned there, opaque, and the
accounts scroll beneath it; the top fade then begins below the strip (see "The edge that hides content fades" in
`docs/product/scrolling-surfaces.md`). The section always opens on the first agent's tab, however it was opened; when
the agent in view is removed, the first agent's tab is shown.

Each tab carries, at its end, its own small actions button (⋮), named "Actions for" and the agent, which opens the
agent's menu (see "The agent's menu" below). It is shown while its tab is wholly in view in the strip, and while it
holds keyboard focus. While an update of the agent's CLI is available (see "When an update is available" in
`docs/product/agent-cli-updates.md`), the button wears a small accent badge on its top right corner (mirrored under a
right-to-left language, see "What is mirrored" in `docs/product/right-to-left-layout.md`), its accessible name adds that
an update is available, and its tooltip, otherwise "More actions", says so too; the tab itself carries no such mark.
After the strip's last tab, at the strip's end, stand two icon-only buttons, **Add agent** and **Add account**, each
named by its tooltip (see "Adding an agent" and "Adding, editing and removing an account" below). While a tab is
dragged, and while the tabs move into their new places after a drag or a reorder, every tab's actions button fades out,
except the one holding keyboard focus, which goes with its tab; they fade back in at their new places once the tabs have
settled. A press on a tab that does not move the pointer fades nothing.

An agent that is not added has no tab, installed or not. An added agent that is not available has a warning icon after
its name in its tab, and each account the user owns of that agent says, under its directory in its account details
dialog, that it is not usable until the agent is on `PATH`. The tab carries a tooltip, opened while the pointer is on
the tab and while the tab has keyboard focus, that says the agent is not installed and that its accounts are not usable
until it is on `PATH`; the tab's accessible name is the agent's name marked as not installed. How that tooltip opens and
closes is in "Tooltips on indicators" in `docs/product/labels-and-tooltips.md`. An agent whose availability is not yet
determined has no icon, no tooltip and no such line, and while the list is undecided no tab has the icon or the tooltip.

## Adding an agent

**Add agent** opens a dialog with a line saying that only an agent installed on this machine can be added, and a list
of every agent, in the order in “The agents and their order” in `docs/product/supported-agents.md`, each with its icon and name, followed by a separate
status badge in every state:

| Status | What the row offers |
|---|---|
| **Added** | Nothing. An added agent shows as added even when it is not installed. |
| **Installed** | An **Add** button, which puts the agent at the end of the list. |
| **Not installed** | A **How to install** link to the agent's own installation instructions, published by its provider; Octoboard writes none of its own. |
| **Checking…** (not yet determined) | The Add button, unavailable until the agent is found installed. |

While the list is undecided every Add button is unavailable. The dialog stays open after an agent is added, its row
turning to Added, so several can be added in turn; it closes on its **Close** button. While an addition is under way
its **Add** button shows as pending, the dialog cannot be left, and everything else in it is disabled, the other **Add**
buttons, the **How to install** links and **Close** included (see "A dialog cannot be left while its request runs" in
`docs/product/dialogs.md`). Keyboard focus on a control the addition disabled moves to that **Add** button and goes back
to that control once the addition is answered; focus on the **Add** button itself goes to **Close** once the agent is
added and its button is gone.

The dialog also opens by itself, in front of Settings, when Settings is opened or navigated from one of the window's
**Add agent** buttons (see "Opening and closing Settings" in `docs/product/settings.md`): Settings shows this section
and the dialog opens over it, holding keyboard focus. It opens once per such request; switching to another section of
Settings and back does not open it again. When the user closes a dialog opened this way, keyboard focus goes to the
**Add agent** button at the end of the agent strip, or, while no agent is added and there is no strip, to the empty
state's own **Add agent** button (see "With no agent added" below), its focus ring showing only when the last input was
a key (see "The focus ring after a focus move the window makes on its own" in
`docs/product/moving-focus-between-regions.md`). A later request for Settings to show a section without this dialog
closes the dialog, however it was opened, and focus goes to that section's tab. A refused addition — the agent is not
installed, is already added, or which agents are installed is not determined yet — is shown in an error alert (see
`docs/product/error-alerts.md`).

## The agent's menu

Each added agent has a menu, opened by a right-click on its tab, by the Menu key or Shift+F10 while its tab has
keyboard focus, or from the actions button at the end of its tab (see "The agent strip" above), so no tab need be
selected first. The menu holds, in three groups set apart from one another:

- **Settings**, with the same sliders icon as an account's Settings entry, which opens the agent settings dialog (see
  "The agent settings dialog" below), and **Version**, which opens the agent version dialog (see "The agent version
  dialog" below). An agent that is determined not to be installed has no Version entry. The Version entry shows the
  installed version of the agent's CLI at its end, in small muted text, once it is known, with a small accent dot before
  it while an update is available, which assistive technology hears as the version followed by "update available";
- **Move earlier** and **Move later**, which move the agent one place along the list (see "Reordering and removing an
  agent" below);
- **Remove agent**.

## The agent settings dialog

**Settings**, in the agent's menu, opens a modal dialog of the settings that apply to every account of the agent. It is
titled "Agent settings", whichever agent it is opened on; the first line of its body is the agent's icon and name, and
under it a muted line says that these settings apply to every account of the agent, naming it. That line is said once
for the whole dialog; no row repeats it. Then come the agent's **Tags** row (see "Agent tags" in
`docs/product/per-agent-settings.md`) and a row for each setting its provider declares (see "Provider settings" in
`docs/product/per-agent-settings.md`) — for agents that declare approval modes, the **Permission approval** row (see
"Approval modes" there), then, for Codex, Grok Build and OpenCode, the agent's **Claude compatibility** row, and for
Qwen Code its **Claude Code instructions** row (see "Claude compatibility" there), then, for Claude Code and Grok Build,
the agent's **Codex compatibility** row (see "Codex compatibility" there), then, for Claude Code, its **Simple shell
commands** row (see "Simple shell commands" there). An **Edit** button on a Claude compatibility or Codex compatibility
row opens the models the other agent's agents run on (see "Models for Claude agents" there). It is offered for an agent
that is not installed too.

It has no footer: it closes on its close button, on Escape and on a press outside it. It follows the agent's settings as
they change, from any window, and closes by itself when the agent is removed from the list of added agents.

Closed by the user, it gives keyboard focus back to the control whose menu opened it — the tab's actions button, or the
tab itself when its context menu was used — its focus ring following the input that closed the dialog. Closed by itself,
it hands focus to that control, else to the agent's tab, else, when the agent's tab has gone with the agent, to the
Agent accounts tab in Settings' list of sections, its focus ring showing only when the last input was a key.

## The agent version dialog

**Version**, in the agent's menu, opens a modal dialog titled "Agent version", whichever agent it is opened on; the
first line of its body is the agent's icon and name, and under it the agent's **Version** row, its only content (see
"The Version row" in `docs/product/agent-cli-updates.md`). It closes, and gives keyboard focus back, as the agent
settings dialog does. It follows the agent's CLI as it changes, an update another window started included, and closes
by itself when the agent is removed or its CLI is no longer installed. An update started from it goes on, and its
failure is still told, after the dialog closes (see "How an update ends" in `docs/product/agent-cli-updates.md`).

## Reordering and removing an agent

**Move earlier** and **Move later**, in the agent's menu (see "The agent's menu" above), move the agent one place along
the list. Earlier and later are in the reading direction, so they hold under a right-to-left language too. Move earlier
is unavailable for the first agent, and Move later for the last.

A tab can also be **dragged** to a new place with a mouse or a pen, when there is more than one agent: the tab follows
the pointer, the tabs it passes make room for it, and releasing it drops it there. Escape, or a cancelled pointer,
ends the drag with nothing moved. A touch on the strip scrolls it instead.

A move or a drop shows the new order at once, and keyboard focus stays where it was: on the moved tab, or on its
actions button when the move was chosen from that button's menu. If the move is refused, the order
goes back and the refusal is shown in an error alert.

**Remove agent** asks first. The confirmation says that the agent is taken off the list of added agents and that its
accounts are kept and come back if it is added again. When the agent is still in use, a sentence follows saying that
what is listed still uses the agent and keeps that setting, then a list with one item per kind of user, leaving out a
kind with none: the workspaces whose Default agent fields name it, the projects whose Default agent is it, and the
sessions of it that are not archived. Each item gives the count of its kind and says how that kind uses the agent: the
workspaces and projects items say that the agent is their default agent ("2 projects have it as their default agent"), and
the sessions item says that the sessions use it ("3 sessions use it"). While there are at most five, the item is
followed by a colon and their names, each set apart as a chip ("1 workspace has it as its default agent: Main", "1 session
uses it: Fix build"), and beyond five only the item without names is given. Its confirm button, **Remove**, is styled as
destructive. Once the agent is removed its tab goes, keyboard focus goes back to the selected section's tab in Settings'
list of sections, and the accounts of the agent stay stored untouched, as do its tags (see "Agent tags" in
`docs/product/per-agent-settings.md`). The workspaces, projects and sessions that use it
keep their setting, and its sessions go on running.

## With no agent added

When the user has removed every agent, the strip is replaced by an empty state titled "No agent added", with a line
saying to add an agent installed on this machine to manage its accounts here, and an **Add agent** button. There is no
Add account button. The three switches, **Automatically select an account**, **Automatically switch accounts at the
usage limit** and **Start usage windows automatically**, stay above it.

## The default account

Each agent has a **default account**, which can occupy any place in its accounts table (see "Reordering accounts"
below); its account details dialog shows the directory it currently resolves to. A "?" follows that directory there and
says in its popover (see "The help tip" in `docs/product/labels-and-tooltips.md`) that this is the agent's own default
configuration directory, which new sessions use when no account is chosen and whose configuration other accounts can
share. Its directory cannot be edited, and the default account cannot be removed, but it can be turned off like any
other account (see "Turning an account off" below). It has no sharing switch: its directory is the one other accounts
share. Its actions menu holds **Details**, **Settings**, **Connectors and MCP** (for an agent whose accounts' MCP
servers can be read), **Rename**, **Log in** (for an agent Octoboard can log in; see "Agents Octoboard cannot log in"
in `docs/product/logging-accounts-in.md`), **Move earlier** and **Move later** (see "The account details dialog" and
"The account settings dialog" below, and "The Connectors and MCP dialog" in
`docs/product/account-mcp-servers-and-connectors.md`); where else **Log in** appears is in
"Where Log in appears" in `docs/product/logging-accounts-in.md`.

**Rename** opens a dialog, titled for the default account of that agent, with a single name field holding the name the
user gave it, empty when there is none, and a note that leaving it empty uses the standard name. The name is stored
trimmed. A blank name, or the word "Default" in any letter case, clears it, and the default account is again shown under
its name in the current language. The name cannot be one an account the user owns of the same agent already has,
compared trimmed and ignoring letter case; that is reported under the name field. The name is kept by the daemon. A
configuration export that includes the accounts carries it, and an import gives it to the default account only when
that one has no name of its own and no account of the agent has the name (see "The accounts" and "Importing accounts"
in `docs/product/configuration-export-and-import.md`).

The name the user gave is what the default account is called everywhere it is named: in this section, including the
Share default configuration row's description, the rail's account quota panel, the workspace, project and session
dialogs' account pickers (see "Agent config directories" in `docs/product/workspaces.md` for how the workspace dialog
names it), a session row's Switch account submenu, the agent icon's tooltip and the accessible name of a session in
the sidebar, the archive view and confirmations, a focus mode card's model line, agent icon tooltip and accessible
name, an archive view row's model line, the agent icon's tooltip and the accessible name of focus mode's archived
rows, the menu bar icon's quota submenus, and what a hub session's settings tools answer (see "Application
settings: `get_settings` and `update_settings`" in `docs/product/agent-settings-tools.md` and
`docs/product/switching-session-accounts.md`).

## The accounts the user owns

The accounts the user owns each have their name, directory and an actions menu holding **Details**, **Settings**,
**Connectors and MCP** (for an agent whose accounts' MCP servers can be read; see "The Connectors and MCP dialog" in
`docs/product/account-mcp-servers-and-connectors.md`), **Edit**, **Log in** (for an agent Octoboard can log in),
**Move earlier** and **Move later** and,
set apart, **Remove** (see `docs/product/removing-accounts.md`); where else **Log in** appears is
in "Where Log in appears" in `docs/product/logging-accounts-in.md`. Both kinds of directory are shown as in "How paths
are shown" in `docs/product/settings.md`.

**An agent that has only its default account.** An agent whose accounts cannot each be given a directory of their own
has the default account alone. Antigravity CLI uses one system credential and OpenCode uses one data directory, so
neither offers additional accounts, account switching or default-configuration sharing. Pi, Qwen Code and GitHub
Copilot CLI support additional configuration directories. Each provider the daemon serves
says which it is (the `owned_accounts` capability, `false` for such an agent). For such an agent:

- while its tab is in view the agent strip has no **Add account** button, the Add agent button staying, and the Add
  account form's agent picker leaves it out (see "Adding, editing and removing an account" below); its accounts table
  holds the default account alone;
- the daemon refuses to add an account of it, to import one (see "Importing accounts" in
  `docs/product/configuration-export-and-import.md`) and to point an account of it at another directory, with
  `provider_unsupported` (operation `owned_accounts`), whose message says that the agent supports only the default
  account, so other accounts cannot be added or imported;
- its default account is not affected: it is renamed, turned off and used as any other agent's.

A window connected to a daemon that does not send the capability treats every agent as able to have accounts of its own.

## The accounts table

Each agent's tab panel holds only one table of the agent's accounts — the settings that apply to the whole agent are
in the agent settings dialog (see "The agent settings dialog" above) — named for the agent ("Claude Code accounts"): a row per account, in the saved order (see "Reordering accounts" below). Its columns:

| Column | What a row shows |
|---|---|
| No heading (first column) | The account's drag grip (see "Reordering accounts" below). |
| **Account** | The account's name and, when the agent names one, its plan as a badge; under them, when its reading carries one, the email the account is signed in with (see "The account's sign-in email" in `docs/product/account-quota-readings.md`), in smaller muted text on a single line. A name or email too long for its space fades at its end as in "Names too long for their space" in `docs/product/labels-and-tooltips.md`, the email with the whole address as its tooltip while it is cut. A row with no email has no line, nor room, for one. The name is in the muted text colour while the account is used up (see "A used-up account" in `docs/product/account-quotas.md`). |
| **Usage** | The account's compact usage bar, the same as an account picker's, with no numbers: the five-hour window with the account-wide weekly window's thinner bar beneath it, or one bar for the account-wide weekly window or the credit pool (see "In an account picker" in `docs/product/account-quotas.md`); assistive technology reads what remains of those windows in words. While the first reading is on its way it says usage is being read. Out-of-date windows, the dash that stands in when there is no window to draw, and the marks that follow them are as in "How an account's quota is shown" and "Quota states" in `docs/product/account-quotas.md`; a dash with no mark after it is read by assistive technology as "No usage reading". A used-up account's bar is grey and followed by a **Limit reached** badge (see "A used-up account" in `docs/product/account-quotas.md`). Model-specific windows are left to the account details dialog. The table has no such column for an agent whose quota Octoboard does not read (see "Agents whose quota Octoboard does not read" in `docs/product/account-quotas.md`). |
| **Status** | The account's login state (below) and, for an account known to be signed out, the **Log in** icon button (see `docs/product/logging-accounts-in.md`), or, for an agent Octoboard cannot log in, a help tip saying how to log in (see "Agents Octoboard cannot log in" in `docs/product/logging-accounts-in.md`); while the account is turned off, a neutral **Disabled** badge in their place and no Log in icon button (Log in stays in the actions menu). |
| **Disable** | The account's Disable switch (see "Turning an account off" below). The column's heading carries a "?" help tip. |
| No heading | The account's actions menu button (see "The default account" and "The accounts the user owns" above). |

**Login state.** A badge in the Status column says whether the account is logged in, in words and with a dot, so the
state is not carried by colour alone (while the account is turned off, the Status column's **Disabled** badge stands
in its place, with a dot too): **Logged in**, in the success colour, once a reading of its quota has been taken
— the latest reading succeeded, or the windows of an earlier one are still held after a newer reading failed; **Not
logged in**, in the warning colour, while its quota is in the not-logged-in state (see "Quota states" in
`docs/product/account-quotas.md`). While neither is known — the quota not read yet, or a reading that failed with
nothing read before — there is nothing. For an agent whose quota Octoboard does not read, the badge follows the
account's sign-in reading: **Logged in** while it reads as signed in and gives the account's email, **Not logged in**
while it reads as signed out, and nothing otherwise (see "Reading the sign-in of an agent whose quota is not read" in
`docs/product/account-quota-readings.md`).

**In a narrow window** the table keeps its columns' widths: once the section is narrower than they need, the table
scrolls sideways, and while it does it is a tab stop of its own, named for the agent's accounts as scrollable (see
"Scrolling a surface from the keyboard" in `docs/product/scrolling-surfaces.md`). The actions column stays pinned at
the table's end edge meanwhile, with a hairline at its start, and a control that keyboard focus moves to is scrolled
clear of it. The table draws no fade at its sideways edges.

Opening the section asks for a fresh reading of the quotas, covering the accounts of every agent and not only of the
tab in view; the readings already held are shown at once.

## Reordering accounts

Each agent has its own account display order, including its default account. Until the user sets an order, the default
account comes first, followed by the accounts the user owns in the order they are kept. A newly added account follows
those already ordered; removing an account leaves the others in their places. The order is kept by the daemon for all
windows on that machine. A configuration export that includes the accounts carries it, and an import puts the accounts
it creates after the agent's other accounts, in the file's order (see "The accounts" and "Importing accounts" in
`docs/product/configuration-export-and-import.md`).

In Settings, drag a row by the grip before its name with a mouse or a pen: once the pointer moves far enough, the row
follows it and the other rows make room. Releasing drops it in the new place. Touch keeps its native scrolling. Escape,
a cancelled pointer, the window losing focus, leaving the agent's tab or closing the panel cancels the drag without
saving. Moving rows settle immediately when the system requests reduced motion.

Every account's actions menu also offers **Move earlier** and **Move later**, moving it one row up or down. Move earlier
is unavailable for the first row and Move later for the last. While an order is being saved, further moves and drags for
that agent are unavailable. A move or drop shows the new order at once and retains keyboard focus. If saving is refused,
the order goes back and an error alert explains the refusal; a changed set of accounts requires trying again with the
current list.

The workspace, project, new-session and handoff dialogs, session request and account-switch forms, a session's Switch
account submenu, the rail's quota panel and the menu bar's quota submenus all use this display order. An inheritance
choice, such as **Same as workspace**, stays ahead of the accounts. A removed account still recorded by a session is
appended after its agent's current accounts. When a dialog passes over an unavailable account, it follows this display
order. The account chosen for a session that names none, or that Octoboard switches, follows this order too: it breaks a
tie between accounts ranked alike and settles which usable account is taken when none ranks (see "Which account a
session uses" in `docs/product/opening-sessions.md` and "Which account it is switched to" in
`docs/product/automatic-account-switch.md`).

## The account details dialog

**Details**, the first entry of an account's actions menu, with an info icon, opens a modal dialog of what is known
about that one account, read-only but for redeeming a usage limit reset. It is titled "Account details", whichever
account it is opened on. The first line of its body is the account's name, followed by its plan badge, its login state
— the badge as in the table, or, while that is not known, "Checking…" while the first reading is on its way and
"Unknown" otherwise — and the "Usage unavailable" mark when its reading failed with nothing read before. Whether the
account is turned off is not shown here. Under that line, when the account's reading carries one, is the email it is
signed in with (see "The account's sign-in email" in `docs/product/account-quota-readings.md`), muted, on a line of its
own, wrapping within the dialog when it is too long for one line. The next line is the account's directory; for the
default account a "?" help tip follows it (see "The default account" above). For an account the user owns of an agent
that is not available, a line under the directory says it is not usable until the agent is on `PATH`. For an agent
Octoboard cannot log in, an account that reads as not logged in has a line under those that says how to log in (see
"Agents Octoboard cannot log in" in `docs/product/logging-accounts-in.md`). Then, for an agent whose quota Octoboard
reads, comes **Usage** — an agent whose quota it does not read has no such part, and its login state reads "Unknown"
rather than "Checking…" until a reading says (see "Agents whose quota Octoboard does not read" in
`docs/product/account-quotas.md`). **Usage** holds the account's quota drawn as in the rail's account quota panel: the five-hour and account-wide weekly
windows as one meter, every other window, model-specific ones included, as a meter of its own, one to a row. How long
ago the windows were read, with the out-of-date mark when it applies, ends the heading. It says usage is being read
while the first reading is on its way, says for an account that is not logged in that it is not logged in yet and to log
in to use it, and holds a dash when there is no reading to show otherwise. How windows are named and drawn is in "How an
account's quota is shown" in `docs/product/account-quotas.md`. Under the meters, a Codex account holding a usage limit
reset shows how many it holds with when the next expires, and a **Redeem reset** button, which opens the confirmation
that redeems one over this dialog (see "Where resets are shown" in `docs/product/usage-limit-resets.md`).

Besides the Redeem reset button, the dialog holds no control but its close button: no switch, which are in the account
settings dialog (below), and no **Log in** button (see "Where Log in appears" in `docs/product/logging-accounts-in.md`).
The account's connectors and MCP servers are not in it either: they have a dialog of their own (see "The Connectors and
MCP dialog" in `docs/product/account-mcp-servers-and-connectors.md`). It has no footer: it closes on its close button,
on Escape and on a press outside it. It follows the account as it changes, from any window, tells assistive technology,
naming the account, when a login of the account succeeds while it is open, and closes by itself when the account is
removed. However it closes, keyboard focus then goes back to the account's actions menu button in the table, or, when
the account's row has gone with the account, to the Agent accounts tab in Settings' list of sections, its focus ring
showing only when the last input was a key.

## The account settings dialog

**Settings**, the second entry of an account's actions menu, with a sliders icon, opens a modal dialog of that one
account's settings. It is titled "Account settings", whichever account it is opened on. The first line of its body is
the account's name alone, with the email it is signed in with under it as in the account details dialog (above); its
plan, login state, directory and usage are left to that dialog. Then come the account's settings, as rows like
Settings' own, a name with a line under it and the control at the row's end; each row's line says what its switch does
in the position it is in, and changes with it: **Share default configuration**, for an account the user owns (see
"Sharing the default configuration" below), then, last, **Disable account** (see "Turning an account off" below).

It has no footer, closes, follows the account, tells of a login that succeeds and closes by itself when the account is
removed as the account details dialog does. Opened from the account's actions menu, it hands keyboard focus back the
same way. Settings also opens it by itself as Settings opens, by **View in Settings** (see "Starting a session on an
account whose last change is incomplete" in `docs/product/sharing-the-default-configuration.md`), with keyboard focus on
the Share default configuration switch, scrolled into view; closing a dialog opened so puts keyboard focus on the Agent
accounts tab, its focus ring showing only when the last input was a key.

## Turning an account off

Every account, the default account included, has a **Disable** switch, off to begin with, in the table's Disable column
and, as the **Disable account** row, last in its account settings dialog. Turning the switch on turns the account off.
Its accessible name is "Disable" (or "Disable account") and the account. The column heading's "?" help tip says,
whatever the switches' positions, what being off means: the account no longer appears in account choices or usage
displays, except while a running session still uses it, and new sessions will not use it, while running sessions keep
running. The **Disable account** row's line follows its switch: while it is off, that once it is on the account no
longer appears in account choices or usage displays, except while a running session still uses it; while it is on,
that the account is disabled, with the same consequences; both add that new sessions will not use it and running
sessions keep running. The account stays out of use for new work until the user turns the switch off again: nothing
turns an account back on by itself, after a time or otherwise.

While an account is turned off:

- **No session is opened on it, handed off to it or switched onto it**, by anyone, the user included: the daemon refuses
  with `account_disabled` (see "When the agent or the account cannot open a session" in
  `docs/product/opening-sessions.md`, "What can be handed off" in `docs/product/handing-off-sessions.md` and "When a
  switch fails" in `docs/product/switching-session-accounts.md`).
- **A new session that names no account passes over it** (see "Which account a session uses" in
  `docs/product/opening-sessions.md`), and so does a session started by another session where it would otherwise run on
  its caller's own account (see "The agent and account of a session a session starts" in
  `docs/product/hub-orchestration.md`).
- **The window's account choices leave it out**: the session and handoff dialogs' account pickers do not list it and
  open on another account (see the **Agent** field in "The session dialog" in `docs/product/opening-sessions.md`), a
  session opened with defaults takes another account, or is unavailable when none is left (see "Opening a session with
  defaults" in `docs/product/opening-sessions.md`), and a session row's **Switch account** submenu does not list it (see
  "Session rows" in `docs/product/sidebar-session-rows.md`). Where a choice already holds it, it stays listed:
  - in the session and handoff dialogs, when the account the field ends on is turned off, it is listed, marked
    **Disabled**, but cannot be picked, and the dialog cannot be submitted on it;
  - in the Switch account submenu, a session's own account stays listed, checked, whether or not it is turned off;
  - in the workspace and project dialogs' account pickers, the account the workspace or project named when the dialog
    opened, and the one picked in it now, stay listed, marked **Disabled**, and can still be picked, since a workspace's
    or a project's account is a lasting preference (see "Agent config directories" in `docs/product/workspaces.md` and
    "The project's account, model and reasoning effort" in `docs/product/projects.md`). A workspace or project whose
    account it is keeps it; only opening a session on it is refused.
- **No usage window is started on it automatically** (see "When an account is kicked" in
  `docs/product/starting-usage-windows.md`).
- **Its usage is shown nowhere outside this section**: the rail's account quota panel does not list it, and an agent
  whose accounts are all turned off has no tab there (see "What the panel shows" in
  `docs/product/account-quota-panel.md`); the menu bar icon's quota submenus do not list it, and their opening line
  draws no bars for it (see "The icon's menu" in `docs/product/menu-bar-icon.md`); the rail button's indicator and the
  menu bar icon draw none for it (see "The selected session's quota indicator" in `docs/product/account-quotas.md`);
  and `list_agents` does not list it, the caller's own account included (see
  `docs/product/listing-agents-from-a-session.md`). The one exception is the selected session's own account while
  that session is running on it — starting, working, waiting for the user or at its prompt, not interrupted or archived: the
  rail's indicator and the menu bar icon still show its quota, and the quota panel and the menu bar icon's quota
  submenu still list it, marked **Disabled**; when it is also the current workspace's account, that submenu's opening
  line draws its bars.

The sessions already running on it are not affected, and resuming, restarting or reopening a session on it is never
refused for this. Its quota is not read, and the reading held for it is discarded, so its Usage cell shows a dash,
except while a session is running on it, which keeps its quota read as before (see "Which accounts have a quota" in
`docs/product/account-quotas.md`). Its row in the accounts table looks like any other, but for its switch and its
Status cell, which says **Disabled** in place of its login state, with no Log in icon button (see "The accounts table"
above); its account dialogs do not show it as turned off.

**The switch** saves at once, on its own, and shows the daemon's recorded choice, which every window shares, moving
when it changes. A refusal is shown in an error alert, the switch keeping its position; a press while the previous one
is still unanswered is ignored. A client turns an account off or on with the protocol request `set_account_disabled`.
Turning an account back on reads its quota at once, and while **Start usage windows automatically** is on, that reading
starts any window it shows has not begun counting.

Whether an account is turned off is kept by the daemon on this machine. A configuration export that includes the
accounts carries it for the accounts the user owns and for each listed agent's default account. An import gives it to
the accounts it creates, never to an account the user owns that already exists, and turns the default account off or
back on as the file has it (see "The accounts" and "Importing accounts" in
`docs/product/configuration-export-and-import.md`). An agent can read
it — `get_settings` marks each account that is turned off — but no tool turns an account off or on (see "Application
settings: `get_settings` and `update_settings`" in `docs/product/agent-settings-tools.md`).

## Sharing the default configuration

Every account the user owns has a **Share default configuration** row in its account settings dialog, above **Disable
account** (see "The account settings dialog" above): the name with a "?" help tip, a line under it, and the switch at
the row's end. The line follows the switch: while it is off, it explains that turning sharing on links the account's
configuration to its agent's default account's directory and moves its conversation history there, where the history
stays after sharing is turned off; while it is on, it confirms that the configuration is linked to that directory and
the conversation history has been moved there, where it stays after sharing is turned off. Both name that default
account by its current name, using the current language's standard name when it has no custom name, and show the name in
the inline reference style. Renaming the default account updates the line while the dialog is open. The line is left out
while a change runs and while the last change is incomplete. The default account has none. The switch's accessible name
identifies the account. A change is carried out at once or not at all (see "When a change is carried out" in
`docs/product/sharing-the-default-configuration.md`), so the switch is either free to use or unavailable, and says
which. Unavailable, it follows "How such a control behaves" in `docs/product/controls-unavailable-for-a-reason.md`: a
press on it is ignored, and where there is a reason, its tooltip and its description for assistive technology say why,
with nothing under the row's line repeating it.

A help tip beside the row's name says, one line each, that configuration (skills, plugins, settings and more) is linked
to the default account's directory and conversation history is moved into it, what is never shared for the selected
agent, and that after sharing is turned off the account's conversation history stays in the default account's
directory, except the conversations of its own sessions, which are moved back into its directory; and, while the
account has idle sessions, that changing it first ends that many idle sessions of the account and resumes them
afterwards. The rules are in "What is shared" and
"Turning sharing off" in `docs/product/sharing-the-default-configuration.md`.

The switch saves independently of the account's name or directory. It shows the daemon's recorded choice, which changes
as soon as a change starts, so during a change it shows the change's target. While the last change is incomplete — it
failed, or the daemon stopped during it — and no change runs, the switch instead shows the position it had before that
change, the opposite of the recorded choice: turning it asks again for the recorded choice, which the daemon carries out
as the retry (see "The sharing choice" in `docs/product/sharing-the-default-configuration.md`). From the switch, an
incomplete change can therefore only be tried again in the same direction; it cannot be turned back until a retry
succeeds. The one exception is turning sharing on that failed because the default account's directory has moved since
sharing was turned on (the cause `default_moved`), which asking again cannot mend: the switch then shows the recorded
choice, on, and turning it off, then on again, shares the new directory. Every window shows the same state, from the
account's sharing state (see "The account's sharing state" in `docs/product/sharing-the-default-configuration.md`). The
reason the switch is unavailable, where it has one, is its tooltip and its description for assistive technology:

| State | The switch | Its reason |
|---|---|---|
| Free, off or on, with or without idle sessions of the account | Can be turned | None; the row's line says what turning it on does or that the account shares, and the idle sessions a change would end are in the help tip. |
| Sessions of the account working | Unavailable | That sharing cannot be changed while that many of the account's sessions are working, and to wait for them to finish. Which sessions count as working is in "When a change is carried out" in `docs/product/sharing-the-default-configuration.md`. |
| The account being signed in | Unavailable | That sharing cannot be changed while the account is being signed in. With sessions working too, both, one line each. |
| The daemon's host cannot make the file links sharing is made of — Windows without Developer Mode, say — and the switch showing off | Unavailable | The refusal's message: that the computer running the daemon cannot share the default configuration, and how to turn on Developer Mode (see "The sharing choice" in `docs/product/sharing-the-default-configuration.md`). It takes the place of the lines about sessions and signing in. |
| The daemon's host cannot make those file links, and the switch showing on | Can be turned, to turn sharing off | None, and nothing about the host; once sharing is off, the row above applies and its message explains why it cannot be turned on again. While sessions of the account are working or it is being signed in, the switch is unavailable with the lines about those, as in the rows above. |
| A change running | Unavailable | None: a progress bar (below) describes it. |
| The last change incomplete | Its position before that change (on, after a moved default directory) | None; an amber warning mark follows the switch (below), and the switch is described by the mark's title. |

Text typed into an idle session's conversation view but not yet sent is not seen, and is lost when the change ends that session
(see "When a change is carried out" in `docs/product/sharing-the-default-configuration.md`); the switch does not warn
of it.

While the account's sessions are working or it is being signed in, that reason is the switch's tooltip and description
alongside a progress bar or the warning mark too, in place of the description they give it. The progress
bar stands under the row, across its width. The switch is also
unavailable while this window's own request for a change is still unanswered, and shows the recorded choice meanwhile.

**While a change runs**, a progress bar stands under the row, labelled with the direction, turning sharing on or
off, and following the change's phases (see "When a change is carried out" in
`docs/product/sharing-the-default-configuration.md`). While it waits for another account's sharing change to finish,
while it ends the idle sessions, and while it resumes them, the bar is indeterminate and says which in place of a
count. While the entries change, it shows how many have been processed out of the total, as its value too, with the
entry being processed named under it as a code chip; until the first entry, while a background quota or model check
of the account finishes, it is indeterminate and says it is waiting to start. The direction is announced when the
change starts, together with the phase when that is not the entries, and each later phase is announced as it begins,
except entering the entries phase, which keeps what was last said.

**When the change ends** the result is shown at the switch at once. A change that completed leaves nothing beside it.
One that did not complete — whether it failed just now or the daemon was stopped during it — is shown as an amber
warning mark right after the switch, in the row, named "Last sharing change", with nothing written beside it (see
"Failures, warnings and notes marked at their point" in `docs/product/error-alerts.md`). The mark has no retry button:
turning the switch is the retry. Its popover holds, in order:

- a title saying that turning sharing on (or off) could not finish, or, after a daemon restart, when nothing is known
  of the failure, that the last attempt to turn it on (or off) did not finish;
- for a failure, why: with the entries all hit by one cause, that cause's line, naming the entries it hit compactly,
  the first by name and the rest as a count ("You do not have permission to change `skills/` and 1 more."), a
  conversation by the name of a session that records it; with no entry listed and a named cause of the change as a
  whole (see "When a change is carried out" in `docs/product/sharing-the-default-configuration.md`), that reason;
  otherwise — several causes, or a cause with no line of its own — that some files or folders could not be changed;
- what to do: where that one cause has a fix of its own, that fix; otherwise to turn the switch on (or off) again to
  try once more, or, after a moved default directory, to turn it off, then on again;
- with several causes, one line per cause as above, each going on with what to do about its cause;
- where a fix stood in the place of the way to try again, the way to try again;
- with idle sessions of the account, the line saying that changing sharing ends and resumes them, since a retry does
  too;
- each entry with what it was left as and the raw diagnostic, or, with no entry listed, the one raw reason the change
  failed, when there is one.

Where a cause has no line of its own (`other`), what to do about it says that the system's own reason is below, since
the raw reason follows in the same popover. The switch is described to assistive technology by the popover's title.
The title alone is announced, and only when the failure follows a change this view saw running — not for a mark
already there when the dialog opens, nor after a daemon restart, nor in the window that asked for the change, where
the error alert below speaks it.

The causes and what each covers are in "When a change is carried out" in
`docs/product/sharing-the-default-configuration.md`. The mark stays while the account's last change is incomplete
and no change runs; the failure's details are dropped once the next change records its choice, so a retry refused
or stopped before that keeps them. When the mark goes while keyboard focus is on it or in its popover, focus moves to
the switch. In the window that asked for the change, a change that ends without completing also opens an error alert
saying so, with its reason and what to do, and the mark stays at the switch as its lasting state; every other window,
and a window that finds the change incomplete later, shows the mark alone. A refused request (an account in use, a
change already running) is shown in an error alert too, the switch keeping its position.

While the account's last change is incomplete and no change runs, starting a session on it from the window asks the
user first (see "Starting a session on an account whose last change is incomplete" in
`docs/product/sharing-the-default-configuration.md`).

## Adding, editing and removing an account

**Add account**, the icon button at the end of the agent strip, opens a form that asks for the agent, starting on the
agent of the tab in view — every added agent is listed, in the list's order (every agent while the list is undecided),
except an agent that has only its default account (see "The accounts the user owns" above), and can be picked, one that is not installed included and marked with a Not installed badge after its name, since an
account may be set up before its agent is, unlike the agent pickers elsewhere (see "Which agents the agent pickers list"
in `docs/product/workspaces.md`) — then a name and a directory, which can be typed or picked with the directory picker
(see "Browsing directories" in `docs/product/projects.md`). Editing an account offers its name and its directory, never
its agent: a directory belongs to one agent's layout. The directory is checked for being absolute (or starting with
`~/`) and for not being already used by another account of the same agent, the default account included (the full rules
are in "Agent config directories" in `docs/product/workspaces.md`); one that does not exist yet is accepted, and the form
says that it need not exist yet. A directory already in use is refused by the daemon once saving is attempted, and the
refusal is shown in an error alert naming the account that uses it — the default account by the name it is shown under —
with the form left open and what was entered kept. For a Grok Build account the form adds that the directory has to be a
Grok home that Grok has already been run against, which is checked when a session launches.

For a new account, the directory is filled with the selected agent's usual directory followed by a hyphen and the
smallest available positive integer: `~/.claude-1`, `~/.codex-1` or `~/.grok-1` to begin with. A path is unavailable if
it still exists in the home directory, is registered to any account, or is an agent's resolved default account
directory. Removing an account alone does not free a number while its directory remains on disk; once neither the
path nor an account's reference to it remains, that number can be used again. For example, with `~/.claude-2` still
occupied and `~/.claude-1` free, the next Claude Code account starts with `~/.claude-1`.

The generated directory follows the agent choice until the user types a directory or chooses one in the picker;
after that, changing the agent or finishing the directory lookup keeps what the user entered, even if it is blank.
Editing an account keeps its existing directory, and saves only the name or the directory the user changed; either
one changed elsewhere while the form is open shows the current value (see "A form while its record changes elsewhere"
in `docs/product/concurrent-edits.md`). While the home directory is being read, a new account's directory
field is empty and can be filled manually. If that lookup fails, the field stays empty and a compact error alert
offers a retry; entering or choosing a directory dismisses that alert and lets the user continue without the lookup.

Every account is named by the user, and the name is required: it is stored trimmed, and one left blank is refused. A
name has to be unique within its agent, compared trimmed and ignoring letter case; accounts of different agents may
share a name. A name already taken by another account of the same agent, or by the default account — the name it is
shown under, which is the name the user gave it or else its name in the current language — is reported under the name
field. So is the English word "Default", which is reserved for the default account in every language.

Pointing an account at another directory ends a login running for it and any sign-in to or sign-out of one of its MCP
servers (see "Signing an account in to and out of an MCP server" in
`docs/product/account-mcp-servers-and-connectors.md`), and an account that shares the default
configuration, or whose last change of it is incomplete, has its sharing undone first (see "Removing or repointing a
sharing account" in `docs/product/sharing-the-default-configuration.md`). For a Grok Build account, the directories of
Octoboard's own that its background runs were made against for the directory it leaves are removed (see "Where Grok
Build's readings run" in `docs/product/account-quota-readings.md`).

Removing an account — what it clears, its confirmation, and its option to move the account's directory to the Trash —
is in `docs/product/removing-accounts.md`.
