# Update settings

Settings' **Updates** section, directly above About, holds everything about updating Octoboard, in three rows:
**Version**, **Check for updates automatically** and **Update channel**. It is there wherever something updates itself:

- in the **desktop application's main window**, on macOS and on Windows, where it updates the application (see
  `docs/product/in-app-updates.md`);
- in a **browser open on a daemon that updates itself** — the server form's official release build (see "Which daemons
  update themselves" in `docs/product/server-form-updates.md`) — where it updates the daemon.

Anywhere else, a browser on any other daemon included, the section is absent. The rows are the same in both; where they
differ, it is said below.

**In a remote window of the desktop application** (see `docs/product/remote-daemons.md`), the section is there only
where the remote daemon updates itself, and is about that daemon: its Version row is the one in "In a remote window"
below, and its other two rows are the daemon's, as in a browser.

## The Version row

**Version** says in a sentence where the updates stand, the first that applies of:

1. in a browser, the daemon running another version than the page's own build: that Octoboard now runs that version,
   and to reload the page to use it (see "What the browser shows" in `docs/product/server-form-updates.md`);
2. an update installed, which takes effect after Octoboard restarts — on Windows, an update downloaded, which is
   installed when Octoboard quits or restarts (see "Installed, waiting for a restart" in
   `docs/product/in-app-updates.md`) — naming its version where it is known; in a browser, while an update of any
   agent's CLI runs, it says instead that the update is installed and to restart when the agent update finishes;
3. a version being downloaded;
4. a check under way;
5. in a browser, a newer version available that the daemon cannot install itself: naming that version and the file the
   daemon cannot replace, and saying that the owner of its folder has to run the install command on that machine;
6. a newer version available, with the version running;
7. the version running being the latest on the channel;
8. otherwise — before any check, or after a check that did not finish — only the version running.

Under the sentence there is always a second line. It is empty until the first check ends, then shows when the last
check ended, whether it finished or failed. It says "just now" for under a minute and shows the elapsed time after
that, even while another check runs or the warning mark below is shown. In the desktop application it follows the
current run of the application. In a browser it shows the daemon's last check, the same in every page. During a
download this line holds the progress bar, named by the row's sentence. The bar shows a percentage when the
download's size is known and stays indeterminate otherwise.

**Check for updates** stays available when a newer version is already offered. If another check finds a different
version, the row shows that version and links to its release notes. The button shows a spinner while a check runs.
In a browser it starts spinning on press. If the daemon declines to check again within 30 seconds of the last
check or download, or because a check or download is still running, the spinner stays for a moment and the row
announces when the last check ended. See "When the daemon checks" in `docs/product/server-form-updates.md`.

**Update** appears beside **Check for updates** when the offered version can be installed from here.
The install button is unavailable while a check is in progress. During a download, **Update** shows
the spinner and **Check for updates** is unavailable. In a browser the install spinner begins on press. A
successful installation also starts the restart flow described in "Restarting to apply an update" in
`docs/product/in-app-updates.md` and "Restarting into the update" in `docs/product/server-form-updates.md`.

**Restart now** replaces both actions once the update is installed and shows a pending spinner as "Restarting to
apply an update" in `docs/product/in-app-updates.md` describes. In a browser it restarts the daemon and stays pending
until the next daemon greets the page. While an update of any agent's CLI runs, the restart button is unavailable
and gives the reason. See "Restarting into the update" in `docs/product/server-form-updates.md`. If the browser's
daemon already runs another version (case 1 above), **Reload** takes precedence and reloads the page.

**Installing by hand.** While the daemon cannot install the update itself (case 5), a block under the row, labelled
**Install command**, shows the install command the daemon gives for its executable's directory and channel (see
"Downloading and replacing the executable" in `docs/product/server-form-updates.md`), such as
`curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh -s -- --bin-dir /usr/local/bin`, with a
button that copies it. The row continues to offer **Check for updates**.

A **What is new** link, drawn as a button, opens the GitHub release page for the version named by the row, `https://github.com/baijunjie/octoboard/releases/tag/desktop-v<version>` (see
"Where updates come from" in `docs/product/in-app-updates.md`): the newer version while one is available or
downloading, the installed version once an update is installed, and otherwise the version running. There is no link
while the version running is not yet known, nor for an installed update whose version is not known. When the link goes
away while it holds keyboard focus — the row turning to an installed update of unknown version — focus moves to the
row's action.

The row shows **What is new** first, then the warning mark when present, **Check for updates** when present, and
**Update**, **Restart now** or **Reload** when offered. In a window wider than 768 px the row's text wraps beside its
controls, which move under it, to its end, only when keeping them beside it would leave the text narrower than 18 rem;
at 768 px and below they are under it, as in every row (see "In a narrow window" in `docs/product/settings.md`). The
Version row of a remote window (below) is laid out the same way.

**After a check that did not finish**, pressed here or automatic, while no newer version is known and nothing is under
way, an amber warning mark stands in the row before **Check for updates**, named for the last update check; the row's
sentence stays the version running. Its popover says that the last check for updates did not finish, that it is not
known whether a newer version exists, and that pressing **Check for updates** tries again; it has no button of its own,
the row's button being the retry, and it opens as a row's mark does (see "Failures, warnings and notes marked at their
point" in `docs/product/error-alerts.md`). The mark goes once a check starts; keyboard focus on the mark or in its
popover then goes to **Check for updates**. In a browser every page shows it, whichever page or schedule ran the check.

While Settings is open, once the state of the update changes — through a press here, a check that was already running
when Settings opened ending, a download started from the notice finishing, an automatic check, or, in a browser, an
update of an agent's CLI starting or ending while an update is installed — every change of the
sentence is announced, except the sentence of a check under way, which the button's pending state already says, and
the sentence after a check that did not finish. That the last check for updates did not finish is announced instead,
except when the check that did not finish was the one **Check for updates** started here, whose failure its error
alert says. A failed automatic check is announced even after an earlier check was pressed. A completed check can be
announced even when the browser did not show it in progress. What the row said when Settings opened is not announced.

## In a remote window

In a remote window of the desktop application whose daemon updates itself, the Version row is about that daemon, and
holds no **Check for updates**, no line saying when the last check ended and no warning mark: the daemon's checks are
its own (see "When the daemon checks" in `docs/product/server-form-updates.md`). There is no row until the daemon's
version is known. Its sentence is the first that applies of:

1. an update installed on the daemon, which takes effect after the daemon restarts, naming its version where it is
   known; while an update of any agent's CLI runs, it says instead that the update is installed and to restart when the
   agent update finishes;
2. a download under way in the daemon: naming the version where this window asked for it with **Update to**, and as
   an update otherwise, the progress bar under it as above;
3. a newer version the daemon's own check found, while it is neither downloading nor holding an installed update:
   - where the daemon cannot replace its executable, naming that version, the version running and the file the daemon
     cannot replace, and saying that the owner of its folder has to run the install command on that computer; a block
     under the row, labelled **Install command**, shows the command the daemon gives, with a button that copies it,
     as in a browser;
   - otherwise, naming that version and the version running, and saying that running the update command on the
     daemon's computer installs it — "also" where **Update to** offers that same version, as the other way to install
     it; a block under the row, labelled **Update command**, shows `octoboardd update` with a button that copies it;
4. otherwise, that the daemon runs its version.

**What is new** opens the release page of the version installed, else of the version this window is downloading, else
of the version the daemon's check found, else of the version running.

The row's action, after **What is new**, is **Update to <the application's version>**, a primary button that brings
the daemon to exactly this application's version, where that is offered, or, once an update is installed on the daemon,
whoever installed it, **Restart now**, which restarts the daemon into it. When each is offered, available and pending,
and what it does, is in "From a remote window" in `docs/product/updating-a-remote-daemon.md`.

Once the state of the daemon's update changes while Settings is open, the sentence of a download under way or of an
installed update is announced; what the row said when Settings opened is not.

## Check for updates automatically

A switch, **on to begin with**: whether Octoboard looks for updates by itself. Its line says, while on, that Octoboard
checks for updates in the background and nothing is downloaded or installed until the user chooses to; while off, that
turning it on lets Octoboard check in the background, on the same terms. Off, only the checks the user asks for are made
— **Check for updates** here and, in the desktop application, the menu bar icon's update entry; nothing is ever
downloaded or installed by an automatic check either way. Starting an installation still requests a restart when it
succeeds, on the terms above. Turning the switch on checks at once.

- **In the desktop application** it is the client's own choice, kept in the window's own browser storage as the update
  channel is (see "Update channels" in `docs/product/in-app-updates.md`), and takes effect as it is turned. The daemon
  neither stores nor carries it. When it checks is in "When the application checks" in the same document.
- **In a browser** it is the daemon's setting `daemon_update_check`, shared by every page, and saves as the daemon's
  other switches do (see "How switches save" in `docs/product/settings.md`). Agents read and change it through the
  settings tools (see "Application settings: `get_settings` and `update_settings`" in
  `docs/product/agent-settings-tools.md`). When the daemon checks is in "When the daemon checks" in
  `docs/product/server-form-updates.md`.
- **In a remote window** it is the remote daemon's `daemon_update_check`, as in a browser. Its line names the daemon
  alone: while on, that the daemon checks for updates in the background; while off, that turning it on lets it.

Neither is part of a configuration export (see "Which settings travel" in
`docs/product/settings-in-a-configuration.md`).

## Update channel

A select between **Stable** and **Beta**, listed in that order, with a line saying that Stable gets only stable releases
and Beta every release, stable ones included. Neither form's choice is part of a configuration export.

- **In the desktop application** it is the client's own choice, as "Update channels" in
  `docs/product/in-app-updates.md` describes, which also says what a switch does. With nothing chosen it shows the
  channel the running build follows by default (Beta on a prerelease build, Stable otherwise); showing it saves nothing,
  and neither does picking the channel already shown: only switching to the other one saves a choice. So a beta user who
  wants to stay on Beta past a stable release switches to Stable and back.
- **In a browser** it is the daemon's setting `daemon_update_channel`, Stable unless changed, shared by every page, and
  saves as the daemon's other settings do (see "How switches save" in `docs/product/settings.md`); what a switch does is
  in "Channels" in `docs/product/server-form-updates.md`.
- **In a remote window** it is the remote daemon's `daemon_update_channel`, as in a browser. It also decides whether a
  prerelease application offers **Update to** (see "From a remote window" in `docs/product/updating-a-remote-daemon.md`).
