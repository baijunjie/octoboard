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
  <a href="#getting-started"><img src="https://img.shields.io/badge/platform-macOS_%7C_Windows_%7C_Linux_server-0284c7?style=plastic&amp;labelColor=0369a1" alt="Platform: macOS | Windows | Linux server" /></a>
  <a href="https://v2.tauri.app/"><img src="https://img.shields.io/badge/built_with-Tauri_2-15803d?style=plastic&amp;labelColor=0369a1" alt="Built with Tauri 2" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0284c7?style=plastic&amp;labelColor=0369a1" alt="License: MIT" /></a>
</p>

**Your agents. Your terminal. One workspace.**

Octoboard is a lightweight, open-source orchestration layer for terminal-based AI coding agents.
Manage multiple projects in one window and work directly in each agent’s native terminal UI (TUI).
It runs locally with **Claude Code**, **Codex**, **Grok Build**, **Antigravity CLI**, **GitHub Copilot CLI**,
**OpenCode**, **Qwen Code**, and **Pi**.

**Let agents do the work. Let Octoboard orchestrate.**

- Choose an agent to split a goal across projects, delegate tasks, and collect results. Follow progress and review changes in one place.
- Keep each project’s instructions, skills, and tools. Agents can use their own configured MCP tools to operate a browser or an iOS simulator.
- Track usage, switch accounts within the same agent without losing the conversation, or hand work to another agent.

[Website](https://octoboard.dev/) · [User guides](https://octoboard.dev/docs/) · [Interactive preview](https://octoboard.dev/#product-preview) ·
[Releases](https://github.com/baijunjie/octoboard/releases) · [Develop from source](#develop)

[![Octoboard workspace showing a coordinator and project sessions](assets/branding/workspace-preview.png)](https://octoboard.dev/#product-preview)

*Actual application UI with sample data. Try the project overview, focus mode, and code review on the website.*

## Getting started

**Octoboard is in beta.** [Download Octoboard](https://octoboard.dev/download/) or follow the installation guide for
your platform.

| Platform | Guide |
|---|---|
| macOS | [Install on macOS](https://octoboard.dev/docs/install/macos/) |
| Windows | [Install on Windows](https://octoboard.dev/docs/install/windows/) |
| Linux server | [Install the daemon](https://octoboard.dev/docs/install/linux/) · [Installer options and verification](docs/product/installing-the-server-form.md#the-install-script) |

[Start your first session](https://octoboard.dev/docs/#start-your-first-session) or
[choose how to connect to a remote computer](https://octoboard.dev/docs/choose-how-to-connect/).

## Explore the guides

- [Manage multiple accounts](https://octoboard.dev/docs/features/managed-accounts/) ·
  [Switch accounts and keep the conversation](https://octoboard.dev/docs/features/account-continuity/)
- [Start a fresh session](https://octoboard.dev/docs/features/fresh-session/) ·
  [Hand work to another agent](https://octoboard.dev/docs/features/agent-handoff/)
- [Coordinate work across projects](https://octoboard.dev/docs/features/cross-project-work/) ·
  [Review changes](https://octoboard.dev/docs/features/review-changes/)

See the [website FAQ](https://octoboard.dev/#questions) and [privacy policy](https://octoboard.dev/privacy/).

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
