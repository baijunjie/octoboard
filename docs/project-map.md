# Project Map

Top-level map of the code: what is built with what, and which structure doc answers where things are and which shared
entry points new code must use.

Octoboard is a monorepo that orchestrates AI coding agents (Claude Code, Codex, Grok Build, Antigravity CLI, GitHub Copilot CLI, OpenCode, Qwen Code and Pi) on a developer's machine.
Everything revolves around one daemon; every client reaches it only through the WebSocket/HTTP protocol in
[`apps/daemon/PROTOCOL.md`](../apps/daemon/PROTOCOL.md).

## Technology stack

| End | Stack |
|---|---|
| Daemon | Rust (edition 2021, toolchain pinned in `rust-toolchain.toml`), tokio, axum (HTTP and WebSocket), SQLite through rusqlite, `portable-pty` and `alacritty_terminal`, `rmcp` for the MCP server, clap, `jiff` (time zones, for scheduled tasks) |
| UI | TypeScript, React 19 with the React Compiler, HeroUI 3 (react-aria), Tailwind 4, Zustand, xterm.js, Vite 8, Vitest |
| Desktop shell | Tauri 2 (Rust crate plus npm scripts), macOS and Windows |
| Website | Nuxt 4 (Vue 3, Nuxt i18n, sitemap), generated as static files for GitHub Pages; serves a POSIX `install.sh` |
| Documentation site | Astro 7 with Starlight, generated as static files and deployed under `/docs/` of the website's GitHub Pages site |
| Push service (switched off) | Plain JavaScript modules for Cloudflare Workers, a SQLite-backed Durable Object, Web Crypto; no dependencies |
| Tooling | Node scripts (`.mjs`), pnpm 10, ESLint (also formats), rustfmt, GitHub Actions |

## Workspaces

The repository root is two workspace roots at once:

- The **pnpm workspace** (`package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`): the `apps/*` and `packages/*`
  directories that have a `package.json`, namely `apps/daemon/` (only a build wrapper, see below), `apps/desktop/`,
  `apps/web/`, `apps/docs/` and `packages/ui/`.
- The **Cargo workspace** (`Cargo.toml`, `Cargo.lock`): the daemon (`apps/daemon/`) and the desktop shell's Tauri crate
  (`apps/desktop/src-tauri/`), built into one `target/` directory.

The daemon's pnpm package (`@octoboard/daemon`) depends on `@octoboard/ui`. Running `pnpm --filter @octoboard/daemon... build` builds the UI first, then compiles it into the daemon with the `embedded-ui` feature. The [daemon structure](structure/daemon.md) describes the separate listeners for remote access and browser access.

`apps/` holds the deliverables, one directory per thing that ships; `packages/` holds code shared between them.
`contracts/protocol/` holds the protocol's JSON Schema, which a daemon test renders from the wire types and native
clients are generated from, and `contracts/protocol/released/`, the snapshot of the last release that a daemon test holds
the schema to (see "Versions and compatibility" in `apps/daemon/PROTOCOL.md`).

## Structure docs

Each doc holds that end's directory map, its dependency direction, where new code goes, and the shared entry points new
code must use.

The coding rules new code must follow are not in these docs: the binding ones are in `docs/standards/`, and the
documentation index, `docs/README.md`, "Coding conventions", lists them. The structure docs point to them where a rule
applies.

- [Daemon](structure/daemon.md) — `apps/daemon/` ([README](../apps/daemon/README.md)): `octoboardd`, the core of the
  system; owns every agent process and all of Octoboard's data, the library of skills, plugins and connectors (standalone MCP servers) it hands to sessions included. The provider map covers native record readers,
  account operations and session delivery, including the [OpenCode adapter](../apps/daemon/src/adapter/opencode/README.md).
- [UI](structure/ui.md) — `packages/ui/` ([README](../packages/ui/README.md)) provides the React interface shared by desktop windows and browsers, the component wrappers, the state gallery, fixtures and the website preview build.
- [Desktop shell](structure/desktop.md) — `apps/desktop/` ([README](../apps/desktop/README.md)): the Tauri 2 shell for macOS and Windows
  with its build, install and release scripts (which also build the daemon's Linux server archive); loads the UI and starts the daemon as a sidecar.
- [Website](structure/web.md) — `apps/web/` ([README](../apps/web/README.md)): the public Nuxt website, with the download page and the Linux install script.
- [Documentation site](structure/docs.md) — `apps/docs/` ([README](../apps/docs/README.md)): the Starlight how-to
  guides to installation, a first cross-project task, individual features and remote connections in the application's
  17 languages, served under `/docs/` and deployed with the website.
- Push service — `apps/push-worker/` ([README](../apps/push-worker/README.md)): the Cloudflare Worker that would submit
  alerts for suspended phones to Apple. It is switched off in code, and outside both workspaces.
- [Tooling](structure/tooling.md) — `scripts/`, `.githooks/`, `.github/`, `config/`, `patches/`, `eslint.config.mjs`,
  `rustfmt.toml` and the other repository configuration: verification, hooks, CI, release (macOS, Windows and Linux).

Placeholders for future native clients, with no content and not workspace packages: [`apps/ios/`](../apps/ios/README.md)
and [`apps/android/`](../apps/android/README.md).
