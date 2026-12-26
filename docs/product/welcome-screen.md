# The welcome screen

With **no workspace at all** — a fresh install, or the last workspace deleted, by this client or another — the window's
content panel holds a single **welcome screen** in place of its panes, filling the whole area (the panes it replaces
are in `docs/product/window-layout.md`). The thing to do in this state is make a workspace — by hand, or from a
configuration exported on another machine. The screen also shows the CLI tools Octoboard supports and whether each
has been detected on the machine.

## What the welcome screen shows

- A glyph and a heading saying there are no workspaces yet, in the shape every empty state takes (see "The full panel" in
  `docs/product/empty-states.md`).
- A line explaining what a workspace is: that it holds the projects the user works in and the sessions they run in them.
- A primary button, **New workspace**, which opens the same new-workspace dialog the rail's New workspace opens (see
  `docs/product/workspaces.md`). A workspace created here becomes the current one as soon as it appears, as one created from
  the rail does (see "The workspace switcher" in `docs/product/workspace-switcher.md`).
- Beside it, a secondary button, **Import configuration**, which opens the import dialog for a configuration document
  exported on another machine (see "Choosing the file to import" in
  `docs/product/configuration-export-and-import-dialogs.md`) — the way a
  machine with nothing on it is set up from one that has. It is there only where the window can open a file, which the
  macOS application and a browser both can; where it cannot, New workspace stands alone.

- Below the actions, a **supported CLI tools** heading and a card containing a list of the supported tools, in the
  order in “The agents and their order” in `docs/product/supported-agents.md`. Each row carries its tool's provider mark, name and status badge.
  The card stays visible for the whole no-workspace state, whether detection is pending, some tools are available, or
  none has been detected.

The badges distinguish three states: a tool detected on the user's login shell `PATH` is shown as installed; one
whose binary does not resolve there is shown as not detected; one whose availability is not yet known is shown as
being checked. Not detected does not establish that the tool is uninstalled. Status is conveyed by text and a glyph
as well as colour.

Which tools the card lists depends on whether any tool has been detected:

- **While no tool is detected** — every tool still being checked, none detected, or a mix of the two — the card lists
  every tool, each with its status, and there is nothing below it.
- **Once at least one tool is detected**, the card lists only the detected tools and those still being checked, in the
  order above. The tools not detected move out of it into a **disclosure below the card**, collapsed, whose trigger
  gives how many tools are not detected. Expanded, it shows them in a second card, each with its not detected badge.
  The disclosure is there only while at least one tool is not detected, and starts collapsed each time it appears;
  while it stays, it is left as the user sets it. A tool detected later moves up out of it into the card, and one that
  stops being detected moves down into it — unless it was the only one detected, in which case every tool is back in
  the card. Rows leaving the card slide out and the card's height follows (see
  `docs/product/collection-motion.md`).

Each row in the card announces its own status updates to assistive technology, with the tool's name; rows inside the
disclosure announce nothing. A row that moves up from the disclosure into the card arrives already showing its new
status, so it announces nothing itself; the change in count is announced instead. When the number of tools not
detected changes after the screen has appeared — detection landing, or a tool installed or removed later — the new
count is announced once, each time it changes, unless the disclosure goes away (no tool is left not detected, or none
is detected any more), which is not announced. A disclosure already there when the screen appears is not announced.

A hint below the list (and below the disclosure, when there is one) explains that opening a session requires
installing at least one supported tool and making it available on `PATH`. **New workspace stays enabled regardless of
these statuses**: creating a workspace starts no agent. Session availability rules are in "When no agent can open a
session" in `docs/product/opening-sessions.md`.

When the window is too short to fit the screen, its content scrolls vertically so the actions, list, disclosure and hint
remain reachable. On narrow windows, the action row and tool row contents wrap rather than being cut off.

## What is not on screen with no workspace

- **No sidebar and no right pane.** Neither is rendered: there is no workspace for the sidebar to show (see
  `docs/product/sidebar.md`) and nothing to own the right pane (see "What the right pane shows" in
  `docs/product/window-layout.md`). So there is no sidebar to float in on hover either, no sidebar overlay to open, and
  no panel to float in. The Scheduled tasks page, and in the main window of the desktop application the Remote devices
  page, can still be opened from the rail; while one shows, it takes the welcome screen's place, with its list in the
  sidebar (see `docs/product/scheduled-tasks-page.md` and `docs/product/remote-devices-page.md`).
- **No conversation view.** None of the conversation view's empty states appears here: the panel asking for a session to be selected, or
  the panel offering **Add project**, **New session** or **New hub session** for the current scope (see "With no
  session selected" and "A workspace with nothing in it" in `docs/product/conversation-view-with-no-session-selected.md`).
- **No toggle in the top bar**: there is no sidebar for the sidebar toggle to control, and the panel toggles, at the
  bar's end, are there only while the right pane has an owner (see "The sidebar toggle and the panel toggles" in
  `docs/product/window-layout.md`). The top bar keeps **Back** and **Forward**, and **both are disabled** unless a
  page of the window was visited while there was no workspace: every other place the window remembers either names a
  workspace that no longer exists or is this same empty state, so each is passed over (see "Moving back and forward" in
  `docs/product/navigation-history.md`). There is no breadcrumb, no session being
  selected.
- **On the rail, no waiting count and no Processes** — no session is waiting, and with no workspace there is no project or
  hub session whose process trees are counted. The rail is otherwise unchanged: the workspace list, empty here, then
  New workspace, Scheduled tasks, in the main window of the desktop application the Remote devices button, and at the
  bottom Turn on
  notifications (only in a browser whose answer to notifications is still undecided), Account usage and Settings (see
  "The rail" in `docs/product/window-layout.md`). It stays in the row at every width, at 768 px and below too, where
  with a workspace it comes in only with the floating sidebar (see "At 768 px and below: the rail comes in with the
  sidebar" in `docs/product/sidebar-drawer.md`).

## The panes' saved preferences are left alone

Whether each pane is hidden and each pane's chosen width (see "Resizing the sidebar and the right pane" and "Hiding
the sidebar" in `docs/product/pane-docking.md`, and "What is remembered" in `docs/product/right-pane-panels.md`) are
**not touched** by there being no workspace: no workspace is an absence of content, not a choice the user made. So when
the first workspace appears, the panes come back exactly as the user had left them — a sidebar the user had hidden is
still hidden.

## Keyboard focus

- **The welcome screen never takes keyboard focus when it appears**: launching the application leaves focus on nothing
  rather than pulling it onto a control.
- It is **a region of its own** in the `F6` cycle, between the rail and where the sidebar would be, and focus lands on
  its New workspace button (see "Moving focus between regions with F6" in
  `docs/product/moving-focus-between-regions.md`); Import configuration, where shown, is the next Tab stop.
- The content area itself becomes a Tab stop only when it overflows, so the keyboard can scroll it; the tool rows
  and their badges do not add Tab stops. The trigger of the disclosure of tools not detected, while there is one, is
  the next Tab stop after the actions. `F6` continues to land on New workspace even while the area scrolls.
- Wherever the window would hand keyboard focus to the conversation view — the connection banner's Retry going away, a toast
  being dealt with — it hands focus to the New workspace button instead, and leaves focus on nothing when it is already on
  nothing. This is the rule the conversation view itself follows with no session selected and nothing to offer in its place,
  which hands focus to the top bar (see "With no session selected" in
  `docs/product/conversation-view-with-no-session-selected.md`); here the top bar has no enabled control to take it.
- **When the first workspace is created** from the welcome screen's New workspace, focus moves to the first control in the
  top bar a keyboard can reach. The handoff is New workspace's alone: workspaces arriving through Import configuration
  appear while its dialog is still open on the import's result, and get no such handoff.
- **When the last workspace goes away** while keyboard focus is inside the sidebar, the archive view, the conversation view or
  the right pane — all of which go with it — focus is handed to the rail's New workspace button. Focus that was already
  on nothing stays on nothing.
