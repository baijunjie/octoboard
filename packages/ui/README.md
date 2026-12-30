# Octoboard UI

`@octoboard/ui`: the Octoboard interface, a React 19 + HeroUI 3 + Tailwind 4 application built with Vite. The desktop
application ([`apps/desktop/`](../../apps/desktop/README.md)) bundles its `dist/`, and the same build runs in a plain
browser. It talks to the `octoboardd` daemon ([`apps/daemon/`](../../apps/daemon/README.md)) only over the protocol in
[`apps/daemon/PROTOCOL.md`](../../apps/daemon/PROTOCOL.md). A separate build renders it over sample data as the
website's product preview. HeroUI and React Aria reach the application only through the wrapper layer,
[`src/primitives/`](src/primitives/README.md), which lint enforces.

## Development

This is a package of the repository's pnpm workspace: install from the workspace root with `pnpm install`, then run the
scripts from this directory.

- `pnpm dev` — the Vite dev server on port 5174, which `pnpm tauri dev` in `apps/desktop/` also starts.
- `pnpm gallery` — the same dev server on port 5175, opening the UI state gallery (below).
- `pnpm gallery:sweep` — loads gallery scenarios in a headless browser and fails on any gallery failure (see "Sweeping
  the gallery").
- `pnpm typecheck` — `tsc --noEmit`, including gallery, website-preview and test sources.
- `pnpm typecheck:app` — typechecks the production application through `tsconfig.app.json`.
- `pnpm compiler:bailouts` — lists the components and hooks the React Compiler leaves uncompiled (all of `src/`, or the
  files given), exiting 1 when there are any.
- `pnpm test` — `vitest run`: the unit tests beside the code, plus jsdom tests for stateful classes and components.
  Arguments narrow it (`pnpm test <file> -t "<name>"`).
- `pnpm test:related` — `vitest related --run` over the files given: the tests that import them.
- `pnpm test:app` — application tests, excluding the gallery, fixtures, website preview and WKWebView benchmark tests.
- For a focused run, name up to eight test files, for example `pnpm test src/daemon.test.ts`. These runs start
  immediately with at most four workers. Larger runs, related tests and application tests share a machine-wide
  slot with `pnpm verify` and other worktrees.
- `pnpm build` — generates third-party license data, runs `typecheck:app` and the i18n catalog check (`vitest run
  src/i18n`), then writes `dist/` with relative asset paths.
- `pnpm build:preview` — builds the website demonstration into `dist-preview/` with `vite.preview.config.ts`
  (the site's `build-preview` passes `--outDir` to write into `apps/web/public/preview/`).
- `pnpm bench:wkwebview` — a latency benchmark of the production bundle in the system WKWebView (macOS only); see
  [`scripts/wkbench/README.md`](scripts/wkbench/README.md).

### Pointing it at a daemon

To explore the interface with sample data, use the [gallery](#the-ui-state-gallery). To connect to a real daemon,
run these commands in separate terminals from the repository root after `pnpm install`.

```sh
# Terminal 1
cargo run -p octoboardd

# Terminal 2
pnpm --filter @octoboard/ui dev
```

The daemon uses your real `~/.octoboard`. Only one daemon can hold that directory at a time. Read the port and
launch key from its startup line, `octoboardd listening on 127.0.0.1:<port> with key <key>`, and open
`http://localhost:5174/?port=<port>&key=<key>` with those values. Treat the URL as private.

| Connection | Port | Key |
|---|---|---|
| Direct to the daemon | `?port=` or `VITE_DAEMON_PORT` | `?key=` or `VITE_DAEMON_KEY` |
| Through Vite's `/ws` proxy | Set `OCTOBOARD_DAEMON_PORT` before starting Vite and leave both direct port settings unset | `?key=` or `VITE_DAEMON_KEY` |

Query parameters take precedence over environment variables. Keep development values in the repository root's
gitignored `.env.local` ([template](../../.env.local.example)). Refresh them after a fresh daemon launch and restart
Vite after editing the file. A server's `octoboardd address` gives the [browser URL](../../apps/daemon/README.md#open-the-ui-over-ssh).
Its owner key works on the browser endpoint only. Use the launch key for the daemon's own TCP port.

### The UI state gallery

A dev-only page showing the real `App` in each of its states over a fixture daemon, one scenario per state; start it
with `pnpm gallery`. How it works, how to write a scenario and the conventions for writing one are in
[`src/gallery/README.md`](src/gallery/README.md); the shared fixtures runtime it runs on is
[`src/fixtures/README.md`](src/fixtures/README.md).

#### Sweeping the gallery

`pnpm gallery:sweep` loads scenarios in a headless browser and fails on any gallery failure; its flags and the
Playwright setup are in [`src/gallery/README.md`](src/gallery/README.md), section "Sweeping the gallery".

`pnpm gallery:compare` compares screenshots from two served galleries and writes an HTML difference report. It is a
manual command, excluded from automatic checks; see "Comparing gallery screenshots" in
[`src/gallery/README.md`](src/gallery/README.md) for setup and usage.

`pnpm gallery:caret` checks, in Playwright's WebKit (the desktop app's engine; `pnpm exec playwright install webkit`
fetches it), that the composer's editor draws its caret beside every widget it shows in place of text (chips, list
marks, task boxes, inline code's edges, the lines beside hidden fences, underlines and rules) as tall as, and level with,
the caret beside plain text, and on the right side of inline code's tint. It loads the `composer-attachments-overflow`
scenario on a dev server of its own (or `--url`) and writes each case into the editor. In `questions-fields`, it
checks that clicking below an empty or one-line answer reaches the editable area, focuses it and lets you type.
It exits 1 naming each mismatch. Run it after changing editor layout, widgets or decorations
(`src/composer/editor/`). This manual check is excluded from automatic checks.

## Read next

- [The UI's structure: directories, the lint-enforced import layering, where new code goes and the shared entry
  points](../../docs/structure/ui.md)
- The [documentation index](../../docs/README.md), which lists the product docs for every part of the window
