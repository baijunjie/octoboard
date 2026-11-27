# Opening a session

New console session from the console header, the console sessions section's empty row, and the conversation view's offer of the
same action open a dialog before anything is launched. New session under a project opens the same dialog for that
project. The sidebar's **+** buttons can also open a session without the dialog, on the values the dialog would open on;
see "Opening a session with defaults" below.

## The session dialog

The dialog is titled "Open session" for a project session and "Open console session" for a console session; the first
sentence of its body names the project, or the console, the session will be opened in.

A project session's dialog opens with two tabs at its head, **New conversation**, selected by default, and **Resume
conversation**: the **Resume conversation** tab starts with a required **Session ID** field alone, and shows the fields
that follow only once the conversation is found; its agent and account are never picked there, and it has no **Report
to** field (see `docs/product/resuming-a-conversation-by-its-session-id.md`). What is typed or picked is kept across a
switch between the tabs, while the Advanced section folds back closed. The dialog for a console session has no tabs, and
neither has the dialog opened from a console session's focus mode, whose session always starts a new conversation.

A dialog without tabs, and the **New conversation** tab, offer these fields in this order:

- **Name** (optional) — the empty field previews the default name: the project's name for a project session, or the
  console's name for a console session, followed by the session label in the UI's current language. Leaving it empty
  uses that default when the session is created, with no numeric suffix; multiple sessions can have the same name. The
  field stays empty until the user enters a custom name. The dialog removes surrounding whitespace from an entered name
  and uses the default when nothing remains; a custom name gets no session label added. Renaming the parent or changing
  the UI's language affects future defaults; existing sessions keep their created names. A task title can still appear
  before either kind of created name, as described in "Displayed names" in `docs/product/session-titles.md`.
- **Agent** — an agent picker joined to an account picker, as in the project dialog. The agent picker lists the agents
  that can be picked, in the order of the added agents, with their icons and names, and otherwise only the one it holds
  (see "Which agents the agent pickers list" in `docs/product/consoles.md`). An agent whose default account and every
  named account are turned off is left out altogether, even while selected, whether automatic account selection is
  on or off. Quota exhaustion, being logged out or a sharing change alone does not hide an agent. The field opens on
  the default resolved in "Which agent a session uses" below when that agent can be picked, otherwise on the first
  agent that can, including automatic fallback to another agent with a usable account when enabled. If the selected
  agent's last enabled account is turned off while the dialog is open, the field falls back by that same rule. The
  account picker offers only that agent's accounts, in the saved display order (see "Reordering accounts" in
  `docs/product/agent-accounts.md`), and is shown even when the default account is the agent's only one,
  offering that account alone. It opens on the account "Which account a session uses" below describes. There is no
  inheritance entry: both pickers settle concrete choices for this session. An agent the user picks stays selected
  while it can be picked; automatic fallback for unavailable accounts applies only to the initial choice. An account
  the user picks is retained even if a later reading makes it unavailable, and then prevents submission.
  Each account in the picker carries a compact usage bar (see "In an account picker" in
  `docs/product/account-quotas.md`). A used-up account (see "A used-up account" in `docs/product/account-quotas.md`) is
  listed and can be picked, with a short note under its name saying it is used up and when it resets, and its usage bar
  drawn grey. When the account the field would open on, or would fall to when the user turns to another agent without
  having picked one of its accounts, is used up, the field takes the first account of the same agent that is usable —
  not used up, not logged in, turned off or having its sharing changed — in the picker's order. When the chosen account
  is used up all the same — every account of the agent is, the agent's only account among them, the user picked it, or a
  reading arrives while the dialog is open — nothing is marked invalid and the dialog can be submitted: the session opens
  on that account and stops on its usage limit until the limit resets. An account whose sharing of the default
  configuration is being changed, which the daemon refuses a session on meanwhile (see "When a change is carried out" in
  `docs/product/sharing-the-default-configuration.md`), is listed but cannot be picked while the change runs, keeping
  its usage bar and its description but with no note under its name, as the change ends on its own; the field passes
  over it as it passes over a used-up account; and when the chosen account is one all the same, the field says under its
  pickers that its sharing is being changed, to choose another account or wait, and the dialog cannot be submitted until
  then. An account that is not logged in (see "An account that is not logged in" in `docs/product/account-quotas.md`) is
  listed and can be picked, since the reading may be wrong and the user is at the session's conversation view to log in: a short
  note under its name reads "Not logged in", and its description says it was last read as logged out and that a session
  may ask to log in. The field still passes over it as it passes over a used-up account; when the chosen account is one
  all the same — the user picked it, every account of the agent is one, or a reading arrives while the dialog is open —
  nothing is marked invalid and the dialog can be submitted, and a warning under the pickers says that the account was
  last read as logged out, that the session opens all the same and its agent may ask to log in, and to log in in the
  conversation view if it does, or to choose another account. The session then opens and says so in its conversation view (see "When the
  agent or the account cannot open a session" below). A turned-off
  account (see "Turning an account off" in `docs/product/agent-accounts.md`) is not listed, and the field passes over it
  as it passes over a used-up account. When the agent has no usable account, the field passes over an account that is
  not logged in, turned off or having its sharing changed to the first account of the agent that only its used-up quota
  keeps from being usable, since a session can still open on that one. Only when the account the field ends on is
  turned off all the same — every account of the agent is turned off, not logged in or having its sharing changed but
  at least one is still enabled, the account was turned off while the dialog
  is open and another remains enabled, or the **Resume conversation** tab settles on it — is it listed, and then it
  cannot be picked: its usage bar stays and a short note
  under its name reads "Disabled", with the full reason as its description for assistive technology; the field says
  under its pickers that the account is turned off, to choose another account or turn it back on in Settings, and the
  dialog cannot be submitted until then. The **Resume conversation** tab keeps the conversation's own agent and account
  even when every account of that agent is turned off; it never substitutes another agent or account. An account that
  is turned off is described as turned off, whatever its quota or its sharing, or whether it is logged in. An account
  whose last change of sharing is incomplete can be picked, and
  submitting on it asks the user first (see "Starting a session on an account whose last change is incomplete" in
  `docs/product/sharing-the-default-configuration.md`). Switching agents retains each agent's account choice separately.
  If a remembered account is removed while the dialog is open and its agent can still be picked, that agent stays
  selected and its account falls back to the account the field would open on for that agent (see "Which account a session uses" below); with its last named
  account removed, the picker stays, offering the default account. Switching agents returns focus to the Agent picker.
- **Report to** (project sessions only) — by default, the session reports directly to the user. The other choices are
  the console's console sessions that are neither archived nor still *starting*, the most recently started first, each
  shown beside its colour, the same one the session's binding badge will carry (see "The binding badge" in
  `docs/product/sidebar-session-rows.md`). The chosen console session receives this session's reports. With no eligible
  console session, the dialog omits the field and starts an independent project coordinator. A session still starting is not
  offered because its launch may yet fail
  and remove it; `open_session` refuses one named as the owner (`unknown_session`), as it does an archived one, which
  the dialog does not offer either. A binding can change afterwards — the owner hands the session to another, an
  independent project coordinator sets one as its parent or the user binds it to one, or the owner or the user
  releases the session, leaving it independent; see `docs/product/changing-session-owners.md`. A session the console
  session itself starts is always bound to it, and one a project session starts is bound to that project session; one
  started on another session's request is bound to nobody; see "Which sessions an owner drives" in
  `docs/product/hub-orchestration.md`. The choice is offered from the project list and the conversation view's **New session**
  offer outside focus mode. Opened from a project's focus mode the dialog has no such field and the session is always an
  independent project coordinator; opened from a console session's focus mode it has none either, and shows a line
  saying the session reports to that console session instead, which is the binding it gets (see
  `docs/product/focus-mode.md`). Should that fixed console session become unavailable — archived or gone — no session is
  opened, and the dialog turns into a failure modal titled that a session cannot be opened, which identifies the
  unavailable owner, with its name set apart as a chip, and offers only its acknowledgement, which closes the dialog
  (see "The failure modal" in `docs/product/error-alerts.md`). A console session chosen in the optional Report to picker
  becoming unavailable returns the field to its default of reporting directly to the user, keeping the form open. The **Resume
  conversation** tab has no such field, since a resumed session is never bound (see
  `docs/product/resuming-a-conversation-by-its-session-id.md`).

After these fields, the collapsed **Advanced** section offers the model, reasoning effort and compatibility switches for
this session. It initially shows what the session would inherit for the selected agent (see "Which model and reasoning
effort a session uses" below); untouched values keep following it, and changes apply only to this session, including
when resumed. The choices, clearing and account-specific lists are described in "The Advanced section" in
`docs/product/model-and-reasoning-effort.md`, and the switches in "Where the switches are set in the window" in
`docs/product/compatibility-switches-in-launch-settings.md`.

A console session has no project or Report to field and is never bound to another session. Opening it with the daemon
protocol's `open_session` accepts an explicit agent and account as the dialog does. Its `title` is stored trimmed, and
one that is absent, `null` or blank uses the parent's current name alone: the console's name for a console session, or
the project's name for a project session. The daemon words no default name in the UI's language; the UI supplies its
localized default explicitly when no custom name was entered.

## Starting the session

**Every new session is listed at once as *starting*,** before its agent has been launched, and the launch goes on behind
it (see "The launch environment" in `docs/product/launching-agents.md`). The dialog does not wait for the launch: it
closes as soon as the session is recorded, and the session's conversation view says it is starting until the agent is up (see
"Loading" in `docs/product/conversation-view-reconnecting-and-loading.md`). A refusal that can be known before anything
is recorded — an unknown owner, an unavailable agent or one that is not added, a turned-off account or one not logged
in, a model the agent does not offer, the refusals about a conversation to resume (see "Opening a new session on a found conversation" in
`docs/product/resuming-a-conversation-by-its-session-id.md`) — is still shown while the dialog is open, in an error
alert over it, and the dialog stays open. A session an agent opens with `open_session`, and the session an approved
request for one starts (see "On approval" in `docs/product/session-requests.md`), are listed as *starting* the same way,
but the agent's call, or the approval, is answered only once the launch has settled, with the launch's own refusal when
it fails.

The dialog takes no task: once up, a session the user opens by hand is in *awaiting instructions*, sitting at the
agent's prompt, and is given its work by typing into its conversation view; one opened on a found conversation is *done* instead,
since it has a conversation from the start (see "Done, awaiting instructions and child sessions working" in
`docs/product/session-statuses.md`). Only a session started with `open_session` — by a
console session or a project session — or on another session's request that the user approved is handed an opening
prompt, the brief it is started with (see "Handing out a task: the brief" in `docs/product/hub-orchestration.md` and "On
approval" in `docs/product/session-requests.md`); once up, it is in *working*.

A session in a folder its agent has not been told to trust can first stop on that agent's own trust confirmation, before
it takes up its task or reaches its prompt. A resumed session can stop on it as well; since a session left interrupted
is relaunched only when it is selected or resumed, that is when its confirmation appears. In a project session
Octoboard presses that confirmation for the user once they have given permission — for that project, or for a folder
its directory lies under, whichever agent asked — or asks them first; a console session's is pressed without asking.
See `docs/product/folder-trust.md`.

If the launch itself is refused — the directory cannot be reached, the agent binary is not on the user's `PATH` (on a
fallback environment where the user's shell environment could not be captured, with why; see "The launch environment"
in `docs/product/launching-agents.md`), or another of the refusals in "What refuses a launch" in
`docs/product/launching-without-octoboards-additions.md` — the *starting* session is removed again and no session is left behind. What only
keeps Octoboard's additions from the launch refuses nothing: the session starts without them and says so in its
conversation view (see the same doc). For a session opened from the dialog, or with defaults (see "Opening a session with defaults" below), the
failure is reported in an error alert titled "Could not start the session", whose first line names the session, and
which gives the reason, worded from the failure's own code in the UI's language, with any raw text the cause carried
under **Error details** (see "The error alert" in `docs/product/error-alerts.md`); for an agent binary not found on a
fallback environment, the capture's own failure is laid out beneath that line, a capture that ran out of time with the
command that did not finish and its time limit and the likely cause, followed by what to fix. Should the session's record itself fail to be removed, it is left *interrupted* instead,
and the error alert is shown all the same. For the `open_session` tool and an approved session request the failure is
reported through that call instead (see "When an approval cannot be carried out" in `docs/product/session-requests.md`
for the latter). A missing config directory does not fail a brand new session for the other two agents: it has no
conversation to lose, so Claude Code creates the directory itself and Octoboard creates it for Codex.

## When no agent can open a session

**When no agent is both added and installed, the window offers no way to open a session, before any of that** (an agent
counts as installed until it has been determined unavailable; see "Which agents the agent pickers list" in
`docs/product/consoles.md`). Every way into the session dialog is disabled: the console header's **+**, each project
row's **+**, the **+** of either focus mode's header and of each project in a console session's focus mode; the
project's empty row has no action, in the project list and in a project's focus mode alike; and no **+** offers to
open a session with defaults (see "Opening a session with defaults" below). The project's empty row gives the same
reason and icon as the console sessions section, replacing the offer to create its first session. Where the window
says why:

- when some supported agent is installed, or not yet determined unavailable, but none of those is added, the conversation view's
  empty panel, where it would otherwise offer a new session, says that no agent is added and offers **Add agent** (see
  "A console with nothing in it" in `docs/product/conversation-view-with-no-session-selected.md`); the console sessions
  section and a project's empty row, with room for less, say only that no agent is added, beside a bot icon;
- when every agent has been determined unavailable, the conversation view's empty panel, where it would otherwise offer a new
  session, says that no agent was found and how to make one available; the console sessions section and a project's
  empty row say only that no agent was found on the user's `PATH`, beside a crossed-out bot icon (see "The console
  sessions section and the project list" in `docs/product/sidebar.md`).

If this state comes about while the session dialog is open — the last such agent removed or found unavailable meanwhile
— nothing is opened, and the dialog turns into a failure modal titled that a session cannot be opened, saying that no
agent is available to open a session, with nothing but its acknowledgement, which closes the dialog (see "The failure
modal" in `docs/product/error-alerts.md`).

The dialog shows the same failure modal when every added, installed agent has all its accounts turned off, whether
that is already true when it opens or becomes true while it is open. This does not disable the entry points above or
change the agent selected for opening a session with defaults.

## When the agent or the account cannot open a session

**The daemon refuses to open a session of an agent that is not added.** Whatever opens it — the dialog, a session opened
with defaults, the `open_session` request (with `resume_agent_session_id` too), a console or project session's
`open_session` tool, or an approved session request — a new session whose agent, once resolved (see "Which agent a
session uses" below), is not on the list of added agents is refused with `agent_not_added`, and nothing is recorded. The
refusal names the agent and says it is not added, pointing to Settings → Agent accounts; in the window it is shown in an
error alert offering **Add agent** (see "Recovery and unexpected errors" in `docs/product/error-alerts.md`). A session
request is refused that way before the user is asked, and again on approval should the agent have been removed meanwhile
(see `docs/product/session-requests.md`). Handing a session off to an agent that is not added is refused the same way
(see "What can be handed off" in `docs/product/handing-off-sessions.md`). While the list is undecided (see "Added
agents" in `docs/product/agent-accounts.md`) nothing is refused for it; a list the user has emptied refuses every agent.
An agent that has been determined unavailable is refused as unavailable (`agent_not_available`) rather than as not
added. Only a session being opened is checked: a session of an agent removed since keeps running, and resuming,
reopening or restarting it is never refused for this.

**The daemon refuses to open a session on a turned-off account** (see "Turning an account off" in
`docs/product/agent-accounts.md`). Whatever opens it — the dialog, a session opened with defaults, the `open_session`
request (with `resume_agent_session_id` too), a console or project session's `open_session` tool, a handoff's receiving
session, or an approved session request — a new session whose account, once resolved (see "Which account a session
uses" below), named or inherited, is turned off is refused with `account_disabled`, and nothing is recorded; the user's
own request is refused too. It is checked first, so a turned-off account is refused as turned off whatever its quota
says or whether it is logged in. The refusal carries `agent` and `account` (the
account's name; the default account under the name the user gave it, else `Default`). In the window it is shown in an
error alert, in the UI's language, saying the account is turned off, so a session cannot be opened on it; the next step
is to choose another account, or to turn this one back on, and the alert has a **Manage accounts** button (see
"Recovery and unexpected errors" in `docs/product/error-alerts.md`). An agent's tool call is refused with a reason in
English naming the account and the agent and saying to choose another account or turn it back on in Settings. A session
request is refused that way before the user is asked, and again on approval should the account have been turned off by
then (see `docs/product/session-requests.md`). Only a session being opened is checked: a session already on the account
keeps running, and resuming, reopening or restarting it is never refused for this.

**The user's own session opens on an account read as not logged in, and is told so.** A new session the user opens
from a window — the `open_session` request a window sends, from the dialog or a session opened with defaults, with
`resume_agent_session_id` too — whose account, once resolved, is found not logged in by the reading the daemon holds at
that moment (see "An account that is not logged in" in `docs/product/account-quotas.md`) is not refused: a quota
reading can be wrong, and the user is at the conversation view to log in if the agent asks. The session opens on that account
with the standing notice `account_sign_in_unconfirmed` in its conversation view's banner (see
`docs/product/standing-session-notices.md`), carrying `agent`, `agent_id`, `account` and `config_dir` as the refusal
below does; it says the account was last read as logged out, so the session may not be logged in, and to log in in the
conversation view if the agent asks. It is withdrawn from every running session on that account, its directory compared as the
same directory under any spelling, as soon as a later reading of the account finds it logged in. A reading that failed
for another reason raises nothing.

**The daemon refuses to open a session for anyone else on an account that is not logged in**, since nobody may be at
that conversation view to log in. Whatever opens it — a console or project session's `open_session` tool, a handoff's receiving
session, an approved session request — a new session whose account, once resolved, is found not logged in by the
reading the daemon holds at that moment is refused with `account_not_signed_in`, and nothing is recorded; the user's own
handoff is refused too. Where the quota is
checked as well (a handoff's receiving session, below), it is checked after the quota. The refusal carries `agent`,
`agent_id` (the agent's id), `account` (the account's name) and `config_dir` (the account's configuration directory,
the default account's as the daemon resolves it; absent while that is not known). In the window it is shown in an error alert, in the UI's language, saying the account is not logged in, so a session cannot be opened on it; the next step is to
choose another account, or to log in to this one, and the alert has a **Manage accounts** button (see "Recovery and
unexpected errors" in `docs/product/error-alerts.md`); for an agent Octoboard cannot log in, the alert says how to log
in with the agent's own CLI instead and has no such button (see "Agents Octoboard cannot log in" in
`docs/product/logging-accounts-in.md`). An agent's tool call is refused with a reason in English naming
the account and the agent and saying to choose another account or log in to it in Settings → Agent accounts. A session
request is refused that way before the user is asked, and again on approval should the account be found not logged in
by then; an owner's handoff the user is asked to approve is refused for it only on approval, as for a used-up account
(below).
Only a session being opened is checked: a session already on the account keeps running, and resuming, reopening or
restarting it is never refused for this.

**A used-up account does not keep a new session from opening.** Whatever opens it — the same openings as for a
turned-off account above, other than a handoff's receiving session — a new session whose account, once resolved, is used
up by the reading the daemon holds at that moment (see "A used-up account" in `docs/product/account-quotas.md`) opens on
it as on any other account, whether the account was named or chosen automatically, and stops on its usage limit until
that limit resets. Automatic choices still prefer a usable account (see "Which account a session uses" below), and the
window still marks a used-up account where it lists one (see the **Agent** field in "The session dialog" above).

**The daemon refuses a handoff's receiving session on a used-up account**, as it refuses a switch onto one (see "When a
switch fails" in `docs/product/switching-session-accounts.md`): a handoff whose receiving session's account, once
resolved, is used up by the reading the daemon holds at that moment is refused with `account_quota_exhausted`, and
nothing is recorded; the user's own handoff is refused too. The refusal carries `agent`, `account` (the account's name),
`window` (the used-up window's name in English, the same for every agent: `5-hour`, `Weekly`, `Monthly` or `Credits`,
or a window's own label when it carries one), `window_kind` (session, weekly or credit period), `window_minutes` (its
length, when known), `model_weekly` (when the same reading also has a model's own weekly window) and, when the agent
gives a reset time, `resets_at` in milliseconds since the epoch. In the window it is shown in an error alert, in the UI's
language, saying the account cannot run a session because it has reached that limit, the window named as everywhere
else in the UI (see "Quota windows" in `docs/product/account-quotas.md`): Claude Code's "session limit", Codex's "5h
limit", Claude Code's account-wide weekly window as "weekly limit for all models" when the reading also has a model's
own weekly window, and so on; a refusal that does not say what the window is names it as a limit of its `window` name.
The alert also says, when known, how long until it resets, counted from when the alert is shown; the next step is to
choose another account that has not reached its limit, or to try again once the usage limit resets. An agent's tool
call is refused with a reason in English naming the account, the agent and the window (the five-hour window as
"session" for Claude Code and "5h" for Codex, Claude Code's account-wide weekly window as "Weekly · all models" when the
reading also has a model's own weekly window, any other by its `window` name), about how long until it resets when
known, and saying to choose another account or wait for the reset. An owner's handoff the user is asked to approve is
refused for it only on approval, since its form lets the user choose another account (see "The user's approval of an
owner's handoff" in `docs/product/handing-off-sessions.md`). A session already on the account keeps running, and
resuming, reopening or restarting it is never refused for this.

**Nothing is opened while the daemon shuts down.** Once it has begun to, every opening above, and every resume, is
refused with `daemon_shutting_down` (see "Quitting" in `docs/product/application-lifecycle.md`).

With every agent determined unavailable, a console session's `open_session` tool is refused as well, with a reason it
can report that says the same (see "The console session's tools" in `docs/product/hub-orchestration.md`). Nothing is
refused for an agent being unavailable while availability is still being determined: a session then opens or fails
exactly as described above.

## Opening a session with defaults

While the platform's primary modifier is held — ⌘ on macOS, Ctrl elsewhere, each without the other — every sidebar **+**
that opens the session dialog turns into its quick form: it shows a bolt in place of the plus, and its tooltip and
accessible name say it opens the session **with defaults**. Pressing it then opens the session at once, without the
dialog. These are:

- the console header's **+**, New console session (see "The console header" in `docs/product/sidebar.md`);
- each project row's **+** (see "Project rows" in `docs/product/sidebar-project-rows.md`);
- the header's **+** in a project's focus mode (see "A project's focus mode" in `docs/product/focus-mode.md`);
- in a console session's focus mode, each project's own **+** and the header's **+** menu of projects, where the project
  chosen from a menu opened in this form is opened with defaults (see "A console session's focus mode" in
  `docs/product/focus-mode.md`).

The empty rows' and the conversation view's **New session** and **New console session** offers have no quick form; they always
open the dialog.

A **+** button pressed with the modifier opens with defaults even when the hold had not been noticed before the press.
The console session focus mode's menu of projects takes its form as it opens and keeps it until it closes, whatever the
modifier does meanwhile (see "The new-session menu" in `docs/product/focus-mode.md`). Creating from the keyboard
follows "Creating sessions from the keyboard" in `docs/product/sidebar.md`. The hold ends when the key is released,
when the window loses focus and when the page is hidden; a modifier already down while the window was in the background
is picked up once the pointer moves or a key is pressed.

The session opened is the one the dialog would open if submitted untouched:

- the localized default name (see **Name** above);
- the agent and account the dialog opens on (see "Which agent a session uses" and "Which account a session uses" below),
  sent as the session's own choice;
- no model, reasoning effort or compatibility switch of its own, so all follow the parent;
- a new conversation, never a resumed one;
- **an independent project coordinator** that reports directly to the user. In a console session's focus mode, the
  session reports to that console session, as it does when opened from the dialog there.

It is listed as *starting* and selected, as a session opened from the dialog is, and a launch failure is reported the
same way (see above). A refusal is shown in an error alert titled "Could not open a session". When the console session
it would be bound to is no longer available — archived or gone — nothing is sent, and an error alert titled "Cannot open
a session" says so, with the same message the dialog shows in that case, then the remedy: if that session was archived,
choose **View archive**, then **Reopen** on it; otherwise start a session with **New session**. It is a known failure
(`quick_create_owner_gone`) and asks for no report. The other cases below in which nothing is sent are titled "Cannot
open a session" too. Only one session opens with defaults at a time: further presses are ignored until the daemon has
answered the previous one. If the sidebar has switched to another console by the time the answer arrives, the session is
still opened but not selected.

When no agent is both added and installed, no **+** shows its quick form, and every one of them is disabled (see "When
no agent can open a session" above).

The agent and account follow the dialog's initial choice, including fallback to another agent while **Automatically
select an account** is on (see "Which agent a session uses" and "Which account a session uses" below). An account whose
last change of sharing is incomplete still asks the user first; cancelling opens nothing (see "Starting a session on an
account whose last change is incomplete" in `docs/product/sharing-the-default-configuration.md`).

A used-up account does not make it unavailable: when the choice settles on one, the session opens on it (see "When the
agent or the account cannot open a session" above). When the resolved choice ends, after the applicable fallbacks, on an
account that is not logged in, turned off or changing its sharing of the default configuration — no account of its
agent is usable or kept from being usable only by a used-up quota, and, with automatic selection on, no other agent has
a usable account — nothing can be opened with defaults:

- the **+** in its quick form is unavailable (see "How such a control behaves" in
  `docs/product/controls-unavailable-for-a-reason.md`): its accessible name stays its action, while its tooltip and its
  description for assistive technology briefly say that no account is available, and pressing it does nothing;
- pressing a **+** with the modifier before the hold was noticed, or **New session with defaults** from the keyboard
  (see "Creating sessions from the keyboard" in `docs/product/sidebar.md`), sends nothing and shows a known failure
  (`quick_create_unavailable`) saying only that no account is currently available to open a session. It has an
  acknowledgement button, with no recovery instructions, account-management button or request to report an issue;
- in the **+** menu of projects in a console session's focus mode, opened in its quick form, each such project is
  disabled, with a short note under its name saying no account is available; it stays reachable with the arrow keys,
  and its accessible name ends with that note.

Without the modifier, the same **+** opens the dialog as usual.

## Which agent a session uses

In descending priority:

1. the agent chosen for this session when it was opened;
2. the project's default agent;
3. the console's default agent for project sessions;
4. the console's default agent for console sessions.

A console session has no project, so it uses the agent chosen for that session, or the console's default agent for
console sessions when none is given; the default for project sessions never applies to it. Both console defaults are in
`docs/product/consoles.md`. Console sessions of different agents can run alongside each other in the same console, and
all read the same instruction file, described in "The console session's instruction file" in
`docs/product/launching-agents.md`.

This order supplies the initial agent for the session dialog, a session opened with defaults, and a session of a
project associated with "Detect from files" whose directory named no agent (see "The project's default agent" in
`docs/product/projects.md`). The dialog and quick creation first move to an added, installed agent if that initial
agent cannot be picked. MCP calls have their own initial preference for the caller's agent or the destination's
default, described in "The agent and account of a session a session starts" in `docs/product/hub-orchestration.md`.

While **Automatically select an account** is on, a new conversation without an explicit account tries all usable
accounts of its initial agent before considering another agent. If none can open a session, it tries the other added,
installed agents in added-agent order, applying the same account rules to each (see "Which account a session uses"
below). Accounts of different agents are never ranked against each other. This applies to the dialog's untouched initial
choice, quick creation, `open_session` (the request or the tool) and `request_session`. An explicitly named agent
restricts automatic selection to that agent; an explicitly named account is used as given. A manual choice in the dialog
also stays with that agent or account while its agent can still be picked and its account still exists. An agent with
every account turned off is excluded from the launch pickers regardless of this setting. Turning automatic selection off
adds no fallback to another agent for quota exhaustion, being logged out or a running sharing change.

Resuming a conversation, handing a session off to a specified agent and switching its account keep their specified
agent; none silently changes it under automatic account selection.

A session's agent is fixed for its lifetime. Resuming or reopening a session always relaunches the same agent — session
records belong to a specific agent and cannot be moved across agents.

## Which account a session uses

The account of the session's agent, in descending priority:

1. the account chosen for this session when it was opened;
2. the project's account for that agent, where the project does not leave it to its console — a project set to **the
   agent's default account** ends the chain there, whatever the console names;
3. the console's account for that agent;
4. that agent's default account.

A console session carries no project, so after its own account choice its chain goes straight to the console's
reference. A project leaves the account to the console for every agent it inherits for, which is how every project
starts (see "The project's account, model and reasoning effort" in `docs/product/projects.md`). While **Automatically
select an account** is off (see "Automatically select an account" below), a session opened without changing the
account picker runs under the project's account for its agent, or the console's, or the agent's default account when
neither pins anything. The session's account is named in its agent icon's tooltip and its accessible session name (see
"Session rows" in `docs/product/sidebar-session-rows.md`), and on the line beside the agent icon of its focus mode card
(see "What both views show" in `docs/product/focus-mode.md`) and of its row in the archive view (see "The archive view"
in `docs/product/archive-view.md`); wherever the agent's name is shown, it carries no account suffix.

While the switch is on, a new session whose account was not named first prefers the usable account of its initial agent
whose quota is to be spent first, ranked as set out below: mostly the soonest weekly reset, with a running five-hour
window deciding between weekly resets that are close together. If none ranks, it tries the usable account inherited from
the project or console, then the first usable account in that agent's saved display order. Only when that agent has no
usable account does selection try another agent as described in "Which agent a session uses" above. An unread quota or a
reading that cannot report a quota does not by itself make an account unusable. An account the session names still wins,
including an explicit choice of the agent's default account, which does not fall through to a project pin. On
`open_session`, `null` is that explicit choice of the default account, not the absence of a choice. Where an agent's
tool names an account, `default` is the same choice; leaving `account` out, or sending it blank, is not.

Who makes the pick:

- The new-session dialog computes it, shows it in the account picker, and sends it as the session's own choice. The user
  can still pick another agent or account. Until the user does, the choice shown follows the dialog's clock (see
  "A used-up account" in `docs/product/account-quotas.md`). The handoff dialog does the same for the receiving session (see
  "Handing off from the window" in `docs/product/handing-off-sessions.md`).
- Opening a session with defaults uses the same account the dialog would open on, and sends it the same way (see
  "Opening a session with defaults" above).
- `open_session` and `request_session`, when `account` is left out or blank, have the daemon make the same pick, in the
  caller's own console and in another console (see "The agent and account of a session a session starts" in
  `docs/product/hub-orchestration.md`).
- The **Resume conversation** tab does not follow the pick. It sends the agent and account that hold the conversation,
  shown locked, when that account can still be selected (see
  `docs/product/resuming-a-conversation-by-its-session-id.md`).
- `handoff_session`, when `account` is left out or blank, has the daemon make the same pick among its receiving
  agent's accounts only (see "Handing off from an owner's tool" in `docs/product/handing-off-sessions.md`).

For `open_session`, `request_session` and `handoff_session`, the caller's usable account can take the place of the
inherited account when both sessions are in the same console and use the same agent; see "The agent and account of a
session a session starts" in `docs/product/hub-orchestration.md`. Their automatically chosen agent and account are
settled when the call is made, so a session request keeps that pair while waiting for approval. A handoff's account
selection stays within its receiving agent and follows "Handing off from an owner's tool" or "Handing off from the
window" in `docs/product/handing-off-sessions.md`.

With automatic selection off, the new-session and handoff dialogs, and quick creation, still pass over an inherited
account that is used up, not logged in, turned off or changing its sharing, choosing the first usable account of the
same agent in saved display order; with none, an inherited account that is not logged in, turned off or changing its
sharing gives way to the first account of the agent kept from being usable only by a used-up quota (the handoff
dialog, which refuses a used-up account, then says why under its field; see "Handing off from the window" in
`docs/product/handing-off-sessions.md`). MCP calls retain their caller/project/console inheritance rules in
`docs/product/hub-orchestration.md`.

The dialog and the daemon rank the same way:

- Candidates are that agent's usable accounts. An account is not a candidate when it is used up
  (see "A used-up account" in `docs/product/account-quotas.md`): a five-hour, account-wide weekly, or credit-pool window
  at 100% or more, whose reset is still ahead or absent, drops the whole account. A model-specific weekly limit never
  does that, and it does not drive this pick either. Nor is an account a candidate while it is turned off (see "Turning
  an account off" in `docs/product/agent-accounts.md`), whatever its quota, while it is not logged in (see "An account
  that is not logged in" in `docs/product/account-quotas.md`), or while a change of its sharing of the default
  configuration runs.
- Candidates are taken in the user's order of that agent's accounts, the one the session dialog lists them in (see
  "Reordering accounts" in `docs/product/agent-accounts.md`); accounts that order does not name follow, the default
  account first, then the stored accounts in the order they are kept.
- The window that ranks is an account-wide weekly window, or a credit pool whose period is about a week (6 to 8 days,
  the ends included), the window "Quota windows" in `docs/product/account-quotas.md` calls **Weekly**. A five-hour
  window, a model-specific weekly window, and a monthly credit pool are not that window. How much of the five-hour
  window remains is not a key, but whether it is running and when it resets decides between accounts tied on the
  weekly reset, as below.
- The share used must be a finite number below 100. A reset that has passed (one at or before now) does not rank. A
  window with no reset time has not started counting, so its whole quota is still ahead: it ranks as if it reset one
  whole window length from now (a week when its length is not given), and the rules below apply to that time.
- On one account, the soonest such reset wins, then the larger remainder.
- Across accounts, the soonest weekly reset wins, so quota about to reset is spent first, with one exception: weekly
  resets less than **5 hours** (one five-hour window) after the soonest one count as the same deadline, and among those
  accounts the one whose **five-hour window is already running** goes first. A window is running when it has a reset
  still ahead and quota left; a reading holds a reset only for a window that is counting, so a window that shows none
  has not started. Of two running windows the sooner reset goes first, because what is left of a window is lost when it
  resets. Between accounts of which neither is running, or both are running with the same reset, the sooner weekly reset
  wins, then the larger remainder, then the earlier candidate. The 5 hours are measured from the soonest weekly reset,
  not from one account to the next, and exactly 5 hours later is not tied. One percent left that resets in an hour is
  chosen over ninety percent that resets in three days; an account whose weekly quota resets in 26 hours with its
  five-hour window running is chosen over one that resets in 24 hours with none, but not over one that resets in 4
  hours.
- An account used up on its five-hour window is not chosen even when its weekly window resets soon.
- The reading used is the one held for that account under the directory it points at now. A reading taken under another
  directory does not count (see "Which accounts have a quota" in `docs/product/account-quotas.md`).

When no account of the initial agent can be used and no other agent has one either, the dialog opens on the account of
the initial agent that becomes usable soonest: of the accounts kept off only by a used-up quota (not turned off, not
logged out, with no sharing change running), the one whose blocking window resets first. Where several windows of an
account are used up, that is the one that resets last, and a blocking window with no reset time counts as never. Equal
times keep the candidate order above. With none of those the dialog keeps the inherited account, and with automatic
selection off it follows the fallback above. The daemon settles the account the same way for a session that leaves it out (the tools
`open_session`, `request_session`, `handoff_session`): the first two open the session on that account, as the dialog
does. An automatically approved handoff is refused naming it; a handoff that asks the user starts its approval form on
it. With no
qualifying account, or with automatic selection off, the daemon falls back to the caller or project/console inheritance
rules above.

### Automatically select an account

The switch is a row of Settings' Agent accounts section (where it sits is in `docs/product/agent-accounts.md`). A
switch, **off to begin with**: whether a new session whose account was not named automatically chooses a usable
account, preferring the account of its initial agent whose weekly quota resets soonest and trying another added agent
only when that agent has no usable account. While the switch is off the row's description says what turning it on will
do, and while it is on it says what is happening now: a new session uses the account whose weekly limit resets soonest,
so usage left before a reset is not wasted. The daemon stores it as `auto_select_account` and keeps it, so every window
shows the same; how it saves is in "How switches save" in `docs/product/settings.md`. A console session may read it but
not change it, as with every setting of Agent accounts, and a configuration export that includes the accounts carries
it (see "Application settings: `get_settings` and `update_settings`" in `docs/product/agent-settings-tools.md` and "The
agent account settings an export carries" in `docs/product/settings-in-a-configuration.md`). Which account is chosen,
and who applies the choice, are above in "Which account a session uses". Turning it on or off changes no session
already open. It governs the initial agent and account of new sessions; explicit choices still win, and it does not
move a session that is already running (see "Automatically switch accounts at the usage limit" in
`docs/product/automatic-account-switch.md`).

## Which model and reasoning effort a session uses

A session uses its own model and reasoning effort choices, each independently, or inherits the current defaults for its
agent: a project session from its project, else its console's project session pair; a console session from its console's
console session pair. The inheritance, explicit clearing and persistence rules are in
`docs/product/model-and-reasoning-effort.md`. How the resolved values reach the agent is in "The model and reasoning
effort" in `docs/product/launching-agents.md`. Its compatibility switches are resolved the same way, each on its own,
with the agent-level value last (see "Which value a launch uses" in
`docs/product/compatibility-switches-in-launch-settings.md`).
