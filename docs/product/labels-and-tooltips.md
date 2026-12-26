# Labels and tooltips

How the window's controls and names are labelled where their text does not fit or is not shown, and which
explanations are kept out of the visible text.

## How a tooltip behaves

Every tooltip in the window is the application's own, drawn in its own styling and under one set of rules, whatever
carries it — a control, an indicator or a label too long for its space. The floating surfaces that hold more than a
label — the popover of a status mark (a failure, a warning or a note, see "Failures, warnings and notes marked at their
point" in `docs/product/error-alerts.md`) or of the "?" help tip (see "The help tip" below), and the rail's account
quota panel (see `docs/product/account-quota-panel.md`) — are drawn the same way, on the same surface, with the same
shadow and corners (a mark's and a help tip's popover have the tooltip's padding and text size too; the quota panel
keeps its own width, padding and text sizes, being a panel):

- It opens once the pointer has rested on what carries it for 500 ms. Within half a second of
  another tooltip closing it opens at once instead, so moving from one to the next does not wait again at each one,
  whether along a row of controls or between two marks side by side, such as a session's status glyph and its agent
  icon.
  On a control it also opens the instant the control takes keyboard focus, with no wait (see "Tooltips on icon-only
  controls" below).
- **Only one is open at a time**: opening one takes any other away.
- It goes the moment the pointer leaves what carries it, with no lingering, and it goes when what it sits over is
  scrolled. It also goes once what carries it is put out of use — as when a dialog, menu or popover opens over it (see
  "What an open dialog, menu or popover covers" in `docs/product/window-layout.md`) — even while the pointer rests where
  it was. It takes no pointer input of its own, so a press lands on whatever is under it.
- Where the system asks for reduced motion, it appears and goes at once, without fading or scaling.
- A tooltip on clipped text or a change row's status letter closes on any pointer press or key press in the window, even
  while waiting to open. It stays closed until the pointer leaves and returns, including when the press opens a dialog
  without moving the pointer. The tooltip showing an OSC 8 hyperlink's target in a session's conversation view also closes on any
  pointer press or key press (see `docs/product/terminal-links.md`). So does the tooltip on the tab of an added agent
  that is not installed, in Settings, Escape included, and it stays closed until the pointer is off the tab and the tab
  has lost keyboard focus, or until keyboard focus arrives on the tab again (see "Tooltips on indicators" below).
- **Escape inside a menu or a select's list closes only the tooltip.** While keyboard focus is in a menu, a submenu or
  a select's list of options, Escape with a tooltip shown there — the one on a clipped item or option label as well as
  one on a mark — closes the tooltip and nothing else: the menu or list stays open with focus where it was, and the
  next Escape closes it as usual. A tooltip still waiting to open does not hold the key back, so that Escape closes the
  menu or list at once. Elsewhere Escape is not held back by a tooltip on clipped text: in a dialog it closes the dialog
  together with any tooltip open in it, and outside dialogs and popups it goes on to whatever takes it, such as the
  agent in a session's conversation view.
- **A touch has no hover, so on a touch screen the same text opens in a popover.** Which of the two shows follows the
  input of the interaction, not the device: a mouse hover and keyboard focus open the tooltip, and a finger's or a pen's
  press opens the popover, on a phone, on a tablet with a trackpad and on a touch-screen laptop alike. A mouse press
  opens nothing extra, and neither does a keyboard press, since keyboard focus has the tooltip open already. The popover
  is drawn like the tooltip (the same surface, padding, text size and width) and takes focus while open; a tap outside
  it or Escape closes it — that tap does nothing else — and focus goes back to what held it. It opens on a mark that
  only carries a tooltip (which marks, see "Tooltips on indicators" below), and on a control unavailable for a reason,
  with that reason (see "How such a control behaves" in `docs/product/controls-unavailable-for-a-reason.md`). It does
  not open on an available control that has an action of its own, where a tap runs the action (an icon-only button, a
  menu trigger, a switch), nor on a mark inside a row, a button or an option, where the tap belongs to what holds the
  mark, nor on clipped text or a change row's status letter. Where a tap opens none, a touch screen has no route to the
  text.
- Text too long for the tooltip's width **wraps at word boundaries**. A single run with no boundary in it — a path, a
  long branch name — is broken within rather than widening the tooltip. A script written without spaces wraps between
  its characters, which is its word boundary.
- **All of a tooltip's text is on its surface, inside the window.** Text too tall for the room above or below what
  carries the tooltip, such as a process's long command in a short window, widens the tooltip as far as the text needs,
  up to the window's width less a small margin. Text that fits keeps the usual width.
- **A tooltip that is a value in full shows in the font family the value is drawn in.** Such a tooltip is a clipped
  label's full text (see "Names too long for their space" below), the full path of Settings' Default clone directory
  field (see "Default clone directory" in `docs/product/git-settings.md`) or an OSC 8 hyperlink's target in a terminal (see
  `docs/product/terminal-links.md`). So a value shown in monospace has a monospace tooltip — the session ID under the
  **Copy session ID** item's label, a path set in monospace (a directory path listed in Settings, see "How paths are
  shown" in `docs/product/settings.md`, and the file's path in the file viewer's header details), the Default clone
  directory field's full path — and a terminal link's target is shown in the terminal's own monospace font. A value
  drawn in the window's UI font, such as a branch name, a session's name or a path not set in monospace, keeps the UI
  font in its tooltip. Only the font family is carried over: the tooltip keeps its own text size and weight. A tooltip
  that is a sentence rather than a value — even one naming a path or a branch — is in the UI font.
- **A tooltip that is a left-to-right value in full reads as one left-to-right block in every language** — a clipped
  path's, branch name's, session ID's, file name's or account email's full text (see "Names too long for their space"
  below), the full path of Settings' Default clone directory field (see "Default clone directory" in
  `docs/product/git-settings.md`) and an OSC 8 hyperlink's target in a terminal (see `docs/product/terminal-links.md`).
  Under a right-to-left language too, it reads from the left, and where it is long enough to wrap, every line starts at
  the tooltip's left edge. A value on one line looks the same in either direction. A tooltip that is a sentence rather
  than a value — even one naming a path or a branch — reads in the window's direction, its lines aligned to the
  window's reading side.

Two places show the operating system's own tooltip instead, which follows the system's styling and timing: a link inside
a Markdown document in the file viewer, where — for a web or mail address, or a path in the project — the address it
leads to is also what assistive technology is given as the link's description (see
`docs/product/markdown-documents.md`), and the separators standing for the lines a diff leaves out (see "Expanding the
collapsed lines" in `docs/product/project-pane-git-change-viewer.md`).

## Tooltips on icon-only controls

A control shown only as an icon has a tooltip naming it, shown both when the mouse rests on it and when it receives
keyboard focus. The tooltip's text is the same name assistive technology announces for the control, except on the ⋮
buttons, the pin buttons, the session Delete or Archive shortcuts, the archive view rows' action buttons, the file
viewer's File manager and Default
application buttons, the Keyboard shortcuts section's Cancel and Reset buttons and the message composer's When to send
below. These are:

- the top bar's controls — Back, Forward, the sidebar toggle at its start and the panel toggles at its end; each
  toggle's tooltip follows its "Show …" / "Hide …" label (see "The sidebar toggle and the panel toggles" in
  `docs/product/window-layout.md`), and each panel toggle's also names its panel (see "The panel toggles in the top bar"
  in `docs/product/right-pane-panels.md`);
- the rail's buttons — each workspace's avatar, whose tooltip lists the same session status counts as its accessible name
  (see "The workspace switcher" in `docs/product/workspace-switcher.md`), New
  workspace, the waiting count, whose tooltip says how many sessions are waiting and that pressing it goes to the next
  one, Turn on notifications, Settings, the Scheduled tasks button, whose tooltip adds how many scheduled tasks are
  enabled while any is (see "Opening and leaving the page" in `docs/product/scheduled-tasks-page.md`), and the main
  window's Remote devices button, whose tooltip adds how many remote
  daemons are connected while any is (see "Opening and leaving the page" in `docs/product/remote-devices-page.md`) (the
  rail's Account usage, Processes and Forwarded ports buttons have none, as said below this list);
- the ⋮ button that opens an action menu — a sidebar row's, the workspace's in the sidebar's header, the project's in
  focus mode, a file or folder's in the Files mode's tree or a file's in the Git mode's change list (see "A row's
  actions" in `docs/product/project-pane.md`), and, in Settings' Agent accounts section, an account's and each agent
  tab's (see "The agent strip" in `docs/product/agent-accounts.md`). Its tooltip is a short "More actions", while the
  name announced for it also names what it belongs to ("Actions for session …", "Actions for file …" and the like), so
  that each ⋮ can be told apart; an agent tab's tooltip and name add that an update of the agent's CLI is available
  while one is;
- the sidebar's other icon buttons — a project's **+** (New session), wherever it appears, the Projects heading's Filter
  projects / Clear filter button (see "Filtering the project list" in `docs/product/sidebar.md`) and its button to
  expand projects with unarchived sessions or collapse all projects (see "Expanding and collapsing the listed projects"
  in the same doc), and focus mode's Leave focus mode;
- the pin button of a pinned project or session, whose tooltip is a short "Unpin", while the name announced for it also
  names what it unpins (see "Pinning" in `docs/product/order-of-projects-and-sessions.md`);
- the Delete or Archive shortcut of a session row, a focus mode's session card or its archive preview row, whose tooltip
  is a short "Delete" or "Archive", while the name announced for it also names the session it acts on (see "Session
  rows" in `docs/product/sidebar-session-rows.md`);
- the archive view's Close button, and each of its rows' action buttons — Open in the agent's app where offered,
  Reopen and Delete — whose tooltip is the action's short name ("Open in Claude app", "Reopen", "Delete"), while the
  name announced for each also names the session it acts on (see `docs/product/archive-view.md`);
- the three options of Settings' Theme row — Light, Dark and System (see "Theme" in `docs/product/settings.md`);
- the Conversation view font size row's **Reset font size** button (see "Conversation view font size" in
  `docs/product/settings.md`);
- the Reset button at the end of a row in Settings' Keyboard shortcuts section, whose tooltip is a short "Reset", while
  the name announced for it says that it resets the shortcut for that row's command to its default (see "The Keyboard
  shortcuts section" in `docs/product/keyboard-shortcuts.md`);
- the Cancel button that takes Reset's place while a row of Settings' Keyboard shortcuts section is recording, whose
  tooltip is a short "Cancel", while the name announced for it says that it cancels changing the shortcut for that
  row's command (see "Changing a shortcut" in `docs/product/keyboard-shortcuts.md`);
- the report panel's previous-page and next-page buttons;
- a right pane panel's Close panel button and the Report and Terminal panels' Maximize panel / Restore panel size (see
  "A panel's header" in `docs/product/right-pane-panels.md`);
- the Refresh button at the end of the account's name line in an account's Connectors and MCP dialog (see "The
  Connectors and MCP dialog" in `docs/product/account-mcp-servers-and-connectors.md`);
- the project pane's Refresh button, the Files tab's Find in files button (see `docs/product/finding-in-files.md`) and
  Collapse all folders button (see `docs/product/project-pane.md`)
  and the Changes tab's button that is named Expand all folders or Collapse all folders by what pressing it will do
  (see "Flat or grouped by folder" in `docs/product/project-pane-git-change-list.md`), the Committed section heading's
  button that is named Expand all commits or Collapse all commits by what pressing it will do (see "Grouped by commit"
  in the same doc), and the file
  viewer's Previous file and Next file buttons (see `docs/product/file-viewer.md`);
- the copy buttons — the file viewer's Copy path, the Git mode's Copy branch name after the branch selector and Copy
  worktree path on the change list's line naming the worktree, and a diagnostic block's Copy — whose tooltip, and the
  name announced with it, turns to the copied wording after a press (see "Copy buttons" below), and the Paste buttons
  of the remote daemons' connection details and private key dialogs, whose tooltip and name turn from "Paste" to
  "Pasted" the same way (see "Filling in from connection details" in `docs/product/remote-devices-page.md`);
- the file viewer's File manager and Default application buttons, whose tooltip is the short "File manager" or "Default
  application" that names the action in a project pane row's menu, while the name announced for each says what pressing
  it does, "Open in file manager" or "Open in default application" (see "The header" in `docs/product/file-viewer.md`),
  and its Download and open button in a remote window, whose tooltip and announced name are both "Download and open"
  (see "Download and open" in `docs/product/file-viewer.md`);
- the file viewer's four view controls, the Files mode's two — its file-name filter toggle and the include-ignored
  toggle in its filter field — and the Git mode's three view toggles — the one that shows and hides the change filter
  field, Group by folder and Group by commit — whose tooltip is the name they announce and alternates with their state
  (see "Two-state icon toggles" below);
- the buttons of the file viewer's find bar — Match case, Whole word, Use regular expression, Previous match, Next match
  and Close find (see "The find bar" in `docs/product/finding-in-the-file-viewer.md`);
- the buttons of an image's zoom bar in the file viewer — Zoom out, Zoom in and the fit button, whose name alternates
  between "Actual size" and "Zoom to fit" to say what pressing it does (see "The zoom bar" in
  `docs/product/zooming-images-in-the-file-viewer.md`);
- the two controls of the workspace dialog's Avatar field (see "Avatar" in `docs/product/workspaces.md`) — the round control
  itself, named for choosing an image while it is empty and for replacing it once one is picked, and the delete button
  over its corner, named for removing the image;
- the workspace dialog's Manage accounts button, beside the title of its Agent default accounts section (see "Agent config
  directories" in `docs/product/workspaces.md`);
- the message composer's Attach files, queue button and When to send while its toolbar is too narrow for their texts
  (see "The editor" in `docs/product/message-composer.md`): the queue button's tooltip says how many messages are queued
  and how many were not delivered, and When to send's is the mode's name, while the name announced for it adds "When to
  send";
- the close button of every dismissable dialog, of Settings and of each toast ("Close").

**An icon-only control that carries a warning has a headed tooltip**: the control's name on a line of its own, a
divider line, and the sentence under it — what to know before pressing it. The archive view rows' Open in the agent's
app button has one while the application may not see the conversation (see "Whether the app can see the conversation"
in `docs/product/opening-a-session-in-its-agents-app.md`); otherwise its tooltip is its name alone. A warning's
sentence is also the control's description for assistive technology. Why a control is unavailable is not such a
sentence: while it lasts, it replaces the control's tooltip, headed or not, as plain text (see "How such a control
behaves" in `docs/product/controls-unavailable-for-a-reason.md`). The workspace avatar's tooltip on the rail is laid out the
same way, with its status counts under the workspace's name.

The rail's **Account usage** button is an exception: it has **no tooltip**, on hover or on keyboard focus. Resting the
mouse on it floats its panel in instead (see "Opening the panel" in `docs/product/account-quota-panel.md`), and its
accessible name, which states the selected session's quota when the button shows one, is described in "The selected
session's quota indicator" in `docs/product/account-quotas.md`. The rail's **Processes** button has no tooltip either:
resting the mouse on it floats its popover in, and its accessible name is described in "The button" in
`docs/product/processes-on-the-rail.md`. Nor does a remote window's **Forwarded ports** button (see "Forwarded ports
on the rail" in `docs/product/links-and-files-in-a-remote-window.md`): resting the mouse on it opens its popover, and
its accessible name says how many ports are forwarded.

The **expand arrow** before a folder's row in the Files mode's tree and in the Git mode's change list, and before a
commit row there, is an exception too: it has **no tooltip** and no hover fill of its own, being a bare arrow glyph.
The row it sits on tints under the pointer, and a press anywhere on that row expands or folds it as the arrow does (see
"Rows and the keyboard" in `docs/product/project-pane.md`). Assistive technology names the arrow "Expand" or
"Collapse", followed by the row's name.

The **−** and **+** buttons of a number field, such as the Conversation view font size row's in Settings, are an
exception too: they have **no tooltip**, their glyphs being the convention for stepping a number down and up. Assistive
technology names each by what it does — "Decrease conversation view font size" and "Increase conversation view font size"
there (see "Conversation view font size" in `docs/product/settings.md`).

The floating sidebar's width grip and the right pane's resize grips — its width handle and the handles between its
panels or columns — have a tooltip too, a short "Resize" shown beside the grip only while a mouse pointer rests on
the handle, not on keyboard focus; the name announced for each says what it resizes (see "Resizing the sidebar and
the right pane" in `docs/product/pane-docking.md` and "Resizing panels" in `docs/product/right-pane-panels.md`).

While the sidebar can reveal on hover, a workspace's avatar opens its tooltip on keyboard focus only:
resting the mouse on it floats the sidebar in instead (see "Previewing a workspace from the rail" in
`docs/product/workspace-switcher.md`). That card names the workspace at its top but not what is going on in it, so **a mouse
user with the docked sidebar hidden never reads the avatar's tooltip**; what is going on is then read from the sessions
the card lists, each with its own status glyph and that glyph's tooltip (see "Tooltips on indicators" below).

### The help tip

The **"?" help tip** is a small muted icon button that takes an explanation out of the visible text (see "Explanations
in help tips" below). It is a tab stop, but it has **no tooltip**: the explanation — plain text, or text with literals
such as file names set apart as chips — opens in a popover, by the same rules as a status mark's (see "Failures,
warnings and notes marked at their point" in `docs/product/error-alerts.md`). A mouse resting on it opens the popover
without moving keyboard focus, and it stays open while the pointer moves into it, so its text can be selected and copied
with the mouse; a mouse click opens nothing. Keyboard focus alone shows nothing: Enter or Space, a finger's or a pen's
tap and a screen reader's activation open it with keyboard focus inside, and closing it gives focus back to the "?". The
name announced for the "?" says what it explains ("About automatic pulling"), and names its popover too.

## Explanations in help tips

Explanatory text stays visible by default. Only two kinds move into a "?" help tip (for how the help tip behaves see
"The help tip" above):

1. A principle-level explanation: how something works underneath, technical, and not something the user needs to care
   about while operating it.
2. An explanation only one item in a set carries: in a group of like items, the line that only one of them has. It sets
   that item apart from its siblings, and once understood it need not be read again.

Every other helping description stays visible, even one that only needs reading once. That includes the note under a
field or a setting row, the note at the foot of a form, a section's lead paragraph, status and warnings, and the
consequences and timing of an action.

The rows of an agent's settings dialog in Settings' Agent accounts section are an exception: each provider-setting
row is its name, a help tip beside it and its control, with no visible line of its own. What the setting does sits in
the tip — for **Permission approval**, its handling, timing and Codex's possible extra token cost; for a switch such as
**Claude compatibility**, **Codex compatibility** or **Simple shell commands**, what the agent's sessions do when it is
on or off, how Octoboard brings it about and when a change takes effect — and that every setting in the dialog applies
to every account of the agent is said once, under the agent's name at the top of the dialog (see "Provider settings" in
`docs/product/per-agent-settings.md` and "The agent settings dialog" in `docs/product/agent-accounts.md`). So, in part,
is the **Share default configuration** row: what is shared and never
shared, what turning sharing off does to conversations and the idle sessions a change would end sit in the help tip
beside the row's name, while the row's line says what turning the switch on does, or what is the case while it is on,
and why the switch cannot be turned now stays under that line (see "Sharing the default configuration" in
`docs/product/agent-accounts.md`). So is what turning an account off means, in the help tip on the accounts table's
**Disable** heading; the **Disable account** row of an account's settings dialog says it in its own line instead (see
"Turning an account off" in `docs/product/agent-accounts.md`).

One status is a deliberate exception: an added agent that is not installed, in Settings' Agent accounts section. The
status itself stays visible, as a warning glyph after the agent's name on its tab, and each account the user owns of
that agent still says visibly, in its account details dialog, that it is not usable; only the glyph's explanation —
that the agent is not installed and its accounts are not usable until it is on `PATH` — sits in a tooltip on the tab,
which opens on hover and on keyboard focus (see "Tooltips on indicators" below, and "The agent strip" in
`docs/product/agent-accounts.md`). An agent that is not added has no tab and so no such status. That tooltip is not a
"?" help tip.

An explanation can be split: the part of either kind above goes into the help tip, and the rest stays visible. The help
tip sits at the end of the line it explains, beside the label rather than inside it, so the name announced for that
label or field does not include it. A section heading carries no help tip, except the heading of a group of
values in an editor whose explanation covers every entry of the group (Environment variables when a local
connector has no other panel).

Help tips are used in these places:

- Settings' **Automatically pull repositories** row, at the end of the row's name: that the remote is checked every few
  minutes whichever way the switch is set (see "Automatically pull repositories" in `docs/product/git-settings.md`);
- Settings' **Revert gate** row in the Git section, at the end of the row's name: what the gate blocks and how a
  deliberate undo passes it (see "Protection" in `docs/product/git-settings.md`);
- Settings' **Start usage windows automatically** row in the Agent accounts section, at the end of the row's name: why a
  usage window that has reset waits for the account's next request before it starts counting, and how the switch starts
  it (see "Start usage windows automatically" in `docs/product/starting-usage-windows.md`);
- the project dialog's **Default agent** field while associating a parent directory, beside the field's label: what
  "Detect from files" looks for in each repository and what happens to one it cannot decide on (see "The project's
  default agent" in `docs/product/projects.md`);
- each agent's **default account** in Settings' Agent accounts section, right after its directory in its account
  details dialog: that it is the agent's own default configuration directory, which new sessions use when no account is
  chosen and whose configuration other accounts can share (see "The default account" in
  `docs/product/agent-accounts.md`);
- the name of each agent's **Permission approval** row in Settings' Agent accounts section (see "Approval
  modes" in `docs/product/per-agent-settings.md`);
- the name of an agent's **Version** row in its Agent version dialog: that updating does not stop running sessions,
  which keep their version while new sessions use the new one (see "The Version row" in
  `docs/product/agent-cli-updates.md`);
- the **Share default configuration** row of an account's settings dialog: what is linked to or moved into the default
  account's directory, what is never shared and what happens when sharing is turned off (see "Sharing the default
  configuration" in `docs/product/agent-accounts.md`);
- the **Disable** heading of Settings' accounts table (see "Turning an account off" in
  `docs/product/agent-accounts.md`);
- both connector editors, at the end of the tab strip for the selected group of values, beside the Environment
  variables heading when there is no strip, and beside the OAuth switch on Sign-in. These explain what each
  kind of value is for and what signing in through the app
  means (see "The connector editor" and "The plugin server editor" in
  `docs/product/skills-and-plugins-settings.md`).

## Two-state icon toggles

A control that switches a view between two states is **one icon button**, not a set of choices side by side. These are
the sidebar toggle (see "The sidebar toggle and the panel toggles" in `docs/product/window-layout.md`), the file
viewer's four view controls (see "The header" in `docs/product/file-viewer.md`), the Files mode's two — its file-name
filter toggle and the toggle in its filter field that includes ignored files (see "Filtering by file name" in
`docs/product/project-pane.md`) — plus the same include-ignored toggle in Find in files (see "Ignored files" in
`docs/product/finding-in-files.md`), and the Git mode's three — the toggle of its change filter field (see "Filtering by
file name" in `docs/product/project-pane-git-change-list.md`), Group by folder (see "Flat or grouped by folder" in the
same doc) and Group by commit (see "Grouped by commit" in the same doc). For all of them:

- Pressing the button switches the state, and its icon becomes the other state's.
- **The icon shows the state the view is in; the name says what pressing will do**, so the name alternates with the
  state. That name is both the tooltip and what assistive technology announces, as "Tooltips on icon-only controls"
  above says. Assistive technology is also told which state the control is in: whether the button is pressed; the
  sidebar toggle says instead whether the sidebar is expanded, and each file-name filter toggle and the file viewer's
  Find in file say both, pressed while the field or the find bar they show is on screen.
- **Nothing about the state is said in colour**: the button in its pressed state is drawn exactly as in its
  unpressed one.

Settings' Theme choice is not one of these: being a choice among three, it stays a three-way segmented control,
where the chosen option is marked by a fill of its own rather than by its icon (see "Theme" in
`docs/product/settings.md`). Nor are the panel toggles in the top bar: each keeps one icon whatever the state, and an
open panel is marked by the toggle's pressed fill, besides its name and its expanded state (see "The panel toggles in
the top bar" in `docs/product/right-pane-panels.md`). Nor are the three switches of the file viewer's find bar, which
narrow a search rather than switch a view: each keeps one icon and one name, and shows that it is on by a fill and an
outline (see "The find bar" in `docs/product/finding-in-the-file-viewer.md`).

## Copy buttons

A copy button is an icon button that puts a text on the clipboard and says it did so on the button itself rather than in
a toast. These are the file viewer's Copy path (see "The header" in `docs/product/file-viewer.md`), the button after the
Git mode's branch selector (see "The branch selector" in `docs/product/project-pane-git-mode.md`), the button after the
worktree's name on the Git mode's change list (see "Uncommitted changes" in
`docs/product/project-pane-git-change-list.md`), each diagnostic block's Copy (see "Names and diagnostic details" in
`docs/product/error-alerts.md`), and the copy button of a report page's code, diff and copyable blocks (see "Content"
in `docs/product/report-page-components.md`). For all of them:

- Before a press, its tooltip and name say what it copies — "Copy path", "Copy branch name", "Copy worktree path" —
  and its icon is the copy glyph. A diagnostic block's says simply "Copy", and so does a report page block's, which
  adds the block's label where it has one: "Copy" and the label.
- Once the text is on the clipboard, **the tooltip turns to the copied wording and stays open through the press**: "Path
  copied" for Copy path, "Copied" for the branch's, the worktree's, the diagnostic block's and a report page block's. The name assistive technology is given
  changes with it, and the copied wording is also announced as a status message, since a control that keeps focus is not
  reliably read again. The icon changes to a check that fades in.
- **It goes back once the tooltip has closed** — the pointer or keyboard focus leaving it — its copy glyph fading in
  again. After a press that showed no tooltip, such as a tap, it goes back after about two seconds.
- Where the system asks for reduced motion, the icons change without fading.
- Where the platform has no clipboard, or it refuses, the button copies through the browser's selection copy instead: a
  hidden text is selected and copied by the document, without moving focus off the button and with the page's own
  selection put back. A copy that neither way allows changes nothing on the button and raises an error alert titled
  with what was not copied (see "Recovery and unexpected errors" in `docs/product/error-alerts.md`).

Copy actions in menus are top-level items grouped separately from other actions: a row's relative and absolute path
choices, a project's name and absolute directory path, **Copy session ID** in a session's action menu and the terminal's
**Copy**. These actions fall back the same way; path copies, for one, confirm in a toast (see "A row's actions" in
`docs/product/project-pane.md`).

## Tooltips on indicators

Some indicators carry their own tooltip. They are not tab stops themselves. Their tooltip shows while the mouse
rests on them. The warning or error icon for a submenu's load also shows its tooltip when the parent menu item takes
keyboard focus (see "Switching the local branch" in `docs/product/project-git-actions.md`). The content reaches
assistive technology through the name or description of the row or badge, the text beside it, or the indicator's own
name.

Carrying a tooltip makes none of them a control. A mouse press on such a mark does nothing of its own and takes no
keyboard focus; where the mark sits in something that answers a press, the press goes on to that and does what a press
there does — pressing a session's status glyph on its sidebar row selects the session, as pressing the row does, and
pressing a change row's status letter opens the change. So such a mark is no dead spot in what carries it.

On a touch screen a tap on a mark opens its tooltip's content in a popover (see "How a tooltip behaves" above) where the
tap has nothing else to do: the status glyph on the top bar's breadcrumb, the status glyph and agent icon of each
session a confirmation lists, the branch badge in either focus-mode placement (see "The branch badge" in
`docs/product/project-git-status.md`) and the context-size chip beside the Session history's heading (see "The
context-size chip" in `docs/product/session-context.md`), the Conflicted tag in the file viewer's title, the lock on
a row of Settings' Keyboard shortcuts section and the lock inside a read-only text field. On a device with a touch screen such a mark answers a press, and a
hover, across at least 24 by 24 pixels, even where it is drawn smaller. A mark inside a row, a button or an option opens none, as the tap there selects, folds, switches or chooses:
the status glyph, agent icon, context-size chip and binding badge on a sidebar row, a focus mode card or archived row
and an archive view row, the relative time on a focus mode card or archived row and on an item of a View archive
submenu, the branch badge on a project's sidebar row, the status marker, and the responsible-session badge in the Git
mode's branch lists. A tap on a submenu's status icon acts on the parent menu item, which reads the list again when
it opens. The icon's explanation reaches assistive technology through the parent item's description.

These are:

- a session's status glyph on its sidebar row, on the top bar's breadcrumb and on each non-archived session a
  confirmation lists among the ones it affects, whose tooltip says the status in the same words as everywhere else it is
  named — the placements where no status text sits beside the glyph (see `docs/product/session-statuses.md`);
- the status marker, the glyph of the top status of the sessions beneath a **collapsed project's row** in the sidebar
  (see "Project rows" in `docs/product/sidebar-project-rows.md`) or inside focus mode's **workspace-switch chip** (see
  "The switch strip" in `docs/product/focus-mode.md`), whose tooltip says that status in the same words as everywhere
  else it is named, the words the name of the row or chip around it says after the project's or hub session's own
  name (see "The top status" in `docs/product/session-statuses.md`). The rail's workspace avatar carries a decorative badge,
  the waving hand or the count of its unarchived sessions (see "The workspace switcher" in
  `docs/product/workspace-switcher.md`), which has no tooltip of its own;
- the binding badge, the coloured dot on a project session's row bound to a hub session, whose tooltip names that
  hub session (see "The binding badge" in `docs/product/sidebar-session-rows.md`);
- a session's agent icon on its row, on a focus mode's card or archived row, on the archive view's row and on each
  session a confirmation lists among the ones it affects, whose tooltip names the agent and the account the session runs
  under, and everywhere but in a confirmation also the model and effort it runs with, as a labelled list (see
  "Session rows" in `docs/product/sidebar-session-rows.md`);
- the relative time at the end of a focus mode card, of a focus mode archived row and of an item in a View archive
  submenu, whose tooltip writes out the session's archive date, while it has one, above its creation date, each as a
  full local date and time; the time's own name carries the same dates, and the card's or row's description or the
  item's name takes it in (see "What both views show" in `docs/product/focus-mode.md` and "The archive view" in
  `docs/product/archive-view.md`);
- a project's branch badge, wherever it is shown, which carries **one tooltip for the whole badge** rather than one per
  mark: resting the mouse on its state glyph, on the branch name or on either upstream count shows the same sentence,
  the one the badge's whole state is said in — the branch and each count while it is not zero. It shows whether or not
  the badge's text is cut, and the one state that says in visible text that the repository has no commits yet carries no
  tooltip. A failed check is not in it: it is a failure mark of its own at the badge's start, a button with a popover
  and no tooltip (see "The branch badge" in `docs/product/project-git-status.md`);
- the responsible-session badge, the ring a branch carries in the Git mode's branch lists, whose tooltip names the
  session working on the branch, says so differently when that session no longer exists and when it is the selected
  one, and is on the ring itself rather than on the row around it (see "The responsible-session badge" in
  `docs/product/branch-responsible-session.md`);
- the Conflicted tag in the file viewer's title, whose tooltip names the kind of conflict; assistive technology
  hears it as part of the title (see "Opening a change" in `docs/product/project-pane-git-change-viewer.md`);
- a change's status letter on its row in the Git mode's change list, flat or grouped by folder, whose tooltip names
  the status in the same word the file viewer's header carries as the tag of an opened change, and is on the letter
  itself rather than on the row around it, the name and the detail beside it keeping their own tooltips (see "Rows
  and the keyboard" in `docs/product/project-pane-git-change-list.md`);
- the lock inside a read-only text field, which explains why the text cannot be edited or simply identifies
  the field as read-only. Assistive technology receives the reason through the field’s description. The field
  keeps its usual appearance and allows selection and copying. A disabled text field is dimmed, has no lock
  and does not allow selection (see "The plugin server editor" in `docs/product/skills-and-plugins-settings.md`);
- the lock at the end of a row in Settings' Keyboard shortcuts section, marking a key that cannot be changed, whose
  tooltip says "Fixed" and which assistive technology hears by its own name, the same word; the word is not shown as
  text, so keyboard focus alone does not reveal it (see "The Keyboard shortcuts section" in
  `docs/product/keyboard-shortcuts.md`).

The warning glyph after the name of an added agent that is not installed, on its tab in Settings' Agent accounts
section, is a mark too, but not one of these: its tooltip belongs to the tab around it, which is a control, and is
placed against the tab rather than the glyph. It opens while the pointer is anywhere on the tab and while the tab has
keyboard focus, but not when a mouse press is what focuses the tab. On keyboard focus it shows once the strip and the
section have stopped scrolling the tab into view, since a scroll under an open tooltip closes it; a press or a key
before then cancels it. For how a press or a key closes it see "How a tooltip behaves" above. Nothing links the tooltip
to the tab for assistive technology: the tab's accessible name says the agent is not installed, and a line in the
details dialog of each of the agent's own accounts says it is not usable (see "The agent strip" in
`docs/product/agent-accounts.md`).

## Names too long for their space

A single-line name or label too long for its space — a sidebar row's name, a focus mode session card's title, the top
bar's breadcrumb, a session listed in a confirmation, the report panel's page timestamp, a name in a project pane's file
tree or its header, a name and what follows it in the Git mode's change list (one label together), a commit's subject on
its commit row there, a branch's name in its branch selector, a picked tag's label (see "Picked tags" in
`docs/product/project-tags.md`) and the project filter's strip of conditions in the sidebar's Projects heading, which
counts as one label (see "Filtering the project list" in `docs/product/sidebar.md`) — fades out where it is cut off
rather than ending in an ellipsis. The same holds for action-menu items and submenu names, a select's current choice or
placeholder and its listed options, directory-picker rows, each line of a focus mode's header — the workspace's name and
the project's name in a project's focus mode, the workspace's name alone in a hub session's — the archive view's
heading and count, the model line on a focus mode card and on a full archive row, the owner link in a session history's
header (see "The owner the session reports to" in `docs/product/session-history.md`), a process tree's command on a
Processes panel card and in an archive's or a removal's confirmation, and a session group's heading in the Processes
panel (see `docs/product/processes-panel.md`), and a project's name in the export dialog's choice of the workspace's
projects (see "Choosing the workspace's projects" in `docs/product/configuration-export-and-import-dialogs.md`). A fixed session-owner label and a diff's collapsed-line label follow the
same fade and marquee rules.

Except for the report timestamp, clipped text then has its full text as its tooltip — for the project filter's strip,
its conditions as the strip shows them, wrapped (see "Filtering the project list" in `docs/product/sidebar.md`),
and for the archive view's heading, the longer title that also names the project, hub session or workspace the
archive is for — shown while the pointer is on the label and not on keyboard focus; the label's whole text is in the
document whether or not it is cut, so assistive technology is given it either way. This holds for an action-menu
item that cannot be chosen too — one that is disabled, with or without a reason under its name, such as a signed-out
account in a session's **Switch account** submenu: its clipped name shows its tooltip while the pointer is on the name,
and pressing the name still runs nothing. A tooltip giving a label's full text shows it in the label's own font family
(see "How a tooltip behaves" above). The diff separator's tooltip follows the operating system's rules instead.

**A path is cut at its start instead**, so that its last folder stays in view (see
`docs/product/right-to-left-layout.md`). **So is a branch name**, so that its end — the part that tells sibling branches
apart — stays in view: in a project's branch badge wherever it is shown; in the Git mode's branch selector, both its
current choice and its listed options; and in the project menu's **Switch branch** submenu. The short commit id a
detached `HEAD` shows in the badge and the session ID under the **Copy session ID** item's label, each known by its
beginning, the badge's text saying the repository has no commits yet and the branch selector's placeholder asking for a
branch are cut at their end, like every other label. Everything this section says holds for a label cut at its start,
mirrored: it rests pinned to its end, fades at its start, and carries its full text as its tooltip while it is cut.

**A label that reads left to right whatever the language** — a path, a branch name, the session ID under the **Copy
session ID** item's label, the file viewer's file name, an account's sign-in email (see
"What is mirrored" and "What is not mirrored" in `docs/product/right-to-left-layout.md`) — gives its full text in its
tooltip left to right too, under a right-to-left language as well, so the tooltip shows the same value the label does,
as one left-to-right block (see "How a tooltip behaves" above). A tooltip that is a sentence rather than the value
itself reads in the window's direction as usual.

A project's branch name in its branch badge also follows these fade and marquee rules. The badge's tooltip is not
one of this section's, though: the whole badge carries one tooltip describing the branch and its counts, shown whether
or not the branch name is cut (see "The branch badge" in `docs/product/project-git-status.md`).

**While the pointer is over it, such a label runs as a marquee**, so all of it can be read:

- The pointer has to be over the label itself. In sidebar rows, focus headers and session cards, and archive headers
  and rows, each text label runs independently: a project's name and branch name, a workspace name and focus
  title, a session title and its model line, or an archive heading and count do not start one another's
  marquee.
  Pointing at a status or agent icon, a branch glyph or upstream count, a row or header button, or the surrounding
  space starts none of those labels. Context-size chips and time fields remain separate from the model line's marquee.
- An action-menu item or submenu item, a select's option or directory-picker row runs its one label while the pointer is
  anywhere over that item or row. An action-menu item that cannot be chosen is the exception: its name runs only while
  the pointer is on the name itself, and pointing at the rest of its row runs nothing; the row neither lights up nor
  shrinks under the pointer, and the pointer keeps the plain arrow over it, name included. So is the **Copy session ID**
  item, whose session ID line runs only while the pointer is on that line (see "Session rows" in
  `docs/product/sidebar-session-rows.md`). A select's current choice or placeholder runs while the pointer is over its
  trigger, and a picked tag while it is over the tag. The project filter's strip of conditions runs as a whole while
  the pointer is anywhere over it, its tags moving together rather than each on its own. A fixed session-owner label and
  a diff's collapsed-line label run over their text controls.
- After an initial pause of about 600 ms the text scrolls at reading speed, about 60 px a second, toward the edge it
  is cut at — a label cut at its end scrolls forward through its text, one cut at its start scrolls back toward its
  beginning. It pauses there for three seconds, returns to where it rests in about 200 ms, then waits three seconds
  before starting the next reading pass for as long as the pointer stays. The pacing is the same whichever way it
  runs.
- Hovering anywhere on an attachment or mention chip, including its icon, starts its clipped label's marquee.
  When both a label and the line containing it overflow and are hovered, the line pauses in place while the
  inner label scrolls to its far edge. The label stays there until the pointer leaves it, and the line resumes
  from where it paused. If the line fits, the clipped label repeats its usual cycle.
- When the pointer leaves, the text immediately resets to where it rests: the beginning of a label cut at its end,
  the end of one cut at its start.
- The fades follow the text: an edge fades while text is hidden behind it and stops fading once that text is in view,
  so the cut edge stops fading as the run reaches it and the opposite edge fades meanwhile.
- Nothing moves where the system asks for reduced motion.
- On a picked tag, where the remove button covers the label's end while the pointer is over the tag, the text scrolls
  until its end is clear of the button (see "Picked tags" in `docs/product/project-tags.md`).
