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

All 40 pages across Start here, Installation, Features and Remote connections are available in all 17 languages.
If a future page is missing a translation, its address in that language shows the English page with a notice that
the translation is pending. The page still appears in that language's sidebar and in the sitemap. Arabic pages are
laid out right to left. Commands and code read left to right in every language.

A language selector names each language in that language and opens the current page in the chosen one. The docs open
in the language their address names: they do not follow the language the website remembers or detects. The website's
links into the docs open them in the language of the website page they are on.

The two Chinese languages were earlier published under `/docs/zh/` and `/docs/zh-Hant/`. Every page there is a redirect
page to the same page under `/docs/zh-CN/` or `/docs/zh-TW/`, carrying the visitor's query and fragment along. It is in
English, offers a plain link for a browser that does not follow the redirect, requests `noindex, nofollow`, and is not
in the docs' sitemap.

## Pages and sidebar

The sidebar has four groups in the order below. Remote connections starts with the connection chooser and the
direct connection guide shared by desktop and mobile users. Separate subgroups cover desktop SSH and browser
access. Features groups its pages by task.

| Group | Page | Path |
|---|---|---|
| Start here | Introduction | `/docs/` |
| Start here | Your first cross-project task | `first-collaboration/` |
| Start here | Your system stays as it was | `your-system/` |
| Installation | macOS | `install/macos/` |
| Installation | Windows | `install/windows/` |
| Installation | Linux server | `install/linux/` |
| Installation | iPhone / iPad (TestFlight) | `install/ios/` |
| Installation | Command line | `command-line/` |
| Features › Agents and projects | Cross-project coordination | `features/cross-project-work/` |
| Features › Agents and projects | Native project sessions | `features/native-project-sessions/` |
| Features › Agents and projects | Session status and intervention | `features/session-intervention/` |
| Features › Decisions and feedback | Questions card | `features/questions/` |
| Features › Decisions and feedback | Reports | `features/reports/` |
| Features › Decisions and feedback | Message composer | `features/message-composer/` |
| Features › Projects and Git | Parallel development and Git workflow | `features/parallel/` |
| Features › Projects and Git | Reviewing changes | `features/review-changes/` |
| Features › Projects and Git | Process monitoring | `features/process-monitoring/` |
| Features › Context and continuity | Shared memory | `features/shared-memory/` |
| Features › Context and continuity | Context usage and fresh sessions | `features/fresh-session/` |
| Features › Context and continuity | Agent handoff | `features/agent-handoff/` |
| Features › Context and continuity | Open in the agent's app | `features/open-in-agent-app/` |
| Features › Accounts and usage | Managed accounts | `features/managed-accounts/` |
| Features › Accounts and usage | Account continuity | `features/account-continuity/` |
| Features › Accounts and usage | Quota scheduling | `features/quota-scheduling/` |
| Features › Accounts and usage | Usage monitor | `features/usage-monitor/` |
| Features › Accounts and usage | Start usage windows automatically | `features/start-usage-windows/` |
| Features › Accounts and usage | Shared configuration | `features/shared-configuration/` |
| Features › Extensions and automation | Extensions | `features/workspace-extensions/` |
| Features › Extensions and automation | Scheduled tasks | `features/scheduled-tasks/` |
| Features › Extensions and automation | Prevent sleep | `features/keep-awake/` |
| Remote connections | Choose how to connect | `choose-how-to-connect/` |
| Remote connections | Direct connection | `direct-connection/` |
| Remote connections › Desktop app | Connect directly over SSH | `remote-connections/` |
| Remote connections › Desktop app | Connect over Tailscale | `app-over-tailscale/` |
| Remote connections › Desktop app | Connect over UU Remote | `app-over-uu-remote/` |
| Remote connections › Browser | Browser over SSH | `browser-over-ssh/` |
| Remote connections › Browser | Browser over Tailscale | `browser-over-tailscale/` |
| Remote connections › Browser | Browser over UU Remote | `browser-over-uu-remote/` |
| Remote connections | Security settings | `remote-security/` |
| Remote connections | Troubleshooting | `remote-faq/` |

Each page's sidebar entry uses its title in the language being read. The Features group and its six subgroups use
the website's translated group labels. Its 22 pages follow the website's feature card order (see "Homepage and
navigation" in `docs/product/website.md`). The pages cover:

- **Introduction** links to desktop installation, Linux server setup, TestFlight, direct pairing and the connection
  chooser. It walks readers through checking for an installed agent, creating a workspace, adding a project and
  opening a first session. A sample prompt asks the agent to explain the project without changing files.
  The page links to practical tasks, system
  cleanup and the official installation instructions for all eight supported agents.
- **Your first cross-project task** walks through adding a frontend and an API to one workspace and asking a hub
  session to compare their order statuses without editing files. Readers follow both project sessions, answer questions,
  return to the hub session to check the report, then request a scoped change and review it before delivery.
- **Your system stays as it was** explains what each feature writes outside Octoboard's folders, how to undo it and
  what remains after uninstalling on each system. It separates conversation records from changes to agent settings.
  A table covers all eight agents, distinguishing lasting workspace folder trust records from session-only trust and
  agents that never prompt. It explains where to find and remove persistent entries, including the case where Codex
  trusts an entire Git repository. The user's choice to trust a project folder is separate.
- **macOS** and **Windows** cover system requirements, downloads, installation, updates, uninstalling and terminal
  commands. The Windows guide explains per-user installation, SmartScreen and WebView2. Both guides direct readers
  to set up an agent on the computer that holds the project or choose how to connect to a remote host. The Windows
  guide also covers Git for Windows for Claude Code and Codex.
- **Linux server** covers signing in with SSH, checking the host fingerprint, setting up an agent under the same
  account as `octoboardd`, installing and starting the daemon, and connecting from the desktop app or a browser.
  It links to the first session steps and covers the PATH, running as a systemd user service with lingering,
  upgrading, uninstalling, the command reference and archive downloads.
- **iPhone / iPad (TestFlight)** explains how to accept an invitation and install or update an available beta
  build on iOS or iPadOS 18 or later. It covers pairing with the host, opening a session on the computer and
  connecting over SSH with a verified host fingerprint.
- **Command line** distinguishes direct pairing from `octoboardd connection` for SSH and `octoboardd address` for
  the browser. The `command-line/#direct-cli` section covers checking the service, enabling or disabling access,
  issuing a QR code or private link, checking and approving a request, listing devices and revoking one by its full
  ID. The `command-line/#mcp-cli` section covers the loopback MCP service, token management and the Bearer
  header. An expandable guide shows SSH forwarding, HTTPS proxies with Caddy or Nginx on a Linux server,
  reverse SSH and Cloudflare Tunnel. It explains which ports to keep private, who can read the token and
  when to disable the public route.
  The guide shows how to run the program as the Octoboard user on each system, from the PATH on a Linux server,
  after installing the command-line tool on macOS, or by its full path in PowerShell on Windows. The reference
  covers starting and stopping the daemon, checking its status, managing browser access and keys, getting connection
  details and checking the version. It identifies Linux-only operations such as restarting, upgrading, rolling back
  and uninstalling. It also explains how commands interact with the desktop app and where to find further help.
- **Features** pages, one per feature:
  - **Cross-project coordination**: giving one request to a hub session, which starts a session in each project it
    touches, follows them and brings their reports together.
    Project sessions can delegate work within their project and exchange information with peers.
  - **Native project sessions**: each session being the agent's own command-line program in one project, so the
    project's instructions, skills, hooks and MCP servers load as usual.
    The guide shows how to set launch options per agent and Git rules for the whole project.
  - **Session status and intervention**: telling which sessions are working, waiting or at rest, being called to the
    ones waiting for the user, with the switch that turns the notification of a waiting session off, and typing
    straight into their conversation view.
    It distinguishes the Questions card from native terminal prompts and permissions.
  - **Questions card** covers answering one page at a time, choosing options, writing a custom answer, adding notes
    or attachments, filling conditional fields and quoting question text. It explains how to resize or collapse the card,
    what happens to drafts when a session updates or withdraws questions and how answers reach the session.
  - **Reports** covers requesting a read-only report from a hub session or project coordinator, tracking unseen
    pages, comparing revisions, inspecting charts, sorting and filtering tables and quoting a finding in a follow-up.
    The guide explains what happens to a coordinator's pages when it becomes a worker.
  - **Message composer**: editing multiline instructions below the terminal so a message from another session can arrive
    without mixing with the user's unfinished text. The guide covers enabling the editor, keeping drafts while switching
    sessions, attaching files and mentioning files or sessions with `@`. It explains the three send modes (immediate,
    when idle and manual) and how to manage the session's shared queue. A screenshot shows the editor and its send controls.
    It also covers steering a running agent, transferring queued messages and checking what archiving discards.
  - **Parallel development and Git workflow** explains how to give sessions separate worktrees, share a project
    folder or work on the current branch. It covers global and project settings, branch responsibility, squashing,
    rebasing, the revert gate, delivery choices and cleanup on archive.
  - **Reviewing changes**: browsing a project's files and the Git changes of any local branch beside the session, read
    only.
    The guide explains searches in folded lines and synchronized image comparisons.
  - **Process monitoring**: the processes agents start, with their memory, ports and local web links, and stopping
    them when a session ends unless they are kept.
  - **Shared memory**: the workspace memory and project memory that sessions of every agent and account read and save,
    the setting being off by default, sessions starting from an index of entry summaries, the agent's own memory being
    turned off while it is on, the limits of an entry and of a memory, saves that conflict, a project's memory belonging
    to its folder and what happens to removed projects' memory, and viewing, adding, editing and deleting entries.
  - **Context usage and fresh sessions**: how full an agent's context is, starting the next stage in a fresh session,
    and looking back at the earlier conversation.
  - **Agent handoff**: moving a session's work to a new session of another agent, which takes over its place from a
    handoff record, and the compatibility switches that let one agent load another's setup.
    Readers check the branches and processes the new session takes over.
  - **Open in the agent's app**: opening a session's conversation in the Claude or Codex desktop app on the computer
    that runs the daemon.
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
  - **Extensions** covers configuring connectors, skills and plugins in one place for supported agents while
    preserving their user-level settings, and finding and installing plugins in the marketplace. The guide shows
    the Extensions settings, explains how rules select sessions and when changes apply, and shows how to limit an
    extension to one workspace and check agent support.
  - **Scheduled tasks**: what a task holds and the schedules it can run on, the script a task can run first and the
    condition on its result that decides whether the session starts, automatic archiving of the sessions a run starts,
    times being read on the computer that runs the daemon, missed runs being caught up once, the run history and the
    switches for which run outcomes raise a notification, which sessions can read and change tasks, that reading needs
    no approval while every change waits for the user's answer in a dialog unless automatic approval is on, what that
    dialog shows and the check made again at approval, the limits, and creating, running by hand, enabling or disabling
    and deleting a task, or asking a session to do it.
    It covers questions left unanswered at the end of a run’s first turn.
  - **Prevent sleep**: keeping the computer that runs the daemon awake, and where the system allows it its display from
    turning off or locking, so agents keep working while the user is away.
- **Choose how to connect** identifies the host and links to direct pairing and mobile setup. Separate tables for
  desktop SSH and browser access link to a guide for each network setup. The page also covers working in a remote
  window, including connection status, opening remote web links and files locally, and automatic reconnection.
- **Direct connection** explains which devices can connect without SSH, how to issue a private invitation and how
  to compare all six digits before approving the request on the host. It describes what a paired device can do,
  the information the connection and address lookup services receive, and how to revoke access.
- The three guides in the **Desktop app** subgroup use SSH. They show how to get connection details on the host,
  paste them into the local desktop app, choose a sign-in method, verify the host fingerprint and recognize a
  successful connection. On Linux the reader copies the line below the QR code. The desktop app cannot scan it.
  - **Connect directly over SSH** uses a reachable host address. The application links to its sections on other
    networks, password sign-in and the information visible to the services used for direct connections.
  - **Connect over Tailscale** uses the host's Tailscale address and SSH port. Browser access and Tailscale Serve
    can stay off.
  - **Connect over UU Remote** maps a local port to the host's SSH port. The desktop app connects to `127.0.0.1`
    at the mapped local port.
- **Browser over SSH** shows where to get the forwarding command and browser address on the host, how to run the
  command locally and open the address including its key, and how closing the terminal stops forwarding.
- **Browser over Tailscale** and **Browser over UU Remote** work with SSH turned off. The first uses Tailscale Serve
  on the host and a local forwarder, with commands grouped by operating system. The second maps a local port to the
  host's browser port. Both distinguish the host port from the local port in the browser address and cover checking,
  troubleshooting and stopping the connection.
- **Security settings** explains why a lost device needs its pairing revoked. Switching off direct connections
  retains pairings and leaves SSH and browser access unchanged. It covers protecting the browser key, checking
  the host's identity, adding and revoking the desktop app's SSH key and turning off password sign-in.
  It gives prerequisites, checks and reversal steps for
  each system. The advanced public address instructions require testing key access and disabling password sign-in
  before forwarding an SSH port on the router.
- **Troubleshooting** covers expired invitations, clock differences, interrupted approvals, blocked UDP and
  checking the host after an identity change or revocation. It also covers SSH errors including host key changes
  and browser forwarding problems. It explains terms, opening a terminal, finding the account name and replacing
  command placeholders.

### How the guides are written

The guides are written for readers who are not technical. Where a guide needs them, it explains its terms in a
collapsed "New to this?" block, lists what is needed before starting, gives numbered steps, says how the reader knows a
step worked, and ends with what to do when it does not.

Each Features page introduces the feature and shows a lead screenshot. Most also link straight to the steps. Then come a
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

The Tailscale guides cover Mac, Windows and Linux hosts. UU Remote port mapping requires a Mac or Windows PC at
both ends. The two browser guides for these services flag steps that have not been fully tested between devices.
They warn that another account on a shared computer could intercept the browser key. The connection chooser
recommends the desktop app on shared computers.

### Links from the application

The application links to these guides and sections, opening them in the system browser:

| Link | Address | Linked from |
|---|---|---|
| Connect directly over SSH | `remote-connections/` | The Remote devices page's empty state (see "With none saved" in `docs/product/remote-devices-page.md`) |
| Direct connection privacy | `remote-connections/#direct-connection` | The confirmation before enabling direct connections (see "Direct connection" in `docs/product/remote-access-settings.md`) |
| From another network | `remote-connections/#from-another-network` | The Access section's connection details (see "Connection details" in `docs/product/remote-access-settings.md`) and the remote device form's Host (see "The form" in `docs/product/remote-devices-page.md`) |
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
`/docs/sitemap-index.xml`, listing all 680 addresses (40 pages in 17 languages). It includes English fallback pages
if a translation is pending and excludes redirect pages. The website's `robots.txt` names it (see "Search indexing
and agent-readable copies" in `docs/product/website-search-indexing.md`). The docs have no Markdown
copies or `llms.txt` of their own; the website's agent-readable files link to their pages.

A missing address under `/docs/` gets the website's 404 page (see "Missing pages and errors" in
`docs/product/website.md`).
