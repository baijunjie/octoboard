# Octoboard

<p align="center">
  <img src="assets/branding/logo-brand-h.png" alt="Octoboard — The Programming Terminator" width="640" />
</p>

<p align="center">Programming ends here. Power to rival the Terminator.</p>

<p align="center">
  <a href="apps/desktop/package.json"><img
      src="https://img.shields.io/github/package-json/v/baijunjie/octoboard?filename=apps%2Fdesktop%2Fpackage.json&amp;style=plastic&amp;label=version&amp;labelColor=0369a1&amp;color=15803d"
      alt="Desktop package version"
    /></a>
  <a href="#platform-support"><img src="https://img.shields.io/badge/platform-macOS_%7C_Windows_%7C_Linux_server-0284c7?style=plastic&amp;labelColor=0369a1" alt="Platform: macOS | Windows | Linux server" /></a>
  <a href="https://v2.tauri.app/"><img src="https://img.shields.io/badge/built_with-Tauri_2-15803d?style=plastic&amp;labelColor=0369a1" alt="Built with Tauri 2" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0284c7?style=plastic&amp;labelColor=0369a1" alt="License: MIT" /></a>
</p>

**Your agents. Your accounts. One workspace.**

Octoboard is a local, open source development workspace for **Claude Code**, **Codex**, **Grok Build**, **Antigravity CLI**, **GitHub Copilot CLI**, **OpenCode**, **Qwen Code**, and **Pi**.
Bring your existing agents and accounts together, switch accounts while keeping the conversation, and hand tasks
between providers. Work on one project or choose an agent to coordinate work across several projects.

[Website](https://octoboard.dev/) · [User guides](https://octoboard.dev/docs/) · [Interactive preview](https://octoboard.dev/#product-preview) ·
[Releases](https://github.com/baijunjie/octoboard/releases) · [Develop from source](#develop)

[![Octoboard workspace showing a coordinator and project sessions](assets/branding/workspace-preview.png)](https://octoboard.dev/#product-preview)

*Actual application UI with sample data. Try the project overview, focus mode, and code review on the website.*

## Features

### Accounts and usage

- **Manage multiple accounts.** View sign-in status, usage, and reset times in one place. Enable automatic account
  selection to choose an available account for a new session based on its status and reset times.
- **Switch accounts and continue.** Move a session to another account of the same agent while keeping its conversation
  and task context.
- **Recover from usage limits.** Enable automatic account switching to continue interrupted work on another available
  account of the same agent. If no account is available, Octoboard waits and automatically resumes the task once updated
  usage data confirms that an account has recovered its quota.

### Context and continuity

- **Watch context usage.** See context size and window usage when reported by the agent, and pass the next stage to a
  fresh session before the conversation gets too long.
- **Keep earlier conversations available.** Revisit or resume an old session while the original agent still has its
  conversation record, including to ask about earlier decisions.
- **Hand work to another provider.** Give the next agent a handoff record of the task, current progress, and remaining
  work so it can take over.

### Agents and projects

- **Coordinate across projects.** A coordinating agent assigns work, follows dependencies, and brings reports together.
  Choose the agent for the coordinator and each project independently.
- **Keep each project's setup.** Each project runs an independent native session in its own directory, loading its
  instructions, Skills, Hooks, and MCP configuration through the chosen agent's own mechanisms.
- **Follow the work and step in.** See who is working and who needs your input. Open any assigned project session to
  add context or steer the work, and browse project files and Git diffs to review the changes.

For example, a meal deal promotion can span an order API, an administration console, and customer apps. Give the goal
to a coordinator, let each project agent work with its own context, and follow their progress from one workspace.

## Getting started

**Octoboard is in beta, still in development.** Features and workflows are still being refined.

1. Install and configure the coding-agent CLIs you want to use on the machine where your projects live.
2. Choose a setup from [Platform support](#platform-support). For a desktop install, download the app for your system.
   For a Linux server, install the daemon on the server and [connect from your computer](#connecting-the-desktop-app-to-a-server)
   or use the [browser over SSH](https://octoboard.dev/docs/browser-over-ssh/).
3. Add an existing project folder without moving your code. The default account uses your existing CLI configuration;
   additional accounts use separate configurations with optional sharing of supported settings.
4. Open a project session with your chosen agent and account. For work spanning projects, open a console session and
   ask its agent to coordinate the relevant projects.

Octoboard is free under the MIT License. Agents and model services use your own accounts and follow the subscriptions
or billing terms of the providers you choose. If your agent supports a self-hosted model, you can keep that setup.

## Platform support

| Platform | Requirements | Get started |
|---|---|---|
| macOS | macOS 11 or later on Apple silicon or Intel | [Universal disk image](https://octoboard.dev/download/macos/) · [Installation guide](https://octoboard.dev/docs/install/macos/) |
| Windows | Windows 10 21H2 or later on x64, or Windows 11 on Arm | [x64 installer](https://octoboard.dev/download/windows/) · [Arm64 installer](https://octoboard.dev/download/windows-arm64/) · [Installation notes](#installing-on-windows) |
| Linux server | x86_64 or aarch64, any distribution | [Install the daemon](#installing-on-a-linux-server) |
| iOS and Android | Planned | — |

The desktop app can open its local daemon and remote devices in separate windows. Connect over SSH to a Linux
server or to another Mac or Windows PC running Octoboard. You can also reach a remote device from a browser over
an SSH forward. Projects and agents run on the machine hosting their daemon. Each daemon is for its owner.

### Installing on Windows

- **Download**: `Octoboard_<version>_x64-setup.exe`, or `Octoboard_<version>_arm64-setup.exe` for Windows 11 on Arm,
  from a [release](https://github.com/baijunjie/octoboard/releases). It installs Octoboard for your user account only;
  later versions arrive through the app's own updates.
- **Requirements**: Windows 10 version 21H2 or later on x64, or Windows 11 on Arm with the native arm64 build; Windows
  11 is the version it has been tested on. The installer downloads and installs Microsoft Edge WebView2 if it is
  missing, which needs an internet connection.
- **Agents**: install the agent CLIs you want to use, as on macOS. On Windows, Octoboard supports Claude Code, Codex,
  Grok Build, Antigravity CLI, GitHub Copilot CLI, OpenCode, Qwen Code, and Pi. Claude Code and Codex also need
  [Git for Windows](https://gitforwindows.org/). Sharing the default account's configuration with additional accounts
  needs Windows' Developer Mode turned on (then quit Octoboard and open it again); without it, sharing is unavailable
  and each additional account keeps a configuration of its own.
- **Unsigned for now**: the first Windows releases are not code-signed, so Microsoft Defender SmartScreen may show
  "Windows protected your PC" when you run the installer. Select **More info**, then **Run anyway** to install it.
  Code signing is planned for a later release.

### Installing on a Linux server

Install `octoboardd`, the daemon with the interface inside it, for your user (no root needed):

```sh
curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh
```

It installs into `~/.local/bin`, checking the download's SHA-256 and its signature (with `minisign`, or on an upgrade
with the installed `octoboardd`; a first install without `minisign` warns that it checked the SHA-256 alone, and
`sh -s -- --require-signature` refuses to go on without the signature check).
Then start the daemon and print the address to open:

```sh
octoboardd start      # Start the daemon in the background; its own port is one the system assigns.
octoboardd address
```

If the installer says `~/.local/bin` is not on your `PATH`, use the full path it prints or add that directory
to your `PATH`, for example in `~/.profile`.

For browser access, run the SSH command printed by `octoboardd address` **on your own computer**, replacing
`<server>` with the server's SSH address. Leave it running and open the printed URL there. Keep the URL private.
By default, SSH forwards local port 3369 to the owner's socket on the server. You can leave the server's optional
[browser port](docs/product/server-form.md#browser-access) off for this setup.

To have the daemon start at boot as a systemd user service instead, install with `--service`, which needs systemd:

```sh
curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh -s -- --service   # Starts the service; add --port <port> to give the daemon's own port.
loginctl enable-linger "$USER"   # Only if the script says lingering is off: keeps the service running after logout and starts it at boot.
```

- **Upgrading.** Run the installer again. It tries `octoboardd restart --if-safe` when a daemon is running.
  If it defers the restart, review which work could be interrupted before running `octoboardd restart` in a terminal.
- **Without the script**: download the archive for [x86_64](https://octoboard.dev/download/linux-x86_64/) or
  [aarch64](https://octoboard.dev/download/linux-aarch64/), check it against its `.sha256` from the
  [release](https://github.com/baijunjie/octoboard/releases), and put `octoboardd` on your `PATH`. The archive also holds
  the example systemd unit.
- **Requirements**: Linux on x86_64 or aarch64; the binary is statically linked and needs no particular distribution or
  C library. Install the agent CLIs you want to use on the server.

More about the daemon on a server is in [apps/daemon/README.md](apps/daemon/README.md).

### Connecting the desktop app to a server

The macOS and Windows apps open a server's daemon in a window of its own, over SSH. Nothing listens on the network
beyond the server's SSH: whoever can log in over SSH as the daemon's user can use the daemon.

1. On the server, as the user the daemon runs as, with the daemon running (`octoboardd start` or the service), print
   the connection details:

   ```sh
   octoboardd connection
   ```

   It prints a QR code and one line, `octoboard+ssh://<user>@<host>:<port>?fingerprint=…&octoboardd=…`, holding the
   host, SSH port, user, the fingerprint of the server's SSH host key and where `octoboardd` is; no password or key.
   Run over SSH, it takes the address that session reached the server at; otherwise the server's own name, which other
   machines may not know. When your devices reach the server at another name or port, say so:
   `octoboardd connection --host server.example.com --ssh-port 2222`. `--text` prints the line alone. The QR code holds
   the same line. No client scans it yet.
2. In the main window, open **Remote devices** → **Add remote device** → **Fill in from connection details…**.
   Paste the line and choose **Fill in**. A fingerprint in the line pins the server's host key. If you enter the
   host manually, verify the fingerprint shown on first connection with the server administrator before accepting it.
3. Choose **Automatic** to use your SSH agent or key files, or select **Password**, **Private key file** or
   **Private key text**. Choose **Save**, then **Connect**. The remote daemon opens in its own window.
   After a password or pasted-key sign-in, the app can offer to [add this computer's key](docs/product/this-computers-key-on-remote-hosts.md)
   for future connections. It never saves the password or pasted key.
4. **Removing a device.** Removing the remote device in the app,
   or turning **This computer's key** off on its page, takes the app's key out of the server's file and off the
   device; where the server cannot be reached, the app names the line for you to delete. To shut a device out from the
   server itself, delete its line from `~/.ssh/authorized_keys` of the daemon's user; a key the app installed ends
   with `Octoboard on <device name>`. A connection already open lasts until it drops. A browser address you gave out
   is shut out separately, with `octoboardd address --rotate`.

The daemon keeps running when the app quits or the window closes: a remote window only disconnects.

### Connecting to another computer's desktop app

Another computer's macOS or Windows app can be a host too, the same way, through that computer's own SSH server:

1. On the host computer, in the app's **Settings › Access**, turn on **Allow remote access**, and turn on the
   computer's SSH server as the section guides you (macOS: Remote Login; Windows: OpenSSH Server). While remote access
   is on, the section shows the connection details, as text and as a QR code, with the path of the app's own
   `octoboardd`. The host in them is the computer's own name: correct it on the other device if that device reaches
   the computer at another name or address.
2. On the other device, paste the details into **Connection details** when adding a remote device, as for a server.
   A Windows host's default SSH shell may be the command prompt or PowerShell; either works.
3. The host's daemon runs only while its app does: keep the app running on the host (it may run in the background).
   Removing a device is removing its key, as for a server; on a Windows host the key of an administrator is in
   `%ProgramData%\ssh\administrators_authorized_keys`, any other user's in `%USERPROFILE%\.ssh\authorized_keys`.

## FAQ

**Do I need to configure my projects again?**

Add the folders you already use. Your agent still loads its project instructions and tools. See
[Launching agents](docs/product/launching-agents.md) for how the existing CLI setup is used.

**Where do my code and conversations go?**

Octoboard stores its application data locally and does not upload your code or conversations to servers operated by
its developer. Your configured agents and tools may send data to their providers, and collaboration may share task
information with multiple providers. See the [privacy policy](https://octoboard.dev/privacy/) for details.

**Can parallel sessions conflict?**

Sessions share the project folder by default, so simultaneous edits to the same file can conflict. For parallel work,
ask the agents to use separate Git worktrees and review the changes before merging.

**Can I return to the original CLI?**

Yes. Project files stay in their original folders. While the original agent still has a conversation record, you can
resume it through that agent's CLI. With an additional account, launch the CLI using that account's configuration
directory.

More questions about collaboration and setup are answered on [the website](https://octoboard.dev/#questions).

## Develop

Use Node.js 24 (the version used in CI) and the pnpm version pinned in [package.json](package.json).
For the daemon or desktop app, install Rust with the [pinned toolchain](rust-toolchain.toml).
Run the following from the repository root.

```sh
pnpm install
```

| What you want to run | Next command | Details |
|---|---|---|
| Desktop app on macOS or Windows | `pnpm --filter @octoboard/desktop build:daemon`, then `pnpm --filter @octoboard/desktop tauri dev` | [Desktop setup](apps/desktop/README.md#develop) |
| Daemon from source | `cargo run -p octoboardd` | [Daemon setup and data directory](apps/daemon/README.md#build-and-run) |
| UI with sample data | `pnpm --filter @octoboard/ui gallery` | [UI gallery](packages/ui/README.md#the-ui-state-gallery) |
| UI with a running daemon | `pnpm --filter @octoboard/ui dev` | [Pass the daemon address and key](packages/ui/README.md#pointing-it-at-a-daemon) |
| Product website | `pnpm --filter @octoboard/web dev` | [Website setup](apps/web/README.md) |
| User guides | `pnpm --filter @octoboard/docs dev` | [Documentation site setup](apps/docs/README.md) |

The desktop app and a standalone daemon use the same `~/.octoboard` by default. Only one daemon can use that
directory at a time. To explore the UI without opening your own projects, use the gallery.

The git hooks format staged files on commit and run the affected checks on push; `pnpm verify --dry-run` shows which
checks a change selects and `pnpm verify` runs them. How the checks are scoped is in
[scripts/verify/README.md](scripts/verify/README.md).

The root commands cover the repository as a whole:

| Command | Purpose |
|---|---|
| `pnpm verify` | Run the checks selected by the changed files; `--dry-run` shows the plan. |
| `pnpm lint` | Lint JavaScript, TypeScript and Vue across the repository; add `--fix` to apply lint fixes. |
| `pnpm format` | Format supported source files across the repository with ESLint and rustfmt. |
| `pnpm format:staged` | Format only staged source files, preserving unstaged changes; also run by the commit hook. |
| `pnpm clippy:rust` | Run clippy for both Rust crates and all their targets. |
| `pnpm test:rust` | Run the Rust workspace tests. |
| `pnpm check:windows` | Cross-check both Rust crates for Windows x64 and Arm64 and link the daemon. |
| `pnpm identity:sync` | Regenerate literal identity fields from `config/app.json`. |
| `pnpm identity:check` | Check that generated identity fields match their source. |
| `pnpm hooks:install` | Install or refresh the repository's Git hooks from the main checkout. |
| `prepare` | Lifecycle hook that installs Git hooks when dependencies are installed in the main checkout. |

Build, type-check, install and release commands belong to the package they operate on. For example,
`pnpm --filter @octoboard/ui typecheck`, `pnpm --filter @octoboard/web build`,
`pnpm --filter @octoboard/desktop install:macos`, and
`pnpm --filter @octoboard/desktop release:version <version> --notes-file <path>`.
The desktop package's [release procedure](apps/desktop/scripts/README.md#releasing-by-tag) covers automated releases.

Where to read next: the [documentation index](docs/README.md) answers which doc to open for which question, the
[project map](docs/project-map.md) gives the technology stack and directory map, and
[architecture](docs/architecture.md) explains why it is built this way.

## This is an AI-native project

Octoboard is built around the belief that developers can spend their time on requirements, decisions, testing, and
product outcomes while AI handles implementation. Quality is judged through thorough testing against real needs.

Every line of code in this repository is written by AI. Humans set the direction, review the result, and decide
what gets built — they do not hand-write the code.

- **Pull requests are not accepted.** Any PR will be closed without review.
- **[Open an issue](https://github.com/baijunjie/octoboard/issues) instead.** Describe the bug, the missing
  capability, or the idea. Once an issue is accepted, an AI agent is assigned to implement it.

## License

[MIT](LICENSE)
