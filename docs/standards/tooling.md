# Tooling conventions

Rules for the repository's scripts, CI workflows, dependencies and formatting. Where files and workflows are described is
[`../structure/tooling.md`](../structure/tooling.md); how and when checks are run, and that nothing bypasses them, is in
`CLAUDE.md`, "Repository checks".

## General principles

- None beyond [P2](principles.md) and [P3](principles.md): a script goes through the shared entry points
  `docs/structure/tooling.md` lists, and a configuration fact has one source.

## Running tests, lint and checks

- **Cargo runs without the heavy-step slot in three cases only:**
  - a CI runner, which has Node already, runs `node scripts/cargo.mjs <test|clippy|check> [cargo arguments]`, so the
    flags (`--workspace --all-targets -D warnings`, the desktop crate's `TAURI_CONFIG`) come from one place;
  - a container without Node runs plain `cargo` with the same flags `scripts/cargo.mjs` passes; do not install Node only
    to run the wrapper;
  - measuring build or test speed (`cargo test -p octoboardd --no-run`) runs cargo directly, because the slot's wait
    would distort the timing.
- **A workflow job that must still run when a job it depends on, directly or through other jobs, was skipped** (an
  unselected platform's, the Windows signing route not taken) **states its own `if`, starting with `!cancelled()` and
  checking the `needs.<job>.result` of each job it relies on**: without a status function in its `if`, GitHub adds
  `success()`, which is false once any job it depends on, however indirectly, was skipped. `release.yml`'s `sign`,
  `publish` and `website` follow it; a job meant to be skipped along with its dependency, such as the later jobs of the
  SignPath chain, needs no `if`.

## Scripts

- **Repository scripts depend on nothing in the product code.**
- **A parity test (P3) lists every module it reads, transitive imports included, in a relation list of
  `scripts/verify/scope.mjs`** (`DOCS_READS_WEB` for `apps/docs/webParity.test.ts`): the cross-package scan in
  `scope.test.mjs` finds only direct reads. The website's and the documentation site's imports of the UI package are
  derived (`scripts/verify/ui-imports.mjs`) and need no entry. For iOS tests executing UI modules, derive the
  imports with `uiImportClosure` as `IOS_SETTINGS_SEARCH` does for `IOS_READS_UI`.
- **A test that creates a temporary Git repository calls `assertRepositoryEnvironmentCleared` at module startup, and a
  hook launcher starts its verification child with `withoutRepositoryEnvironment`** (`scripts/verify/README.md`, "Git
  environment boundary").

## Dependencies

- **An npm package whose output ends up in the built UI goes in `dependencies` of `packages/ui`, never
  `devDependencies`,** whether the source imports it, a stylesheet `@import`s it, or a plugin module imports it. Vite
  bundles a package either way, but the third-party licenses list is generated from the production closure of
  `packages/ui` only, so a dev dependency ships unlisted. `cssDependencies.test.ts` catches a stylesheet's package;
  nothing catches a TypeScript import. Build-only tooling (Vite and its plugins, compilers, test tools, `@types/*`)
  stays in `devDependencies`.
- **The root `package.json` holds repository-wide commands and the shared lint dev dependencies;** everything else
  belongs to the package that uses it.

## Formatting and lint

- **Line width is the formatters' alone.** Where no formatter sets one (comments in any language, Markdown prose), none
  applies: a line is never wrapped or re-wrapped to fit a width, nor reported for its length, and a review does not ask
  for it. A line `cargo fmt` leaves past `max_width` because it cannot break it is not hand-wrapped either; shorten it by
  changing the code, or leave it.
- **A local rule's autofix only removes or rewrites what it has proved changes no behavior.** Where that cannot be
  proved from the syntax, the rule reports without a fix (or offers a suggestion, `hasSuggestions`), or stays silent.
