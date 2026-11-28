# Settings

On iOS, the Settings tab has three pages. **General** holds **Language** and **Notifications**, which opens the app’s
system notification settings. **Appearance** holds display preferences, and **Security** contains **App lock**. These
settings apply only to this iPhone or iPad, and the app has none of the sections described below. In an iPad window at
least 680 pt wide, the sidebar stays visible with **General** selected initially. Choosing **Security** replaces the
detail. Rotating the iPad keeps the selected section and the bottom tabs. On iPhone and in narrower windows these
sections open with a Back button. For agent accounts, see the device menu in
`docs/product/remote-devices-in-the-ios-app.md`.

Settings is a large dialog over the whole window. A search field and, under it, a list of sections run down its left
side, and the selected section's settings fill the right under the section's heading, one row per setting: on the left
its name and a line of text under it saying what it does — a trusted folder's row has its path alone — and on the right
its control. Under a right-to-left language the sides swap (see `docs/product/right-to-left-layout.md`). A section that
explains itself as a whole does so in a paragraph under its heading, and no section heading has a "?" help tip; help
tips are on the **Automatically pull repositories** and **Revert gate** rows in Git (see "Automatically pull
repositories" and "Protection" in `docs/product/git-settings.md`), and in Agent accounts on the **Start usage windows
automatically** row (see "Start usage windows automatically" in `docs/product/starting-usage-windows.md`), on each
agent's Permission approval row, on the accounts table's Disable heading, after the default account's directory in its
account details dialog, and on the sharing row of an account's settings dialog (see "Approval modes" in
`docs/product/per-agent-settings.md`, "The accounts table", "The account details dialog" and "Sharing the default
configuration" in `docs/product/agent-accounts.md`, and "Explanations in help tips" in
`docs/product/labels-and-tooltips.md`). The sections, in order, are **General**, **Appearance**, **Agent
behavior**, **Agent accounts**, **Memory**, **Extensions**, **Git**, **Trusted folders**, **Permissions**, **Access**, **Notifications**,
**Keyboard shortcuts**, **Cleanup**, **Configuration**, **Updates** and **About**; the dialog opens on General unless it
was asked to open on another section. **Permissions** is there in the macOS application's main window and in a browser
running on a Mac, an iPhone or an iPad — judged from the platform the browser reports, not from the system the daemon
runs on; the desktop application on any other system, its remote windows and a browser on any other system leave it
out. **Access** is there in the main window of the macOS and Windows applications, and, read-only, in a remote window
whose daemon reports its access (see `docs/product/remote-access-settings.md`); its browser rows only where the daemon
serves the browser at a port of its own. **Updates** is there only where something updates itself: the desktop
application's main window, a browser open on a daemon that updates itself, and a remote window whose daemon updates
itself, there about that daemon (see `docs/product/update-settings.md`).

In a remote window of the desktop application, every setting a daemon keeps is the remote daemon's, every setting the
client keeps for itself is that window's own (see `docs/product/settings-the-client-keeps.md`), and what is the
application's own is left out (see "The remote window" in `docs/product/remote-daemons.md`). The search field narrows the sections and their rows to
the settings that match what is typed (see `docs/product/searching-settings.md`).

A console session can read and change the default clone directory, the automatic pulling of repositories, the automatic
deletion of archived sessions whose conversation is gone, resuming sessions on start, Prevent sleep and when it holds,
closing idle shell terminals with their panel, the application-wide git workflow settings, the language the daemon holds
for the user (see "The language the daemon holds" in `docs/product/language.md`), whether Octoboard's memory is on, and
the daemon's own automatic update check and update channel. It can read, but not change, automatic account selection,
Claude compatibility, Codex compatibility, Claude Code's Simple shell commands, the agent tags, the agent accounts
(without their directories) and the trusted folders. The switches of Agent behavior, the approval modes, the models
another agent's agents run on, and the switches that switch accounts at the usage limit and start usage windows, it can
neither read nor change (see "Who reads and changes what" and "Application settings: `get_settings` and
`update_settings`" in `docs/product/agent-settings-tools.md`).

## In a narrow window

At **768 px and below**, including a portrait iPad at exactly 768 px, the search field becomes the dialog's top row and
the list of sections a row of tabs under it, above the selected section. The dialog fills the available window area
without outer margins, rounded corners or a shadow. Connection and update notices at the bottom remain outside it (see
"What an open dialog, menu or popover covers" in `docs/product/window-layout.md`). When the tabs do not fit the row's
width, the row scrolls sideways, fading at the end with more beyond it (see "The surfaces that fade" in
`docs/product/scrolling-surfaces.md`), and the selected section's tab is scrolled into view when the dialog opens.

Above **768 px**, the sections stay in a vertical list in a column beside the selected section, the search field at the
column's top and a divider between the column and the section. When the dialog is too short to show every section,
the list of sections scrolls up and down on its own while the search field stays in place, fading at the edge with more
beyond it (see "The surfaces that fade" in `docs/product/scrolling-surfaces.md`), and the selected section's tab is
scrolled into view when the dialog opens. Below 1024 px the dialog keeps a 16
px outer margin; at **1024 px and wider** it keeps at least 48 px and is at most 1000 px wide. Every wider desktop
window uses this same presentation. The section's horizontal padding is 16 px below 1024 px and 32 px at 1024 px and
wider. Below **390 px**, the section padding becomes 12 px and the tab row's spacing tightens. This compact spacing
keeps the same single-panel interaction as the rest of the narrow range.

A setting row whose control is one small control of a bounded width — a switch, a single button, a status badge or a
short link, with a status mark beside it at most — keeps it beside its name and its line of text at every width. At 768
px and below any other control (a select, a text field, a group of controls, a URL) goes under the name and the text
instead. There it sits at the row's trailing edge (the left edge under a right-to-left language), its controls keeping
their order, unless it is wider than the row, when it starts from the leading edge instead. A field — a select, a text
field, the default clone directory's path field with its **Browse** button — fills the row's width instead, any button
beside it keeping its size. The same trailing edge holds the Keyboard shortcuts section's **Restore defaults** button,
which at 768 px and below goes under the section's introduction.

## Moving between sections

The list of sections is a tab list — vertical, or the row along the top in a narrow window — with the selected section
marked. Opening Settings puts keyboard focus on the selected section's tab (unless the Add agent dialog is put in front;
see "Opening and closing Settings" below). Only that tab is reached with Tab: the arrow keys move to the previous or
next section and show it at once, wrapping around at either end, and Tab from the list moves on into the section's
settings. In the row along the top only Left and Right move, mirrored under a right-to-left language; in the vertical
list Up and Down do too. When a control holding keyboard focus disappears from a section — a trusted folder's Remove
button or an account's actions menu, which goes with its folder or account once the removal is confirmed, an agent's tab
once the agent's removal is confirmed, the Notifications Enable button once the browser has answered, or a Permissions
row's button, which goes once the permission is granted or its request has come back without the grant — focus goes back
to the selected section's tab rather than leaving the dialog. When anything else hides or removes the control holding
keyboard focus — a search that no longer matches its row once the language changes, or once a setting is changed from
another window (see `docs/product/searching-settings.md`) — focus goes to the search field, its focus ring showing only
when the last input was a key. After a tap it goes to the selected section's tab instead, so the on-screen keyboard does
not come up, or to the dialog's close button while the search matches nothing and the tabs are hidden. Focus that has
already moved elsewhere in the dialog stays there.

## Opening and closing Settings

Settings opens from:

- the **Settings** button at the bottom of the rail (see "The rail" in `docs/product/window-layout.md`);
- in the macOS application, the application menu's **Settings…** item, whose shortcut is Open settings' as the main
  window binds it — `Cmd+,` unless the user has changed it there (see "Where the shortcuts show" in
  `docs/product/keyboard-shortcuts.md`) — in the window the user focused last, a
  remote window included (see `docs/product/remote-daemons.md`), else the main window. The menu item does nothing
  while the window has nothing to show yet (before the daemon's state has first arrived), while Settings is already
  open, and while another dialog or an action menu — a row's or a header's, its submenus included — is open;
- where there is no native menu — the Windows application and a browser — the Open settings shortcut itself (`Ctrl+,`
  unless the user has changed it), which the page takes wherever keyboard focus is, a terminal included, so the key
  never reaches a terminal. It does nothing in the situations the macOS menu item does nothing in;
- in the macOS application, the application menu's **About Octoboard** item, which opens it on the About section
  (there is no separate About panel) and, while Settings is already open, moves it there; it does nothing in the
  situations the Settings… item does nothing in, except that an open Settings does not stop it;
- the **Manage accounts** button beside the title of the console dialog's Agent default accounts section, which opens
  it on the Agent accounts section above the console dialog, left open beneath it (see "Agent config directories" in
  `docs/product/consoles.md`);
- the **Manage accounts** button in the rail's account quota panel, which closes the panel and opens it on the Agent
  accounts section (see `docs/product/account-quota-panel.md`);
- the **Add agent** button of the "No agent added" states — the conversation view's empty panel (see "A console with nothing
  in it" in `docs/product/conversation-view-with-no-session-selected.md`) and the rail's account quota panel, which it
  closes first — which opens it on the Agent accounts section with the Add agent dialog in front (see "Adding an agent"
  in `docs/product/agent-accounts.md`);
- an error alert's **Add agent** or **Manage accounts** button, which acknowledges the alert and opens it the same
  way, above whatever dialog is open (see "Recovery and unexpected errors" in `docs/product/error-alerts.md`).

When the Add agent dialog is put in front, that dialog holds keyboard focus rather than the selected section's tab. A
request to open Settings on a section while it is already open moves it to that section and closes the account add,
edit, rename and remove forms, an account's details or settings dialog and the agent-removal form. It also closes the
Add agent dialog unless the request is for that dialog, and it clears the search (see "While a query is entered" in
`docs/product/searching-settings.md`). When the destination is not behind a login dialog, focus goes to the requested
section's tab, or, when Add agent is requested, to that dialog in front of the Agent accounts section. The login dialog
keeps its lifecycle (see `docs/product/logging-accounts-in.md`).

Settings closes on `Escape` — except in the search field while it holds text, where `Escape` clears it (see "The search
field" in `docs/product/searching-settings.md`) — on its close button, and on a press on the dimmed area around it.
Closing it puts keyboard focus back on the selected session's conversation view, unless a dialog is open beneath it: focus then
stays in that dialog. It goes to the control in that dialog that opened Settings — the console dialog's Manage accounts
button, say — while that control is still there, even when the press gave it no focus; else to the control that dialog
opens on (see "Where keyboard focus starts in a form dialog" in `docs/product/dialogs.md`); and only else to the dialog
itself. Opened from the rail while the floating sidebar is open, it gives focus back to the rail instead (see "When the
sidebar cannot dock" in `docs/product/sidebar-drawer.md`).

With no dialog beneath it and no session's conversation view to take focus — no session is selected, or Settings was opened
from the open sidebar overlay — focus is still handed to something. It goes, in order:

1. to the control whose press opened Settings, while that control is still on screen, even when the press gave it no
   focus — a screen reader's press on the conversation view's empty panel's **Add agent**, say, or on the rail's **Settings**
   button. Settings opened from the macOS application menu has no such control;
2. else to what held keyboard focus when Settings opened, while that is still there;
3. else to the sidebar, or, when the sidebar is not shown or has no control to take it, to the rail, each landing where
   `F6` would — where focus goes when the last error alert is acknowledged with nowhere to return to (see "The error
   alert" in `docs/product/error-alerts.md`).

While Settings is open everything under it stays as it was, the conversation view included, and its size does not change.

## Group headings

A section whose rows fall into groups — General, Git, Access, Notifications and Keyboard shortcuts — heads each group
with a heading of its own, and orders its groups by how often each is used, most frequent first (the Access
groups by where each is used instead: This computer's browser, Other computers, Key). A row of no group — General's
Language, Notifications' System notifications row — comes first, above the groups. Once the section is scrolled far enough for a group's heading to reach the top of the section's
area, the heading stays pinned there, opaque, and the group's rows scroll beneath it, until the next group's heading
arrives and pushes it out; the top fade then begins below the pinned heading (see "The edge that hides content fades" in
`docs/product/scrolling-surfaces.md`).

## How paths are shown

A directory path listed in Settings — a trusted folder, an account's directory, the directory an agent's default
account resolves to — is set apart from the text around it: a folder icon ahead of it and the path in a monospace
font. A path too long for its row is cut from its start and fades out there rather than ending in an ellipsis, so the
directory's own name stays visible, and it runs as a marquee while the pointer is over it (see "Names too long for
their space" in `docs/product/labels-and-tooltips.md`); the icon stays in place.

A path inside the home directory of the host the daemon runs on — the daemon's, not the browser's, since the two may
be different machines — is shown with that home directory written as `~`: `~/Projects/app`, and `~` for the home
directory itself. A path that only shares its first characters with the home directory (`/Users/devx` against
`/Users/dev`) is shown in full. Whenever a path is shown shortened — written with `~`, cut, or both — its tooltip is
the full path. When the daemon cannot determine its home directory, every path is shown in full: the home it
settles on (`HOME` when absolute, else the user's entry in the system user database) is the filesystem root.

A path is shown in the spelling of the host the daemon runs on, as the daemon gives it. On a Windows daemon host that
is Windows' own (`C:\Users\dev\Projects\app`), and **no path is written with `~`**: every path is shown in full, cut
only where it does not fit. A `~` the user types for a directory is still expanded to the daemon host's home directory
there, followed by `\` or `/`.

## How switches save

A row's switch whose value the daemon holds saves when it is turned, on its own: in General, **Resume sessions on
start**, **Prevent sleep** and **Close idle terminals when closing the panel**; in Git, **Automatically pull
repositories**, **Squash commits before delivery**, **Rebase before delivery** and **Revert gate**; in Agent accounts,
**Automatically select an account**, **Automatically switch accounts at the usage limit** and **Start usage windows
automatically**; the nine of Agent behavior; in Memory, **Let sessions share the app's memory**; the four of Notifications' Sessions and Scheduled tasks groups; in Cleanup, **Automatically delete archived sessions whose conversation
is gone**; and, in a browser open on a daemon that updates itself, Updates' **Check for updates automatically**. The
switch always shows the value the daemon has stored, which every window shares: it moves when that value changes, not
on the press itself. Once a press has sent a save, further presses are ignored until the stored value shows
that save, or the save fails. Nothing marks that wait — the switch does not look unavailable — and it keeps showing the
stored value meanwhile. A failed save is shown in an error alert saying the setting could not be saved, the switch
keeping its position (see "The error alert" in `docs/product/error-alerts.md`). General's **When to prevent
sleep**, the Git section's **Where sessions develop** and **Delivery** choices and, in such a browser, Updates' **Update
channel** save the same way. Each save is checked against the setting's version, so a change another window made just
before it is refused rather than overwritten, the error alert saying so and the control showing that change (see
`docs/product/concurrent-edits.md`).

Other switches in Settings save by rules of their own: an account's Disable switch (see "Turning an account off" in
`docs/product/agent-accounts.md`), each agent's provider-setting switches (Claude compatibility, Codex compatibility and Claude Code's Simple shell
commands), each unavailable
while its save is unanswered (see "Provider settings" in `docs/product/per-agent-settings.md`), the sharing switch of an account's
settings dialog (see "Sharing the default configuration" in `docs/product/agent-accounts.md`), **Keep running in
the background**, **Show menu bar icon** and **Message composer**, choices the client keeps itself rather than the
daemon, which take effect as they are turned (see "Keep running in the background", "Show menu bar icon" and "Message
composer" in `docs/product/general-settings.md`), the desktop application's **Check for updates automatically**, kept by the
client in the same way (see "Check for updates automatically" in `docs/product/update-settings.md`), and **Launch at login**, which shows and changes the system's own state (see
"Launch at login" in the same document).

## General

App-wide settings: the **Language** row first, then the groups **Sorting**, **Conversation**, **Terminals**, **Power**,
**Window**, **Startup** and **Command line**, each under a heading (see "Group headings" above), some of them only in
the desktop application. Which rows each group holds, where each is shown and what each does are in `docs/product/general-settings.md`.

## Appearance

The five rows are **Theme**, **Accent colour**, **Markdown style**, **Conversation view font size** and **Scroll speed**,
in that order, with no group heading.

### Theme

The Light / Dark / System choice for the window's appearance, as a three-way segmented control showing each option as
an icon — a sun for Light, a moon for Dark, a monitor for System — named by its word. What each option means,
which one is the default and where the choice is kept are in `docs/product/appearance.md`.

### Accent colour

One row of six swatches in order — **Red**, **Orange**, **Green**, **Blue**, **Purple** and **Black**. Each has an
accessible name, and a mark identifies the selected swatch. Tab reaches the picker as one stop. The arrow keys move
focus without changing the colour, and Enter chooses the focused swatch. What changes and which colour is the default
are in "Accent colour" in `docs/product/appearance.md`.

### Markdown style

How a rendered Markdown document in the project pane's file viewer looks, chosen from a drop-down of the styles:
**Tailwind**, **GitHub**, **Newsprint** and **LaTeX**. The styles are named for what they are modelled on, so their
names are proper names, the same in every language. What each style looks like, which one is the default and where the
choice is kept are in `docs/product/markdown-documents.md`.

### Conversation view font size

The size of the conversation views' text in whole pixels, as a number field: the number centred between a **−** button
before it and a **+** button after it, with no unit shown. The field's name is the row's, and the two buttons are named
**Decrease conversation view font size** and **Increase conversation view font size**, with no tooltip; they are not
reached with Tab, and each is unavailable at its end of the range. In the field the Up and Down arrow keys step the
size by one pixel, Page Up and Page Down by ten, and Home and End go to the smallest and largest sizes. A size typed
into the field is taken when the field loses focus or on `Enter`, held to the range and rounded to a whole pixel; an
emptied field goes back to showing the size. Every change applies to the conversation views as it is taken. The row's
description says what the size is, that the font size shortcuts change it too while a conversation view has focus, and
that the Terminal panel's terminals are drawn at the code text size of the other panels instead.

Before the field stands an icon button, **Reset font size** (its tooltip and its name), which sets the size back to the
default. It is shown only while the size is not the default; hidden, it keeps its space, so the field does not move as
it comes and goes. Pressing it moves keyboard focus to the field — or, after a tap, to the selected section's tab, so
the on-screen keyboard does not come up. Above 768 px the field has a fixed width; at 768 px and below it fills the row
under the name and the text, the reset button keeping its size (see "In a narrow window" above).

The range, the default, what follows the size and where it is kept are in `docs/product/terminal-font-size.md`.

### Scroll speed

How far the wheel and the trackpad scroll the terminals, as a slider: the current speed shown as a percentage, in the
window's language, above a track with one thumb. The slider's name is the row's, given to assistive technology rather
than shown again beside it. There is no reset button. Every move of the thumb applies to the terminals at once. The
row's description says that the speed applies to the conversation views and the Terminal panel's terminals, including
programs that handle scrolling themselves, such as an agent's full-screen view. Above 768 px the slider has a fixed
width; at 768 px and below it fills the row under the name and the text (see "In a narrow window" above).

The range, the steps, the default, what the speed applies to and where it is kept are in
`docs/product/terminal-scroll-speed.md`.

## Agent behavior

What a session may do without asking the user first, and how it asks the user: seven switches that approve a session's
requests automatically, then **Ask in the Questions card** and **Keep sessions to their own project**. The section and its rows are in
`docs/product/agent-behavior-settings.md`.

## Agent accounts

The agents the user has added and every account of each, grouped by agent, with the means to add, reorder and remove
agents, to add, edit, rename and remove accounts, to turn an account off and on, to sign an account in, each agent's
tags, permission approval, Claude compatibility, Codex compatibility, the models another agent's agents run on and
Claude Code's Simple shell commands, the version of each agent's CLI and its update, each account's plan quota and each
account's details, and the three switches **Automatically select an account**, **Automatically switch accounts at the
usage limit** and **Start usage windows automatically**. Where those switches sit, and what the rest of the section
shows and offers, are in `docs/product/agent-accounts.md`. Each switch's row, default and storage are in "Automatically
select an account" in `docs/product/opening-sessions.md`, "Automatically switch accounts at the usage limit" in
`docs/product/automatic-account-switch.md` and "Start usage windows automatically" in
`docs/product/starting-usage-windows.md`. Every setting of the section is the user's alone: no agent changes one through
the settings tools, though a console session reads some of them (see "Who reads and changes what" in
`docs/product/agent-settings-tools.md`).

## Memory

Two rows, without group headings: **Let sessions share the app's memory**, the switch that turns Octoboard's memory on
for sessions launched afterwards, and **Memory of removed projects**, with the number of folders whose memory is left
behind and a **Manage** button that lists them for deletion. The rows and the Manage dialog are in "The Memory section
of Settings" in `docs/product/memory.md`. A console session can read and change the switch; nothing of the section
travels in a configuration export.

## Extensions

Octoboard's library of connectors, skills and plugins and the plugin marketplaces it installs from, under a tab strip
of **Connectors**, **Skills**, **Plugins** and **Marketplace** with the section's actions at its end. The section, its dialogs and what
updating does there are in `docs/product/skills-and-plugins-settings.md`; what the library is and how its skills and
plugins reach sessions are in `docs/product/skills-and-plugins.md`. A console session can read the library and, with
the user's approval, change it (see `docs/product/skill-and-plugin-tools.md`); of the section, only the connectors
travel in a configuration export, in a region of their own (see "The connectors" in
`docs/product/configuration-export-and-import.md`).

## Git

Three groups, each under a heading (see "Group headings" above): **Repository**, with the default clone directory and
automatic pulling of repositories; **Development**, with the application-wide git workflow settings for where sessions
develop and how they deliver; and **Protection**, with the revert gate. The rows are in `docs/product/git-settings.md`.

## Trusted folders

The folders under which Octoboard presses every agent's trust confirmation without asking, for every project — the
folder form of the trust permission all agents share — with a way to stop trusting each one. What the section's
opening paragraph says, what the list shows and what removing a folder does are in "Trusted folders" in
`docs/product/folder-trust.md`.

## Permissions

In the macOS application: one row for each of the two macOS privacy permissions the agents can need, Screen
Recording and Accessibility, to grant it ahead of time. In a browser that has the section (which clients have it is in
the list of sections above), it only says that permissions can be managed only in the macOS application. What the
section shows and what each row offers are in `docs/product/macos-privacy-permissions.md`.

## Access

In the main window of the macOS and Windows applications, in three groups by where it is used. This computer's
browser, where the application's daemon serves the browser at a port of its own: whether a browser may open it at that
port (Allow browser access, with the port), and, while it is open, the address for a browser on this computer. Other
computers: whether the computer's SSH server is on, then, in two tabs where there is a browser port, the App tab (whether the
application's own daemon may be reached from another computer's application over SSH, Allow remote access, and, while it is,
the connection details with their QR code) and the Browser tab (the SSH steps for a browser on another computer). Key: the rotation of the one key
both ways in share. A remote window shows the remote device's access read-only, in the Other computers group alone,
each way in with its state in place of its switch. What the section shows, and what each row does, are in
`docs/product/remote-access-settings.md`.

## Notifications

Whether Octoboard may show a system notification at all, in the **System notifications** row; in the **Sessions**
group, a switch for whether a session that starts waiting for the user raises one; and, in the **Scheduled tasks** group,
three switches for which outcomes of a scheduled task's run raise one. What the section shows and offers in each client, and what each switch does, are in
`docs/product/notification-settings.md`.

## Keyboard shortcuts

Every keyboard shortcut of the client, grouped, with a way to change the app's own commands' keys, reset one, or
restore every default. The changes are this client's own — in the desktop application, this window's — and a client
lists only the commands it has. What the section
lists and how a shortcut is changed are in `docs/product/keyboard-shortcuts.md`.

## Cleanup

The cleaning up Octoboard does, two rows under no group heading: first the cleanup it does on its own, **Automatically
delete archived sessions whose conversation is gone**; then **Clean up before uninstalling**, the clean-up before the
application is uninstalled, which says how many of the modifications Octoboard's features have outside its own
directories are in effect and has one action, **Remove all**, and no setting. That clean-up is done on the machine
itself, so only the desktop application's main window has the action: in a remote window and in a browser the row only
says where it is done, and in a browser on a daemon that runs on its own, that it is part of uninstalling on the
server, with `octoboardd uninstall`. The row is in `docs/product/clean-up-before-uninstalling.md`.

### Automatically delete archived sessions whose conversation is gone

A switch, **on to begin with**: whether Octoboard deletes on
its own the archived sessions whose conversation their agent no longer keeps. While the switch is off the row's
description says what turning it on will do, and while it is on it says what is happening now: such an archived
session is deleted automatically, Octoboard checks each time it starts and then about once a day, and pinned and locked
sessions are kept. The value is kept by the daemon, so every window shows the same. What the deletion does, when it
runs and what turning the switch off or on changes are in "Deleting archived sessions whose conversation is gone" in
`docs/product/deleting-sessions.md`.

## Configuration

Two rows, each opening its own dialog: **Export configuration**, which saves consoles and projects, settings or
accounts as a file, and **Import configuration**, which creates consoles, projects and accounts, and applies settings,
from such a file (see `docs/product/configuration-export-and-import.md` and
`docs/product/configuration-export-and-import-dialogs.md`). A single console is exported from the one the sidebar shows,
which is the first while none is chosen. Both rows need the window to be able to save and open files, and where it
cannot the section holds a line saying that exporting and importing configuration files is not available here.

## Updates

The **Version** row shows where Octoboard's updates stand and offers the applicable controls.
**Check for updates automatically** sets whether Octoboard checks by itself, and **Update channel** sets the release
channel it follows. In the desktop application's main window these rows are for the application. In a browser they
are for a daemon that updates itself. In a remote window whose daemon updates itself they are for that daemon, the
Version row showing the version it runs and bringing it to the application's own. See
`docs/product/update-settings.md` for the rows and where each choice is kept.

## About

The application itself, the project's links, its license, the third-party licenses and the copyright.
What the section shows, and the third-party licenses dialog it opens, are in `docs/product/about-octoboard.md`.
