# Documentation site

The documentation site holds Octoboard's how-to guides: what Octoboard is, installing it on each system, connecting
to it on another machine, and how each of its features works. It is a static public site, separate from the
application and from the website's own pages, served under `/docs/` of the website's address and published together
with the website (see `docs/product/website.md`, "Publishing"). The website keeps short summaries that link into it (see
`docs/product/website.md` and `docs/product/website-download-page.md`). Visiting it does not connect to a daemon or
require an account.

## Addresses and languages

Paths below are relative to the website's deployment root. Every page address ends with a slash.

- English: `/docs/` and `/docs/<page>/`, without an `en` prefix. `/docs/` is the introduction.
- Other languages: `/docs/<tag>/` and `/docs/<tag>/<page>/`, where the tag is the language's tag from "The offered
  languages" in `docs/product/language.md`, the same 17 languages as the application and the website. Simplified Chinese
  is `/docs/zh-CN/`, Traditional Chinese `/docs/zh-TW/`.

The pages of the Start here, Installation and Remote connections groups and the Extensions guide exist in all
17 languages. The other Features pages exist in English and Simplified Chinese. A page a language does not have shows
the English page at that language's address, marked as not translated yet. It is still listed in that language's
sidebar and in the sitemap. Arabic pages are laid out right to left. Commands and code read left to right in every
language.

A language selector names each language in that language and opens the current page in the chosen one. The docs open
in the language their address names: they do not follow the language the website remembers or detects. The website's
links into the docs open them in the language of the website page they are on.

The two Chinese languages were earlier published under `/docs/zh/` and `/docs/zh-Hant/`. Every page there is a redirect
page to the same page under `/docs/zh-CN/` or `/docs/zh-TW/`, carrying the visitor's query and fragment along. It is in
English, offers a plain link for a browser that does not follow the redirect, requests `noindex, nofollow`, and is not
in the docs' sitemap.

## Pages and sidebar

The sidebar has four groups, in this order. The Features group holds three subgroups:

| Group | Page | Path |
|---|---|---|
| Start here | Introduction | `/docs/` |
| Start here | Your system stays as it was | `your-system/` |
| Installation | macOS | `install/macos/` |
| Installation | Windows | `install/windows/` |
| Installation | Linux server | `install/linux/` |
| Installation | Command line | `command-line/` |
| Remote connections | Choose how to connect | `choose-how-to-connect/` |
| Remote connections | Connect over SSH | `remote-connections/` |
| Remote connections | Browser over Tailscale | `browser-over-tailscale/` |
| Remote connections | Browser over UU Remote | `browser-over-uu-remote/` |
| Features › Accounts and usage | Managed accounts | `features/managed-accounts/` |
| Features › Accounts and usage | Account continuity | `features/account-continuity/` |
| Features › Accounts and usage | Quota scheduling | `features/quota-scheduling/` |
| Features › Accounts and usage | Usage monitor | `features/usage-monitor/` |
| Features › Accounts and usage | Start usage windows automatically | `features/start-usage-windows/` |
| Features › Accounts and usage | Shared configuration | `features/shared-configuration/` |
| Features › Context and continuity | Context usage and fresh sessions | `features/fresh-session/` |
| Features › Context and continuity | Agent handoff | `features/agent-handoff/` |
| Features › Context and continuity | Open in the agent's app | `features/open-in-agent-app/` |
| Features › Context and continuity | Shared memory | `features/shared-memory/` |
| Features › Agents and projects | Cross-project coordination | `features/cross-project-work/` |
| Features › Agents and projects | Native project sessions | `features/native-project-sessions/` |
| Features › Agents and projects | Extensions | `features/console-extensions/` |
| Features › Agents and projects | Session status and intervention | `features/session-intervention/` |
| Features › Agents and projects | Message composer | `features/message-composer/` |
| Features › Agents and projects | Scheduled tasks | `features/scheduled-tasks/` |
| Features › Agents and projects | Process monitoring | `features/process-monitoring/` |
| Features › Agents and projects | Prevent sleep | `features/keep-awake/` |
| Features › Agents and projects | Reviewing changes | `features/review-changes/` |

Each page's sidebar entry uses its title in the language being read. The Features group and its three subgroups use
the website's translated group labels. Its 19 pages follow the website's feature card order (see "Homepage and
navigation" in `docs/product/website.md`). The pages cover:

- **Introduction**: what Octoboard is, that it runs the user's own coding agents rather than including one, that it
  leaves the user's system as it found it (one sentence linking **Your system stays as it was**), and which guide to read
  first for each situation.
- **Your system stays as it was**: the rule that Octoboard leaves the user's system and the agents' configuration as it
  found them; each thing a feature adds outside Octoboard's own folders, where, and how it is undone (by turning the
  feature off, or by the uninstall command), and what stays as the user's or the agent's; the clean-up before
  uninstalling; and what is left after an uninstall on each system.
- **macOS** and **Windows**: the system requirements, a download button, the installation steps (on Windows also the
  per-user install, the Microsoft Defender SmartScreen warning the unsigned installer may raise, and WebView2), installing
  a coding agent (on Windows with Git for Windows for Claude Code and Codex), how to uninstall (linking **Your system stays
  as it was** for what is left afterwards), that later versions arrive through the app's own updates, and a closing
  "Command line" section naming what can be done from a terminal (on macOS starting and quitting the app, checking whether
  it runs, turning browser access on or off and printing the browser address; on Windows the same from PowerShell,
  without starting and quitting) and pointing to the Command line page.
- **Linux server**: signing in to the server with SSH, installing and starting `octoboardd`, then connecting from the
  desktop app or a browser; the PATH caveat; keeping it running as a systemd user service with lingering; the fixed
  port the browser address names; upgrading; uninstalling (linking **Your system stays as it was**); a short "Commands"
  section pointing to the Command line page; and the archive downloads.
- **Command line**: what `octoboardd` is on each system; how to run it (on a Linux server from the PATH the install
  sets up; on macOS after installing the Command-line tool from Settings › General; on Windows by its full path in
  PowerShell, with nothing to install), as the user who runs Octoboard; a table of the commands a user runs by hand
  with what each does (starting, stopping or force-stopping, restarting and checking it, printing or rotating the
  browser address, printing the connection details, opening, closing and checking the browser port, upgrading, checking
  for or rolling back an upgrade, uninstalling, and printing the version), restarting, the upgrade commands and
  uninstalling marked Linux server only; a pointer to `octoboardd --help` and `octoboardd <command> --help` for the rest;
  and how a Mac or a Windows PC differs: on a Mac `start` opens the app in the background and `stop` quits it, `restart`,
  `update` and `uninstall` are refused, `browser on` and `browser off` change the Allow browser access setting, and
  `address` prints an address only while Allow browser access or, on a Mac, Allow remote access is on, both of which
  start off.
- **Choose how to connect**: quick picks by situation (the desktop app with the host on the same network or on another
  one, a browser only, controlling the whole desktop), then a comparison of SSH, Tailscale and UU Remote — where each is
  used from, which hosts it supports, what is turned on or installed on each computer, which service the traffic passes
  through, whether it works across networks, and what each is best for. It says that a relay can also carry SSH
  itself, so that the desktop app reaches a host on another network, and its SSH column counts that path: SSH works
  across networks given a path to the host's SSH (Tailscale, a UU Remote port mapping or a public address), and the
  relay columns' desktop-app use is through SSH over the relay.
- **Connect over SSH**: what is needed; opening a terminal, finding a Mac account's short name and filling in a
  command's placeholders; connecting the desktop app to a Linux server; using another Mac or Windows PC as the host;
  connecting from another network; turning off password sign-in; connecting from a browser through an SSH forward;
  troubleshooting, security and working in a remote window.
  - **From another network** says why the connection details' host name (a local-network name) does not reach the
    host there. Its main path is a walk-through of a UU Remote port mapping between two Macs or Windows PCs: a mapping
    from a local port to the host's port 22, then the host added with Host `127.0.0.1` and the mapping's local port as
    SSH port. Tailscale follows as another way (the host's Tailscale name or address, port 22). Either is added as a
    separate saved remote daemon, since saving a different Host, SSH port or User on a saved daemon whose key was added
    takes the key back from the old address first (see "Taking the key back" in `docs/product/remote-daemons.md`).
  - **Advanced: a public address**, for when neither relay can be used, opens SSH to the internet only last: on the
    same network, a key file is created and its public key added to the host, the host is saved with that key file
    and This computer's key declined, password sign-in is turned off and checked, and only then is a router port
    forwarded to port 22 and the saved daemon's Host and SSH port changed to the public address.
  - **Turn off password sign-in** lists what to have first (a way in at the host itself, the saved daemon signing in
    by a key file or by This computer's key without a password, a terminal's own key added where `ssh` is used in a
    terminal), then per system: write the setting (an sshd drop-in read before the system's own files on macOS and
    Linux, a line above any `Match` line of `sshd_config` on Windows), check the configuration and restart or reload
    SSH; then a check from the computer worked from that a password is refused, with what each possible answer means,
    and connecting again from the application. A subsection, To undo, turns passwords back on per system.
  - The troubleshooting list covers Could not find the host (with the resolvers' messages on macOS, Linux and
    Windows, a `.local` name working only on the same network), and the security list advises turning off password
    sign-in wherever SSH can be reached from outside the local network.
- **Browser over Tailscale** and **Browser over UU Remote**: reaching a host's browser address through that relay
  without SSH sign-in on the host, with the commands for each computer, troubleshooting, turning it off and security.
  Each points to Connect over SSH's From another network for using the desktop app instead, by carrying SSH through the
  relay, which needs SSH sign-in turned on at the host. Browser over Tailscale leads with a quick start for two Macs on
  the default port, giving each Tailscale command for both the standalone app and the App Store app (whose command is
  run by its full path inside the app), then other setups: a Windows or Linux host, a Windows or Linux computer browsed
  from, and another port, with a table of which number goes where (the host port, the host's Browser port; the local
  port, the relay's or forward's port on the reader's computer). Browser over UU Remote gives the mapping's fields as a
  table, a table of how the address to open follows the local port, and a check that the mapping listens on
  `127.0.0.1` only, with the port to put in its placeholder.
- **Features** pages, one per feature:
  - **Managed accounts**: adding several accounts for each agent, signing them in and keeping them organized.
  - **Account continuity**: moving a session to another account of the same agent while keeping the conversation, by
    hand or automatically at the usage limit.
  - **Quota scheduling**: how each account's remaining usage and reset time decide which account takes new work and
    when a stopped task continues.
  - **Usage monitor**: every account's remaining usage and reset countdowns in one view.
  - **Start usage windows automatically**: starting a usage window's countdown soon after it resets with one small
    request, so the next reset is not pushed later.
  - **Shared configuration**: letting accounts of one agent share skills, plugins and settings, and seeing each
    account's connectors and MCP servers.
  - **Context usage and fresh sessions**: how full an agent's context is, starting the next stage in a fresh session,
    and looking back at the earlier conversation.
  - **Agent handoff**: moving a session's work to a new session of another agent, which takes over its place from a
    handoff record, and the compatibility switches that let one agent load another's setup.
  - **Open in the agent's app**: opening a session's conversation in the Claude or Codex desktop app on the computer
    that runs the daemon.
  - **Shared memory**: the console memory and project memory that sessions of every agent and account read and save,
    the setting being off by default, sessions starting from an index of entry summaries, the agent's own memory being
    turned off while it is on, the limits of an entry and of a memory, saves that conflict, a project's memory belonging
    to its folder and what happens to removed projects' memory, and viewing, adding, editing and deleting entries.
  - **Cross-project coordination**: giving one request to a console session, which starts a session in each project it
    touches, follows them and brings their reports together.
  - **Native project sessions**: each session being the agent's own command-line program in one project, so the
    project's instructions, skills, hooks and MCP servers load as usual.
  - **Extensions** covers configuring connectors, skills and plugins in one place for supported agents while
    preserving their user-level settings, and finding and installing plugins in the marketplace. The guide shows
    the Extensions settings, explains how rules select sessions and when changes apply, and shows how to limit an
    extension to one console and check agent support.
  - **Session status and intervention**: telling which sessions are working, waiting or at rest, being called to the
    ones waiting for the user, with the switch that turns the notification of a waiting session off, and typing
    straight into their conversation view.
  - **Message composer**: editing multiline instructions below the terminal so a message from another session can arrive
    without mixing with the user's unfinished text. The guide covers enabling the editor, keeping drafts while switching
    sessions, attaching files and mentioning files or sessions with `@`. It explains the three send modes (immediate,
    when idle and manual) and how to manage the session's shared queue. A screenshot shows the editor and its send controls.
  - **Scheduled tasks**: what a task holds and the schedules it can run on, the script a task can run first and the
    condition on its result that decides whether the session starts, automatic archiving of the sessions a run starts,
    times being read on the computer that runs the daemon, missed runs being caught up once, the run history and the
    switches for which run outcomes raise a notification, which sessions can read and change tasks, that reading needs
    no approval while every change waits for the user's answer in a dialog unless automatic approval is on, what that
    dialog shows and the check made again at approval, the limits, and creating, running by hand, enabling or disabling
    and deleting a task, or asking a session to do it.
  - **Process monitoring**: the processes agents start, with their memory, ports and local web links, and stopping
    them when a session ends unless they are kept.
  - **Prevent sleep**: keeping the computer that runs the daemon awake, and where the system allows it its display from
    turning off or locking, so agents keep working while the user is away.
  - **Reviewing changes**: browsing a project's files and the Git changes of any local branch beside the session, read
    only.

### How the guides are written

The guides are written for readers who are not technical. Where a guide needs them, it explains its terms in a
collapsed "New to this?" block, lists what is needed before starting, gives numbered steps, says how the reader knows a
step worked, and ends with what to do when it does not.

Each Features page opens with a paragraph stating what the feature is for, followed by a lead screenshot. Then come a
"What it does" section stating the feature's behaviour, rules and values, closing with its limits where it has any; on pages whose
feature has design choices a reader might not expect or could take for a defect, a "Why it works this way" section
giving each choice with its reason; the how-to sections of numbered steps, a single "How to use it" or one section per
task (Account continuity has switching by hand and switching automatically; Agent handoff adds using the other agent's
setup); and a "Next" section with links into the documentation. Each language uses the same headings, in its own
words. The screenshots show the application in English, in its light theme, with fictional sample data: every
language's page shows the same English images, with the images'
descriptions in the page's language. A screenshot is shown at the size the interface really has, never enlarged, and
shrinks only to fit a narrower column. Some show the whole window; others show one element alone, mostly set on a
transparent margin so its rounded corners and shadow show whole.

The commands, addresses and values the guides quote are the ones the website and the application use: the install
command names the deployment's own address (see "The install script" in `docs/product/installing-the-server-form.md`),
the download buttons and links use the website's fixed download addresses and releases page (see "Fixed download
addresses" in `docs/product/website-download-page.md`), and the default port is the browser port's, 3369. Controls the guides
name are named by the application's own labels.

The relay guides are written for any host they support: Tailscale for a Mac, a Windows PC or a Linux server, UU Remote
for a Mac or a Windows PC only, since UU Remote has no port mapping on Linux. Both, and the comparison page, warn:

- that their steps have not been fully tested between two devices;
- to use a relay only on computers nobody else signs in to, since another user account on the host or on the reader's
  own computer could catch the browser's key. They add that Connect over SSH does not have this weakness on a Mac or
  Linux host, nor on the reader's own computer in the desktop app, while a browser on the reader's computer still has it;
  the comparison page adds that SSH carried over a relay has no browser key at all.

### Links from the application

The application links to these guides and sections, opening them in the system browser:

| Link | Address | Linked from |
|---|---|---|
| Connect over SSH | `remote-connections/` | The Remote devices page's empty state (see "With none saved" in `docs/product/remote-devices-page.md`) |
| From another network | `remote-connections/#from-another-network` | The Access section's connection details (see "Connection details" in `docs/product/remote-access-settings.md`) and the remote daemon form's Host (see "The form" in `docs/product/remote-devices-page.md`) |
| Turn off password sign-in | `remote-connections/#turn-off-password-sign-in` | The Access section's SSH password sign-in row (see "SSH password sign-in" in `docs/product/remote-access-settings.md`) |

A link opens the page in the language the application shows, under `/docs/` of the website's address
(`https://octoboard.dev`): `/docs/<page>/` in English and `/docs/<tag>/<page>/` in the others, a language without the
page showing the English one as above. A linked section's anchor is the same in every language, the English heading's
own, which each translation of the page carries before its translated heading.

## Look and navigation

The site has its own styling, apart from the website's. Its title is the website's mascot logo, then the pixel
wordmark "Octoboard", then the word for "Docs" in the page's language — the same word as the website's Docs navigation
label (Docs, 文档, Dokumentation, الوثائق and so on). Assistive technology reads it as the wordmark followed by that
word, such as "Octoboard 文档". The lockup keeps its left-to-right order in every language, is scaled down to fit a
narrow header so that it always shows in full, and opens the docs' home in the language being read.

Browser tab titles are the page's title followed by the site title, which is worded as each language says it, such as
"Octoboard Docs", "Octoboard 文档", "Documentación de Octoboard" or "Документация Octoboard"; `og:site_name` is the same
site title. The 404 page, built once in English, keeps the English site title. The site's icon is the website's.

The accent colour is the website's red, `#ff4b3e`, in the dark theme, where it also colours links, the title's word and
the current sidebar entry; the light theme uses a darker red, `#d92d20`, where the brighter red would not contrast
enough against white. The header offers full-text search, a link to the repository on GitHub, the theme and the language
selectors.

## Search indexing

Each page names its own canonical address and has language alternates for all 17 languages plus an `x-default`
alternate, the English page; the language values are the language tags. The docs publish their own sitemap index,
`/docs/sitemap-index.xml`, listing every page in every language, including the pages shown in English as not
translated yet (17 × 28 = 476 addresses), and none of the redirect pages; the website's `robots.txt` names it (see
"Search indexing and agent-readable copies" in `docs/product/website-search-indexing.md`). The docs have no Markdown
copies or `llms.txt` of their own; the website's agent-readable files link to their pages.

A missing address under `/docs/` gets the website's 404 page (see "Missing pages and errors" in
`docs/product/website.md`).
