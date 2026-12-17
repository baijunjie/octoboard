# UI structure (`packages/ui/`)

`@octoboard/ui`: the UI of the desktop application, a React 19 single-page app built with Vite 8, TypeScript, HeroUI 3
(on react-aria), Tailwind 4, Zustand for the store, xterm.js for terminals and CodeMirror 6 for the composer's editor; compiled with the React Compiler and
tested with Vitest (jsdom for components). The desktop shell loads its `dist/`, and the same build runs in a plain
browser. It talks to the daemon only over the WebSocket protocol in [`PROTOCOL.md`](../../apps/daemon/PROTOCOL.md) and
reaches anything native only through the platform adapter (`src/platform/`), chosen once at startup. Four more builds
share its code: the dev-only gallery of UI states, the fixture-backed website preview and focused feature views
(embedded by `apps/web/`), and the WKWebView latency benchmark.

Paths in this doc that do not start with `packages/` or `apps/` are relative to `packages/ui/`.

## Build entries and scripts

| Path | Role |
|---|---|
| `index.html`, `src/main.tsx` | The window's entry: startup (platform, daemon location, connection, native window reveal, global error handlers), mounting `App` under `AppRoot`, or, for the flyout window kind, which has no daemon behind it (`windowKind`), `TrayFlyout`; `index.html`'s inline script resolves the stored appearance before the first paint (`src/indexHtml.test.ts` runs it); the application's own window that failed to start gets an inert daemon (`createInertDaemon`) and shows the failure inside `App`'s frame |
| `package.json` `exports` | The files `apps/web/` imports by package name: `./agent-marks`, `./docs-links`, `./languages`, `./match-language`, `./preview-messages`; nothing else of the package is importable from outside |
| `eslint.layers.mjs` | The import-layering blocks and the rule that confines the third-party UI libraries to `src/primitives/` (see "Dependency direction"), spread into the root `eslint.config.mjs` |
| `vite.config.ts`, `typography.mjs`, `tsconfig.json`, `tsconfig.app.json` | Vite and Vitest configuration (it also defines `__OCTOBOARD_VERSION__`, the build's release version, read from `apps/desktop/package.json`, and `__OCTOBOARD_HOLDER_FLOOR__`, read from `config/holder-floor.txt`); `tsconfig.app.json` is the production type check, which leaves out tests, `src/gallery/`, `src/fixtures/`, `src/website-preview/` and the providers' served-info fixtures (`src/providers/*.fixture.ts`, `src/providers/servedFixtures.ts`) |
| `gallery.html`, `gallery-frame.html` | Entries of the gallery |
| `website-preview.html`, `feature-preview.html`, `vite.preview.config.ts` | Entries and build of the website preview and the feature views (`pnpm build:preview` writes into `dist-preview/`; the site's `build-preview` passes `--outDir`) |
| `packages/ui/scripts/gallery-sweep.mjs`, `gallery-compare.mjs` | `pnpm gallery:sweep` checks scenario rendering; the manual `pnpm gallery:compare` writes screenshot difference reports from two served galleries. The sweep and the docs' screenshot script (`apps/docs/scripts/screenshots.mjs`) share `gallery-browser.mjs` (browser resolution, the dev server, reading the scenario list, loading a frame and reading its failure overlay, the run's lifecycle of owned resources and signals); the comparison shares only its browser resolution, and its own comparison and report helpers live in `gallery-compare-report.mjs`. Usage is in the [gallery README](../../packages/ui/src/gallery/README.md). `gallery-chip-geometry.mjs` and `gallery-report-focus.mjs` are standalone Playwright checks run by hand, and `gallery-caret-geometry.mjs` (`pnpm gallery:caret`) one in WebKit that takes the dev server, frame loading, lifecycle and its WebKit from `gallery-browser.mjs` |
| `packages/ui/scripts/compiler-bailouts.mjs` | `pnpm compiler:bailouts`: lists the components and hooks the React Compiler leaves uncompiled, and exits 1 when there is any (run by hand; not part of `pnpm verify`) |
| `packages/ui/scripts/generate-licenses.mjs` | `pnpm licenses:generate`, the first step of `pnpm build`: writes the gitignored `src/about/licenses.generated.json` |
| [`packages/ui/scripts/wkbench/`](../../packages/ui/scripts/wkbench/README.md) | `pnpm bench:wkwebview`, the latency benchmark in the system WKWebView (a developer tool with its own usage guide) |
| `src/test/` | Vitest setup, the reporter listing failed test files for `pnpm verify`, and the shared test daemon (`testDaemon`, with `withEmptyReplies` to turn a stand-in's `ack` into the empty reply of the requests that have one), its providers (`TestHost`) and `mountHost`, which renders under them; `hosts.ts`, the `HostFacts` of a macOS and a Windows desktop shell (`MAC_HOST`, `WINDOWS_HOST`) for tests; `conversationViewNotices.ts`, `expectConversationViewNotices`, which a provider's test uses to check that its notices call the agent's terminal the conversation view; `clock.ts`, the one fake-clock module; `composerEditor.ts`, helpers to read and change the composer's editor, which a test cannot type into as a person does; `dom.ts`, DOM helpers for tests (`type`, `typeInto`, which types the way a keyboard does so react-aria's autocomplete sees it, `inputLabelled`); `lazyImport.ts`, the settle of a lazily imported chunk; `daemonError.ts`, a faked request's failure with a daemon code; `remedyProvider.ts`, `acknowledgedNoticeProvider.ts`, `loginQuestionProvider.ts` and `sessionNoteProvider.ts`, the test-only provider's code remedies, notices to acknowledge, login question wording and note about its sessions, which a test file adds to the provider registry with `vi.mock` of `providers/registry`, each built by `withTestAgent` (`testAgentRegistry.ts`); `fileRange.ts`, the stand-in of a `file_range` reply for a faked `read_file_range` (`fileRangeReply`, with `encodeBase64`, `decodeBase64`, `sampleBytes` and the `RangeRequest` type); `alertQueue.ts`, the drain of the error-alert queue that `setup.ts` runs after every jsdom test; `remoteWindow.ts`, `loadInRemoteWindow`, which evaluates what a test imports afresh as a remote daemon's window does, with that window's identity handed to the preferences |

## Directory map of `src/`

### Root files

`App.tsx` (the screen: window chrome, content panel, toasts, connection banner and dialog layer composed from the hooks
in `app/`), `AppRoot.tsx` (the provider tree around `App` — platform, language, error boundary, theme, daemon, native
sync hooks, updates — shared by `main.tsx`, the gallery frame and the website preview), `StartupScreen.tsx` (the window with no daemon connection: its message, drawn alone where `StartupFramed` says `App`'s own frame is there already),
`ErrorBoundary.tsx`, `WelcomeScreen.tsx`; `preferenceIdentity.ts` (imported first by `main.tsx`: hands the window's
daemon identity to `preferences/`, which imports nothing of the platform layer); `daemon.ts` (locating the daemon from
the page's address, whether an address is a loopback one, `isLocalDaemon`, marking a page the daemon itself served, `servedByDaemon`, recognising the production browser build opened with no key,
`isKeylessDaemonPage`, and the `/key-check` probe, `daemonRefusedKey`), `daemon-client.ts` (the WebSocket client: request correlation, reconnect, event dispatch, and the final connection states: `incompatible`, from the `hello` check, when the daemon speaks another protocol generation, and `keyRefused`, when the daemon that served the page answers its key check with a refusal);
`requests.ts` (the request-to-reply contract: `REPLY_TYPES` names the reply each request is answered with, `ReplyOf`
and `RequestSender` type a request's result from it, and `looseRequestSender` adapts a stand-in for the daemon);
`protocol.ts` (the one door to the wire types: it re-exports `protocol.generated.ts`, which the daemon's
`protocol::bindings` test writes from the Rust types, and adds the unions `ClientRequest` and `ClientRequestBody` a
client sends with; no UI rule lives in it); `appConfig.ts` (facts from `config/app.json`); `launchable.ts` (`isLaunchableName`, whether a name is one the system
launches rather than shows, from `config/launchable-extensions.json`);
`style.css` (the shared stylesheet entry: Tailwind configuration, shared utilities and ordered stylesheet imports).

### Stylesheets

`src/styles/` holds cross-component definitions: `layout.css` for shared geometry and spacing tokens,
`surfaces.css` for window surfaces and control fills, and `palette.css` for semantic colours and shared tints.
Wrapper styles live beside their wrappers in `src/primitives/`; styles specific to a composite or feature live
beside their owner elsewhere in `src/`.

`src/style.css` loads those files through ordered CSS imports. The application, gallery and both website-preview
entries all load that entry before rendering, so component styles are available before a lazy component mounts and
their cascade order does not depend on which screen opened first.

### Wrapper layer (bottom)

- [`src/primitives/`](../../packages/ui/src/primitives/README.md) — the wrapper layer, the one importer of HeroUI and React Aria in application source: one project
  wrapper per third-party component, the project hooks over React Aria's and the utilities it re-exports, all from its
  `index.ts`. It imports nothing else of the application, and every other directory may import it.

### Pure domain layers

- `src/values/` — `connectorName.ts`, the rule for a connector's name (the reserved name and the allowed characters, which the editor, the error wording and the fixture daemon share), `sameValue`, the structural equality the store keeps unchanged data by, `knownValues`, the type
  predicate a reader of a daemon enum is built from (`knownValue.ts`), and `SCHEDULE_KINDS` with `isKnownScheduleKind`
  (`scheduleKind.ts`), the schedule kinds that `store/` and `scheduledTasks/` share, and `SCRIPT_CONDITIONS` with
  `isKnownScriptCondition` and `isKnownScriptSourceKind` (`scriptCondition.ts`), a task script's conditions and source
  kinds as plain strings for the same two to share; imports nothing.
- `src/platform/` — `PlatformAdapter`, the interface to everything native, made of optional capabilities: `tauri.ts`
  (the only place that imports `@tauri-apps/*`) and `browser.ts`, exposed by `react.tsx`; `host.ts` the `HostFacts`
  every adapter carries as `host` (the system, input facts, window chrome and native capabilities). The desktop shell
  supplies its facts in the window's `?host=` query. A browser derives the input facts it needs, including the xterm
  selection modifier and Android's virtual pointer convention; the optional `fileDrop` capability (the local daemon's
  window only, from the shell's drag-and-drop event, whose positions `HostFacts.fileDropPositions` says are physical pixels or
  logical points) reports the absolute paths of files dragged in from the system, and
  where it is absent the page gets the files as `File` objects instead; the optional `remoteConnection` capability (a remote
  window's own SSH connection: `retryNow`, `onUp` and `target`, the host and port the connection goes to);
  `useAppVersion.ts` the hook that asks the shell for the running application's version (`PlatformAdapter.appVersion`, the one source of it, which the updater's `currentVersion` is too; present in a remote daemon's window, which has no updater); `reloadPage.ts` the one way the
  page reloads itself (`reloadPage`, and `isReloading` for what must not run on a page already unloading);
  `windowKind.ts` which window of the desktop application the page is, as the shell puts it on the URL (`windowKind`:
  the local daemon's, a remote daemon's or the Windows tray flyout; every page
  outside the shell is a local one), with a remote window's daemon name and identity, read by everything that
  differs by window instead of the URL; `shellFailure.ts`, `linkForwardError.ts` and `remoteFileError.ts` the typed
  failures of the shell's commands for forwarding a remote port (`LinkForwardError`, and `CallbackForwardError` for a sign-in's callback, which adds a port taken on this computer) and copying a remote file
  (`RemoteFileError`), which callers word in their own language.
- `src/preferences/` — the `localStorage` key of every persisted preference (`PREFERENCE_KEYS`, `preferenceKeys.ts`), the
  guarded store behind them (`createPersistedPreference`, `persistedPreference.ts`), and the window's theme and accent.
  `ThemeProvider` (`theme.tsx`) applies `themeChoice` and `accentColor` to the page. `accentColor.ts` owns the latter
  preference and its presets (`ACCENT_COLORS`). `resolveCssColour` (`cssColour.ts`) reads the resulting CSS colours as
  hex for terminal decorations and native menus. A daemon-scoped preference is kept
  under the identity the entry hands in (`setPreferenceDaemonIdentity`). `persistedPreference.ts` also owns the two
  scopes new preferences use: `CLIENT_SETTING_SCOPE` for a setting the client keeps for itself (the appearance, sorts,
  shortcuts, composer and viewer settings: each window keeps its own under its daemon, a remote daemon's window
  starting from the local one's once) and `LAYOUT_SCOPE` for a window's layout (panes, sizes, splits); `OWN_DEFAULT`
  is what a window that chose a default stores, which `index.html`'s theme bootstrap reads too. Every preference's
  key is in `PREFERENCE_KEYS`; its scope is `CLIENT_SETTING_SCOPE` for a client setting, `LAYOUT_SCOPE` for a window's
  layout, the plain daemon scope (`{ scope: "daemon" }`) for what a window remembers of its daemon (the selected
  console, the panel stacks, the project browsers), and the default application scope for one every window of the
  application shares (the update channel).
- `src/input/` — shortcut modifier and key predicates, touch, IME and focus workarounds.
- `src/i18n/` — languages, the typed English catalog and translated ones (`messages/`), lookup, the React side
  (`InlineReference.tsx` for a reference in copy, `InlinePath.tsx` for a navigation path with `pathText`, its plain
  form); every user-facing string goes through it, and `languages.ts` is also the language list the website derives
  from. `language.ts` holds the window's language, a cache of the one language the daemon holds (kept in step by
  `lifecycle/useInterfaceLanguage.ts`); a window with no daemon (the tray flyout) follows the local daemon's windows
  through `followLocalLanguage`, and the tray menu reads it with `useLocalLanguage`. The system's own words in a message
  (`{trash}`, `{systemSettings}`, `{hostSettings}`, `{settingsApp}`, `{menuBarIcon}`, `{developerMode}`, and the
  vocabulary words a translation alone may ask for, such as Korean's `{appWindow}`) and `{osName}` are global params
  filled where messages are formatted, from the host `AppRoot` announces (`announceHost`; macOS's until one is), except
  the words for what happens on the daemon's machine: `{trash}` and `{hostSettings}` (the settings app a setting there
  is changed in), and a daemon error's `{osName}`, come from the daemon's host (`snapshot.host`), which
  `DaemonHostAnnouncement` (`store/`) announces (`announceDaemonHost`; the client's own until a snapshot names it) and
  `useT` and `Message` re-render on: `platformTerms.ts` holds the per-language `PLATFORM_TERMS` table selected by
  `host.terms`, with forms (`{trashTo}`, `{trashFrom}`, `{systemSettingsAcc}`) where a language inflects the word and a
  capitalised name (`{MenuBarIcon}`) where a message starts with it. A caller never passes them; `catalog.test.ts`
  checks every one is filled in every language for every host.
- `src/format/` — small pure formatting helpers (relative time, sizes, `Reason`, wire-path display, `duration.ts` the units a timeout is entered in and its wording), `docsLinks.ts` (`docsUrl`, the address of a documentation page or section in a language under the website's address, and `DOCS_LINKS`, the guides and sections the application links to; `useDocsUrl`, in `components/hooks/`, gives it the current language and `appConfig.websiteUrl` for `ExternalLink`; it imports nothing Node cannot load, since `apps/docs/` imports it as `./docs-links`), `percent.ts` (`formatPercent`, a fraction as a percentage in a language's format, shared by the image zoom bar, the terminal scroll speed row and the configuration import), `dataDirectory.ts` (where the daemon keeps its data and logs on its host, spelled for that host's `path_style`, for telling the user and never for building a path), and `hostPath`, the one module that reads and shows the daemon host's absolute paths by its `path_style` (`isAbsolute`, `split`, `basename`, `parent`, `display` with the `~` rule that applies on Unix hosts only, `isPathLike` for terminal links, home expansion); every such rule takes the style as an argument, taken from `snapshot.host` by `useHostPaths()` (`components/hooks/`), and defaults to `unix` before the first snapshot. Project-relative wire paths stay `/`-separated and never go through it.
- `src/providers/` — one presentation module per provider (`claude.ts`, `codex.ts`, `grok.ts` and the five newer `antigravity.ts`, `copilot.ts`,
  `opencode.ts`, `qwen.ts` and `pi.ts`, each with its `<id>.test.ts`: mark, quota colour and
  the `provider.<id>.*` catalog messages, among them the trust, sharing, directory-hint and sign-in-command (`signInHint`, which may name the account's directory as `{dir}`) wording that `types.ts`'s
  `ProviderMessageName` names; each also owns the copy of every setting its descriptor declares
  (`provider.<id>.setting.<setting>.*`), the wording of every question its login asks (`provider.<id>.loginQuestion.<question>`, with
  `.yes` and `.no` for a yes/no question, `.field` and `.submit` for a masked answer, or `.submit` with `.option.<id>` and an optional
  `.option.<id>.description` for each option of a choice). `loginQuestionKeys`, `secretLoginQuestionKeys` and
  `choiceLoginQuestionKeys` resolve these keys for `AccountLoginDialog`, which sends the answer through
  `answer_account_login_question`. The module also owns the record and wording of every code the descriptor declares (`codes`,
  `provider.<id>.<code>`, whose recovery may be the module's own `provider.<id>.<code>.remedy` copy, with literal
  placeholders supplied by `recoveryReferences` and marked by `ErrorGuidance`); `planNames` for plan ids whose generic
  wording reads badly and `params`, the product-name placeholders its messages use, which `i18n/catalog.ts` merges into
  the catalogs' global params as `PROVIDER_PARAMS`), `registry.ts` listing them (`BUILT_IN`, the eight providers in the daemon's registry order, plus a test-only
  `testAgent` module registered under the test runner, one line each) and looking them up by provider id
  (`genericMark.ts` is the mark of a provider with no module), and `agentMarks.ts`, the `@octoboard/ui/agent-marks`
  entry (`AGENT_MARKS`, one mark per built-in provider, which `agentMarks.test.ts` holds to `BUILT_IN`). Imports nothing; the catalogs and the website import it. Beside each module is its served-info fixture,
  `<id>.fixture.ts` (what the daemon serves for that provider, as `served`; `testAgent.fixture.ts` for the test-only one),
  which `servedFixtures.ts` gathers in `BUILT_IN` order (`BUILT_IN_SERVED`, `TEST_AGENT_SERVED`) and throws for a registered
  module that has none. They are fixtures' kind, read by `src/fixtures/` and `src/test/`: production code does not import
  them (`eslint.layers.mjs`).
- `src/agents/` — agent rules (`agents.ts`: the pickable, listed and served agents, always taken from the providers the daemon serves in `snapshot`, in its registry order), provider names and facts read from the module or from the providers the daemon serves in `snapshot` (`providers.ts`, which also reads the served model display rule and capabilities, among them `offersOwnedAccounts`, where a daemon that does not send the field reads as offering them, `hasPlanQuota` (the provider declares a quota window), `offersLoginFlow` (the daemon can sign an account in itself), `takesMessageImages` (the one reading of the `message_images` capability, which pasting or dropping an image onto a terminal relies on) and `defaultAccountConfigDir` (the default account's directory as the daemon found it, else the provider's usual one); the store holds them as `State.providers`, read with `useProviders()`; `ProviderMessage.tsx` shows a provider's message with a generic fallback), model and effort picker rules, `skillMentionOf` (the provider's `skill_mention` capability, which the composer's skill picker reads), per-agent launch settings (`launchCompatibility.ts`: the compatibility switches an agent's served settings declare, and the helpers that set, diff and apply their held values); `providers.ts` also holds `settingMessageKey` (the copy key of a provider setting), `loginQuestionKeys`, `secretLoginQuestionKeys` and `choiceLoginQuestionKeys` (the copy keys of a yes/no, masked and choice login question, none unless the catalogs hold all of them), `switchValue` (a switch's value in effect, with its declared default before settings arrive), `idWords` (an id read as words, for a setting or choice a module has no copy for) and re-exports the providers' code records as `PROVIDER_CODES`.
- `src/git/` — git workflow settings and git-badge wording, the wording of a manual pull's notice (`pullNotice.ts`), repository host links.
- `src/sessions/` — pure session rules and wording (index, order — with the scope of an archive deletion, `archivedDeletionScope`, and `compareProjectNames`, the project name order the project lists share — labels, the session-order wording `orderWording.ts` shared by Settings and the configuration import, status derivation — `sessionStatus.ts` holds the live and no-process status sets and `sessionIsWorking`, the predicate for a session that is doing or about to do work, `sessionIsBusy`, the rest an open in the agent's application waits for in a session, and `sessionStopsAHandoff`, what keeps a session from being handed off — `nativeApp.ts`, why a session cannot be opened in its agent's desktop application and what to say when the application may not show it — colours, filtering, waiting).
- `src/accounts/` — pure account rules: order, quota of an account, quota formatting, the default account's name
  (`defaultAccount.ts`), an account's configuration directory as the window names it (`accountDir.ts`: `accountConfigDir`), how an account is found among the
  records (`accountRecords.ts`), and the account picker split by concern (`choiceEntries.ts`, `accountInheritance.ts`,
  `accountRanking.ts`, `openingChoice.ts`, `switchEntries.ts`).
- `src/errors/` — turning a failure into words: `codedError.ts` (`CodedError`, the failure carrying a daemon or client
  code), `codes.ts` (the one record per error code, core codes and the providers' `PROVIDER_CODES` merged, with `Code` and `CODE`; `messageKey` maps a code to its catalog key), daemon wording (`daemonMessage.ts`, with
  `sharingFailure.ts` and `branchCleanupItems.ts` for the two items-bearing messages, and the folder rules the latter
  applies), `causes.ts` (parsers for the structured causes a daemon failure carries), `writeConflict.ts` (the `base_versions` a
  checked write carries, and what a `write_conflict` names), `droppedFileEntries.ts` (the entries of the gathered
  `dropped_files_refused` alert, which `components/alerts/DaemonErrorMessage.tsx` draws), the shared `ErrorPresentation`, recovery classification (`errorRecovery.ts`, whose `retryCanHelp` says whether a Try again can change the outcome: false for a failure that is the state of what was asked about, a provider's `provider_unsupported` refusal included),
  issue-report address.
- `src/browse/` — browse requests to the daemon: `budget.ts` (the window's shares of the daemon's bound of outstanding
  browse requests, the shared slot names and the lanes every browse request goes through), the lane primitive
  (`lane.ts`), and how a failed browse request is treated and worded (`failure.ts`, with `fileTooLarge`, the one predicate for a read the daemon refused for the file budget).
- `src/store/` — the Zustand store of the connection and the state derived from daemon events (state, reducer, actions,
  session requests, the notification bus in `notifications.ts`, `defaultSettings.ts` (`DEFAULT_SETTINGS`, which the reducer takes each setting a daemon did not send from), `settingsOffered.ts` (`State.unsentSettings`, the settings the daemon left out, and `offersSetting`, `offersScriptStep` and `offersCatchUp`, whether to offer a control an older daemon of the generation would drop), `scheduledTasks` / `scheduledTaskRuns` / `scheduledTasksZone` of the state, the daemon's scheduled tasks, their kept runs and the time zone it reads schedules in, which `scheduledTasks/` lists and the change events keep up to date, `messageQueues` of the state, each session's composer queue as the snapshot and the `session_message_queue` events say it (read by `composer/messageQueue.ts`), `standingNotices.ts` (`standingNoticeKey`, what tells one standing notice of a session from another, with `State.dismissedStandingNotices`, the ones dismissed in this window, held in the client alone; the notices themselves come on `Session.standing_notices` and a `session_notice` event with `standing` set is not shown as a toast), `contentSearchListeners.ts`: the events of a running Find in files search, which `Daemon.onContentSearch` hands to its listener outside the store and reducer, the installed desktop applications of the agents (`nativeApps.ts`: `State.nativeApps`, `nativeAppsUnseen`, `useNativeAppsRefresh`), `memoryListeners.ts` (the changes to Octoboard's memory, which `Daemon.onMemoryChange` hands to its listeners: memory is not held in the store state, what shows it lists it itself), connection, React bindings, session-group hooks),
  re-exported by `index.ts`; `settingsWrite.ts` is the checked settings writer (`createSettingsWriter`) that
  `useSettingsWrite` and the daemon's update store share.

### Leaf layer and window shell

- `src/components/` — shared building blocks by kind: `alerts/` (error alerts and the error queue, with the failure of opening a file in the default application, `defaultApplicationFailure.tsx`, and `acknowledgementViewOf` in `acknowledgementView.ts`, the failure-modal view of an error for a dialog a refusal has ended, and `failureNode.ts`, `useFailureNode`, the text of a failure the daemon reported inside a result), `card/` (`FlatCard`, the flat card of a dialog: header, band, and rows or blocks set apart by inset hairlines, and `FormCard`, the raised card a page form's controls sit on, whose heading row can carry one control on the whole card), `dialog/` (the
  `Dialog` frame and toolkit, `ConfirmConsequences.tsx` (what a confirmation says it ends or interrupts: `SessionList` for sessions as the UI holds them and `SessionRows` for rows with an agent and an account, as a daemon's restart check names them), and the unsaved-changes guard, `unsavedChangesGuard.ts` with `UnsavedChanges.tsx`), `form/` (the field components, including the time and date-time inputs `TimeOfDayInput.tsx` and `DateTimeInput.tsx`, `FieldActions.tsx`, `SelectionSummary.tsx` and `useValidationMarks.ts`, a page form's field marks), `controls/` (including `CopyBox`, a block's box with its copy button, `CopyCommand`, a command line with its copy button, and `FeedbackButton`, the done-state icon button that `CopyButton` and `PasteButton` are built on), `menus/`, `hint/` (including `PopoverHint`, the floating popover an
  interactive hint opens, in `hintPopover.tsx`, `HelpTip`, the "?" that carries an explanation in a `PopoverHint`, `HeadedTooltip`, the heading, divider and body content shared by the rail and the archive view, and `ValueTooltipText`, the text of a tooltip that is a value in full; the
  tooltip itself is `Tooltip` in `src/primitives/`), `text/` (including `InlineSessionLink`, a session's title as a link in a sentence), `status/`, `icons/` (including `SessionAgentIcon.tsx`, a session's agent mark with its account, and `AgentAccountIcon` for an agent and account named without a session), `tabs/`, `qr/` (`QrCode`, a QR code drawn from the modules the daemon encodes), `motion/`, `scroll/` (the faded scroller, `ScrollBox`, a box that scrolls sideways, and the sticky section
  heading), `focus/`, `announce/`, `panel/` (including `ContentMain`, the content area's one `<main>`), `host/` (what a leaf reaches the rest of the window or the host for: the host actions on a path, offered where `useDaemonHostIsThisMachine` says the daemon's host is this machine: copying it, opening it in the default application, `openPathInDefaultApplication`, and revealing it in the file manager, `revealPathTarget`, and opening a session in its agent's desktop application, `useOpenSessionInApp`, which asks the `confirm` callback it is given for a session that is not archived instead of sending the request; and `quoteTarget.ts`, the `QuoteTarget` the window provides through `QuoteTargetContext` and `useQuoteTarget` reads, which is how `viewer/`, barred from importing `terminal/`, quotes into the session's conversation view and, through its `revealInput(closeSurface)`, shows its input and closes the quoting dialog in the same commit; `raiseQuoteRefused.ts` is the alert for a quote refused as it would be written), `rows/` (the tree row, its icon and mark buttons, the
  hover-actions class), `hooks/` (breakpoints, `useConnectionSnapshot`, the snapshot gate of the open connection, `createLauncher`, `retryableLazy`, lazy readiness for capture hosts,
  polling, window focus (`windowFocus.ts`), the latest-request hook,
  `useLatest` and `useRenderLatest`, `useSerialPush` over `createSerialQueue` (`serialQueue.ts`), `useCheckedEdit` (the
  checked-write side of a form dialog), `settle`, a `try`/`finally` helper kept outside components because the React
  Compiler skips a function holding one).
- `src/shell/` — the window chrome: `TitleBar`, `Rail` (with its quota and global-processes entries, `RailQuotaEntry`
  with its panels in `src/quota/`, and `RailProcessesEntry`, both on the shared popover wiring of `RailPanelEntry`),
  `RailUpdateEntry` (the rail's upgrade, download progress and restart control over `src/updates/`),
  `NotificationsBell`, `ContentPanel`, `Toasts`, `ConnectionBanner`, `Scrim`, `ErrorAlerts` (the error acknowledgement
  host), `IncompatibleDaemonScreen` (the whole window while the connection state is `incompatible`), `KeyRefusedScreen` (the whole
  window while it is `keyRefused`, and, as its keyless variant, `main.tsx`'s screen for a browser page opened with no key),
  `RailRemoteDevices` (the rail's Remote devices button, which opens the Remote devices page, under the
  consoles, in the desktop application's own window only; `Rail` offers it alone, with no consoles, while the local daemon cannot be used), `RailScheduledTasks` (the rail's Scheduled tasks button, directly above Remote devices where there is one: it opens the Scheduled tasks page, in every window of a daemon, with a badge counting the enabled tasks), `RailForwardsEntry` (a remote window's rail button for the
  ports forwarded to its daemon's machine, built on `RailPanelEntry`), `RailRemoteGap` and `RailSeparator` (the free space and
  the separator between the remote button and the rail's bottom group, and the separator and spacer items they are made of), and the page of the window that has no daemon: `TrayFlyout` with
  `TrayFlyoutLines.tsx` and `TrayFlyout.css` (the Windows notification-area flyout, drawing the model the shell sends).
- `src/app/` — the hooks `App.tsx` is composed of, one concern each (dialog routing, in `useDialogRouting.ts`, which
  also holds a dialog that arrives from the daemon until no modal or alert is open (`openDialogWhenFree`), console switching, session
  selection and actions, focus mode, Find in files' window shortcut (`useFindInFilesShortcut.ts`), archive view, pane layout and widths, project panels, jumps from the global process
  list to a Processes panel, announcements, `useTerminalQuoteTarget.ts` (the window's one `QuoteTarget` for Quote and Add as context, over the session's conversation view pane's handle, which writes into the session's composer while that takes the input, and which `App.tsx` provides through `QuoteTargetContext`; given the window's `focusTerminal` and `uncoverTerminal.ts`, which clears what covers the terminal: panels through `usePaneLayout.ts`'s `revealArchive`, the archive view, and the Remote devices and Scheduled tasks pages through the unsaved-changes guard), `useRemoteDevicesPage.ts` and `useScheduledTasksPage.ts`: whether each of the two pages shows, which item it shows,
  and what leaves it, both on `useAnchoredPage.ts`, which holds what the two share: a page of its own beside the
  sessions, anchored to the console and session current when it opened, with the item last chosen kept per daemon).

### Feature directories

- `src/layout/` — pane layout: panel kinds and widths, the resize handle, the sidebar drawer, swipes below `phone`, and the F6 region cycle (`useRegionCycle.ts`, the window's regions in visual order), and who the right pane belongs to (`asideOwner.ts`: `AsideOwner`, a console session, a project, or a console, the last only as the `fallbackOwner` `App.tsx` derives, never stored).
- `src/shortcuts/` — the central registry of keyboard shortcuts and its persisted overrides.
- `src/navigation/` — Back and Forward through the locations the content area has shown, the Remote devices page (`devices`), the Scheduled tasks page (`tasks`) and the offline window's status (`offline`) among them; a move can be put behind a confirmation (`confirm`), which is how the unsaved-changes guard asks before one.
- `src/lifecycle/` — hooks and parts tying the UI to the platform: exit flow (`useAppExit.ts`, which asks through the unsaved-changes guard before quitting or restarting and also
  restarts a daemon that updated itself where there is no shell to relaunch, `exitFailure.tsx` the alerts of a failed
  exit or restart, the refusal of a daemon restart coming from `src/updates/restartFailure.tsx`, its confirmation `ExitConfirmDialog.tsx`, whose `restartInterruptions` words what a restart interrupts for the remote daemon's update dialog too), notifications, native menu, native window theme, the two settings the desktop
  shell holds in its own file, run in background and menu bar icon visibility (`shellSettings.ts`: the store behind both
  preferences, started from the window's `settings` query, pushing changes through the platform capabilities,
  `connectShellSettings` called in `main.tsx`), keep awake (the daemon holds the computer awake itself;
  `useKeepAwakeSync.ts` hands the shell the daemon's `keep_awake_held` for its menu bar icon), git status schedule,
  keeping the window in the daemon's interface language (`useInterfaceLanguage.ts`), `useStrayFileDrops.ts` (stops a file dropped on
  no terminal from navigating the page, where the platform has no `fileDrop`), the probe of which agents' desktop applications the host has (`useNativeAppsSync.ts`).
- `src/remoteDaemons/` — a client's remote daemons, reached over SSH by the desktop shell, and the Remote devices page of
  the application's own window that manages them: `RemoteDevices.tsx` (`RemoteDevicesProvider` and `useRemoteDevices`,
  mounted around the whole `App` so the rail button, the sidebar and the page share it: the connect hook, the shell's
  hand-over queue and page request, the add state and the Remove confirmation), `RemoteDevicesSidebar.tsx` (the
  device list in the docked sidebar's place), `RemoteDevicePage.tsx` (the selected device's header and form, or the Add
  form, or the empty state, in `ContentMain`), `RemoteDaemonForm.tsx` (the editable entry form, on `FormCard` of `components/card/`), `remoteDevicePreference.ts` (the device last viewed, per daemon) and `remoteDevicesTestSupport.tsx`
  (test host for what reads `useRemoteDevices`); and `useRemoteDaemons.ts` (the shell's
  saved entries and which are connected, read again as the shell says they changed), `useRemoteDaemonConnect.tsx` (one
  connection in progress and every question or failure of it: password, host key, version mismatch, in the window that asked, and the update a mismatch offers),
  `RemoteDaemonPrompts.tsx` (the prompts), `RemoteDaemonMismatchDialog.tsx` (the version mismatch dialog: open in the browser, update the daemon from here, or leave it), `RemoteDaemonRestartDialog.tsx` (what updating would interrupt on the remote daemon, asked before its restart), `useLaunchNotice.ts` (the system notice of the remote windows a launch left behind for a version mismatch, and what choosing it shows), `RemoteDeviceKeyCard.tsx` (the card that says whether this computer's key is installed on a saved device's server and turns it on or off) and `deviceKeyRemoval.tsx` (telling the owner what taking the key back left behind, which the line stays on a host and which private key stays), `useRemoteForwards.ts` and
  `ForwardedPorts.tsx` (a remote window's forwarded ports, read from the shell, and the list drawn with Stop), `callbackForwards.ts` (forwarding the loopback callback of an account's login or a connector's sign-in in a remote window, to the same port number on this computer, when its page is opened: the state of each sign-in's forward is the store's `callbackForwards`, which `useCallbackForward` reads, and `CallbackForwardReleaser`, mounted in `App.tsx`, lets a forward go when its sign-in ends),
  `connectionDetails.ts` (reading the
  `octoboard+ssh://` line that fills the form, and `connectionAuthority`, where its host sits, which the Access section's connection details use to make the host pressable), `ConnectionDetailsDialog.tsx` (the dialog that takes a line `octoboardd connection` printed and fills the form from it), `connectionState.ts`, `sshDestination.ts` (the SSH defaults and paths the form and alerts name, kept the same as the shell's, and the helpers that write an entry's destination), and `remoteDaemonsOffered.ts` (the rail has
  the group only in the application's own window). No secret is held here: the shell never returns one to a page.
- `src/scheduledTasks/` — the Scheduled tasks page, on every window of a daemon, over the daemon's scheduled tasks
  (`ScheduledTasks.tsx`: `ScheduledTasksProvider` and `useScheduledTasks`, mounted around the whole `App` like the
  Remote devices provider, so the rail button, the sidebar and the page share it; `ScheduledTasksSidebar.tsx` the task
  list in the docked sidebar's place; `ScheduledTaskPage.tsx` the selected task's header with its Settings and Run
  history tabs, or the new task's form, or the empty states; `ScheduledTaskForm.tsx` the form; `ScheduledTaskRuns.tsx`
  the run history, with `RunScriptResult.tsx` showing what a run's script came to; `scriptText.ts` the words of a task's script step and its conditions; `taskAtWork.ts` whether a task is at work (its script executing, or a session of its runs starting or working); `scheduleText.ts` a schedule in words, the kinds the form offers and the countdown; `taskFields.ts`
  the mapping between a task's wire fields and the form's, `taskDraft.ts` the form's draft model and what a save
  changes, `useTaskDraft.ts` and `useTaskLaunch.ts` its state, `useTarget.ts`, `useTaskZone.ts` and `taskName.ts` what a
  task is shown as; `blankPrompt.ts` whether a prompt is blank once its control and invisible characters are stripped, the
  daemon's rule (`apps/daemon/testdata/blank_prompt_cases.json` holds the two to the same cases); `useScheduledTasksSync.ts`, `useScheduledTaskRuns.ts` and `useSnapshotListing.ts` listing the tasks
  and a task's runs after every snapshot; `useEnabledTaskCount.ts` the rail's badge; `useScheduledRunNotifications.ts`
  the system notification of a run's outcome, for each outcome whose notification switch is on, whose choosing opens the page on that task; `scheduledTaskPreference.ts` the
  task last viewed, per daemon).
- `src/statusItem/` — the menu-bar menu: its builder, quota submenus, icons and the hook that pushes it to the platform.
- `src/sidebar/` — one console's sessions and projects: `Sidebar` picks the view over `SidebarFrame`, `ConsoleView` and
  `FocusView` list them with `ProjectNode` and `SessionRow` (their pin and lock buttons in `MarkButtons.tsx`, the row's
  derived state in `sessionRowModel.ts`), plus focus modes, menus (`menus.tsx`: the project menu derives its Git items from the project's git status) and new-session controls.
- `src/archive/` — archived sessions over the conversation view's area, with deletion.
- `src/terminal/` — the xterm.js terminal: controller and the surface it draws on, pane, reconnect, the reading of its
  output as text, the font size (`terminalFontSize.ts`: the client-held, persisted preference the controller applies to every
  terminal; `terminalFontShortcut.ts`: `useTerminalFontShortcuts`, mounted in `App.tsx`, which runs the three Terminal
  shortcut commands), the scroll speed (`terminalScrollSpeed.ts`: the client-held, persisted multiplier every terminal follows, applied by
  `TerminalController.setScrollSpeed` to the scrollback's wheel scrolling; `programWheel.ts`: `installProgramWheel` and `WheelLines`, which
  `TerminalController.mount` installs so that a program taking the wheel, by mouse reporting or the alternate screen, gets as many
  lines as the wheel moved at that speed, sent as one-line synthetic wheel events xterm encodes), `pastedPath.ts` (`pastedPath`, a path as a terminal pastes it, quoted where it holds whitespace, and `unquotedPath`, the path a pasted one stands for, which the composer's chips and queue also use), `pastedImage.ts` (a clipboard image pasted into an agent session's conversation view: sent to the daemon to be saved, and its
  path pasted in its place; `TerminalController.pasteImage` is the entry, `ClipboardCapability.readImage` supplies the image to a paste that carries none; `pastedImageFile` and `savedImageTypeOfName` are what the composer reuses to attach a clipboard image or a dropped image file), files dropped on a terminal from the system
  (`watchFileDrops.ts`: the drop target, by hit-testing the platform's `fileDrop` positions or by HTML5 drag events, with the `FILE_DROP_TARGET` mark and its ring `FILE_DROP_TARGET_CLASS`, which the terminal and the composer share, and `useTerminalFileDrop.ts` its use on a terminal; `fileDrag.ts`
  file and folder detection; `droppedFiles.ts` pastes the paths the platform gave, or routes each `File` to the pasted-image save or an
  attachment upload (`uploadFiles`, which the composer uses as well) and gathers the refusals of one drop into one alert; `dropUploads.ts` the window-wide serial upload queue with
  per-session progress and cancel, read by `useDropProgress` and `useDropUploadsShown`, whose notice `TerminalPane.tsx` draws in a top
  `TerminalNoticeSlot` and which is the `uploads` region of the F6 cycle in `src/layout/useRegionCycle.ts`; `StandingNoticeBanner.tsx` the banner of the session's standing notices, drawn the same way as a `warning` `TerminalNoticeBar` over the conversation view, announced through `useAnnouncedOnArrival.ts` and the `notices` region of the F6 cycle, shown by `useShownStandingNotices`, which `App.tsx` also reads), path `links/`, `shell/` terminals (with their tabs) of a project or of a console, the scope `shellTerminalScope.ts` names (`ShellTerminalScope`, `shellScopeKey`; `useOwnerTerminalScope` gives the scope the aside's owner shows), archived-session `history/`; Quote, the edit menu's item that writes the selection back into the session's input (`TerminalEditMenu`'s `quote` prop, which the session pane sets and shell terminals do not; `TerminalController.quoteBlock` and `quote` over `quotedText.ts`, the block-quote format and `quoteLead`, the line break a quote needs after typed text; `TerminalPaneHandle.quoteBlock` and `quote`, which `app/useTerminalQuoteTarget.ts` reads);
  xterm's private members are reached from two adapters only: `xtermInternals.ts` (`watchUserInput`, the mark that
  tells the user's input from xterm's own replies, and `hasLinkUnderPointer`, whether a link is under the pointer) and `links/terminalLinks.ts` (OSC 8 link data); `links/linkClickReports.ts` (`LinkClickReports`, through which `TerminalController` sends its mouse reports: under mouse reporting a press on a link is held until its release shows whether it opened the link, and reaches the program only if it did not).
- `src/composer/` — the session message composer below the conversation view and the UI of the daemon's composer queue: `SessionComposer.tsx` (the editor (`editor/ComposerEditor.tsx`) with its attachments, queue button and send-mode choice, and the edit of a queued message in the editor itself; `useComposerShown` tells `App.tsx`, which mounts it under the terminal pane, whether it is on, and its region is `composer` in the F6 cycle), `QueuedMessageList.tsx` (a session's queued messages: reorder by pointer drag through `rowDrag.ts`, change mode, send now, withdraw, and edit where it is given `onEdit`), `SessionQueueButton.tsx` (the shared queue trigger and popover around `QueuedMessageList`, with Edit in the composer), `SessionQueueLine.tsx` (the terminal's queue announcement and the compact notice hosting the queue button in the `queue` F6 region while the composer is off), `composerActions.ts` (sending a draft and editing a queued message, over the queue's requests, and attaching dropped local files, which reads a dropped image through the daemon's `read_file_range` to attach it as an image, and a clipboard image the desktop webview gives no file for), `composerDrafts.ts` (the per-session drafts held outside the component, and what Quote and Add as context write into them), `composerInput.ts` (whether the composer takes a session's input, which `TerminalPane` asks to route a quote), `composerSetting.ts` (`sessionComposerEnabled`, the client-held on/off preference, off by default and never the daemon's, and `composerSendKey`, the client-held choice of the key that sends, with `SEND_KEY_BINDINGS`, the one source of which key sends and which starts a new line; their rows are `settings/SessionComposerSetting.tsx` and `settings/ComposerSendKeySetting.tsx`, and both travel in a configuration document through `configuration/clientSettings.ts`), `sendKeyNames.ts` (`sendKeyName`, `newLineKeyName` and `sendKeyDescription`: the send and new-line keys named for the host's keyboard from `SEND_KEY_BINDINGS`), `composerHeight.ts` (`useComposerHeight`, the editor's height the user dragged to and its clamp to the window), `messageQueue.ts` (the send modes, and `useMessageQueue` over `State.messageQueues`), `mentions.ts`, `MentionPicker.tsx`, `useComposerMention.ts`, `useMentionPaths.ts` and `useSessionSkills.ts` (the `@` mention of a session or a project file, and the skill mention, the session agent's skill prefix such as `/` or `$`, whose skills `useSessionSkills` asks the daemon to list once as the picker opens; the prefix is the provider's, read by `skillMentionOf`), and `useEndEditsWhenOff.ts` (ends the edits under way when the composer goes off). The editor is CodeMirror 6, which application code imports only in `editor/` (tests and fixtures aside): `ComposerEditor.tsx` (the component and its `ComposerEditorHandle`, the one door the composer reads and changes the text and caret through), `chips.ts` (the atomic chip widgets, the `ChipHost` that portals each chip's React rendering into the editor, and copy, cut and paste that keep chips, the composer's own clipboard type), `liveMarkdown.ts` (the Typora-style rendering of Markdown in the editor's text, styled by `composerEditor.css`), `leadingMarks.ts` (where a line's leading marks, a list item's, a quote's and a heading's opening `#`s, end once they count as typed, which `liveMarkdown.ts` hides or draws them by and `listEditing.ts` takes Backspace after them by), `listEditing.ts` (the new line, Backspace after a line's marks, and Tab and Shift-Tab over list items) and `syntaxNode.ts` (the syntax tree node type they share). A draft is a string in which each chip is a token marker, and `draftSegments.ts` is the one place that converts between that string, its `DraftSegment`s and the wire's `segments` (`wireSegments`, `segmentsOfMessage`, `draftOfShown`, `expandSegments` for the text an agent is given, `sessionIdSegments` for session ids in a history's text); `MentionChipView.tsx` and `AttachmentChipView.tsx` draw a mention, an image or a file as a chip, and `SegmentsText.tsx` a message's segments read-only with those chips, in the queue and in the history (`terminal/history/SessionHistoryView.tsx`). The composer takes dropped files through `terminal/watchFileDrops.ts` and uploads them through `terminal/droppedFiles.ts`'s `uploadFiles`; a dropped local image is read through the daemon in the window's `droppedImageLane`.
- `src/report/` — a session's report panel. `ReportPanel.tsx` owns the pager, header badges, change announcements
  (`PageChange`) and submission state. `pageDrafts.ts` holds drafts per daemon store and session, reconciling edits
  against field definitions on each revision even while the panel is closed. The panel reads them with `usePageDrafts`
  and writes through `updatePageDraft`. `listPages.ts` and `useProjectReportSession.ts` handle listing and panel
  selection. `src/store/reducer.ts` merges listings with broadcasts by independent content and submission revisions
  (`mergePage`) and tracks which sessions have a full listing (`listedPages`). `pageTime.ts` formats timestamps.
  `page/` renders the validated component tree with native controls. It contains `PageView.tsx`
  (the page and its form), `registry.tsx` (`COMPONENT_RENDERERS`: the renderer of every kind of component), `formModel.ts`
  (values, visibility, issues and the submission), `fields.tsx` (including option descriptions, recommendation badges
  and localized labels for Other and its answer), `submitters.tsx`, `layout.tsx`,
  `content.tsx`, `copyable.tsx`, `PageTable.tsx`, `PageMarkdown.tsx` (untrusted Markdown), `ChartView.tsx` with `chart/`
  (ECharts, loaded only when a page shows a chart), and `patternCheck.ts` with `patternWorker.ts`, which test a
  field's `pattern` in a Web Worker under a time limit, never on the window's own thread. In `formModel.ts`,
  `questionFields` identifies the generated note and answer fields, `pageVisibility` controls which one appears,
  and `changeSelection` keeps Other exclusive in a checkbox group.
- `src/panels/` — the right pane, a stack of inset panel cards, and the registry of panel kinds.
- `src/project-browser/` — the Files panel's content: `files/` (tree, listings, search, `contentSearch/`: Find in files, the modal that searches the project's file contents through the daemon (the dialog, its streamed-result hook `useContentSearch.ts` and its state `useContentSearchState.ts` that `ProjectBrowser.tsx` keeps, the result list, the preview under it, the resizable split between them, the text a result row shows, and `findInFilesLauncher.ts`, the launcher the window's shortcut calls), and the linked-file viewer
  `App` opens for a path a terminal names, which `usePathLinkReader.ts` reads from the daemon's host) and `git/` (changes, branch comparison, commits, following a session's
  branch); at its root, the browser's per-project state (`browserState.ts` over saved preferences and window-lifetime
  selections) and the list helpers the two modes share; `IncludeIgnoredToggle.tsx`, the include-ignored toggle that the file filter and Find in files share; `useServedByDaemon.ts` tells whether this page is the browser build the daemon serves itself, which its lazy-load failures use to offer a reload.
- `src/viewer/` — the read-only file viewer modal (the shell at its root), and the app's Markdown and code rendering
  library, which `terminal/history/` uses too: `markdown/` (documents, sanitized HTML, images, Mermaid, formulas, fenced code).
  Its `EmbeddedImagePreview.tsx` opens report images in a dialog using `image/ImageSurface.tsx`, the zoomable surface
  shared with `BodyView.tsx` for image files. The viewer also holds `code/` (the
  code and diff renderer and its budgets, and `lineMarks.ts`, the marks a file opened at a line shows on that line's text), `find/` (the find bar) and `image/` (the zoomable image of an image file or an image change:
  `ZoomableImage`, `ZoomBar`, the zoom arithmetic in `zoom.ts`, and `ZoomGroup` in `zoomGroup.ts`, which makes the two sides of an image change zoom and scroll as one; and an SVG shown as a whole file: `SvgSurface` draws it as its image or its source, `svgView.tsx` holds the `svgView` preference and the header's `SvgViewToggle`, and `SvgTextFallback` is the notice over the source that `SvgSurface` and `BodyView`'s image view show for an SVG whose image cannot be decoded); `download/` (Download and open, in a remote window of the desktop shell: a live file the viewer
  cannot show is read from its daemon in parts and copied to this computer, `useFileDownload.ts`, `downloadFile.ts` (whose `bytesOf`, the bytes of a base64 part, the composer's dropped-image read also uses), and its
  failures, `downloadFailure.tsx`) with `standInAction.ts` (what the stand-in of such a file offers: the default
  application, or the download); `largeImage.ts` (`readLargeImage`, `MAX_IMAGE_BYTES`) reads in parts a live image that a whole read refused for size, up to `MAX_IMAGE_BYTES`, and `content.ts`'s `imageMediaTypeOfName` gives the binary image type a file name says it holds; `useViewChoice.ts` (`useViewChoice`, which view a header two-view choice shows, shared by `markdown/MarkdownSurface.tsx` and `image/SvgSurface.tsx`); `controlsSlot.ts` (`ControlsSlot`, the header slots the view toggles draw into: `sourceView`, `layout` and the wrap claim); `surfaceClose.ts` (`SurfaceCloseContext`, the close of the dialog a text surface is in, which `FileViewer` and the Find in files dialog provide and `ViewerEditMenu` reads, so a Quote chosen there closes that dialog); `@pierre/diffs` is imported only inside it.
- `src/quota/` — plan quota wording, meters, reset credits, and the rail's quota panels (`RailQuotaBars`, `QuotaPanel`,
  `AgentPanel`, `QuotaAccount`). An agent whose provider declares no plan quota (`hasPlanQuota`) has no tab there and
  counts towards neither empty state (when all added agents are such, the panel says no agent reports usage);
  `useAccountQuota` gives such an account only its sign-in reading. `quotaCopy.tsx` words a window's name, with `LinePiece` for the pieces of the one-line meter headline that fade at their end instead of wrapping.
- `src/settings/` — the settings modal and its sections (`sections.ts` holds the section ids and `SettingsNavigation`).
  The modal's search field filters sections and rows: `settingsSearch.ts` holds the static search index
  (`SETTINGS_SEARCH_INDEX`, one entry per row or block of each section, its `SettingsSearchId` type; an entry's group may depend on the window) and the matching,
  `useSettingsQuery.ts` the dialog's query state, per-section matches and which section is on screen (`initialId`, `select`), `settingsSearchFilter.tsx` hands a section's
  matches to the rows and groups inside it (`SettingsSearchProvider`, `useSettingsSearchFilter`; `SettingsSearchBlock`
  wraps a section's own block that has an index entry), and `useFocusRescue.ts` hands focus on when a re-match hides
  the element that held it;
  the reads of the system that rows wait on are made once per dialog, not in the rows: `SettingsReadsProvider.tsx` (wrapped
  around its content by `SettingsDialog.tsx`) holds `useLaunchAtLogin.tsx` (the launch-at-login state machine) and
  `useMacosPermissionsRead` (`useMacosPermissions.ts`, with the read's `shown` and `unreadable` answers and the `follow()`
  count that decides when a focus return re-reads), `settingsReads.ts` is their context (`useSettingsReads`) and `searchReads`,
  what the search is told of them, so the search counts those rows only once their read has answered, while `useMacosPermissions`
  is the Permissions section's actions on top of that read;
  `GeneralSection.tsx` the General section (the language, then the Sorting, conversation, terminals, power, window, startup and command-line groups, each
  shown only where the platform has the capability, the power one where the daemon's host can be held awake (`host.keep_awake`));
  `LaunchAtLoginSetting.tsx`, `MenuBarIconSetting.tsx` and `BackgroundRunSetting.tsx` are its native-backed rows,
  `SessionComposerSetting.tsx` its Message composer switch, `ComposerSendKeySetting.tsx` its Send key choice, `KeepAwakeSetting.tsx` its daemon-backed Prevent sleep row, with its choices of when, and what each says, in `configuration/keepAwakeWhen.ts`;
  `RemoteAccessSection.tsx` the Access section, which composes three `SettingsGroup`s by where it is used and holds what they share
  (the lead, whether Remote Login is on, the focus handoff for the controls the daemon's state unmounts): `BrowserAccessGroup.tsx`
  (This computer's browser, only where the daemon has a browser port: the switch, the browser port with its change dialog and, while the
  port is open, the local address, whose open button goes through `useExternalLinkAction().activate`), `OtherComputersGroup.tsx` (first
  whether the SSH server is on (`useRemoteLogin.ts`, `sshServerWords.ts`), then, with a browser port, two tabs (`SettingsTabPanel.tsx`
  being a tab's panel): the application's, with the switch and, while served, the connection details with copy and QR, and the browser's,
  with the numbered steps from another computer while the port is open, `ForwardCommand.tsx` being the SSH forward with its address as a
  token that opens a menu of this computer's names and addresses (`AddressToken.tsx`, with `useAddressChoice` and the typed-address
  dialog `AddressDialog.tsx`, which `ConnectionDetailsRow.tsx` uses for the host in the connection details too, asking the daemon for
  the details at it through `useConnectionDetails.ts`; `connectionTarget.ts` gives the host and port a remote window's SSH connection
  goes to); with no browser port the application's rows alone) and Key
  (`RotateKeyRow.tsx`, the row and confirmation that rotate the one owner key). The two switches are `AccessSwitchRow.tsx` (the
  confirmation before turning on, the request), a way's failure `AccessFailureAlert.tsx`, and what the daemon is doing is read through
  `accessState.ts` (`hasBrowserPort`, `servedBrowserAddress`, `servedConnection`, `anyServing`, ...), which the search index uses too;
  the section is offered, in the application's own window and in a remote window, for a daemon that offers it (`remoteAccessOffered.ts`), and a daemon's failure is worded through `remoteAccessFailure.ts`. In a
  remote window (`windowKind`) the section is read-only: the state rows of each tab are `ReadOnlyAccessRows.tsx` (`ReadOnlyAppRows`, `ReadOnlyBrowserRows`) over `ReadOnlyAccessRow.tsx`, with
  no SSH server row, switches, browser group or Key group;
  `CommandLineSetting.tsx` the General section's command-line row (macOS only, `PlatformAdapter.commandLine`): the state in the row, a
  pending button for the change out, and a failed change as an alert in the row worded by the shell's `CommandLineError` code
  (`src/platform/commandLineError.ts`), its outcome announced through `AttendedStatusAnnouncer`;
  `AppearanceSection.tsx` the Appearance section (`ThemeSetting.tsx`, `AccentColorSetting.tsx` with the
  `ColorSwatchPicker` and named `ColorSwatch` presets, `MarkdownStyleSetting.tsx` and `TerminalFontSizeSetting.tsx`,
  the terminals' font size, a `NumberField` from `src/primitives/`, and `TerminalScrollSpeedSetting.tsx`, their scroll speed, a `Slider`
  from `src/primitives/` shown as a percentage), `CleanupSection.tsx` the Cleanup section, whose second row is `UninstallCleanup.tsx` (the cleanup before uninstalling: one row that says whether anything Octoboard's features added outside its own directories is in effect, from `PlatformAdapter.systemChanges`, which answers the application's items and its own daemon's in one list, and the one action, offered only in the local window; its warning modal holds the list, read again as it opens, and the typed confirmation, and the result takes the modal's place);
  `accounts/` the Agent accounts section, where `AccountLoginDialog.tsx` is the Log in dialog (with the field for pasting the callback address, `settings/CallbackAddressField.tsx`: the field and its section, shared with the connector dialog) and the dialog of the question a sign-in asks (yes/no, masked text, or a choice among options, `ChoiceQuestionDialog`), `AccountSignInHelp.tsx` takes the Log in button's place for a provider with no login flow and `AgentProviderSettings.tsx` renders every setting the daemon serves for an agent
  and `providerSettingCopy.tsx` is the copy and help of any provider setting, shared with the dialogs that hold a setting's value,
  `MemorySection.tsx` the Memory section (the switch for Octoboard's memory, whose description `NativeMemoryNote.tsx`
  follows with the agents that keep a memory of their own, by `ProviderInfo.native_memory`; and the memory that removed
  projects left behind: `useOrphanedMemory.ts` keeps that set current and `OrphanedMemoryDialog.tsx` lists and deletes it),
  `AgentMenus.tsx` holds an agent tab's menu and actions button, which open `AgentSettingsDialog.tsx` (the per-agent
  settings) and `AgentVersionDialog.tsx` (the agent's CLI version, its content `AgentCliVersionSetting.tsx`, with
  `cliVersion.ts` judging whether an update exists), both on `agentDialogSubject.tsx` (the heading and the closing of
  a dialog whose agent has gone), and `AgentCliUpdateAlerts.tsx`, mounted in `App.tsx` for the window's life, raises the
  alert of an update this window started that ended unfinished.
  `extensions/` the Extensions section, the UI of the daemon's extension library: `ExtensionsSection.tsx` the section (four tabs,
  Connectors, Skills, Plugins and Marketplace, and the one dialog open over it about one package), `InstalledExtensions.tsx` the installed packages
  grouped by origin (the Skills and Plugins tabs), `InstalledConnectors.tsx` the connectors (the Connectors tab) and `MarketplaceExtensions.tsx` the added marketplaces, made of `ListGroup.tsx`, `PressableListRow.tsx`
  and `packageRow.tsx` (the row parts the lists of skills, plugins and connectors share);
  a connector is edited in `ConnectorEditorDialog.tsx` (its edits held in the draft of `connectorDraft.ts`, which also turns them into the
  server the requests take, saved against the connector's revision and telling a change made elsewhere; the field rules are the daemon's, held to
  `apps/daemon/testdata/connector_field_cases.json` by `connectorFieldCases.test.ts`), created from an MCP JSON in `ImportMcpJsonDialog.tsx`
  (over the daemon's `parse_mcp_json`) or from an account's server (`settings/accounts/useServerCopy.tsx`, which opens the editor
  filled in), worded by `connectorWords.ts`; signing in to a connector's server is `ConnectorSignIn.tsx` (badge, line and actions) over
  `useConnectorSignIns.tsx`, with the runs this window asked for in the store's `connectorSignIns`, and their outcomes are worded
  by `ConnectorSignInAlerts.tsx`, mounted in `App.tsx` for the window's life; a sign-in whose browser may not reach the daemon's loopback is finished by pasting the address the browser was sent back to, in `ConnectorCallbackDialog.tsx` over the same field;
  the MCP servers a plugin declares are listed under their plugin as `PluginServerRow.tsx` and configured in
  `PluginServerEditorDialog.tsx` (`pluginServerDraft.ts` prepares edits for `update_plugin_server` and
  `pluginServerDefinition.tsx` shows the original definition).
  Both editors use `ConnectorPanels.tsx` for tab selection, help and focus after validation,
  `pluginServerRows.tsx` for environment variables and headers (also the plugin editor's own variable rows),
  and `connectorFields.tsx` for value and secret inputs, value type help and OAuth fields. A server's one status is picked by
  `mainStatus.ts` and shown by `ServerStatusBadge.tsx` (a `StatusPill` with its details), with `ServerAttention.tsx` the notes on
  variables the environment does not set, `OverriddenNote.tsx` the section that says an agent kept its own server of the name, and the
  connection test is `connectionTests.tsx` (the test run, `useRetestUnconnected`, which tests again each server not connected when the section opens, and `ConnectionSection`, the details' Connection test section) over `connectionResult.ts`, the one
  wording of a test's outcome;
  the dialogs are `ImportExtensionDialog.tsx` (a folder, a zip archive or a git source, with a pick of the skills a source holds), `AddMarketplaceDialog.tsx`,
  `MarketplaceCatalogueDialog.tsx`, `ExtensionFilesDialog.tsx`, `ExtensionVersionsDialog.tsx` (versions, automatic updates, Update),
  `ExtensionRulesDialog.tsx` (a package's assignment rules, saved against the revision it read) and `AgentSupportDialog.tsx` with
  `AgentSupportTable.tsx` (how each added agent takes each kind of content, connectors included, from `capabilities.extensions`); the reads are hooks, one
  per listing (`useExtensionLibrary.ts`, `useMarketplaceCatalogue.ts`, `usePackageRules.ts`, `useRequested.ts`, `useExtensionUpdates.ts`,
  `useMarketplaceRefresh.ts`), kept current from `Daemon.onExtensionChange` because the library is not in the store; `extensionModel.ts` what
  the section asks of a package and `extensionWords.ts` how it words a package, a rule and an agent's support (`wordedKind`, the name of a kind of package in copy).
- `src/dialogs/` — the feature dialogs (console, project, session, request, handoff, account switch, model, trust,
  archive and removal choices), on the `components/dialog/` toolkit. `RequestedDialog.tsx` only routes a requested
  dialog to its component; the archive, open-in-application (`OpenSessionInAppDialog`, which archives first), removal, restore and pull-merge confirmations are in `confirmations/`. `SessionRequestDialog.tsx` answers a session's request to the user, the request of a scheduled task change and the claim on branches included: `ScheduledTaskRequestMessage.tsx` words it, `ScheduledTaskLaunchRows.tsx` lists the launch settings it carries, `RequestScript.tsx` shows the script text it carries, `ExtensionRequestMessage.tsx` words the request of a change to the extension library, `HandoffBackgroundWarning.tsx` the count-only warning about background tasks that the handoff dialog and the owner-requested handoff form share, `RequestPrompt.tsx` shows the agent-written text in a collapsed disclosure and `sessionRequestReferences.tsx` the sessions, projects and consoles it names. The dialogs' daemon
  lookups (detected agent, located conversation, agent models, session records, branch inspections) are built on
  `useLatestRequest`; `branchInspection.ts` holds the pure part of a branch inspection and `useBranchInspections.ts`
  its hooks, with `useArchiveScope`, what an archive of a session takes along, shared by the archive and open-in-application confirmations. A launch level's compatibility switches (console, project, session, request, handoff and model dialogs) are
  generic rows built from the served setting descriptors by `AgentCompatibilityField.tsx`, whose `CompatibilityPicker`
  the console launch matrix reuses. `memory/` is the memory dialogs, for a console's memory and for a project place's
  (the `console-memory` and `project-memory` requests of `dialogRequest.ts`): `MemoryDialog.tsx` the list, with
  `MemoryViewDialog.tsx` and `MemoryFormDialog.tsx` over it, `MemoryRow.tsx` and `MemoryUpdated.tsx` its parts,
  `useMemory.ts` the memory as the daemon holds it kept current for the mounted dialog, `memoryState.ts` the pure state it
  keeps, `memoryTarget.ts` whose memory a dialog shows, and `memoryRules.ts` the entry limits the form checks beside the
  daemon's.
- `src/process/` — the Processes panel and its data, the polled global process count the rail shows
  (`processPolling.ts` holds the polling paces), and the rail's process panel (`ProcessCounts`).
- `src/configuration/` — configuration export and import dialogs, by Settings section and by agent. Shared cards and parts: `SettingsGroups.tsx` (the sections' cards), `AgentSettingsCard.tsx` (the per-agent cards: `AgentCardSections` lays out an agent's card, `useAgentSettingLines` words one line per setting of that agent, from the served schema and the providers' copy, naming an unpresented setting by `idWords` of its id) and `importParts.tsx` (review rows, status lines, `ImportChoice` and `choiceHeader`, `LEFT_OUT_STATUS`); `ImportConnectors.tsx` the review of the document's connectors (which are created, which kept, which refused); `settingsSections.ts` holds the Settings sections a document carries, in Settings order, with their labels; `useImportChoices.ts` holds the review's choice state (which parts, sections and agents are taken) and `useClientSettingsReview.ts` the values this client holds now, for the review to compare against; `clientSettings.ts` carries the settings only this client holds (appearance, accent colour, Markdown style, terminal font size, terminal scroll speed, run in the background, menu bar icon, message composer, send key, session order) into and out of the document, with `clientSettingsPlatform` saying which of them this platform has (a new client setting is an optional `DocumentSettings` field the daemon neither builds nor reads, added in `heldClientSettings` and applied only from the import reply's `settings_applied`; its lines in `SettingsGroups.tsx` come from `clientLines(...)`); `ExportProjectPicker.tsx` is the export dialog's choice of one console's projects (a `FlatCard` list narrowed by the sidebar's project filter, shown only where `offersExportProjects` says the daemon reads the choice); `ImportProgress.tsx` shows a running import item by item, its state kept in `progressState.ts`, with `ResultCards.tsx` shared by progress and result; `keepAwakeWhen.ts` holds the labels of Prevent sleep's choices of when, and the descriptions the Settings search indexes, shared by its Settings row, the search index and the import's cards; and the list of plain switch settings (`booleanSettings.ts`, grouped by the Settings section each belongs to; a new switch is a `COPY` entry there).
- `src/about/`, `src/updates/` — the licenses dialog and its data; the UI side of self-update: one `UpdateStore` interface, whose shared part (`createUpdateStoreBase`) lives in `updateStore.ts` beside the desktop shell's updater, over that updater or a daemon that updates itself (`daemonUpdateStore.ts`, from `snapshot.daemon_update`; its writes of the settings go through `store/settingsWrite.ts`), chosen by `UpdatesProvider`, which sits inside the daemon's provider and exports `reportUpdateFailure`, the alert of a failed update; in a remote daemon's window it holds the daemon's store apart, in `RemoteUpdatesContext`, which only that window's Settings reads (`useRemoteDaemonUpdates`, `useRemoteDaemonUpdatesSection`), so the notice, the strip and the rail never offer it, and the store's `sync` asks the daemon to install a version it names (`update_daemon { version }`) `UpdateNotice.tsx` is the notice, `useReloadAfterRestart.ts` reloads the page that asked for a daemon restart once the daemon is back on the new version (through `src/platform/reloadPage.ts`) and `useUpdatedNotice.tsx` tells a browser once per version that the daemon it uses was updated, `restartBlockedReason.ts` gives Restart now the reason it is unavailable, `downloadFraction.ts` is the one place that turns an update's download progress into a 0–1 fraction (`undefined` while the size is unknown), shared by the notice, the rail entry and Settings' updates section, `UpdateDownloadProgress.tsx` the download progress line the notice and both Settings forms share, `version.ts` (`isNewerByPrecedence`) the semver precedence comparison of two versions, and `restartFailure.tsx` raises the alert of a refused daemon restart (also used by the exit flow); the command for an update the daemon cannot put in place itself comes from the daemon (`manual.command` of the status), not from a file here. Settings shows it in its `updates` section (`src/settings/UpdatesSetting.tsx`; in a remote daemon's window `RemoteDaemonUpdatesSetting.tsx`, the daemon's version against the application's, with Sync to the application's version, its progress and restart; `UpdatePreferenceRows.tsx` holds the auto-check and channel rows both forms share).

### Dev-only and website-facing

- [`src/fixtures/`](../../packages/ui/src/fixtures/README.md) — the fixtures runtime (fixture daemon with its per-domain reply modules, among them `fixtureMemory.ts` for the memory requests, `fixtureCallbacks.ts` for the daemon's refusal of a pasted sign-in callback address, `fixtureRemoteAccess.ts` for the Access section's connection details at a chosen host (with the sample QR codes in `connectionQr.ts`) and `fixtureComposer.ts` for the composer queue's and the skill listing's (its sample is `sampleSkills.ts`), fake terminal,
  builders, `memoryBuilders.ts` for memory entries and changes, step driver, sample data) shared by the gallery, the website preview and the application tests.
- [`src/gallery/`](../../packages/ui/src/gallery/README.md) — the UI state gallery: pages, the `Scenario` type and the
  scenarios under `fixtures/` (the memory dialogs' are `consoleMemory.ts` and `projectMemory.ts`); its README also holds the conventions for writing scenarios, sweeping the gallery and
  manually comparing screenshots.
- `src/website-preview/` — the fixture-backed build the website embeds: the real `App` over a preview daemon, scenes,
  simulated agent terminals, `features/` focused views, and `messages.ts`, the `postMessage` contract with the embedding
  page that `apps/web/` imports too (through the `./preview-messages` export).

## Dependency direction

`no-restricted-imports` blocks in `eslint.layers.mjs`, spread into the root `eslint.config.mjs`, enforce it (`pnpm lint`;
tests and test-support files are exempt). A layer imports only the directories and root files its block names, so the exact allowed set is in the config;
the shape is:

- `primitives/` imports nothing else below `src/`, and every other layer may import its barrel (`primitives`, never a
  file inside it), on top of what its own rule below allows.
- `protocol` imports only `protocol.generated`, and nothing but `protocol` imports that file (`GENERATED_PROTOCOL` in
  `eslint.layers.mjs`; the rule sees import declarations, not `import("…")` type expressions);
  `values/`, `providers/` and `preferences/` import nothing else below `src/`; `platform/` imports only `protocol`.
  Each other pure layer imports only what its own clause names: `input/` only the `platform/` barrel; `i18n/` only
  `preferences/`, `providers/` and `appConfig`; `format/` only `values/` and `i18n/`; `agents/` only `values/`, `i18n/`,
  `providers/` and `protocol`; `git/` only `values/`, `i18n/` and `protocol`; `sessions/` only `values/`, `i18n/`,
  `agents/` and `protocol`; `accounts/` only `values/`, `i18n/`, `agents/`, `sessions/`, `format/` and `protocol`;
  `errors/` only `values/`, `i18n/`, `agents/`, `sessions/`, `accounts/`, `format/`, `protocol` and `appConfig`;
  `browse/` only `values/`, `i18n/`, `errors/`, `format/` and `protocol`; `store/` only `values/`, `i18n/`, `agents/`,
  `errors/`, `accounts/`, `sessions/`, `preferences/`, `git/`, `protocol`, `requests`, `daemon` and `daemon-client`.
  `errors/` and `browse/` do not import `daemon-client`: its `CodedError` lives in `errors/codedError.ts`, and the codes
  it raises are records in `errors/codes.ts`.
- `components/` is the leaf layer: outside itself it imports only the pure layers, the `store/` barrel and the shared
  root files. `shortcuts/` imports `i18n/`, `platform/`, `preferences/`, `input/` and `components/`.
- `viewer/`, `about/`, `updates/`, `layout/`, `quota/` and `statusItem/` import the leaf layer and the pure layers (`quota/` also
  `accounts/`; `statusItem/` also `accounts/` and `quota/`; `updates/` also `protocol`, `requests`, `appConfig` and the `store/` barrel) and no other feature directory; `project-browser/` additionally imports `viewer/`. The remaining feature
  directories import one another freely.
- From below `src/`, the root files that may be imported are `protocol`, `requests`, `daemon`, `daemon-client`, `appConfig`, `launchable` and the
  `store/`, `platform/` and `primitives/` barrels. The entry, `App` and the screens are imported by nothing below them.
- `shell/` is imported only by root files, `app/`, the gallery and the website preview; `app/` only by `App.tsx`.
- Production code imports neither `fixtures/` nor `gallery/` nor the served-info fixtures in `providers/`
  (`providers/<id>.fixture.ts`, `providers/servedFixtures.ts`; `eslint.layers.mjs` forbids it); `fixtures/` and `website-preview/` never import
  `gallery/`; `fixtures/` does not import `shell/`.
- `@heroui/react`, `@heroui/styles`, `react-aria-components`, `react-aria` and the `@react-aria/*`, `@react-stately/*`
  and `@react-types/*` packages are confined to `primitives/` (`WRAPPED_LIBRARIES` in `eslint.layers.mjs`, a
  typescript-eslint rule of its own so the layer blocks above do not replace it); the rule is in
  `docs/standards/ui-components.md`, "The wrapper layer".
- The alert parts (`Alert` and the parts named after it, from `primitives` or HeroUI) are imported only by
  `components/alerts/AlertFrame.tsx` and `ErrorAlert.tsx` (lint), so every alert
  has a title.

Other checks that hold structure: `src/errorModulesCycle.test.ts` (the error modules do not import each other in a
cycle), `src/daemonCodes.test.ts` (the registry in `errors/codes.ts` matches the codes the daemon declares, the providers' included, and the
catalogs), `src/i18n/catalog.test.ts` (placeholders and plural categories of every catalog, the platform words for every host), `src/appConfig.test.ts`
(copies of `config/app.json` elsewhere), `src/cssDependencies.test.ts` (every package a stylesheet names is a production
dependency).

## Where new code goes

Where a file goes. The rules the code in it follows are in the convention docs the bullets point to; the index of them
is `docs/README.md`, "Coding conventions".

- A third-party UI component, hook or utility the application needs and `src/primitives/` does not export yet gets its
  wrapper in `src/primitives/` (the rule: `docs/standards/ui-components.md`, "The wrapper layer"; how a wrapper is
  written is in the layer's README).
- A common correction or approved extension of a wrapped control belongs in that wrapper's adjacent stylesheet in
  `src/primitives/`. A composite or feature's own layout and visual treatment belongs beside that owner. Shared
  theme and geometry definitions belong in `src/styles/`; register owned stylesheets in `src/style.css` rather than
  loading them from component modules.
- A screen-level concern of `App` is a hook in `app/`; the window chrome is in `shell/`; a new feature is a feature
  directory importing the leaf and pure layers (and other features only where the rules above allow it).
- Pure rules and wording about sessions, accounts, agents, git or formatting go in the matching pure layer, not in a
  component; a shared building block goes in `components/<kind>/`.
- What is specific to one provider lives in the provider: its presentation module (`src/providers/<id>.ts`) for its
  mark, colour and names, and the facts the daemon serves about it (names, install page, configuration directory,
  declared capabilities), read through `src/agents/providers.ts`. Quota window names (`QuotaNaming`,
  `src/accounts/quotaFormat.ts`) and the display of model ids (`modelDisplayName`, `src/sessions/sessionModel.ts`)
  follow the rules the daemon serves in each provider's descriptor. A provider's settings are drawn from the schema the
  daemon serves (`ProviderInfo.settings`) by `AgentProviderSettings` (`src/settings/accounts/`), with their copy in the
  provider's presentation module; Settings does not show a setting whose provider has no heading copy for it, while the
  configuration import review still lists such a setting in its agent's card, named by `idWords` of the setting's id.
  Text that names a provider sets its name apart through `ProviderName` (`src/components/text/`). What generic code may
  and may not do about it is in `docs/standards/provider-neutral-core.md`, "General principles" and "UI".
- Adding or updating an agent: P10 "Terminal first" (`docs/standards/principles.md`) applies; the UI's part is the wording of what the daemon's degraded launch tells (the standing notices the banner in `src/terminal/StandingNoticeBanner.tsx` draws), which is the record and wording of each code the provider declares, in its presentation module.
- A new provider: its presentation module `src/providers/<id>.ts` (mark, colour, its messages in every language, the
  record and wording of each code it declares, with the code's recovery copy `provider.<id>.<code>.remedy`, the copy of
  each of its settings, `planNames`, `params`), added to `BUILT_IN` in `src/providers/registry.ts`, whose keys type the
  catalogs, and its served-info fixture `src/providers/<id>.fixture.ts`, with a line in `AGENT_MARKS`. The gallery's `provider-marks`
  scenario (`src/gallery/providerMarksGallery.tsx`) reads `BUILT_IN`, so it needs no line per provider. The released fixtures serve Claude Code, Codex, Grok Build, Antigravity CLI, GitHub Copilot CLI, OpenCode, Qwen Code and Pi. A provider
  the daemon registers only in test and development builds is not served by the gallery, the fixture daemon and the
  website preview until its id is added to the released list (`RELEASED`) in `src/fixtures/fixtureProviders.ts`; the tests
  serve it as soon as it is registered. `providers/agentMarks.ts` and the website's marks are outside this bar (see the comment in
  `providers/agentMarks.ts`).
- A per-agent difference the daemon now declares (a capability, a descriptor fact): read from the provider info the
  daemon serves (generated into `protocol.generated.ts`) through `src/agents/providers.ts`, never copied into a table
  keyed by id; its copy and codes go in the presentation module `src/providers/<id>.ts`, and its test uses the test
  provider `src/providers/testAgent.ts`.
- A settings control that saves a field the daemon versions, and a dialog that edits a console, a project or an account,
  write through `useSettingsWrite` and `useCheckedEdit` (`docs/standards/protocol-and-contracts.md`, "The envelope and
  field conventions"); a field a form edits has its path in the daemon's versioned paths (see the daemon structure doc).
- A page of its own beside the sessions (Remote devices, Scheduled tasks): a hook in `app/` on `useAnchoredPage`, a
  feature directory whose provider is mounted around `App`, its sidebar and page in the content area's place, a rail
  button in `shell/`, a location in `navigation/history.ts` and, if it takes the keyboard region the terminal has, a
  region name beside `TASKS_REGION`. A form on such a page declares its unsaved changes to the guard, and every way out
  of the page goes through it (see "Shared entry points").
- A user-facing string goes through `i18n/` (the rules: `docs/standards/i18n-in-code.md`).
- A new daemon error code needs its record in `errors/codes.ts` in the same change; a code only one provider raises has
  its record and wording in that provider's presentation module instead (`docs/standards/error-codes.md`, "The UI's
  record of a daemon code" and "Provider codes").
- A new wire type is added in the daemon's Rust types (`apps/daemon/src/protocol/`) and `protocol.generated.ts` is
  regenerated; a new request names its reply in `REPLY_TYPES` in `requests.ts`. The rules, including where a UI rule
  about a wire value goes, are in `docs/standards/protocol-and-contracts.md`, "Wire types and generated files"; what a
  client has to do with the wire in general is `apps/daemon/PROTOCOL.md`'s "What every client implements" section.
- A new kind of report-page component is added to the daemon's `page_content` first (see the daemon structure doc);
  `src/report/page/registry.tsx` then fails type checking until the kind has its renderer there.
- A new UI state worth seeing is a scenario under `src/gallery/fixtures/`; data used by both the gallery and the website
  preview or application tests belongs in `src/fixtures/`, except what the daemon serves for a provider, which sits beside
  the provider's module (`src/providers/<id>.fixture.ts`). A provider no released daemon serves, such as the one with no plan
  quota and no login flow (`NO_QUOTA_PROVIDER`, `src/fixtures/fixtureProviders.ts`), is scenario-only: a scenario serves
  it beside the released ones (`src/gallery/fixtures/noQuotaProvider.ts`).
- Tests sit beside the code (`*.test.ts(x)`); how they are written and where their data comes from is in
  `docs/standards/tests.md`, "Where tests sit" and "UI component tests (jsdom)".

## Shared entry points

New code uses these rather than a second implementation. None is enforced by a check unless a check is named. The rows
are the helper list; the rules that go beyond "use helper X" are in `docs/standards/ui-code.md`,
`docs/standards/ui-components.md` and the other convention docs they point to.

| Need | Entry point |
|---|---|
| Fold something away in a dialog or a page's body | `TextDisclosure` (`src/components/disclosure/TextDisclosure.tsx`; its `DisclosureTriangle` for a `summary` that lays out a row of its own); for a form's rarely set fields, `QuietDisclosureTrigger` (`QuietDisclosure.tsx`) with `FlushDisclosureContent` (`FlushDisclosureContent.tsx`), as `AdvancedSection` does |
| Raise an error alert for a failure | `raiseError`, or `alertFailure` as a request's catch handler, in `src/components/alerts/raiseError.tsx`, which takes the id of the session a failure is about (`session`); `errorAlertOf` there turns a daemon's error broadcast into the same alert. The alert names the session from the store as it shows (`AlertSessionLines`). Alerts are drawn through `ErrorAlert` and the two built on it (`FailureAlert`, `ChoiceWarning`) |
| What a daemon broadcast or failure shows as a notification (a toast, or an error alert to acknowledge) | `broadcastNotification` in `src/store/notifications.ts`, which the daemon's broadcasts and `Daemon.showNotice` feed to the window through `onNotification` (used by the store and the fixture daemon); `errorNotification` there is the request `raiseError` builds |
| The button a recovery offers besides its words (Settings, Change model, or a link out such as Download Git) | `recoveryAction` and its `RecoveryAction` union in `src/components/alerts/ErrorGuidance.tsx`; a link is drawn by `RecoveryLink` among the actions of the alert footer or popover, and a pane failure takes it as `PaneFailure`'s `linkAction` (`src/components/alerts/PaneFailure.tsx`) |
| Hold a status or a toast until the user has been in the window for the wait of a focus move (one that can come while they are away, or with focus coming back) | `useAttendedDelivery` (`src/components/announce/useAttendedDelivery.ts`), which returns the sentence once the window has been attended (`useWindowAttended`) for `AFTER_FOCUS_MOVE_DELAY_MS`, the wait started over on each return; the terminal's announcements (`useAnnouncedOnRise`, `useAnnouncedOnArrival`, `useAnnouncedWhilePending`) and the composer's kept-edit toast use it |
| Speak a failure that is on the screen at once | `StatusAnnouncer` (`src/components/announce/StatusAnnouncer.tsx`) with `role="alert"`; the default `role` is `status` |
| Speak the outcome of a retry the user asked for | `AttendedStatusAnnouncer` (`src/components/announce/`), as `useGitRetryAnnouncement` does for the Git-missing mark (`src/sidebar/useGitRetryAnnouncement.tsx`); how it is used is in `docs/standards/ui-accessibility.md`, "Announcements" |
| Wording and handling of an error code | one record per code in `src/errors/codes.ts` (`CODES`; `Code` and `CODE` name a code, `variantOf` on a record picks the message variant; `detailBlock` shows the failure's `detail` as raw diagnostics behind "Error details", `detailLabel` as text the user wrote, under its own label after the explanation: the alert's `attached` part, drawn by `DiagnosticBlock` with `wrap` and `dir="auto"`) |
| A request to the daemon, and the type of its reply | `Daemon.request` (`src/store/connection.ts`) typed by `REPLY_TYPES` in `src/requests.ts`; a reply of another type rejects with the client code `unexpected_reply` (checked in `DaemonClient.request`, which `Daemon.request` wraps). `looseRequestSender` adapts a stand-in for the daemon (fixture daemon, preview, `testDaemon`) and does not check the reply type |
| A failure carrying a daemon or client code | `CodedError` (`src/errors/codedError.ts`) |
| Whether a session is working (the set keep awake follows, and the quit confirmation lists without the sessions waiting for the user) | `sessionIsWorking` (`src/sessions/sessionStatus.ts`) |
| Whether a session is at its turn or may go on without anyone acting (what an open in the agent's application waits out), and whether it is at its turn in a way that keeps it from being handed off | `sessionIsBusy` and `sessionStopsAHandoff` (`src/sessions/sessionStatus.ts`), over the daemon's `Session.at_usage_limit`; the daemon's judgements are `what_it_is_doing` and `what_stops_a_handoff` |
| Open a session's conversation in its agent's desktop application | `useOpenSessionInApp` (`src/components/host/useOpenSessionInApp.ts`) sends `open_session_in_app` for an archived session and calls its `confirm` for any other (`OpenSessionInAppDialog`, `src/dialogs/confirmations/`, which then sends it with the process trees to keep); whether and how to offer it is `openInAppBlock` and `openInAppNote` (`src/sessions/nativeApp.ts`), the agent's label `nativeAppLabel` (`src/agents/providers.ts`, from the provider's `openInApp` message), and whether the application is installed or sees the session `useNativeAppInstalled` and `useNativeAppUnseen` (`src/store/nativeApps.ts`, refreshed by `useNativeAppsRefresh` and `useNativeAppsSync`) |
| Quote selected text, or add a path as context, into the session's input | `useQuoteTarget` (`src/components/host/quoteTarget.ts`; `project`, `contextBlocked` and `addContext` serve Add as context), absent where there is no session conversation view to quote into; the input is the session's composer while that takes it (`composerTakesInput`, `src/composer/composerInput.ts`), else its terminal; its `blocked()` is asked as the menu opens, never during a render, and `quote(text)` writes the block quote without sending it, then `revealInput(closeSurface)` uncovers the terminal, closes the quoting dialog in one synchronous commit (so only from an event or a microtask) and focuses the input (as `ViewerEditMenu` does; a quote refused as it would be written is `raiseQuoteRefused` in `src/components/host/raiseQuoteRefused.ts`; the gallery's viewer scenarios provide a stand-in in `src/gallery/viewerGallery.tsx`) |
| Make an element a target for dropped files (a terminal, the composer), and send a dropped or picked file to the session's daemon | `watchFileDrops` with `FILE_DROP_TARGET_CLASS` (`src/terminal/watchFileDrops.ts`); `uploadFiles` (`src/terminal/droppedFiles.ts`), through the window's serial upload queue |
| Convert a composer draft to a message's wire `segments` and back, or show a message's content with its chips | `src/composer/draftSegments.ts` (`wireSegments`, `segmentsOfMessage`, `draftOfShown`, `expandSegments`); a message is shown read-only with `SegmentsText` and its chips `MentionChipView` and `AttachmentChipView` (`src/composer/`); no code builds a message's text, images or files lists by hand beside the segments |
| Put a multi-line editor in the composer's frame, or change the composer's text editing | `ComposerEditor` (`src/composer/editor/`); CodeMirror stays inside that directory; the field's frame is `textAreaFrameClassName` from `src/primitives/` |
| A session's composer queue | `useMessageQueue` (`src/composer/messageQueue.ts`) over `State.messageQueues`, and `useQueueOffered`, whether the daemon keeps a queue; changes go through the requests that `src/composer/composerActions.ts` wraps |
| A tooltip, on a control, a mark that is no control, or something that cannot be a trigger | `Tooltip` (`src/primitives/Tooltip.tsx`), the one tooltip component, with `trigger` `control` (the default), `mark` or `anchored`; a `Button`, a `Switch` and a `Checkbox` are never wrapped in one, as they carry their own through `tooltip` (an internal `box` tooltip on a switch's track or a checkbox's box). Its internal parts are in `src/primitives/tooltipParts.tsx` |
| A control that is unavailable for a reason the user is told (it stays focusable, fades, takes no press and says the reason as its tooltip and description) | the `unavailable` prop of `Button`, `Switch` and `Checkbox`, whose shared handling is `src/primitives/unavailable.tsx`; `restartBlockedReason` (`src/updates/restartBlockedReason.ts`) is such a reason |
| A floating panel with something to press or select in it, opened by hover | `PopoverHint` (`src/components/hint/hintPopover.tsx`); a tooltip never holds content to interact with |
| A state a row shows as a pill that opens its details and what to do about it (a click, a tap or the keyboard; a resting mouse too) | `StatusPill` (`src/components/status/StatusPill.tsx`), over `PopoverHint` with its `clickOpens`; an action that opens a dialog goes through the `openDialog` it is given, which puts focus back on the pill first so the dialog's close returns there. A glyph that stays a quiet note is `StatusMark`; the popover content of both is `MarkBody` (`src/components/status/MarkBody.tsx`), which scrolls with the fade and is a tab stop only while it overflows |
| A tab, in a `Tabs` strip, that may need attention (a warning mark, named in its label, with a tooltip on the mark) | `AttentionTab` (`src/components/tabs/AttentionTab.tsx`), drawn by `RegionTabs` and by `TextTabStrip`'s entries that carry `attention` |
| The sentence saying why a process tree cannot be kept | `unkeepableMessage` over `UNKEEPABLE_MESSAGES` (`src/process/processes.ts`), the sentence of the daemon's refusal for that `unkeepable_reason` |
| A tooltip with a heading, a divider and a body | `HeadedTooltip` (`src/components/hint/HeadedTooltip.tsx`), which builds the content only; it is given to a `Tooltip` |
| Whether an account switch holds a session, the daemon's or one this window queued | `holdsAccountSwitch` (`src/sessions/sessionStatus.ts`), or `useAccountSwitchHeld` in a component |
| Tell whether a value the daemon sent is one this client knows (a closed enum's type predicate, built from a `Record<Value, true>`) | `knownValues` (`src/values/knownValue.ts`), as `isKnownSessionStatus` does |
| Keep unchanged data by identity when a reducer rebuilds it | `sameValue` (`src/values/sameValue.ts`), as the `settings_updated` reducer does |
| Show a file at a line with runs of its text marked (where a content search's result opens) | `ViewedFile`'s `line` and `marks` (`src/viewer/viewedFile.ts`), drawn by `CodeSurface` through `lineMarks.ts` (`src/viewer/code/`): a surface paints its ranges with `paintLineMarks` under an owner from `useLineMarkOwner`, so one surface clearing its marks leaves another's painted |
| Offer a file's two views (document or image, and source) as a toggle in the viewer's header | `SlotToggle` (`src/viewer/slotToggle.tsx`) draws it into the header's `sourceView` slot (`ControlsSlot`, `src/viewer/controlsSlot.ts`), and `useViewChoice` (`src/viewer/useViewChoice.ts`) decides the view shown from a persisted preference, the source when the file was opened at a line, and the user's choice; the Markdown (`markdown/markdownView.tsx`) and SVG (`image/svgView.tsx`) choices are the two uses |
| Follow a running content search | `Daemon.onContentSearch` (`src/store/connection.ts`), which delivers the `project_content_matches` and `project_content_search_ended` events of one search (named by the `search` the request carried) through `createContentSearchListeners` (`src/store/contentSearchListeners.ts`); `useContentSearch` (`src/project-browser/files/contentSearch/`) is its one consumer, and the fixture daemon implements it too |
| A Refresh icon that spins while its refresh runs, for at least a moment after each press | `useMinimumSpin` (`src/components/controls/useMinimumSpin.ts`) gives `spinning` and `spin(refresh)`, drawn by `IconAction`'s `spinning` |
| An icon-only ghost button at the end of a row or strip, named by its label | `IconAction` (`src/components/controls/IconAction.tsx`) |
| A named run of items inside a `ListBox` of static children | `ListBoxSection` (`src/primitives/ListBox.tsx`); its heading names the group for assistive technology and takes no focus |
| A pending button's ref and `aria-busy` | `usePendingButton` (`src/primitives/busy.ts`), shared by `Button` and `MenuTrigger`, both of which take `pending` |
| Whether an element is visible where it stands, before giving focus back to it | `isInView` (`src/components/focus/menuFocus.ts`); focus a menu or dialog returns goes only to an element in view, so the view keeps where the user scrolled to |
| A read-only text field whose value can be copied | `TextInput` and `TextAreaInput` in `src/components/form/` share `ReadOnlyMark.tsx` for the lock and its hint. Use `isReadOnly` and supply `readOnlyReason` when the field needs an explanation |
| A field with an icon button, a text button or another field beside it in one row | `FieldRow` (`src/components/form/FieldRow.tsx`) for the row and its gap, and a standard default-size `Button` or `ToggleButton` for any button there (never `sm`/`xs` or `IconToggle`); `TextInput`'s `trailing` and `TextAreaInput`'s `trailing` are drawn in one (`FieldRow`'s `align="start"` keeps a button level with the top of a text area) |
| A tree row in a list, with its icon and mark buttons | `TreeRow`, `RowIconButton`, `RowMarkButton` and `HOVER_ACTIONS_CLASS` in `src/components/rows/`; a list that animates its reordering, and rows it hides with `hidden` while they stay mounted (a Settings search), uses `useListMotion` (`src/components/motion/`); a nested list keeps its own rows |
| A section heading that pins while its section scrolls (sidebar row groups, Settings section groups, a side pane's categories with a note and the session groups beneath them) | `StickyHeading` with `variant` `list`, `group`, `category` or `subcategory` (a nested heading pinned below its category), and `STICKY_HEADING_HEIGHT` for fixed-height headings; the pane measures its category and subcategory headings for the scroller (`src/components/scroll/StickyHeading.tsx`); `SettingsGroup` and the Processes panel use it. The virtualized Git change list's foldable section headings are positioned by the virtualizer (`ChangeSectionHeading`, `src/project-browser/git/changeSectionHeading.tsx`) and marked by `TreeHeader` in `src/primitives/Tree.tsx`. A pinned row or strip that is not a heading (the `DirectoryPicker`'s parent-directory row, the agent strip in `src/settings/accounts/AgentAccountsSection.tsx`) calls `useStickyHeadingFocus` (`src/components/scroll/stickyHeadingFocus.ts`) directly. Its `data-sticky-heading` marker also lets `FadedScroller` (with `stickyHeadingHeight`) and `useStickyScrollFade` apply the shared exit fade automatically: `src/components/scroll/scrollFade.tsx` owns the watch, and its co-located `scrollFade.css`, loaded by `src/style.css`, paints the surface-coloured overlay |
| Test a report page's `pattern` against a value | `checkPattern` (`src/report/page/patternCheck.ts`), which runs in a Web Worker with a time limit |
| A strip of text tabs | the tab wrappers in `src/primitives/Tabs.tsx`, with `fit="content"` on `TabListContainer` and `TabList`, shared by every such strip (`TextTabStrip`, `RegionTabs`, `AgentTabList`, the console launch fields, the project browser); `Tab size="content"` is the tab of these strips, `size="compact"` that of the project browser's Files / Changes tabs in a pane header |
| A horizontal tab indicator in a dialog that moves when the selected panel changes | `useTabIndicatorPosition` (`src/components/tabs/useTabIndicatorPosition.ts`) measures the selected tab within its list. The import result and plugin server editor use it for their fill and underline respectively. |
| The frame of the sidebar's console and focus headers and the archive header | `PANE_HEADER_FRAME_CLASS` (`src/components/panel/paneHeaderFrame.ts`) |
| The content area's `<main>` (the sessions' and every page that takes the area beside the sidebar) | `ContentMain` (`src/components/panel/ContentMain.tsx`), which owns its positioning and the docked sidebar's edge shadow; a page adds layout through `className` |
| A band or row that is itself the control, drawn without a button's look | `BareButton` (`src/primitives/Button.tsx`); a native `<button>` only where neither it nor `Button` can serve, with the reason in a comment |
| A tree row's expand / collapse chevron | `TreeExpandButton` (`src/primitives/Tree.tsx`) |
| A previous / next pager button | `PagerButton` (`src/components/controls/PagerButton.tsx`) |
| A block with a copy button over its top end corner (a report page's code, diff and copyable blocks, a command in Settings) | `CopyBox`, and `CopyCommand` for a command line (`src/components/controls/CopyBox.tsx`), over `ScrollBox` (`src/components/scroll/ScrollBox.tsx`), a box that scrolls sideways instead of wrapping |
| A button that confirms its action by turning to a done state (a tooltip text and glyph change, announced) | `FeedbackButton` with `useDoneFeedback` (`src/components/controls/FeedbackButton.tsx`), as `CopyButton` and `PasteButton` use it |
| Read the clipboard's text on a user's press | `PasteButton` (`src/components/controls/PasteButton.tsx`) over the platform's `clipboard.readText` |
| A block of code shown as text | `CodeBlock`, or `SurfaceCodeBlock` for a wrapping block on its own surface (`src/components/text/CodeBlock.tsx`); a flush `CodeBlock` built on a surface of its own, such as inside a scroller as `DiagnosticBlock` does, puts `CODE_SURFACE_CLASS` (the classes of the secondary `Surface` it sits on) on that surface |
| Open an external address with the platform adapter and shared failure handling | `ExternalLink` (`src/components/text/ExternalLink.tsx`) for application links; `useExternalLinkAction` from the same module for document-owned link markup, and, through its `activate`, for a control that is not an anchor (an icon button) and wants the same open, double-press guard and failure alert |
| Words that say where keyboard shortcuts apply (the desktop app or this browser) | `useShortcutScopeDescription` (`src/components/hooks/useShortcutScopeDescription.ts`), from the platform adapter's `kind`, independently of where sessions run |
| A settings section's lead paragraph and the rows under it | `SettingsLead` and `LeadRows` (`src/settings/SettingsLead.tsx`) |
| A new row, or a block of a section's own, in Settings | `SettingRow` / `SwitchSettingRow` with a `searchId`, or `SettingsSearchBlock` around the block, and its entry in `SETTINGS_SEARCH_INDEX` (`src/settings/settingsSearch.ts`); a group's `SettingsGroup` `title` is a message key; `LeadRows` takes `hidden`. `src/settings/settingsSearch.test.tsx` fails when a row and the index drift apart; what the entry must carry is in `docs/standards/ui-components.md`, "Shared components to reuse" |
| An on/off switch in Settings that saves | `SettingSwitch` or `SwitchSettingRow` (`src/settings/SettingRow.tsx`); the `onChange` may return the save, so the switch ignores presses until it settles; `DaemonSwitchSetting` and `GitSection` return nothing and rely on `useSettingsWrite`'s version guard instead |
| Pin and lock buttons of a session row; its derived state | `PinButton`, `LockButton` and `SessionMarkButtons` (`src/sidebar/MarkButtons.tsx`); `sessionRowModel` (`src/sessions/sessionRowModel.ts`) with the `useSessionRowModel` hook (`src/sidebar/`) |
| Resolve the selected session's focus context for an action or shortcut | `selectedSessionFocusTarget` (`src/sidebar/focus.ts`), shared by `useFocusMode` and session menus; it resolves ownership through `consoleSessionAbove` and checks target availability through `resolveFocus` |
| Let an open menu take an advertised window command | `ActionMenuItem.commandShortcut` (`src/components/menus/menuEntries.ts`) pairs its displayed binding with its matcher; `useWindowShortcut` (`src/shortcuts/`) delegates a matched, consumed command during a modal through `runMenuCommand` (`src/components/menus/menuCommands.ts`). `MenuItems` registers through `registerMenuCommand` and owns the active root menu's eligibility |
| An account's record, login or key among the daemon's lists | `accountRecordOf`, `accountLoginOf`, `loginIsActive` and `accountKey` (`src/accounts/accountRecords.ts`) |
| Retry a focus move across frames until its target exists (with an optional `onGiveUp`), or run after a few frames | `tryEachFrame` and `afterFrames` (`src/components/focus/`) |
| Hand focus back to the surface that opened a dialog once it has closed, where its restore found nothing (the opener gone, disabled or never focused) | `useFocusReturnAfterClose` (`src/components/focus/useFocusReturnAfterClose.ts`) |
| Move focus after a modal closes when react-aria's restore left none, to a control of the modal's subject if one is still there (`target`), else the window's fallback | `focusAfterModalCloses` (`src/components/focus/modalFocus.ts`) |
| A menu with a filter field that narrows its items by typing | `ActionMenu`'s `filter` prop (`src/components/menus/ActionMenu.tsx`), which draws the filtered presentation through `FilteredMenuItems` (`src/components/menus/FilteredMenuItems.tsx`: the field, the items and the no-match line) over the layer's `MenuFilter` (`src/primitives/MenuFilter.tsx`); `onOpened` tells a caller the menu opened. The console-session new-session menu (`src/sidebar/NewSessionMenu.tsx`) is the first user |
| The placeholder of a search field | the shared catalog key `common.search` (`FileFilterField` has no `placeholder` prop) |
| The Git workflow items a setting offers | `GIT_WORKFLOW_ITEMS` and `GIT_WORKFLOW_ITEM_KEYS` (`src/git/gitWorkflow.ts`) |
| A test that mounts a component under the app's providers | `mountHost` (`src/test/mountHost.tsx`) over `testDaemon` (the real store, requests rejected unless the test gives a handler); the container it returns has `render(ui)` to render again under the same host |
| A faked daemon request that fails with a daemon code | `daemonError` (`src/test/daemonError.ts`): a `CodedError` whose message is the catalog's sentence for its code and params, as the store words it |
| Agent availability for a store in a test or a fixture | `availabilityOf(providers, states)` (`src/fixtures/fixtureProviders.ts`), which gives every served agent an entry, `not_determined` unless `states` names another, as the daemon sends one entry per agent |
| A test that depends on time (a fake clock, a timer, a frame, a wait on the real clock, a lazily imported chunk) | `src/test/clock.ts` (`fakeTimers`, whose one teardown drains pending timers and restores the real clock; `fakeTimersKeepingFrames`, `runOutTimers`, `runPendingTimers`, `afterQueuedWork`, `flushPromises`, `waitOnRealClock`) and `settleLazyImport` (`src/test/lazyImport.ts`). Time helpers tied to one area sit beside it: `settleFrames`, `framesAsTimers`, `framesHeld` and `withModality` (`src/components/dialog/dialogTestSupport.ts`), `press`, `tooltipsCooledDown` and `mountForTooltip` (`src/components/hint/tooltipTestSupport.ts`), `firstWriteDelayPassed` (`src/components/announce/statusAnnouncerTestSupport.ts`), `SUBMENU_HOVER_DELAY_MS`, and `openBy`, `filterField`, `typeInFilter`, `pressInFilter` and `holdExitAnimations` for a menu's opening and its filter field (`src/components/menus/menuTestSupport.ts`), `PAST_ANY_RETRY_MS` (`src/terminal/reconnectTestSupport.ts`), and `settle` and `settleInAct` for gallery steps (`src/fixtures/clockTestSupport.ts`) |
| State a test leaves behind for the next one (the error-alert queue, the window preferences held in module memory) | `src/test/setup.ts` empties the alert queue after every jsdom test (`acknowledgeAllAlerts`, `src/test/alertQueue.ts`), through the test-only registry `src/components/alerts/errorAlertsUnderTest.ts`: `errorAlerts.ts` adds its queue to it when evaluated under test, so the setup loads no alert code itself and a test file that never loads the queue pays nothing for it (the reason a production module holds a test line); and shims `getClientRects` (no rects for a disconnected element, one that is or sits in `hidden` or `display: none`, a rect otherwise, as `useListMotion` reads none as a list not rendered); `stubWindow`'s teardown in `src/appTestSupport.tsx` calls `resetAppPreferences` (panel stacks, closed Report panels, the selected console, the theme and accent choices, the chosen item of the Remote devices and Scheduled tasks pages, sidebar and aside visibility), which `localStorage.clear()` alone does not reset |
| A plain on/off application setting in Settings | `DaemonSwitchSetting` (`src/settings/DaemonSwitchSetting.tsx`) over the list in `src/configuration/booleanSettings.ts`; its `detail` follows the description with what depends on more than the setting's value, and is not searched |
| Whether to offer a control whose request field an older daemon of the generation may drop | `offersSetting` (`src/store/settingsOffered.ts`), from `State.unsentSettings`, the settings the daemon left out: a setting it does not send has no control (`DaemonSwitchSetting` and its search entry check it themselves); `offersScriptStep` and `offersCatchUp` tell a scheduled task's script step, automatic archiving and catch-up window by `notify_scheduled_task_condition_not_met`, which came with them; `offersExportProjects` tells the export dialog's choice of projects by `host.export_projects`, the daemon's capability that `export_configuration` reads `projects` |
| A project list narrowed by a keyword and tags (the sidebar's Projects heading, the export dialog's project choice) | `applyProjectFilter` (`src/sidebar/ProjectFilter.tsx`) over the stored `ProjectFilter`, drawn with `ProjectFilterButton` and `ProjectFilterSummary` from the same module |
| Which sessions a queued message may be transferred to | `transferTargets` and `transferableBetween` (`src/sessions/order.ts`), the level rule the daemon's `in_transfer_scope` keeps (one case table, `apps/daemon/testdata/transfer_scope_cases.json`, runs against both) |
| A menu item naming a session by its title and agent (Bind to, Transfer to) | `sessionChoiceItem`, or `sessionItem` for a plain one (`src/components/menus/sessionItem.tsx`) |
| The disabled item of a submenu with nothing to list | `emptyMenuItem(label)` (`src/components/menus/menuEntries.ts`), which every empty submenu goes through, under the empty-data glyph |
| Order projects by name as the project lists do (numbers by value, case and accents alike) | `compareProjectNames` (`src/sessions/order.ts`), which `sortProjectsByStanding` and the export dialog use |
| Content that belongs to one choice of a `RadioGroup` and sits inside the group under it (its narrowing options) | `RadioNested` (`src/primitives/Radio.tsx`), which keeps the group's arrow keys from reaching the content's own controls |
| Controls on a `FlatCard` header band whose ghost hover must show | `FlatCard.Header` (`src/components/card/FlatCard.tsx`) applies `.flat-header-fills` (`src/styles/surfaces.css`), which gives the `--default` fills the hovered control fill, a step off the band |
| A checked write of application settings from a control (the switches, the choice of when to prevent sleep, the Git section) | `useSettingsWrite` (`src/settings/useSettingsWrite.ts`): sends `update_settings` based on the versions the store holds of the paths it changes, and drops a press while the store still holds a path at the version this window last wrote it from; code that is not a component writes through `createSettingsWriter` (`src/store/settingsWrite.ts`), which it wraps |
| The checked-write side of a form dialog for a console, a project or an account | `useCheckedEdit` (`src/components/hooks/useCheckedEdit.ts`) over `baseVersions` and `writeConflict` (`src/errors/writeConflict.ts`): the `base_versions` of the fields the user changed, and putting a field the store moved past back to its current value, announced through `ChangedElsewhereAnnouncer` when the user had edited it |
| Wait for the store to reach a state from code that outlives its component (a checked write that goes on after its field has gone) | `whenState` (`src/store/whenState.ts`) |
| Announce a change made under the user that nothing marks on screen (a form field replaced because it changed elsewhere, a review read again) | `ChangeAnnouncer` (`src/components/announce/ChangeAnnouncer.tsx`) over `AttendedStatusAnnouncer`; `ChangedElsewhereAnnouncer` for replaced fields, naming them |
| Tell a form dialog's user that the whole record they edit changed elsewhere, keeping their edits (a dialog that saves against a revision, not field by field) | `ChangedElsewhere` (`src/components/dialog/ChangedElsewhere.tsx`): the line with Reload, announced, shown while the dialog holds Save; the connector editor and the rules dialog use it. Not `ChangedElsewhereAnnouncer` (`src/components/announce/`), which only speaks that fields the store replaced under a `useCheckedEdit` form changed |
| An xterm terminal view | `useTerminalController` and `useTerminalReconnect`, with `TerminalSurface`, `TerminalCover` and `TerminalNoticeBar` (`compact` for a one-line notice) in its `TerminalNoticeSlot` (`edge="top"` over the first rows) (`src/terminal/`), shared by the session pane and shell terminals |
| The loading line of a panel | `LoadingState` (`src/components/panel/LoadingState.tsx`), which draws its indicator with `Spinner` |
| A failure's status mark with its Try again | `RetryStatusMark` (`src/components/status/RetryStatusMark.tsx`) |
| Read something again now and then: pace, a pause while the document is hidden with a catch-up on return, reads the caller sends itself | `usePoll` (`src/components/hooks/usePoll.ts`), on `startPolling`; the browser's lists poll at `AUTO_REFRESH_MS` (`src/project-browser/autoRefresh.ts`) |
| Run window-wide checks on a fixed schedule even while the document is hidden | `startPeriodicSweep` (`src/components/hooks/periodicSweep.ts`), for the Git status and desktop update sweeps |
| Ask the daemon for what a view shows and keep only the latest answer, scoped to what it is for, with the failure sorted out and a resend on reconnect | `useLatestRequest` (`src/components/hooks/useLatestRequest.ts`), as the project browser's lists and readers and the dialogs' lookups (`src/dialogs/`) do; the `current` predicate its `request` receives lets a request made of several sent one after another stop once its answer would not be taken |
| Read a live image larger than the daemon's whole-read budget | `readLargeImage` (`src/viewer/largeImage.ts`), called by the file readers (`useFileReader.ts`, `usePathLinkReader.ts` in `src/project-browser/files/`) after a whole read is refused for size (`fileTooLarge`); its parts go through the viewer slot (`BROWSE_SLOTS`) |
| Send a browse request | through a lane or a slot in `src/browse/budget.ts` (`listingLane`, `listLane`, `documentImageLane`, `droppedImageLane`, `BROWSE_SLOTS`), whose shares `budget.test.ts` keeps within the daemon's bound |
| Treat a failed browse request | `browseFailure` and `projectBrowseFailure` (`src/browse/failure.ts`) |
| Open a dialog from a control outside its window | `createLauncher` (`src/components/hooks/createLauncher.ts`) |
| Open an App-level dialog (a `RequestedDialog`) from a control inside another dialog, so the dialog's lifetime is the window's and not the opener's | `openDialogFromAnywhere` (`src/dialogs/dialogLauncher.ts`), registered in `App.tsx` through `createLauncher`, as Settings → Configuration → Import does |
| Follow changes to the extension library (packages, marketplaces, one package's rules) | `Daemon.onExtensionChange` (`src/store/connection.ts`), which delivers the broadcast `extension_list`, `extension_marketplace_list`, `extension_rules` and `connector_sign_in_ended` events through `createExtensionListeners` (`src/store/extensionListeners.ts`); the library is not in the store, so what shows it lists it at mount and after every `snapshot` and keeps it by these (`src/settings/extensions/useExtensionLibrary.ts`); the fixture daemon implements it too |
| Follow a running configuration import | `Daemon.onImportProgress` (`src/store/connection.ts`), which delivers the `configuration_import_progress` events of one import (named by the `import_id` the request sent) to its listener outside the store and reducer, through `createImportProgressListeners` (`src/store/importProgressListeners.ts`); the fixture daemon implements it too |
| A dialog whose work cannot be left while it runs | `Dialog`'s `busy` prop (`src/components/dialog/Dialog.tsx`), which sets `Modal`'s `busy` (`src/primitives/Modal.tsx`): Escape and an outside click are ignored, and every control in the dialog is disabled but a `pending` `Button`, which takes the focus from a control that busy disables and gives it back to the control it was taken from when the request is over (`useFocusLeavingWhenBusy`, `src/components/dialog/useFocusLeavingWhenBusy.ts`). The wrappers read the state through `useDisabled` (`src/primitives/busy.ts`), and code that draws a control of its own (a link) reads `useBusy` |
| A wait indicator other than a refresh (a session status that is starting, switching account or reconnecting, a pane, terminal cover, list, row, field, menu or select that is loading, a reconnecting mark, a pending button) | the layer's `Spinner` (`src/primitives/Spinner.tsx`), the one glyph for it; `eslint.config.mjs` rejects a lucide `Loader*` import, and its colour is in `docs/standards/ui.md`, "Icon vocabulary". `Button` (while `pending`, which also sets `aria-busy`) draws it too |
| Load a component lazily, with a way to load it again after a failed import | `retryableLazy` (`src/components/hooks/retryableLazy.ts`) |
| Observe visible Suspense content before a capture | `observeLazyReadiness` and `trackSuspenseFallback` (`src/components/hooks/lazyReadiness.tsx`); the gallery frame enables observation, while production hosts leave it disabled |
| Poll a daemon answer that is shown or counted (process trees, the global process counts), publishing only a changed one | `usePolled` (`src/components/hooks/usePoll.ts`), under `useProcessTrees` and `useAllProcesses` at the paces in `src/process/processPolling.ts` |
| A badge on the corner of a control that comes and goes | `BadgedControl` (`src/primitives/Badge.tsx`), which `ChromeButton`'s `badge` prop and `ActionMenu`'s `badge` prop (`src/components/menus/ActionMenu.tsx`) share |
| The tick across a quota bar marking its window's time left until the reset | `TimeLeftTick` (`src/quota/TimeLeftTick.tsx`), passed as the `trackOverlay` of the layer's `Meter`, which places a decoration of the caller's over the track and hides it from assistive technology |
| A count in a row, or on a rail control | `CountBadge` (`src/components/status/CountBadge.tsx`), reusing `StatusBadge`, in a row; `RailCountBadge` (`src/shell/RailCountBadge.tsx`) through `ChromeButton`'s `badge` prop on a rail control, and inside `ConsoleAvatarBadge` (`src/shell/ConsoleAvatarBadge.tsx`) on a console avatar |
| A rail entry whose button opens a popover panel | `RailPanelEntry` (`src/shell/RailPanelEntry.tsx`), which wires the popover; the status marks and Details popovers the panel opens are tagged with `PopoverOwnerContext` (`src/components/hint/popoverOwner.ts`) and asked about through `nestedPopovers` (`src/shell/nestedPopover.ts`), and `CloseWhenCovered` (`src/shell/`) closes the panel under another modal |
| Put a panel of the aside's owner (a project, a console session, or a console) on screen | `showPanel` from `useProjectPanels` (`src/app/`); a jump from the global process list is `useProcessJump` |
| Send focus into a panel the user opened deliberately | `landInPanel` (`src/panels/panelLanding.ts`), as `useFloatingPanel` and `useProcessJump` do |
| Queue best-effort pushes to the native shell in order | `useSerialPush` (`src/components/hooks/useSerialPush.ts`) in a component, `createSerialQueue` (`src/components/hooks/serialQueue.ts`) outside one |
| A setting the desktop shell must know before the page loads | `createShellPreference` (`src/lifecycle/shellSettings.ts`) |
| A setting the client keeps for itself, one value per window's daemon | `createPersistedPreference` (`src/preferences/persistedPreference.ts`) with a key in `PREFERENCE_KEYS` and `CLIENT_SETTING_SCOPE` (`LAYOUT_SCOPE` for a window's layout; the default application scope only for what every window shares) |
| A quiet status (a count) at the start of a dialog's footer, before its buttons | `Dialog`'s `footerStart` prop (`src/components/dialog/Dialog.tsx`), as the memory dialog's entry count uses it; not for controls |
| Browse directories in a picker | `useDirectoryBrowse` (`src/components/dialog/DirectoryPicker.tsx`), which routes local desktop browsing through the platform's `directoryPicker` capability (the choice of a zip archive is its `archivePicker` and of any one file its `filePicker`, the local daemon's window alone) and otherwise uses the daemon-backed `DirectoryPicker`; the local daemon's window is `useDaemonHostIsThisMachine` |
| Offer what the daemon opens on its host (the file manager, a file's default application, the system terminal, a native picker) | `useDaemonHostIsThisMachine` (`src/components/host/useDaemonHostIsThisMachine.ts`), the one gate for them; `Daemon.isLocal` alone is not it |
| Delete options of a dialog that deletes sessions | `useSessionDeletionOptions` (`src/dialogs/`) |
| A provider's name, install page or configuration directory; the file and folder names that detect it | `providerLabel`, `providerShortName`, `providerInstallUrl`, `providerConfigDir`, `detectionMarkers` (`src/agents/providers.ts`) over `useProviders()` |
| A provider's setting in Settings; its copy | `AgentProviderSettings` (`src/settings/accounts/AgentProviderSettings.tsx`) over the served `ProviderInfo.settings`; copy keys by `settingMessageKey` (`src/agents/providers.ts`), messages in the provider's module |
| A provider setting's copy and help text, wherever the setting is shown | `useSettingCopy`, `settingText` and `SettingHelp` (`src/settings/accounts/providerSettingCopy.tsx`) |
| A launch level's compatibility switches (rows, or one cell of a matrix) | `AgentCompatibilityField` and `CompatibilityPicker` (`src/dialogs/AgentCompatibilityField.tsx`) over `compatibilitySettings` and the diff helpers of `src/agents/launchCompatibility.ts`; no per-switch UI code |
| A select field, including a branch picker | `OptionSelect` (`src/components/form/OptionSelect.tsx`) owns the field and its option list, including virtualization; feature adapters supply the values and their presentation |
| A choice between following the parent, On and Off | `FollowSwitchSelect` (`src/components/form/FollowSwitchSelect.tsx`), as the Git workflow field and the compatibility pickers use it |
| A provider's name set apart in a sentence | `ProviderName` (`src/components/text/ProviderName.tsx`) |
| How to sign an account in for a provider that has no login flow (its own `signInHint`, else a generic sentence) | `SignInHint` (`src/components/text/SignInHint.tsx`) with `accountConfigDir` (`src/accounts/accountDir.ts`) for the directory; `AccountSignInHelp` in Settings, and `useSignInHintOf` (`src/components/alerts/ErrorGuidance.tsx`) for an `account_not_signed_in` alert |
| A provider's mark and colour | `providerMark`, `providerColour` (`src/providers/registry.ts`); `AgentIcon` (`src/components/icons/`) draws the mark, `providerFillVars` (`src/quota/providerFill.ts`) paints a quota bar |
| Which accounts a quota list shows | `listedQuotaAccounts` (`src/quota/quotaListing.ts`) |
| The tags offered to a tag field (projects and agents) | `tagVocabulary` (`src/components/form/tagVocabulary.ts`) with `TagsInput` |
| Platform capabilities (native menu, menu bar icon visibility, showing the daemon's keep-awake hold on the menu bar icon, launch at login, updater, clipboard, directory, archive and file pickers, permissions, the paths of files dragged in from the system) | the `PlatformAdapter` through `src/platform/` |
| Follow the user leaving the window and coming back (whether the window has focus, a change of it, a return to it, a loss of it) | `windowHasFocus`, `subscribeWindowFocus`, `onWindowFocusReturn` and `onWindowFocusLoss` (`src/components/hooks/windowFocus.ts`), which follow the webview's own window `focus` and `blur` and `document.hasFocus()` in the desktop app as in a browser; they arrive only because `src/input/focusGuard.ts` swallows window-targeted focus events solely between a press's mousedown and the tick after the next frame, then replays a swallowed change. Users of the return: `usePoll`, `useMacosPermissionsRead`, `useNotificationPermission`, `useLaunchAtLogin`, `ImportConfigurationDialog`, `terminal/TerminalController.ts`; of the loss: `useQuickCreateModifier`, `tabDrag`, `AgentTabList`, `accountDrag`, `useNavigationHistory`; `useWindowAttended` uses the subscription and `windowHasFocus`, which `terminal/TerminalController.ts` also asks before it activates its terminal |
| A behaviour or a word that differs by operating system | on the client's machine, `PlatformAdapter.host` (`HostFacts`, `src/platform/host.ts`), read with `usePlatform()` or `useHost()` (`readHost()` for startup code with no adapter); on the daemon's machine (its paths, its Trash), `snapshot.host` in the store (`useHostPaths()`, the daemon's words in `platformTerms.ts`) |
| The daemon's view of each agent's CLI version and update, and which updates this window started | `agentCliStatuses` and `cliUpdatesStartedHere` of the store state (`src/store/state.ts`; `trackAgentCliUpdate` in `src/store/actions.ts`); the Version dialog and `AgentCliUpdateAlerts` read them |
| Hand focus back to an agent tab's actions button | `tabActionsTrigger` (`src/components/tabs/AgentTabList.tsx`) |
| Read the store | the barrel `src/store/index.ts` (`useDaemon`, `useDaemonStore`, `useDaemonStoreEqual`, session hooks) |
| The provider tree around `App` in a new host of the app | `AppRoot` (`src/AppRoot.tsx`), as `main.tsx`, the gallery frame and the website preview use it |
| A form that holds changes not saved yet, and an action that leaves it (another item, the rail, Back and Forward, a session or console opened, quitting) | `useUnsavedChanges` (`src/components/dialog/UnsavedChanges.tsx`) in the form to declare it, and `useLeaveGuard` around the action that leaves, both over the window's `unsavedChangesGuard` (`src/components/dialog/unsavedChangesGuard.ts`), which asks once, "Discard changes", and runs the action on Discard; `useNavigationHistory`'s `confirm` and `useAppExit` take it for Back and Forward and for quitting. Only the two page forms use it; modal form dialogs are not guarded |
| Which fields of a page form show their message (edited and left, or after a Save pressed on something invalid) | `useValidationMarks` and `useFocusFirstInvalid` (`src/components/form/useValidationMarks.ts`) |
| Buttons under a field that fill it another way than typing (choose a folder, choose a file) | `FieldActions` (`src/components/form/FieldActions.tsx`), small secondary buttons with an icon each, wrapping when the width runs out |
| Select all and Deselect all with the count chosen, over a list of checkboxes | `SelectionSummary` (`src/components/form/SelectionSummary.tsx`), the header row's toggle and count, as the export's project picker and the import dialog use it |
| A note line marked by the circled `i` | `ToneLine` (`src/components/text/ToneLine.tsx`) |
| Move focus to a subject when it appears (its `preventScroll` for one that appears while its dialog still changes size) | `useFocusWhenShown` (`src/components/dialog/dialogHooks.ts`) |
| An address in a sentence that the user presses to choose another of this computer's names and addresses or to type one | `AddressToken` with `useAddressChoice` and `AddressChoiceDialog` (`src/settings/AddressToken.tsx`), as the SSH forward command and the connection details both use it |
| A time of day, a date or a date and time in a form | `TimeOfDayInput` and `DateTimeInput` (`src/components/form/`) over `TimeField`, `DatePicker` and `SegmentedInput` (`src/primitives/`; the values are plain `HH:MM`, `YYYY-MM-DD` and `YYYY-MM-DDTHH:MM` strings, `dateText.ts` the conversions). The browser's native date and time pickers are not used: `TextField` takes only the types text and password |
| The card a page form's controls sit on | `FormCard` (`src/components/card/FormCard.tsx`) |
| The text of a failure the daemon reported inside a result (as a run's failed start) | `useFailureNode` (`src/components/alerts/failureNode.ts`) |
| A session's title as a link in a sentence | `InlineSessionLink` (`src/components/text/InlineSessionLink.tsx`) |
| Wait for the open connection's snapshot before reading what it lists | `useConnectionSnapshot` (`src/components/hooks/useConnectionSnapshot.ts`), as `useInterfaceLanguage` and the scheduled tasks' listing do |
| The F6 region of the Scheduled tasks page | `TASKS_REGION` (`src/components/focus/regionFocus.ts`), which `data-region` carries and `useRegionCycle` and `useTerminalFocus` read |
| Data for the gallery, the website preview and application tests | `src/fixtures/` (builders, `snapshotState`, `createFixtureDaemon`) |
