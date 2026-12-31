# iOS app structure (`apps/ios/`)

`@octoboard/ios`: the native iOS client, a SwiftUI app for iPhone and iPad (iOS 18 and later). Like every other client
it holds no agent, project or session data of its own and talks to a remote `octoboardd` only over the protocol in
[`apps/daemon/PROTOCOL.md`](../../apps/daemon/PROTOCOL.md). [`apps/ios/README.md`](../../apps/ios/README.md) holds what a
developer needs to build, run and test it. The [iOS UI standards](../standards/ios-ui.md) govern native views.

Paths in this doc that do not start with `apps/`, `packages/` or `scripts/` are relative to `apps/ios/`.

## How the project is built

- **The Xcode project is generated, not committed.** `project.yml` is the XcodeGen manifest; `Octoboard.xcodeproj` is
  gitignored, so a manifest change reviews and merges as text. `pnpm --filter @octoboard/ios generate`
  (`scripts/generate.mjs`) writes everything the manifest names that is not committed, then the project; the build and
  test scripts run it first.
- **Generated inputs live in `Generated/`, also gitignored**, so they cannot be edited by hand or go stale in the
  repository: the application name (`identity.yml`), the shared strings (`Resources/Shared.xcstrings`) with what the
  app needs to fill and word them (`Resources/SharedArguments.json`, `PluralMessages.json`, `HostWords.json` and
  `DaemonCodes.json`, see "Strings"), the brand assets (`Resources/Brand.xcassets`, the session status glyphs' images and
  colours among them) with `Resources/StatusGlyphs.json`, how each status's glyph is layered and moved (see "Brand"), the ids of the agent marks and
  agent colours (`Sources/Brand.generated.swift`) and the links, license and copyright About shows (`Sources/AppConfig.generated.swift`,
  from `config/app.json`).
- **Two kinds of generated Swift are committed**, since the package's tests and the host build read them without the
  app: the wire types (`OctoboardProtocol/*.generated.swift`, "Wire types") and the viewer's copies of the desktop's
  code palettes, diff fills and image types (`scripts/code-theme.mjs`,
  `pnpm --filter @octoboard/ios generate:code-theme`): `OctoboardFeatures/Rendering/CodeTheme.generated.swift` (the roles
  the highlighter colours, on the GitHub high-contrast palettes of `viewer/code/codeTheme.ts`, and the diff's fills and
  changed-word ink) and `OctoboardClient/Viewer/ImageTypes.generated.swift` (the image types a file name says it holds,
  from `viewer/content.ts`). `scripts/code-theme.test.mjs` fails when they differ from what the desktop's sources
  generate.
- **The application name comes from `config/app.json`** through `Generated/identity.yml` (`OCTOBOARD_APP_NAME`), which
  sets the product name and the bundle's display name; the app reads it back from the bundle (`App/AppIdentity.swift`).
  The bundle identifier is `dev.octoboard.ios`.
- **The app has one window.** Its screens share one `AppModel`, where a `TerminalStream` draws into one engine and
  `AppLock` follows one scene, so a second window would take the terminal and the lock from the first. `App/Info.plist`
  sets `UIApplicationSupportsMultipleScenes` to false, and the build merges the `INFOPLIST_KEY_…` settings of
  `project.yml` into it. `INFOPLIST_KEY_UIApplicationSceneManifest_Generation` must stay unset: it always writes true,
  over the file's value. The window still resizes (Split View, Stage Manager) and rotates, so `UIRequiresFullScreen`
  stays unset too. `scripts/info-plist.test.mjs` checks the sources and `AppTests/InfoPlistTests.swift` the built app.
- **Signing is local.** `project.yml` includes `project.local.yml`, gitignored and copied from
  `project.local.example.yml` by the first `generate`; it holds the developer's `DEVELOPMENT_TEAM`. A simulator build
  needs nothing in it.
- **The package scripts that build or test wait for the machine-wide heavy-step slot** (`scripts/verify/heavy.mjs`), as
  the Rust and UI test scripts do. `scripts/toolchain.mjs` checks for Xcode, swift-format and XcodeGen first and names
  each missing one with how to install it; anything but macOS is refused.

## Strings

- **String Catalogs, English as the source language, in the desktop window's 17 languages** (Apple's identifiers,
  `zh-Hans` and `zh-Hant` for the UI's `zh-CN` and `zh-TW`):
  - `Generated/Resources/Shared.xcstrings` (table `Shared`): the strings the app shares with the desktop window,
    generated from the UI's catalogs (`packages/ui/src/i18n/catalog.ts`, loaded through Vite's `runnerImport`, so the
    UI's TypeScript modules are read exactly as its bundler reads them) for the keys `Localization/shared-keys.json`
    names and each built-in provider's label (`provider.<id>.label`). A language whose UI catalog lacks a message is
    left out of the entry and falls back to English, as in the UI.
  - `App/Localizable.xcstrings` (the default table): the strings only the app has, written and translated here into
    the same languages, following the UI's copy rules.
  - `App/EmptyStates.xcstrings`: iOS-specific empty-state descriptions read by `Localizer.emptyMessage`.
  - `App/InfoPlist.xcstrings`: the Info.plist's purpose strings (the camera's, Face ID's for the app lock, and the local
    network's for connecting to a device there), in the same languages, and the launch screen's name (see "Brand").
- **`scripts/shared-strings.mjs` is the one place that converts the UI's message format.** The application's and the
  products' names (`{appName}`, `{git}`, each provider's brand names) are filled at generation; every other `{name}`
  becomes a positional `%N$@`, numbered by first appearance in the English message (the entry's comment lists them); a
  plural message becomes a substitution on `count` (`%#@count@`, an integer), with each language's own categories.
  `{osName}` and the words that name the daemon host's Trash or settings app are filled by the app when it shows the
  message (see "Strings", host words); another platform word an English message has stays an argument. A vocabulary word a translation asks for where English does not (`{appWindow}`, `{configure}`,
  `{click}`, `{notificationsPane}` and their forms, `VOCABULARY_PARAM_NAMES` in the UI's `i18n/platformTerms.ts`) is
  filled at generation with its macOS wording, the system closest to Apple's other platforms. The language
  tags are mapped by the desktop scripts' `appleLocalization` (`apps/desktop/scripts/native-localizations.mjs`).
- A key made at run time is looked up with `Bundle.main.localizedString(forKey:value:table:)`, not
  `LocalizedStringKey`, whose interpolation would turn the variable part into an argument of the key.
- **The screens show the app's local language** (`ClientSettings.language`, the system's when unset).
  `DevicesRoot` sets the locale and layout direction from it for all tabs. `OctoboardFeatures/Localizer.swift` looks up
  strings in that localization of the bundle (English for a string a language lacks). Device screens, sheets and
  errors add the device's host and provider metadata to the same language. Screens take their strings from the
  `localizer` environment value (`shared(_:)`, `app(_:)`) and show them with `Text(verbatim:)`.
- `Localizer` takes `String` arguments for `%N$@` and an `Int` for a plural message's count (`%#@count@`), whose CLDR
  form for the language shown comes from the String Catalog; a plural message whose English text does not show the
  count takes it as its last argument. Counts use the desktop window's plural messages, never a workaround string.
- **Values held by name are placed with generated lists**, since the String Catalog keeps only positions:
  `Generated/Resources/SharedArguments.json` names each shared message's arguments in order and
  `PluralMessages.json` lists the messages whose count picks a form. `Localizer.shared(_:named:)` (a login question's
  `params`, a daemon failure's) fills a message from them; a value the message names but the caller lacks stays as its
  `{name}`, as the desktop's `format` leaves it.
- **Values that can carry left-to-right content are isolated** where they are substituted into a sentence
  (`Localizer.isolated`, and `isolatedList` for a list of them, joined as the language joins a list through
  `ListWording` in `OctoboardClient/`, the one place the app joins names for a sentence), as the desktop window's
  `isolate()` does; a string that is matched, sorted or searched is never isolated.
- **Sizes are written by `Localizer.size`**, the app's copy of the desktop window's `formatFileSize`, and every count
  badge's count by `Localizer.countBadge` ("99+" past 99, as the desktop's `RailCountBadge`).
- **The daemon host's words are filled by the app at run time.** `Generated/Resources/HostWords.json` holds, per
  language, the text of `{osName}` and of the Trash and settings app words in each form a language asks for, for every
  value the daemon can announce, with the host fact (`HostInfo`: operating system, trash, settings) each is read from;
  `Localizer.hostWord` picks the text from what the connected daemon announced, macOS's where it announced none or a
  value this build does not know.
- Host-side actions (the system terminal, the agent's own app, a file manager, a default application) are not offered.
  Per-provider wording the UI keeps in a provider's module is not generated beyond the keys `shared-keys.json` names
  (each provider's label, and the per-provider keys its `patterns` match, `*` standing for one key segment, such as
  `provider.*.setting.*.heading`, so a new provider needs no edit there). In a provider's own message
  (`provider.<id>.<name>`) the generator fills `{agent}` with the provider's name and the literal references the
  provider's module gives that message (a file name), as the desktop window's `ProviderMessage` does. Setting
  descriptions also use the setting’s own `settingReferences` when generating the help text.
- **The whole `daemon.*` catalog is shared** (the `daemon.*`, `daemon.*.*` and `daemon.*.*.*` patterns of
  `shared-keys.json`), so a daemon failure is worded in the language shown; so is the whole `settings.extensions.*`
  catalog (its four patterns, a key of up to six segments), used by extension requests and client models, every remedy
  (`error.recovery.*`) and every provider's own remedy (`provider.*.*.remedy`, its module's `recoveryReferences` filled
  at generation). What the desktop's `errors/codes.ts` decides per code that is not in the messages reaches the app as
  data in `Generated/Resources/DaemonCodes.json`, one record per code that needs any (`DaemonCodeRecord`,
  `OctoboardClient/DaemonWording.swift`): the choice of the message variant (`daemon.<code>.<variant>`) as a decision
  tree over the params' classes and the host's operating system, derived by running the code's `variantOf` over every
  combination that tells its branches apart (`scripts/variant-rules.mjs`, so the app holds no copy of a rule); the
  params that name an account (the default one shown by its localized name) and those that hold a record's id; whether
  the code nests another failure (and shows that failure's remedy as its own), has a remedy line (`.recovery`), is
  worded by its summary beside its details (`detailsApart`) or the system's text, is a failure notice, or has an alert title
  (`.alertTitle`) or a label for the text the user wrote (`.detailLabel`); and what the desktop's `classifyError` reads
  of it: the remedy its alert gives (`recovery`), whether it states only its cause (`causeOnly`), is a notice to
  acknowledge (`acknowledgedNotice`, or `acknowledgedVariants` for a code that is one in some variants only, read
  together by `DaemonCodeRecord.isAcknowledged`, the desktop's `isAcknowledgedNotice`) or names a path its host no longer has (`hostPathGone`). The fixed words a code's message takes (`uiParams`: `PATH`,
  `Enter`, an example) are filled at generation from the same record.
- **Push diagnostics** follow the project menu’s `ProjectGit.push` request through `DeviceClient.report` and
  the ordinary `ErrorCenter` queue. For nonblank `params.detail` with both `detailBlock` and `detailFromEnd`,
  `ErrorAlert` offers Error details in the system alert. It keeps the failure queued while `CommandFailureSheet`
  displays the log. Closing the sheet restores the alert. `CommandLogPosition` tracks both scroll axes for that
  failure’s ID. Only acknowledging the alert advances the queue.
- **Wording order** (`DaemonWording.keys` in `OctoboardClient/`, run by `Localizer.message` in
  `OctoboardFeatures/DaemonErrorWording.swift`): the variant the rule chooses, else the code's message, else its
  `.summary`, else the daemon's English `message`; a key whose message names a value the failure lacks is passed over
  for the next. Where a screen shows a remedy line and the system's text apart (`Localizer.summary`, `daemonLine`,
  `DaemonWording.remedy`), the summary comes first and the remedy is a line of its own, as the desktop's
  `richMessageCode` does. A failure the app has no words for (`DaemonWording.isUncatalogued`, the desktop's
  `isUncataloguedFailure`: no message for the variant its rule chooses or for its code, or a code whose only words are
  the system's, `internal_error` and `unexpected_error`; the codes the app raises itself with a message already in the
  language shown, `appWordedCodes`, excepted) is worded by the desktop's generic sentence
  (`DaemonWording.uncataloguedSummaryKey`), by how it is classified: the cause the system's text names, a full disk or
  a denied access, read as the desktop's `environmentRecovery` reads a daemon failure, "Something unexpected went
  wrong." for an unexpected one, else that the operation did not complete. A nested failure
  of that kind, and a trust reason with no `daemon.trust_reason.<code>`, fill the sentence's reason the same way, whole
  and in a summary. The daemon's English text then goes only to its details (`Localizer.unwordedText`), on each
  surface where its desktop counterpart shows Details, as a line of its own, left to right, monospaced and selectable
  (`FailureDetailLine`). A pane or a form keeps it behind an Error details disclosure (`FailureDetails`), as
  `docs/standards/ui.md` keeps raw text out of sight; the system alert, which holds no disclosure, puts it
  as its last line. That is the error alert and every dialog's failure alert (`Localizer.alertText`, through
  `DialogFailure`'s `.daemon` content), where it comes after the sentence, the guidance the desktop's alert body adds
  (`Localizer.guidance`, see "Recovery guidance" below) and the device. The account switch's failure alert
  (`DialogFailure`'s `.accountSwitch` content,
  `Localizer.accountSwitchFailureText`) says, after the count and the account, that they stay on their current account,
  lists each session with its short reason (its summary, or "Failed unexpectedly." for an unexpected failure it has no
  words for), says each remedy once (`Localizer.accountSwitchRemedies`: a code's own remedy line once for the code, then
  the others' remedies, saving an older item set aside first), adds the guidance to report and Report issue where one
  of them is unexpected, and ends with each session's raw text under the session's name. Behind
  Error details are the panes and forms whose desktop counterpart is a `PaneFailure`, `FailureAlert`, `FailureBody`,
  `FailureReason`, `DetailsDisclosure`, a status mark holding a diagnostic (an agent CLI's problem) or a retry status
  mark: a list that failed to load (the Files and Git panes through `Localizer.failureDetail(BrowseFailure)`, a change
  that could not be read, the processes panel), a failed lookup or detection, the models a launch could not list, the
  handoff dialog's branch check, and the viewer's failure. The bare line stays where it already sits behind a
  disclosure or in a popover: an interaction card's failed answer, behind its Details, a failure mark's popover (whose
  browse failure takes the same `failureDetail`, and whose mark beside a local MCP server that failed to start holds
  only what the server said), a failed run's Details and a session warning's entry in the banner's list. Where the
  desktop says the failure inside a sentence of its own or on a status line (a toast or system notification), the app
  shows the generic sentence alone (`Localizer.message`, `failureSentence`). A standing notice of
  a code the app has no words for stays its English text, as the desktop's banner shows it. A failure nesting a
  timed-out shell environment capture says, as its reason, the command that did not finish and the likely cause, and in
  a summary the cause alone (the desktop's `timedOutSnapshotReason`). A failure is worded in the language and with the
  host of the device it came from, and names a quota window by that device's agents (`Localizer.providers`), a run's
  notification included (`RunNotice`).
- **Recovery guidance** (`ErrorClassifier` in `OctoboardClient/ErrorClassification.swift`, the desktop's
  `classifyError`, `additionalRecovery` and `namedSystemCause` ported with their special cases): a failure is
  actionable, with the remedy its alert gives (a name of the desktop's `ErrorRecovery`), or unexpected. It reads the
  code's record (`recovery`, `causeOnly`, `acknowledgedNotice`), the cause the system's text names
  (`SystemFailureCause(daemon:)`) and the failure a nesting code carries; a failure with no remedy is unexpected
  whatever its code. An alert (`Localizer.guidance`, as the desktop's `ErrorAlertBody`) adds after the sentence the
  remedy's words (`Localizer.recoveryText`: `error.recovery.<recovery>`, or a provider's own remedy, with the controls
  and literals it names filled as the desktop's `recoveryParams` fills them), unless the sentence already carries the
  code's remedy line (`DaemonWording.remedy`) or the remedy is `none`; a provider's own way to log in stands in for the
  advice to log in (`SignInHint`). It adds the remedy that goes with the failure's own as well (what a handoff that
  failed after the work moved left behind), and, for a failure that states only its cause, the cause the system's text
  names after its sentence, there and wherever the desktop draws a failure's sentence through its `DaemonErrorMessage`
  (`Localizer.sentence` and `failureSentence`: the alerts, toasts and notices of a failure, inline failure lines, the
  account switch's row for the session, a standing notice's nested failure). Where
  the desktop words a failure with `daemonMessage` instead, the app leaves the cause out too: a queued message's failure
  mark, a standing notice's own line or a scheduled run's notification. An unexpected
  failure is titled "Unexpected error" and asks to be reported instead. A surface names a remedy for its failure where
  the desktop's counterpart does (`ErrorClassifier.appDataRecovery` for a write to the application's own data, such as a
  change to an account's disabled state, and `modelChangeRecovery` for Change model), carried with the failure
  (`PresentedError.recovery`, `DialogFailure.recovery`) into its classification, guidance and Report issue;
  `hostPathRecovery` and `pathLinkRecovery` are ported too, though no surface of the app opens a path. The code a
  message is worded under takes the desktop's own cases (`DaemonWording.messageCode`: a project folder offered for the
  trash again, a shell-environment timeout refusing a request). Download Git opens an external page
  (`ErrorRemedy`, `LinkRemedy`). For account failures, the alert names where to configure the agents and accounts on the
  connected computer. A provider’s own sign-in instructions still take precedence. Dialog alerts keep editable input.
  Acknowledging the result of a completed operation closes its dialog when `DialogFailure.closesDialog` is set. Only an
  alert's buttons acknowledge its failure, so an alert that disappears hands its queue up through `SheetPresence`.
  The ports are held to the desktop's modules by case tables
  (`scripts/error-classification-cases.json`, `scripts/issue-report-cases.json`), generated by running curated failures
  and texts, every code of the desktop's `CODES` among them, through the desktop's functions (`scripts/error-cases.mjs`;
  write them again with `pnpm --filter @octoboard/ios generate:error-cases`). A Node test holds the committed tables to
  a fresh run, and Swift tests hold the app's ports to them (`ErrorClassificationCaseTests`, `IssueReportCaseTests`).
  The issue report's table also pins each cleaning pattern of both sides, which a run keeps as committed: a pattern
  changed on one side is ported and pinned again by hand.
- **Report issue** (`IssueReport` in `OctoboardClient/IssueReport.swift` and `IssueReportCleaning.swift`, the
  desktop's `issueReportUrl` and `sanitizeReportText` ported; `Localizer.issueReportURL`) opens the Issue page
  prefilled as the desktop's does: a title naming the first unexpected failure's code (the first line of its raw text
  for `internal_error` and `unexpected_error`), and a body with what happened, the environment (the app's version, the
  daemon's release, `Platform: iOS app`, the system's version, the daemon host's operating system, the interface
  language's tag) and each failure's kind, code and parameter names, with an unexpected failure's raw text
  (`Localizer.rawFailureText`, the desktop's) in a code block. Paths, the home directory, URLs, email
  and IP addresses, secrets, identifiers and the names of the device's records (`IssueReport.recordNames`) are
  replaced by placeholders first, and the raw text is cut to keep the address within what GitHub accepts. The
  desktop's pointer to its log files is left out, the logs being on the daemon's machine. The patterns are the
  desktop's, with JavaScript's ASCII `\w`, `\d` and `\b` spelled out for ICU. The bare address stands where the
  prefilled one cannot be built.

## Wire types

- **The app's wire types are generated from the protocol's JSON Schema** (`contracts/protocol/`, which a daemon test
  renders from the daemon's Rust types) by `scripts/protocol-bindings.mjs`
  (`pnpm --filter @octoboard/ios generate:protocol`) into `OctoboardProtocol`'s `*.generated.swift`: one namespace per
  schema file (`ControlInput`, `ControlOutput`, `TerminalInput`, `TerminalOutput`), since a type both sides send can
  differ between them, and `ProtocolGeneration.current`, the generation a daemon's `hello` must state. The files are
  committed and never edited; `scripts/protocol-bindings.test.mjs` fails when they no longer match the schema, so a
  schema change (from `main`) is followed by running the generator. The pre-commit formatter and the Swift lint leave
  `*.generated.swift` as written.
- **They follow "What every client implements" in `apps/daemon/PROTOCOL.md`:**
  - a field left out of `required` that allows `null` is a `Tristate` (`.absent`, `.null`, `.value`), in requests and
    records alike; a field that may be left out is an optional; a required nullable one an optional written as `null`;
    a `null` value in a map clears that key (`[String: T?]`);
  - every set of strings is an enum with an `unrecognized(String)` case, and every union of objects told apart by a
    constant (`type`, `kind`) an enum with an `unrecognized(String)` case, so a value or event a newer daemon of the same
    generation sends decodes; the app shows such a value neutrally (or by the fallback the protocol states) and never
    acts on it, and ignores such an event; unknown fields are ignored;
  - a union of values (a string, an object and so on, such as a login answer) is an enum with one case per alternative:
    a kind alone among the alternatives keeps its plain name (`.string`, `.object`), objects of the same kind are named
    by the required key only each has (`.secretText`, `.choice`, their types `<Union>SecretText`), and the generator
    stops, naming the union, on alternatives it cannot tell apart or whose derived name is another's;
  - instants are `Int` milliseconds (`Date(epochMilliseconds:)`); a wire path stays the `String` received, sent back as
    it is, and is shown through `WirePath.displayed`.
- **A daemon of the same generation may be older than the schema.** The generator also reads the baseline,
  `protocol-baseline/`: the output schemas and `release.json` of the *first* release of the current generation, copied
  from `contracts/protocol/released/` (the latest release, which would drop the earlier ones as each is released), and
  under `protocol-baseline/later/<version>/` the same snapshot of each later release of the generation, since a type a
  later release brought is new to the first one, and a field added to it afterwards would otherwise be read strictly
  from the release that brought it (generation 5's scheduled task `auto_archive` and `script_running`, brought by
  0.1.0-beta.8 and beta.9). In what the daemon sends (the `output` files) a field required now that any of these
  snapshots does not require at the same place is generated as an optional read with `decodeIfPresent`, nil from a
  released daemon that does not send it, its comment naming those releases. The comparison is per place (a path in the
  schema, with `null` collapsed, a named type held also to what the baseline has at each place that refers to it, a move
  followed one level deep, a union's alternatives matched by tag or by position) and the generator fails on a renamed
  object type referenced from a place the baseline has. While the schema's generation is above the latest release's, no
  daemon of it is released yet: nothing is compared and nothing becomes optional. Once a release of the generation is
  out, the generator fails on a baseline that is missing or of another generation than the schema's, on a `later/`
  snapshot of another generation (emptied when a new generation's first release refreshes the baseline), and on a schema
  below the latest release's generation. The release that is the first of a generation (`release:version`,
  `apps/desktop/scripts/release-desktop.mjs`) copies its output schemas and `release.json` into `protocol-baseline/` and
  empties `later/`; each later release of the generation copies its own under `later/<version>/`,
  `scripts/protocol-bindings.test.mjs` holding each to its directory's version, to the baseline's generation and to no
  later than the latest release. The newest snapshot must match the released output schemas. The client now speaks generation 9. Until its first
  release, the generation 8 snapshots document the previous wire format and only exercise rejection across generations.
  Generation 8 starts
  with 0.2.5. Its later snapshots include 0.2.6, 0.2.7 and 0.2.8. The first three releases omit
  `ExtensionSupport.plugin_agents` and `plugin_commands`, both required from 0.2.8. A skipped item's `source` and
  `kept` are independently optional and absent through 0.2.8. A session's `status_changed_at` is required throughout
  generation 8. Defaults for absent fields belong in `OctoboardClient/ReleasedDaemonDefaults.swift` (one extension per
  type). An absent `message_queues` in a snapshot is a daemon without
  the composer queue (`DeviceStore.queueOffered`), whose composer keeps `send_message`. A feature a daemon of the
  generation lacks is offered through an `offers…` accessor beside that extension, which `DeviceStore` names, where the
  daemon would take its requests and drop the fields it does not know; none is needed now. A feature that only the
  daemon's version from `hello` tells, because an older daemon refuses its requests, is offered through an `offers…`
  accessor on `DaemonVersion` in the same file, which `DeviceClient` names: `offersSourceInspection`, from 0.2.1 (a
  pre-release of it, or a version the app cannot read, counted as older), decides whether Import inspects a source
  (see "Skills, plugins and connectors"). `host.export_projects`, a
  capability flag the daemon sets, is read where the export screen offers its choice of projects. `ReleasedDaemonTests`
  checks current snapshots. Link tests reject a generation 8 greeting before decoding the snapshot.
- The support they are built on (`Tristate`, `JSONValue`, the container helpers, `WirePath`) is hand-written in
  `ProtocolSupport.swift`. The generator handles the schema constructs in use and stops, naming the schema node, on one
  it does not know, rather than generating a type that reads less than the protocol says.
- An object that takes in a union told apart by which fields it carries rather than by a constant (`list_processes`'
  `ProcessTarget`: a `session_id` or a `project_id`) carries each alternative's fields as optional ones; the caller sets
  the one it means.
- The tests (`Tests/OctoboardProtocolTests/`) decode and encode fixtures under `Fixtures/<schema file>/`, written from
  the schema; the Node test holds every fixture to its schema, except those named `unknown-…` or `…-unknown-…`, which
  stand for what a newer daemon sends, and holds a `released-…` fixture to the baseline's schema instead.

## Devices and the transport

- **A device is a saved remote daemon** (`OctoboardTransport/Device.swift`), with optional Direct and SSH routes. SSH stores the following fields:
  name, user, host, port, the pinned host key fingerprint, the `octoboardd` path, and whether it signs in with a
  password, a pasted private key or its device key. `DeviceRepository` keeps the list as JSON in Application Support, with no secret in it.
  A device is added from the connection details a QR code carries (`ConnectionDetails`, the same reading as the
  desktop window's `connectionDetails.ts`), pasted, or typed.
- **The rest of the app reaches a device only through `DaemonLink`** (`DaemonLink.swift`): its states, a control
  connection per connection made (the `hello` already checked, its version carried as `ControlConnection.daemon`),
  terminal connections, connections to a port of the machine's own loopback (`probeLoopback`, `openLoopback`),
  `connect()` and `disconnect()`, and a `LinkPrompter` the app supplies for the password or pasted key, a host key to
  confirm and an offer to start the daemon.
- **Direct connection** uses `Direct.swift` for invitation lifetime, the protected spent-link ledger and typed errors.
  `DirectBridge.swift` owns native callbacks and handles. The
  [Direct transport](../../packages/direct/README.md#local-introductions) resolves saved computers through Bonjour,
  with the service type declared in [`apps/ios/App/Info.plist`](../../apps/ios/App/Info.plist).
  `DirectKeychain.swift` keeps each grant and its keys together, including protected version updates and revocation.
  Project generation stages the locked Rust XCFramework and notices. The manifest always declares the binary. The host test script stages it before
  SwiftPM validation and uses the declarations in `DirectHeaders` and scripted peers at runtime.
  `PairDeviceView` routes both kinds of codes to the observable `DirectPairing` flow. `SavedDevices` removes
  orphaned keys after a successful list load, installs approved grants and starts a new SSH link
  only on explicit fallback. `ManagedDaemonLink` opens control and terminal WebSockets on authenticated streams,
  with no SSH owner key. `DirectNotices` observes network changes, suspension and notices from every connected computer.
  Each link ignores stale lifecycle revisions. Network recovery and foregrounding restart exhausted
  reachability retries, while identity failures and revocation remain stopped.
- **`ManagedDaemonLink` follows the desktop remote window for SSH** (`apps/desktop/src-tauri/src/remote/`,
  which it follows step for step):
  - sign in with the device key, else a password or pasted key and optional passphrase held for this link's reconnections only;
  - check the host key against the pinned fingerprint, or, at the first connection, stop at the key exchange before
    any credential is sent (`HostKeyPolicy.confirmFirst`), have the user confirm the key and sign in with it pinned,
    pinning it on the device once the connection succeeds;
  - tell the remote shell apart (`echo %OS% $env:OS`) and find `octoboardd` at the device's path or the usual
    places (`RemoteShell`);
  - read the owner key with `address --json` over each new connection, never storing it, and map its exit statuses
    to `LinkFailure`s (`AddressOutcome`), offering to start a daemon where none runs;
  - refuse another protocol generation, at the `address --json` answer and at the `hello`, without reconnecting;
  - after an interactive password or pasted-key sign-in, ask whether to add the device's own key (`LinkPrompter.offerDeviceKey`,
    naming the authorized keys file and the line's mark). On yes, make the Ed25519 key, append it with the desktop's
    own scripts and comment (`Octoboard on <phone name>`, `AuthorizedKeys.swift`), check that a sign-in with it is
    accepted, to the machine and pinned host key it was added for, and only then switch the device to it. A no is
    remembered with the device (`DeviceKeyRecord.declined`) and takes back a key still held; a question left
    unanswered (cancelled, disconnected) is remembered as nothing. The add and its take-out run in a task a
    disconnect does not cancel, since a cancelled SSH command is never sent, so whether to undo is decided on what the
    add really did; a disconnect or a change of the device's account or machine meanwhile undoes it, a connection
    being signed in to is left to the key change that runs over it (`keyChangeHost`), and the private key is
    deleted only once its line is known to be gone, so a key whose line may still be on the host stays for the
    next add or take-back;
  - run each protocol connection over its own `octoboardd proxy`, speaking HTTP and WebSocket itself
    (`WebSocket.swift`: a loopback `Host`, no `Origin`, the owner key in the query);
  - reconnect after a drop with the desktop's backoff (1, 2, 4, 8, 16, then 30 seconds; the failure count starts over
    only once a connection has carried its `snapshot`), waiting 5 minutes after a refusal, and read the owner key again
    when the daemon refuses it. A reconnection reuses the SSH connection while it counts as up; one whose host does
    not answer `address --json` (half-open after a network change, say) is closed, and the next attempt signs in
    again. A failure the host answers with, such as no daemon running, keeps it.
  Each step is bounded by a timeout, and a result that arrives after the link gave up on it is closed, not leaked.
  The heartbeat is the client's (`DeviceClient`), which closes a connection that falls silent; the link waits for a
  connection to end (`ControlSocket.ended()`) without reading its events.
- **A new device can borrow a saved one's key for its first sign-in** (`BorrowedKey.swift`, with the rules of who can
  lend). `SavedDevices` holds the loan in memory only and hands it to the borrower's `ManagedDaemonLink`, which signs in
  by a path of its own (`signIn(_:borrowing:)`): to the borrower's address, pinned to the lender's host key and never
  `confirmFirst`, with the key read from the lender's slot. The link asks for the lender as it is saved now
  (`Environment.savedDevice`) before connecting, after signing in and before adding a key, and says how the loan ended
  (`Environment.borrowingEnded`). `EndedLoans`, which the links share, keeps the link that takes over after an edit from
  using a loan that ended on the one before. Only a key with a recorded sign-in of its own is lent (`DeviceKeyRecord.accepted`,
  which nothing but such a sign-in sets). `installDeviceKey` then adds a key of the borrower's own as after a password.
- **The authorized keys' scripts are the desktop's.** `OctoboardTransport/AuthorizedKeys.swift` holds the scripts that
  add and take out the device key's line, for POSIX and Windows hosts, copied word for word from
  `apps/desktop/src-tauri/src/remote/authorized_keys.rs` and held to it by `AuthorizedKeysParityTests`
  (`IOS_READS_NATIVE` in `scripts/verify/scope.mjs` selects the iOS checks when that file changes).
  Each runs holding a lock both applications take: a folder `mkdir` makes beside the file, a named mutex on Windows. The
  host tries for it once and never waits, since it may not learn that the app is gone. The app tries again
  (`AuthorizedKeys.whileLocked`), and only on `ChangeError.locked`, the one end that is known to have written nothing.
  The acceptance host's `add-key.sh` and `remove-key.sh` are the whole POSIX commands, held to the app's by
  `AuthorizedKeysLockTests`, and `scripts/authorized-keys.test.mjs` runs them several at once in temporary homes.
  `DeviceKeyRemoval.swift` takes a device's key back as the desktop's `key_removal.rs` does, when a device is removed,
  pointed at another account or machine, or its key turned off: sign in with the key, take its line out, then delete
  the private key; a host that cannot be reached or does not hold the line holds nothing up, and the result says which
  line stays where (`DeviceKeyRemoval.Outcome`).
- **`OctoboardSSH` carries it over SSH with Citadel** (`CitadelConnector`, exact 0.12.1, for `withExec`, an exec
  channel with standard input). `CitadelHost.run` opens its own session channels instead (`CommandOutput`), since
  Citadel reports a command that ended without an exit status as one that exited with 0; such a result has a nil
  `CommandResult.status`. Device keys live in the Keychain (`KeychainDeviceKeys`: this device only, while
  unlocked, never synced); removing a device takes its key back first (`DeviceKeyRemoval`) and then deletes it. Keyboard-interactive sign-in is not supported (SwiftNIO
  SSH has no such method), and a server that accepts no password sign-in cannot be told apart from a refused
  password: Citadel gives its authentication delegate one call, so the methods a server lists after a refusal never
  reach it, and both are `authenticationFailed`, whose message names the possibility.
- **A link to an address on a device's own loopback is forwarded over that device's link**, as the desktop's remote
  window forwards one (`apps/desktop/src-tauri/src/remote/forward.rs`). `LoopbackAddress`
  (`OctoboardClient/Loopback/`) says which addresses these are and rewrites them to this phone's port, and
  `LoopbackPages` there holds the one page open in the whole app with its forward, which lasts as long as the page.
  `LoopbackForward` tries the device's port, listens on the phone's `127.0.0.1` and `::1` alone (`LoopbackListeners`,
  Network.framework) and carries each connection over a `LoopbackChannel`, read on demand so that a slow reader holds
  the sender back. `ManagedDaemonLink` opens those channels only while connected. Its `loopbackState` lets the forward
  and page distinguish a suspended Direct link from a permanent disconnect. `DirectLoopback.swift` upgrades an
  authenticated `DirectStream` to a loopback channel. `DirectBridge.swift` implements the stream's write-side shutdown
  through the native bridge. `OctoboardSSH` makes each SSH forward a `direct-tcpip` channel (`LoopbackStream.swift`).
  The SSH probe handles Win32-OpenSSH confirming a channel to a port nothing listens on and then closing it.
  SwiftNIO SSH gives a refusal's reason code only in its error's text, which is parsed.
- **Connector OAuth callbacks** use `BrowserCallback` in `OctoboardTransport` to receive the browser's redirect at the
  specified port on the phone's loopback. `LoopbackPages` relays the callback to the daemon over the device's control
  connection and checks which run still waits after a new snapshot.
- **The device list** (`OctoboardFeatures/Devices/`): `SavedDevices` owns the saved devices and their links and is the
  `LinkPrompter`. It saves nothing until `DeviceRepository` has read the file (`loadIfNeeded`, tried again as the app
  becomes active), and takes a change, retires a link and deletes a key only after the repository saved the list.
  A change of sign-in method replaces the link. Its `LinkEvents` accepts prompts and device
  changes only from the current link, and the end of a loan from a retired one too. The iPad sidebar selects a device independently of the workspace. The detail
  shares `DeviceEditor` from `DeviceForm.swift` with the sheet and holds pending edits across selection confirmations.
  Edits to SSH details and Direct-only names use `DeviceDraft` and share the save path in `SavedDevices`.
  The detail’s connection action reuses the client. In compact layouts the progress badge shares the row’s tap
  target, which asks for confirmation while connecting. Only the current confirmation can stop the attempt.
  Cancellation retires the saved device’s link and closes its prompts.
  A separate button anchored beside the failure reason opens Details. Adding selects the device in columns or opens it in compact layouts.
  Connection sheets serialize questions and release queued failure alerts on dismissal.
  The VisionKit QR scanner falls back to the
  manual form on devices without camera access. When adding a device, **Import from Link** in the form opens the connection link sheet.
  `FailureMessage.swift` words connection failures, and `KeyRemovalWording.swift` words the outcome of a key take-back.
  `LaunchDevices` (debug builds) sets devices up from launch arguments to check the app against a daemon.
- **The app's tabs** (`DevicesRoot.swift`) appear in the order Devices, Sessions, Scheduled tasks and Settings.
  `AppModel` follows the latest device open through `DeviceClient.onConnectionOutcome`. Only a live snapshot
  can bring Sessions to the front. A failure consumes the request before background retries, and leaving Devices
  clears it. A tapped notification goes through `RemoteAlertRoute` (`followAlert`) when its device is not listed
  (`AppModel.show(device:session:)` and `show(device:task:)`), or, for a task, when the device's connection has ended,
  an incompatible daemon included. The route keeps the target through a failed connection; picking a tab other than
  Devices (`AppModel.chooseTab`) or another device in the iPad list gives it up. The Sessions root shows a
  list with its workspace switcher above it. The switcher changes the list, and the Devices tab returns to
  the device list. Both work tabs offer the connection guide when there is no device to show. Switching tabs keeps
  the selected device, and reconnecting in the background keeps the current tab.
  `AppModel` keeps navigation and panel models per device. It stores the last session chosen per stable device ID
  in the app's defaults and removes the entry when the saved device is removed. `NavigationState.prepareWorkspace`
  highlights a valid remembered session, or uses the first live row in list order across workspaces on first open.
  The list keeps its scroll position and project folds when returning from detail.
  A row, a new session, a notification or a run's linked session selects the detail. Compact navigation
  pushes it and hides the global tab bar. Back returns to the list. On iPad from 680 pt the list opens
  beside the detail and the tabs stay available. The archive has its own navigation title and grouped
  list. Its rows open read-only session history.
  `HomeColumns` determines when the window supports columns. Until someone uses the toggle, the sidebar is shown, except
  in Devices while `AppModel.hasNoDevices`. The saved list is read as the model is made, so the first frame already
  knows. A list that could not be read counts as holding devices. `DevicesRoot` owns sidebar visibility for
  the window (`HomeSidebars`). Each tab reads the same value and only the selected tab can write it in a regular layout.
  A split also reports the layout UIKit opens it with, its default or the one it left the screen with, so `HomeSplitView`
  applies the window's choice as the split appears and passes its changes on only from `viewIsAppearing`
  (`SplitAppearance`): a new tab takes touches well before `viewDidAppear`. While a split is off screen it is held at the
  choice it left with, or it would play the changes it missed over the window's choice on its return.
  `HomeSplitView` uses a balanced native `NavigationSplitView` with a native sidebar toggle. Its
  `SplitPresentation` keeps UIKit in tile mode so a visible sidebar takes space beside the detail. Scheduled
  tasks and Settings bind sidebar selection to their
  paths, keeping the task editor in charge of confirming a change of selection. In compact layouts those paths drive a navigation stack and hide the tabs when nonempty.
  Scheduled tasks keeps the connected device's editor and new draft above both layouts. A fresh snapshot clears the
  task list and run history until the daemon answers. A run notification selects Scheduled tasks and opens its task.
  Settings links to General, Appearance and Security. General is the default detail in columns and contains
  the language picker and the link to iOS notification settings.
  Adding devices, compact editing, scanning, link import and connection prompts use native sheets.
- Tests: `OctoboardTransportTests` runs the link against scripted machines and a scripted daemon channel (with
  `AuthorizedKeysParityTests`, `DeviceKeyTests` and `WebSocketFramingTests` beside it);
  `OctoboardSSHTests` runs Citadel against a scripted Citadel SSH server (sign-in, host keys, commands, the device key)
  up to the protocol connection, which that server's exec cannot carry (its exec's standard input does not reach the
  command reliably); the protocol connection over SSH was checked against OpenSSH and a real daemon.

## Brand

`scripts/generate.mjs` writes `Generated/Resources/Brand.xcassets` from what the desktop window draws with, using the
helpers of `scripts/brand-assets.mjs`:

- `AccentColor`, the app's global accent: the `--accent` of HeroUI's default theme, which the UI's stylesheet imports,
  converted from `oklch()` to sRGB.
- `AgentMark/<id>`: each built-in provider's mark (`packages/ui/src/providers/agentMarks.ts`) as a vector image, a
  template (drawn in the text colour) when the UI draws it in `currentColor`, its own colour otherwise. The minified path
  data is spaced out first, since Core SVG does not read an arc's run-together flags.
- `AgentColour/<id>`: the light and dark colour of each built-in provider that has one of its own (`providerColour` in
  `packages/ui/src/providers/registry.ts`, converted by `hexToSrgb`), which fills the usage bars of its accounts.
  `GeneratedBrand.agentColourIDs` lists them; the bars of the other agents take the label colour.
- `AgentMenuMark/<id>` uses the same paths at 16 points, the size of the collapsed picker's mark. Native menus
  use each image's intrinsic size and tint templates with the accent, so these images keep their original colours.
  Marks drawn in `currentColor` have black and white variants for light and dark appearances.
- `AutomaticMenuMark`: Lucide's `bot` drawing for Automatic in the agent menu, at the menu marks' size, in black and
  white for light and dark appearances. `AutomaticAccountMenuMark` is the same of `key-round`, the accounts' icon, for
  Automatic in the task form's account menu. It shows at its own size for an agent whose plan quota is not read;
  otherwise `AccountMenuMark` draws it centred in an image the size of a usage bar, 26 by 16 points.
- `BlankMenuMark`: an empty image of the menu marks' size beside each account of a menu that has an Automatic row, for
  an agent whose plan quota is not read and whose accounts so have no usage bar, which keeps the names in line.
- The application icon is the desktop application's Icon Composer document,
  `apps/desktop/src-tauri/icons/AppIcon.icon`, referenced by the manifest.
- The launch screen is a storyboard, which the system draws before the app runs and takes away at the app's first
  frame: nothing in the app shows it again or holds it longer. It holds the mascot above the wordmark above the tagline
  on the system background. The group is centred and 55% of the shorter side wide, so a phone shows it at one size
  whichever way up it is, and at most 380 points, which every full-screen tablet reaches.
- The launch screen follows the system's light or dark appearance and the system's language, not the theme and language
  chosen in the app. The system keeps the screens it has drawn, so after a change of its language the former one stays
  until the app is updated or installed again.
- `Launch/LaunchScreen.storyboard` is the English one. `generate.mjs` writes one per language of the app from it, with
  that language's tagline of `Launch/taglines.json`: `LaunchScreen` in English and `LaunchScreen-<language>`. The system
  does not look for a launch storyboard in a language's `.lproj`, so `UILaunchStoryboardName` in
  `App/InfoPlist.xcstrings` names it for each language.
- `LaunchLogo`, the mascot and the wordmark, is cut by `scripts/launch-logo.mjs` from the official lockup
  `assets/branding/logo-brand-h.png`, at their common scale. The script knows where they stand in the lockup and fails
  when that changes, so a redrawn lockup is measured again.
- `LaunchTagline/<language>` is the website's brand slogan (`brandSlogan` in `apps/web/i18n/locales/`) as a vector image,
  in the lockup's tagline grey on black and the wordmark's shadow grey on white, where the former would be lost. Its
  outlines are committed in `Launch/taglines.json`, so a build needs no font: `pnpm --filter @octoboard/ios
  generate:taglines` (`scripts/launch-taglines.mjs`) draws them with HarfBuzz in open fonts of the website's share
  images, and sets a long line smaller, to the wordmark's width. `scripts/launch-logo.test.mjs` fails when a slogan has
  changed since, or when a language of the app has no tagline: add it to `STYLES` in that script and its storyboard's
  name to `App/InfoPlist.xcstrings`.
- The session status glyphs, generated by `scripts/status-glyphs.mjs` from the desktop window's `StatusIcon`
  (`packages/ui/src/components/status/StatusIcon.tsx`): it renders the component for every status the window shows
  (`ShownStatus` in `OctoboardClient/SessionStatus.swift`) to markup, executing it with everything it imports, and reads
  the markup back as `StatusGlyph/<image>` (a template image of each drawn SVG), `StatusGlyph/<colour token>` (each
  colour resolved from HeroUI's theme and the UI's palette, light and dark) and `Resources/StatusGlyphs.json`, which says
  per status, at the regular and the compact size, which layers are drawn in what size and colour and which motions
  they run, read from the stylesheets' `--animate-*` declarations and keyframes.
- `OctoboardFeatures/SemanticForeground.swift` shares the `StatusGlyph/` colour sets. The generator includes the
  marks, field errors, muted foreground and state text even when no glyph needs them. `ToolbarCountBadge` in
  `SidebarView.swift` uses the generated solid HeroUI pairs `--success` and `--success-foreground` for Processes,
  and `--warning` and `--warning-foreground` for Report. The generator resolves HeroUI's default theme together
  with `packages/ui/src/styles/surfaces.css` and `packages/ui/src/styles/palette.css`.

Everything else is system controls and system fonts. `OctoboardFeatures/StatusGlyph.swift` draws a glyph from that
description (nothing where the bundle has none), with the window's motion, still under reduced motion.
`OctoboardFeatures/LoopingMotion.swift` hands such a loop to Core Animation, which plays it in the render server
(`MovingDrawing`, and `MovingMask` for what a moving shape cuts out): the glyphs, the inline spinner and the iPad tab
bar's waving hand share it, and `LoopingMotionTests` hold each loop to the pose the description gives it. The app's
`StatusGlyphTests` hold the bundle to a description and its assets for every status, and
`scripts/status-glyphs.test.mjs` holds every status the app shows to a generated glyph.
`OctoboardFeatures/InlineSpinner.swift` draws the desktop's spinner for an icon's place, behind
`LoadingIndicator.inline`; `InlineSpinnerTests` holds its fade, colour and size.

## Directory map

| Path | Role |
|---|---|
| `project.yml`, `project.local.example.yml` | The XcodeGen manifest (the app target `Octoboard`, the test targets `OctoboardTests` and `OctoboardUITests`, the schemes `Octoboard`, which also runs the local package's four test targets, and `OctoboardUITests`) and the template of the local signing settings |
| `App/` | The app target: the entry point, the screen shown with no device (`NoDevicesView.swift`), `AppIdentity.swift` and the app-only String Catalogs |
| `Launch/` | The launch screen's English storyboard and the outlines of its taglines, from which the generator writes each language's (see "Brand") |
| `AppTests/` | The app's unit tests (Swift Testing), hosted in the app on a simulator, for what needs the app bundle: its localizations and plural messages, the daemon failure wording, the error alert, the case tables of the failure classification and the issue report, value isolation, the demo queue, the notice toast, the status glyphs' and agent brand assets, the account pickers' usage bars (their drawing and what VoiceOver says), the launch screen's layout, the app lock's window over the app's, where a tap on the composer's leading marks puts the caret (UIKit, absent from the package tests), and the links and touches of rendered Markdown |
| `UITests/` | The UI tests (XCUITest, target and scheme `OctoboardUITests`): one file per area, on the base class in `Support.swift` |
| `Packages/OctoboardKit/Sources/OctoboardProtocol/` | The wire types: the generated `*.generated.swift` and the hand-written `ProtocolSupport.swift` |
| `Packages/OctoboardKit/Tests/OctoboardProtocolTests/` | The wire types' tests and their JSON fixtures |
| `Packages/OctoboardKit/Sources/OctoboardTransport/` | The transport's interface (`DaemonLink.swift`, `Device.swift`) and its SSH-independent logic: `ManagedDaemonLink`, `RemoteHost.swift` (the seam an SSH implementation fills), `RemoteCommands.swift` (shells, commands, `address --json` outcomes, the generation check, fingerprints), `AuthorizedKeys.swift` (the commands that add and take out the device key's line, the desktop's word for word) and `DeviceKeyRemoval.swift` (taking a device's key back), `BorrowedKey.swift` (a saved device's key lent to a new one), `WebSocket.swift`, `Sockets.swift`, `ConnectionDetails.swift`, `DeviceRepository.swift`, the loopback forward (`LoopbackChannel.swift`, `LoopbackForward.swift`, `LoopbackListeners.swift`) and the OAuth redirect receiver (`BrowserCallback.swift`) |
| `Packages/OctoboardKit/Sources/OctoboardSSH/` | The SSH implementation on Citadel (`CitadelConnector.swift`, with `LoopbackStream.swift` for a channel to the host's loopback) and device keys (`DeviceKeys.swift`: the Keychain store and the Ed25519 key maker) |
| `Packages/OctoboardKit/Tests/OctoboardTransportTests/`, `OctoboardSSHTests/` | The transport's tests: parsing and commands, the link's flow against scripted machines, the authorized-keys commands against the desktop's, Citadel against a scripted SSH server |
| `Packages/OctoboardKit/Tests/OctoboardTestSupport/` | A library target the test targets share, so none depends on another: `Time.swift` (`eventually`, which waits on the state a test asserts, and `ManualTime`, the injected time of code with a timer). The app's unit tests cannot link the package's test library, so their target compiles its source files directly |
| `Packages/OctoboardKit/Sources/OctoboardFeatures/Devices/` | The device list, adding by QR, connection link, or manual entry, the connection prompts, the per-failure messages, `LaunchDevices` (debug builds) |
| `Packages/OctoboardKit/Sources/OctoboardClient/` | Each device's client state: `DeviceStore` (the daemon's records, filled from `snapshot` and the deltas), `DeviceClient` (takes each control connection of the device's `DaemonLink`, pairs requests with replies, keeps the heartbeat, maps the link's state to `ConnectionState`, and delivers a workspace's or project's deletion also as a `session_deleted` for each session it takes, so what is kept per session listens to that event alone), `ConnectedDevices` (every device kept connected, the one shown, the shared `ErrorCenter`), the status and order derivations (`SessionStatus.swift`, `SessionOrder.swift`, ported from the UI's `sessions/sessionStatus.ts` and `sessions/order.ts`, with the workspace avatar's badge as `WorkspaceBadge`; `DeviceStore.rankEntries` is the app's record of when it saw each session enter its rank, kept per device across snapshots as a desktop window's store keeps it), `DaemonWording.swift` and `ListWording.swift` (how a daemon failure is looked up and how a list is joined, see "Strings"), `ErrorClassification.swift`, `IssueReport.swift` and `IssueReportCleaning.swift` (the failure classification and the prefilled Issue, see "Recovery guidance" and "Report issue"), `MessageSplit.swift` (a message split around its one argument, for a line drawn in pieces that give way in turn), `Navigation.swift` (the interface's navigation state, panel availability, single-panel selection, swipe precedence, the swipe tracker; pure, so tested on the host), `PerDevice.swift` (the registry of what is made once per device's client, such as its terminals, followed conversations and session holds, dropped with the device), `JavaScriptSpace.swift` (JavaScript's whitespace, which the ports of the desktop's composer and terminal link patterns share), and the test double `ScriptedLink` with `ProtocolFixtures` |
| `Packages/OctoboardKit/Tests/OctoboardClientTests/` | The client state's tests: snapshot, deltas and replacing snapshot, requests, heartbeat, reconnecting, the derivations and the navigation rules, and a file per feature area beside them. `SessionTestSupport.swift` holds the fixture builders they share and `afterQueuedWork`; waiting and time come from `OctoboardTestSupport` (`eventually`, `ManualTime`). `SessionOrderCaseTests` runs the case table `scripts/session-order-cases.json` (sessions with the daemon's status stamps and the rank entries a client observed) through the app's order and statuses, `SessionContextUsageTests` the context use case table `scripts/context-usage-cases.json`, `AccountUsageTests` the account usage case table `scripts/account-usage-cases.json` (`AppTests/AccountUsageLabelTests.swift` checks whether each case has an accessibility summary), and `MarkdownDesktopCaseTests` the composer Markdown's case table `scripts/markdown-cases.json` (texts with the desktop editor's block nodes, hidden marks, styles and quoted lines) through `MarkdownTree`, `MarkdownInline` and `LiveMarkdown`, `QueueCaseTests` the write order's case table `scripts/queue-cases.json` through `WaitingMessage`, `QueueRows`, `StandingNotices` and `BoxWaitTimes`, and `WebLinksCaseTests` the web address case table `scripts/terminal-link-cases.json` through `WebLinks` |
| `Packages/OctoboardKit/Sources/OctoboardClient/Sessions/`, `Projects/`, `PromptStore.swift` | Session management's pure logic, ported from the desktop UI and tested on the host: the session dialog's account, agent, model and launch rules and request builders, resuming a conversation by its ID (`ResumeConversation`, with the lookup of where it is held, `ResumeLookup`), what the app has under way for a device's sessions (`SessionHolds`: resumes asked for, account switches not finished), handoff, account switching, the session menu's rules and requests, archive scope and rows, history states; the project and workspace forms (validation, edits sent with `base_versions`, following changes made elsewhere), host paths, git badge and pull outcomes, project removal; the prompts the daemon addresses to the user (folder trust, session requests, among them the requests to change the extension library, a connector or a plugin's MCP server, whose sentence and carried values, the rules a change gives among them, `Prompts/ExtensionRequests.swift` words and `OctoboardFeatures/Prompts/ExtensionRequestSections.swift` shows, a package's current rules read through `PackageRulesModel`, answered with plain Approve or Refuse), cleared by each `snapshot` and refilled by its replay; archive view navigation |
| `Packages/OctoboardKit/Sources/OctoboardFeatures/Sessions/`, `Projects/`, `Prompts/`, `Archive/` | Session management's screens: the session dialog and the dialogs that change a session, the session menu and its confirmation sheets, stopped-session cards and history; project and workspace dialogs, menus and the git badge; the prompt sheets; the archive view. They plug into the sidebar and the session area through fixed types (`SessionMenu`, `ProjectMenu`, `WorkspaceMenu`, `ProjectBadge`, `SessionContent`, `ArchiveView`, `.devicePrompts`) and present dialogs as `SheetRoute`s through the device's `SheetPresenter` (`@Environment(\.sheets)`) |
| `Packages/OctoboardKit/Sources/OctoboardClient/Push/` | Remote notifications' logic, tested on the host; remote notifications are off in the shipped app, which passes `AppModel` no `RemoteNotificationServices`. What they need from outside, the push services the app approves included (`RemoteNotificationHost.swift`), what of it a daemon answers over its control connection (`DaemonRemoteHost.swift`), each device's subscription and its retries (`RemoteSubscriptions.swift`), the signed requests to the push service and the session that follows no redirect (`RemoteRelay.swift`, `RelaySession.swift`), an alert's payload (`RemoteAlert.swift`) and `RemoteAlertRoute.swift`, live in the shipped app too: it holds the target of a tapped notification (a remote alert, or a local one's session or scheduled task) until its device is connected. The opt-in build connects UIKit registration and the signed relay in `OctoboardFeatures/Settings/PushRegistration.swift`. The app's side of remote notifications is `OctoboardFeatures/Settings/RemoteAlerts.swift` and `OctoboardFeatures/Settings/LocalAppearanceSettings.swift`. |
| `Packages/OctoboardKit/Sources/OctoboardClient/Settings/` | Settings' pure logic, tested on the host: the sections a remote client offers and the search index of their rows (`SettingsSearch.swift`, with the daemon's switches and their copy as `DaemonSwitch`), the checked settings write (`SettingsWrites.swift`: each write names the versions it was based on, and a press is dropped while the store has not caught up with the last one), the settings the app holds itself (`ClientSettings.swift`: language, theme, accent color, Markdown style, conversation font size, sorting and the app lock, one JSON object in `UserDefaults`, read field by field, global across the saved devices on purpose, where a desktop window keeps its own per daemon), the raised hand's notification and badge rule and the watcher that follows every connected device, sending transitions and the aggregate waiting count to the local notification sink (`WaitingNotifications.swift`), the app lock's state (`AppLock.swift`), the daemon's own update state and its restart with the handover check (`DaemonUpdateState.swift`, `DaemonUpdateController.swift`, `RestartConfirmation.swift`), configuration export and import (`Configuration*.swift`, with `ClientSettingsDocument.swift` mapping the client-held sorting into and out of a document), and under `Accounts/` the agents and accounts: their order, request builders, account forms, login presentation and questions, the sign-in hint, account capabilities, sharing, CLI versions, removal, provider settings, the no-agent state and the MCP inventory; the skills, plugins and connectors library is under `OctoboardClient/Extensions/` (see "Skills, plugins and connectors") |
| `Packages/OctoboardKit/Sources/OctoboardClient/Loopback/`, `OctoboardFeatures/Loopback/` | Pages on a device's own loopback: which addresses they are, the page open and why one failed, the test double `ScriptedLoopback` (for `ScriptedLink.setLoopback`); the in-app Safari browser (`LoopbackPageBrowser.swift`) and the connector authorization it presents, see "Devices and the transport" |
| `Packages/OctoboardKit/Sources/OctoboardClient/ErrorRemedies.swift` | The recovery classifications for links and host account guidance. |
| `Packages/OctoboardKit/Sources/OctoboardClient/ClientDialogs.swift`, `OctoboardFeatures/LentDialog.swift` | Lending the dialogs on screen to the external applications that act for the user: what each device's daemon has been sent and the answers to it, and the view modifiers a dialog is drawn or registered through (see "Where new code goes") |
| `Packages/OctoboardKit/Sources/OctoboardClient/Activity/`, `OctoboardFeatures/Activity/` | The Accounts page’s quota readings and meters, what an account's usage bar shows in a picker (`AccountUsage.swift`), and the processes overview (process trees and memory counted per project and hub session, with a jump to the owner’s Processes panel). While trees are running, the sidebar toolbar shows their count on the button that opens the processes overview. |
| `Packages/OctoboardKit/Sources/OctoboardFeatures/Settings/` | The app-wide Settings root and Appearance form (`LocalAppearanceSettings.swift`), the language and app lock rows (`LocalGeneralSettings.swift`), app-wide settings and notifications environment (`AppEnvironment.swift`), local permission, notification delivery and icon badging (`SystemNotifications.swift`, which calls the system's completion handlers on the main actor, since UIKit stops the app when they are called elsewhere), and the lock's cover and LocalAuthentication (`AppLockGate.swift`). The device menu opens `Accounts/AccountAccessScreen.swift`. The same directory holds the no-agent state and provider and sign-in wording used by sessions and prompts. |
| `Packages/OctoboardKit/Sources/OctoboardClient/Terminal/`, `OctoboardFeatures/Terminal/` | Terminals: the stream and its engine interface, `DeviceTerminals`, pasted images, path and web links (`Links/`), standing notices, `QuotedText`, the Terminal panel's tab rules (`ShellTabs`); the SwiftTerm surface, `TerminalScreen`, the session terminal, the standing notice banner, the Terminal panel (see "Terminals") |
| `Packages/OctoboardKit/Sources/OctoboardClient/Composer/`, `OctoboardFeatures/Composer/` | The session composer below the terminal (see "The session composer"): the draft and its chips (`ComposerDraft`), attachments and uploads (`SessionComposer`, `AttachmentUpload`, `UploadSlots`), the pickers' logic (`Mentions`, `MentionPicker`), live Markdown (the syntax tree `MarkdownTree` with its parser in `MarkdownTree+Parser.swift`, the inline parser `MarkdownInline`, `LiveMarkdown`, `MarkdownLists` with `MarkdownListDocument`, what its commands read from the tree), the composer queue, transferring a queued message and its VoiceOver hand-off (`ComposerQueue`, `QueueTransfer`, `QueueHandoff`); `ComposerBar` with the attach control and send-mode menu, its text view `ComposerEditor`, `MentionPickerView`, `QueuedMessageList`, `ComposerInput` for paths from Files, and `ComposerReveal` for returning to the draft after Files or a viewer writes into it |
| `Packages/OctoboardKit/Sources/OctoboardClient/ScheduledTasks/`, `Memory/`, `OctoboardFeatures/ScheduledTasks/`, `Memory/` | The scheduled tasks page and the memory screens with their state (see "Scheduled tasks and memory") |
| `Packages/OctoboardKit/Sources/OctoboardFeatures/` | The screens: `DevicesRoot` (the four tabs and the error alert), `DeviceScreen` (connection screens, the Sessions navigation stack and its compact panel pages and adaptive iPad columns), `SidebarView` (workspace switcher, session and project rows at the root), `PanelViews`, `StatusGlyph`, `SideSwipeGesture` (a UIKit pan recognizer), `RowTapStyle.swift` (the tap of a list row's button and of the controls beside it), `ConnectionViews`, `Localizer` with `DaemonErrorWording.swift` (its daemon failure wording), `NoticeToast` (a daemon notice about a session as a toast), `DialogFailures.swift` (a dialog's failure alert, its remedies, the failures a sheet hands up, and the queue a page steered away from stops saying), the shared small views and modifiers (`pendingLabel`, `SoftBadge`, `BadgedTitle`, `CopyBox`, `TypeToConfirm`, `UnsavedChanges`, `FittingLabeledContent`, `ConfirmSheet`, `PlainTextInput.swift`, `AccessibilityModifiers.swift`, `GroupedSections.swift`, see "Where new code goes"), and `DemoDevices` with `Demo/`, the scripted daemon's answers per area (debug builds only) |
| `Packages/OctoboardKit/` | The local Swift package with the app's code outside the app target, one library per responsibility: `OctoboardProtocol` (the wire types), `OctoboardTransport` (Direct and SSH transport), `OctoboardClient` (the client state of each device) and `OctoboardFeatures` (the screens) |
| `protocol-baseline/` | The protocol baseline the generator holds the wire types to: the output schemas and `release.json` of the first release of the current protocol generation, and under `later/<version>/` those of each later release of it (see "Wire types") |
| `Localization/shared-keys.json` | The UI catalog keys the app takes, besides the providers' labels |
| `scripts/` | `generate.mjs`, `protocol-bindings.mjs`, `shared-strings.mjs`, `variant-rules.mjs` (a daemon code's variant rule as data), `brand-assets.mjs`, `launch-logo.mjs` and `launch-taglines.mjs` (the launch screen's images, see "Brand"), `code-theme.mjs`, `xcode.mjs` (build, test and UI test), `swift-format.mjs` (the Swift lint), `toolchain.mjs`, with their Node tests beside them, and `settings-search-index.json` with its parity test, `status-glyphs.mjs` (the session status glyphs, see "Brand") and the tests that hold the app's copies to the desktop's sources (`session-order.test.mjs` with the case table `session-order-cases.json`, `context-usage-cases.test.mjs` with the case table `context-usage-cases.json` its generator `context-usage-cases.mjs` writes, `account-usage-cases.test.mjs` with the case table `account-usage-cases.json` its generator `account-usage-cases.mjs` writes from the desktop's modules in `account-usage-port.ts`, `markdown-cases.test.mjs` with the case table `markdown-cases.json` its generator `markdown-cases.mjs` writes, `queue-cases.test.mjs` with the case table `queue-cases.json` its generator `queue-cases.mjs` writes, `terminal-link-cases.test.mjs` with the case table `terminal-link-cases.json` its generator `terminal-link-cases.mjs` writes, `error-cases.mjs` writing the failure classification's and issue report's tables, `error-cases.test.mjs` holding them to a fresh run, the desktop's modules loaded as one graph through `error-ports.ts`, `apple-localization.test.mjs`, `language-names.test.mjs`); `acceptance/` ([README](../../apps/ios/scripts/acceptance/README.md)) holds the scratch hosts for checking the app against a real daemon |
| `.swift-format` | The swift-format configuration, used by the pre-commit formatter and the Swift lint |
| `Generated/`, `Octoboard.xcodeproj`, `project.local.yml`, `build/` | Generated or local, gitignored |

## Dependency direction

- In `OctoboardKit`, each library depends only on the ones below it: features on the client state, the client state on
  the transport and the protocol, the transport on the protocol; the app target depends on the features. The package
  also lists macOS, so the libraries below the features can be tested on the host with `swift test`. The features are
  for iOS only and need not compile for macOS, so `test:packages` names the package's test product
  (`--test-product OctoboardKitPackageTests`): without it `swift test` builds every target of the package, the features
  included. A test target that depends on the features would bring them back into that build.
- Third-party dependencies are Swift packages pinned to exact versions (`exact:` in `Package.swift`), their own
  dependencies included. SwiftTerm runs a build tool plugin of its own, so `scripts/xcode.mjs` passes
  `-skipPackagePluginValidation` to `xcodebuild`, which would otherwise stop until the plugin is trusted in Xcode.
- The generator reads the UI's catalogs and provider modules, the daemon codes' records (`errors/codes.ts` and what it
  imports, `errors/causes.ts`), the UI's manifest (to resolve HeroUI's theme), the desktop scripts' language mapping and
  `config/app.json`; the code theme generator reads the viewer's `viewer/code/codeTheme.ts` and `viewer/content.ts` and
  the Shiki themes the UI pins; the status glyph generator runs the desktop's `StatusIcon.tsx` with every module it
  imports and reads the stylesheets that declare the animations and colour tokens; the settings search parity test runs
  `settings/settingsSearch.ts`, the session order test `sessions/order.ts` and `sessionStatus.ts`, the context use case
  table's generator `sessions/contextUsage.ts`, the account usage case table's `quota/accountUsage.tsx` and
  `accounts/quotaFormat.ts`, and the web address case table's `terminal/links/terminalLinks.ts`, each with every module
  it imports; the launch logo is cut from
  `assets/branding/logo-brand-h.png` and the taglines are held to the website's slogans; the manifest takes the desktop application's icon, and the authorized-keys parity test reads
  `remote/authorized_keys.rs`; the connector field test, the queue transfer test, the opening account cases test and the scheduled tasks test read
  the daemon's case tables `apps/daemon/testdata/connector_field_cases.json`, `transfer_scope_cases.json`, `opening_account_cases.json` and `blank_prompt_cases.json`; the protocol generator reads `contracts/protocol/` and
  `protocol-baseline/`. These reads are declared in `scripts/verify/scope.mjs` (`IOS_READS_UI`, whose import closures
  of `settingsSearch.ts`, `StatusIcon.tsx`, the order modules and those three tables' modules `uiImportClosure` derives,
  so a module they start to
  import needs no edit there; `IOS_IMPORTS_DESKTOP`, `IOS_READS_NATIVE`, `IOS_READS_BRANDING`, `IOS_READS_WEB`, `IOS_READS_DAEMON`, and the iOS app among the
  consumers of `PROTOCOL_SCHEMA`), which selects the iOS checks when one of those files changes. The other way, a verify test imports the generators
  (`VERIFY_READS_IOS`: `status-glyphs.mjs` and `brand-assets.mjs`) to hold `IOS_READS_UI` to the UI sources they name.

## Where new code goes

- A screen goes in `OctoboardFeatures`; state and requests in `OctoboardClient`, including navigation rules that can be
  stated without SwiftUI, so that they are tested on the host; connections in `OctoboardTransport`;
  wire types in `OctoboardProtocol`. The app target keeps only the entry point and what needs the app bundle.
- A string the desktop window already has is added to `Localization/shared-keys.json`, never copied; a string only the
  app has goes in `App/Localizable.xcstrings` or, for empty-state descriptions, `App/EmptyStates.xcstrings`, translated
  into every language.
- Notices that need no answer are toasts (`OctoboardClient/ToastCenter.swift`, one for the app in
  `ConnectedDevices`, shown by `OctoboardFeatures/ToastHost.swift` at the root and over sheets, reached through
  `@Environment(\.toasts)`). Use `success(kind:_:)` for completed actions, `show` for information and `toastSheet` for
  app sheets that present notices. Failures go to the error center or a dialog's own alert. `DeviceTerminals.handle`
  routes plain session notices. It sends notices that hand back the user's text to the error center. It stores the
  other notices in `SessionComposer` for the top banner when the session offers a composer. For a session without a
  composer it uses the error center for failures and toasts for information.
- `ToastHost` also reads one `LoadingRequest` from its visible content. Use `loadingToast(_:)` on the page
  or form, outside the toolbar. `DeviceScreen` gives device reconnection priority over child requests and
  suppresses progress while `ConnectionBanner` offers recovery. A covered presentation stays silent.
- A link is opened through the `openURL` environment value. At a device's root (`DeviceScreen`,
  `HomeScheduledTasksView`), `opensLoopbackPages(of:)` (`OctoboardFeatures/Loopback/LoopbackPageBrowser.swift`)
  overrides it for everything underneath: an address on the device's loopback opens in the in-app browser, any other
  passes on to the `openURL` above. A new device root applies it too. The browser has a
  window of its own (`loopbackPageBrowser(_:scheme:covered:)`, applied once at the app's root), above the app's sheets and below the
  app lock. Its loading notice and alert are on the front presentation: `toastHost()` applies
  `loopbackPageNotices(isFront:)`, so a new sheet or cover that shows links takes `toastSheet`, or
  `toastHost()` with `appAccent()`.
- A generated input goes under `Generated/`, written by `scripts/generate.mjs`.
- A picker of an account to run on lists each account through `accountOption`, which shows it as an `AccountUsageLabel`
  (`OctoboardFeatures/Sessions/AccountUsageLabel.swift`), given the `AccountUsage` of its reading
  (`OctoboardClient/Activity/AccountUsage.swift`: the rules of what the bar shows, nil for an agent whose plan quota is
  not read). The same view file holds `AccountMenuMark`, the bar or the picker's Automatic drawn as an image, and
  `Localizer.usageSummary`, what VoiceOver says of the usage. The
  [iOS UI standards](../standards/ios-ui.md) say how a picker uses them, and `docs/product/account-quotas.md`'s
  "In the iOS app's account pickers" what the user sees.
- What is made once per device's client (a registry of models, such as the terminals) is a `PerDevice`
  (`OctoboardClient/PerDevice.swift`), so removing the device drops it with the rest.
- For trailing list row actions, use `ListActionIcon` in `OctoboardFeatures/AccessibilityModifiers.swift`.
  Its `more` variant supplies the tinted system symbol for row menus.
- Shared view entry points in `OctoboardFeatures/`: a control's 44 pt touch area, a disclosure's expanded state and
  chevron, announcements, a menu item that shows why it is disabled and the
  Reduce Motion rule are in `AccessibilityModifiers.swift` (`touchTarget`, `accessibilityExpanded`, `DisclosureChevron`,
  `announcedOnAppear`, `announce`, which a test replaces to read what is posted, `ReasonedMenuButton`, `motion`); every field for text that is not prose takes
  `plainTextInput` and one that must keep focus while a save is in flight `LockableText` (`PlainTextInput.swift`); one
  option of a radio list is a `RadioRow` (`RadioRow.swift`), a line of small print under a row a `Footnote`, a line
  saying what is wrong with what was typed a `FormError`, a field with its name shown above it a `LabelledField` and the
  system's own words behind Details a `DetailsDisclosure` (`SmallPrint.swift`); a row that wraps its subviews to fit uses
  `FlowLayout` (`FlowLayout.swift`); a failure over a dialog is a `DialogFailure` (`dialogFailure`), and one of work a
  sheet started that may end after the sheet is gone goes through its `SheetPresence` (the sheet wired with
  `sheetFailures`), which hands it up to the first view under the sheet still up that holds failures (`heldFailures`).
  A `Menu` on a screen that follows the sessions gives its items to `SteadyMenuItems` (`SteadyMenuItems.swift`), as
  `LabeledPicker` does, and a binding put in the environment is a `HeldBinding` (`HeldBinding.swift`), so that an open
  menu stays where it was scrolled to. For the same reason a sheet is a `toastSheet` (`ToastHost.swift`), whose
  `SteadySheet` (`SteadySheet.swift`) declares it again only while it is up.
  A primary button takes `.buttonStyle(.primary)` (`PrimaryButtonStyle.swift`), text or a glyph on an accent fill
  `.ink(on:)` (`ContrastingInk.swift`: black or white, whichever reads better on the given fills), and a workspace's image
  or first letter is a `WorkspaceTile` (`WorkspaceTile.swift`). `appAccent()` (`Settings/LocalAppearanceSettings.swift`)
  gives presented content the app's accent color and switches: `toastSheet` and `popoverContent()` apply it, so a sheet
  or cover made otherwise applies it itself.
  A field’s optional `FieldHelp` (`Settings/SettingRows.swift`) goes to `LabeledPicker` or the toggle’s
  `fieldHelp` modifier. `FieldHelpSpace` reserves a position in the label for a separate button over the control.
  A dialog is lent to external applications through `LentDialog.swift`. An alert or a confirmation dialog is a
  `lentAlert` or `lentConfirmationDialog` given a `LentDialog` (`scripts/dialog-actions.test.mjs` fails on one drawn
  otherwise, outside the files it lists, which call `lending` themselves), a `ConfirmSheet` lends itself from its
  `client` and `details`, another page that asks something takes `lending(_:_:to:)`, and a modal form
  `lendingForm(_:on:)`, which lends its title alone. A nil client marks a dialog of the app's own. The daemon's prompts
  (folder trust, session requests) are not lent, as the daemon lists them itself.
  A confirmation with more than a sentence or two is a `ConfirmSheet`, at the heights of `decisionSheet`
  (`DecisionSheet.swift`, which also holds the buttons of a dialog that opens by itself); a shorter one is a
  `lentConfirmationDialog` on its row (`confirmingRestore`, `confirmingUnbind`), whose action runs through
  `ConfirmedActions` (`OctoboardClient/`), once at a time. `ScreenQuestions` (`OctoboardClient/`) knows which of these a
  device's screen has open (`countedAsQuestion`, `ScreenQuestionViews.swift`), so the prompts wait for them, and holds
  the merges its pulls ask about (`askingMerges`). `SheetIntroduction` (`SectionHint.swift`) is the shared row for a
  confirmation subject or a sheet-wide summary with optional explanatory text, as in Processes. Apply
  `sheetIntroductionSpacing()` from the same file to the enclosing form or list.
  A page of many grouped sections is
  `GroupedSections` (`GroupedSections.swift`), with `LabeledPicker` for its pickers, in place of a `Form`: a `Form` with
  that many sections crashes UIKit's focus system on an iPad with a hardware keyboard while it scrolls, so a new form of
  more than about seven sections takes it. `EmptyStateView.swift` is the shared entry point for full-screen empty
  states in every column. It centers the native `ContentUnavailableView` and uses its default title and description
  styles. A panel with list controls above an empty state uses `EmptyPanelList`, which draws the same control rows
  as the populated `List`. Neither it nor `GroupedSections` can read `listRowInsets`, so a row
  with insets of its own in either sets them with `groupedRowInsets(_:)`.

## Browse requests and paged reads

- **A project's files and Git reads go through the connection's browse lane** (`OctoboardClient/Browse/BrowseLane.swift`,
  `DeviceClient.browse(_:slot:askedByPerson:progress:)`), as "Browse requests" and "Browse budgets" in
  `apps/daemon/PROTOCOL.md` require: at most 16 outstanding, the rest waiting in order; a request that may be answered in
  parts holds two places (its held reply and the `read_reply_part` beside it); a newer request in a `slot` drops the
  older one while it waits and otherwise lets the daemon answer it `request_superseded`, which reaches its caller as
  `BrowseError.superseded`. An acknowledged content search (`searchContent`) keeps its place until it ends, or until the
  request that superseded it is first answered.
- **Large replies are read in parts** of 256 KiB (`part_bytes`): the parts are joined by `ReplyAssembly` and the reply is
  parsed only once whole, the caller's `progress` told after each part; a held reply the daemon let go of is read again
  once. A daemon without paged reads ignores `part_bytes` and answers whole, so no separate fallback is needed.
- The slots the panels use (`FilesSlot`): `viewer:<UUID>`, one per viewer (a file viewer's reads; a change viewer's
  reads and its bodies each have their own), so a newer read supersedes only the same viewer's older one and never
  leaves another viewer loading; `download`; `content-search`, whose search is named device-unique (`cs-<UUID>`); and
  `list:<project>:<what>` for lists that show one result at a time; directory listings take none.

## Terminals

- **A terminal on screen is a `TerminalStream`** (`OctoboardClient/Terminal/TerminalStream.swift`), one per target (a
  session or a shell terminal), kept per device by `DeviceTerminals` (`DeviceTerminals.of(client)`, a `PerDevice`) while
  the views showing it come and go. It owns everything the daemon expects of a client on `/ws/term/:target`, ported from the
  desktop window's `terminal/TerminalController.ts`: the attach asking for 10,000 rows of scrollback, the replay mark
  and the paint, `ack` with 0 bytes on opening and then about every 64 KiB parsed, answers to passed-through queries as
  `reply` frames naming the end of the frame being parsed (never for the paint, a preview, another connection or while
  held), focus reports and anything sent outside a feed as input, and OSC 52 copies honoured except in the paint and a
  preview. A session attaches as a watcher, laying the engine out at the size the `size` frames say; `takeOver()` sends
  `resize`, `display` and `activate`, `watch()` goes back, and a terminal no client holds is taken over at once unless
  the person chose to watch it. Against a daemon that sends no `size` it takes part in the size as every client did.
  Its reconnect follows the desktop's `useTerminalReconnect` (five attempts, 1, 2, 4, 8 s, fresh after 10 s open, a
  fresh snapshot or Reconnect starting them over), and nothing is sent or retried while the process cannot be reached
  (`setHeld`). Views are counted (`viewAppeared`, `viewDisappeared`): once the last one leaves, the stream detaches and is
  no longer live, so nothing hidden acknowledges output, reconnects or takes the terminal over, as the desktop window
  disposes of a terminal's controller when its view unmounts; the stream itself is kept for the next view, whose owner
  attaches it again. A view is keyed by its session or terminal id, so a tab switch is one area leaving its stream and
  another coming to the next, and a surface kept while its stream changes rebinds to the new one
  and has the stream paint into it afresh (`TerminalStream.engineReplaced`).
- **The engine sits behind `TerminalEngine`** (`OctoboardClient/Terminal/TerminalEngine.swift`): feed output
  synchronously, lay out a grid, paste; the engine reports typed input, its answers while parsing and a program's copies
  back to the stream. `OctoboardFeatures/Terminal/TerminalSurface.swift` is the one implementation, on SwiftTerm
  (exact 1.99.2): an `EngineView` subclass routes the emulator's own answers (`send(source: Terminal, …)`) to the
  stream apart from typed input, the surface sizes the engine to the stream's grid at the client-held font size and
  scales a larger terminal to fit in a zooming scroll view (zoomed in, a pan moves the screen; scaled to fit, it
  scrolls the scrollback), reports the phone's grid and the display (the desktop window's palettes, by appearance), and
  clears SwiftTerm's keyboard accessory. The separate `TerminalShortcutBar` reads SwiftTerm's keyboard flags and
  uses its navigation methods for plain cursor keys. Only a live program requesting disambiguation or all keys
  enables Super (labelled ⌘ Super on a known macOS host). This sends the kitty modifier to the program and cannot
  invoke system shortcuts. A fresh paint omits keyboard flags, so the program must enable the mode again.
  `TerminalShortcut` encodes picks from the bar only. The stream
  receives them as typed bytes while connected, leaving the composer and the system keyboard untouched.
- **Links**: the surface finds every link itself, since SwiftTerm's own tap opens one only under a hovering pointer. Web
  addresses in the text are `WebLinks` (`OctoboardClient/Terminal/Links/`), a port of the desktop window's
  `terminal/links/terminalLinks.ts` held to it by the case table `scripts/terminal-link-cases.json`. OSC 8 hyperlinks
  are read cell by cell with SwiftTerm's public `link(at:mode:)` on the emulator behind the view, which `EngineView`
  takes from one of the view's callbacks. File paths are the stream's `pathLinks`, ported from the rest of that desktop
  directory: `TerminalLines` reads rows as logical lines (soft wraps, a line the program broke, table cells),
  `PathLinks` finds the candidates and where they are, and `PathLinkCache` asks the daemon (`probe_path_links`, for the
  session's or shell terminal's project) in batches of at most 64, two at a time, keeping answers 30 s (found) or 10 s
  (not), and is cleared whenever the screen is drawn afresh. The app answers as a remote window of the desktop
  application does: a folder is a link only with a README or index file, and nothing opens on the host.
  `TerminalSurface.links(on:)` is the one resolver for the underlines, VoiceOver's elements and a tap, and
  `ShownTerminalLink.layered` puts a hyperlink over an address in the text, and that over a path. The surface reads its
  rows through SwiftTerm's content snapshots, places them where the engine draws them (`EngineView.firstShownRow`: neither
  the scroll offset, which rests between two rows, nor a snapshot's row number, which counts the rows the scrollback has
  dropped too) and underlines the found cells in the accent colour over the text (SwiftTerm marks only the links its own
  rules find). A tap on a web link goes to `openURL` (see "Where new code goes"). A tap on a path
  link (`TerminalEngine.linksChanged()` redraws them) opens the file in the viewer over the terminal
  (`PathLinkOpening`): a project file from its place, at the path's line; a file in a temporary directory through
  `read_path_link` (`FileTarget.linkedPath`, which a download reads with `read_file_range`'s path-link form); a folder's
  entry file. The engine's own tap waits for the link tap to fail, so a tap on a link neither raises the keyboard nor
  reaches the program; a tap beside a grid scaled to fit, outside the engine, takes the input as a tap on the screen
  does. A tap on the grid always takes the input, as a click in the desktop window's terminal does, also where the
  program asks for clicks, when SwiftTerm on its own would only send the click: the engine reports the click first, at
  the place tapped as the grid then stands, and the surface raises the keyboard after it, so the grid the keyboard
  shrinks does not move the click; a tap on a web or path link only opens it. For VoiceOver the surface is a container
  (`TerminalSurface`): one element for the rows on screen and one per link after it, each link keeping its element, and
  so VoiceOver focus, as the screen scrolls (`ShownTerminalLinkElements`, in `OctoboardClient/Terminal/Links/`, which
  pairs the links shown now with those held by target and place; a touch finds the link under the finger, else the
  rows).
- **`TerminalScreen`** (`OctoboardFeatures/Terminal/TerminalScreen.swift`) is the reusable view of any target: the
  surface, the process and account-switch covers and the disconnected panel with Reconnect while the device
  is connected. It requests a loading toast during terminal retries or until the first output or 10 s open.
  `TerminalSizeButton` in the session navigation bar shows the current setting. The eye follows
  the shared size. The Lucide scaling icon means this client contributes its grid and display when active. Tapping
  switches between them without changing keyboard input or message sending.
  Only a mounted surface binds to the stream, reports its grid and display, and receives terminal output. It reports
  the grid only while its scene is foreground active, and again as the scene becomes active: while the app is inactive
  the app lock's cover can take the keyboard, and the room that leaves is not a size to run the program at. A
  session's (`SessionTerminalView.swift`) attaches once the session is past `starting`, shows the saved preview of a
  session with no process under its card, and has the composer below (see "The session composer").
  `SessionContent` places the warning banner above the terminal. An image pasted into the terminal itself
  (`OctoboardFeatures/Terminal/TerminalImagePaste.swift`) is saved through `PastedImage.save` (in 256 KiB parts, or in one
  frame to a daemon that predates them) and its path pasted into the terminal, bracketed and quoted when it holds
  whitespace; one in a format the daemon does not take is converted to PNG, a format it takes goes as it is
  (`ImageConversion`, `OctoboardClient/Terminal/ImageConversion.swift`, which the composer's attachments share). It takes an image slot of the device's `UploadSlots`, the same per-connection queue the composer's attachments
  wait in, so the two never hold more uploads than the daemon takes. The Terminal panel (`TerminalPanel.swift`, its state `TerminalPanelModel`
  in `OctoboardClient/Terminal/`: the tab shown, the start under way, the terminals being closed) shows a shell terminal
  in its `ShellTerminalArea`. Running shells contribute their grid on each connection, even when another client
  holds the terminal. The shortcut row stays visible independently of the software keyboard. New terminal sits
  in the navigation bar on a pushed or side-by-side panel, and beside the selector when the panel covers
  the session or opens directly in the detail. The current terminal's actions always sit at the trailing edge of the selector row.
  A single inset grouped row uses the same `LabeledPicker` as Processes, even for one shell. Its count includes
  exited shells until they are closed. Only the selector sits in the non-scrolling list. The terminal below keeps
  its own scrolling, gestures and keyboard shortcuts.
  An empty panel omits the selector row.
- **The banner of the items to note** (`OctoboardClient/Terminal/BannerItem.swift`, `StandingNotices.swift`,
  `StandingNoticeArrivals.swift`, `SettledPress.swift`, `OctoboardFeatures/Terminal/StandingNoticeBanner.swift`,
  `StandingNoticeList.swift`, `WaitingMessageEntry.swift`): the messages waiting on the session's input box
  (`DeviceStore.waitingMessages`, in the order they are written in), send refusals and plain notices
  (`SessionComposer.bannerItems`), and standing notices (`Session.standing_notices`, the newest first) form the list.
  `StandingNotices.shown` combines them as `BannerItem` values. `StandingNotices.dismiss` clears the corresponding
  composer items and tracks dismissals of waiting messages and standing notices by `BannerItemKey` for this app run.
  `DeviceTerminals` forgets a queued message's dismissal once it is out of delivery (`StandingNotices.forgetWaits`).
  `StandingNoticeArrivals` decides when VoiceOver is told of an item (once, as it arrives for the session on screen, held
  while the view is out of reach; a notice by its whole sentence, a message as one that waits). The banner shows a lone
  item's summary (`StandingNoticeText.summary`, as the head of a notice's entry in the list), with the list under
  Details when the notice has additional information or needs a place to show its full text
  (`StandingNoticeText.offersList`). With several items it shows the count, All to open the list, and one × to
  dismiss them together. The list is presented from the banner's outer view, which stays as
  the controls are rearranged, always under the banner (`arrowEdge`), and closes, its last entries kept meanwhile, when
  there is none to show. Send now is in a waiting message's entry alone; `SettledPress` refuses a tap on it soon after
  another or after an entry left, but no activation by VoiceOver or the keyboard. `message_waits_on_input` is left out
  where the daemon lists the waiting messages (`waitsTold`).
  `SkippedItems` words the session record's optional `skipped` entries for the popover and the arrival announcement
  using the desktop catalog. The standing event alone carries no list.
- **Quote** puts the terminal's selected text into the composer as a Markdown block quote (`QuotedText`, ported from the
  UI's `quotedText`; `SessionComposer.quote`), offered in the terminal's editing menu only where the session has a
  composer.
- **Closing the Terminal panel explicitly** (Back, a closing swipe, or the active panel toggle, not
  replacing it with another panel) closes the project's shells while Close idle terminals when closing the panel is on
  (`ShellTabs.closesWithPanel`), each close sent `only_if_idle` so the daemon decides on the live process state; a new shell starts in the worktree the Files panel's Git mode shows
  (`ShellTabs.startWorktree`).
- Tests: `PathLinksTests` and `PathLinkCacheTests` cover finding, joining and asking about paths, `WebLinksCaseTests`
  runs the desktop's web address case table, `WebLinksTests` covers the app's own address and hyperlink rules,
  `ShownTerminalLinksTests` the layering of links and the pairing of shown ones, and `AppTests/TerminalSurfaceTests` the
  surface's link taps and elements;
  `TerminalStreamTests` runs the stream against an in-memory engine and terminal stream (`ScriptedTerminal`, also
  behind the demo's terminals), `PastedImageTests` the upload and its fallback, `ImageConversionTests` the conversion,
  `ShellTabsTests` the tab rules, `StandingNoticesTests`,
  `StandingNoticeArrivalsTests`, `SettledPressTests` and `QuotedTextTests` their own rules.

## Questions

In compact layouts, `QuestionPresentation` presents the selected live session's pending set in a native
full-screen cover after dialogs, prompts and panel pages close. In iPad columns, `TabletDetail` supplies
`QuestionsPanel` to the `HomeSplitView` cover and hides the trailing panel while preserving its selection.
Submission, withdrawal or collapse restores the previous layout. Collapsing leaves a button over the session
showing the number of visible questions. Both hub and project sessions use this path. Neither terminal prompts
nor report pages open it.

- `DeviceClient.questions` follows snapshots, session updates and deletions even off screen. `QuestionStore` keeps
  one draft per pending set in memory, including the page and attachments. Only a matching `supersedes` carries
  answers forward. The last 200 collapsed set ids per device are kept in user defaults.
- `OctoboardFeatures/Questions/` loads the offered set on selection and retries missing content after a fresh
  snapshot. Submit validates visible pages, including asynchronous pattern checks, and sends answers and segments
  once. An acknowledgement keeps the controls locked until the session loses or replaces the set.
- The first section header holds the title, Markdown and images outside the grouped form’s rounded row mask. Every
  field's name and description are in its own section's header too, above the card, and `QuestionLabels` scrolls to
  them, which `ScrollViewProxy` cannot reach there. Their context menu is `headerContextMenu`, as `contextMenu` opens on
  rows only.
  Written answers use the session’s `ComposerCard` and input tools with their own draft and no session actions.
  The navigation buttons reserve the bottom safe area above the keyboard. On iOS 26 the form scrolls under
  a transparent bar with a soft edge.
- `AnswerReveal` scrolls the form until the caret’s line and the tools below it are in view. A plain view behind the form
  measures the room the bars and the keyboard leave, and one behind each answer’s card measures the card. Only the card
  being written counts, since the others lay out as they come into view. `QuestionsPanel` holds it and pauses it while
  `QuestionLabels` scrolls: after a quote it goes on to the caret, and after Submit it stays at the field to correct.
  The system scrolls to a caret that the keyboard is about to cover, in place of a scroll under way, so once its own ends
  it checks where the form rests and goes on if need be.
  `QuestionFooter` drops the navigation buttons in a compact height while an answer is written over the keyboard.
  `AnswerRevealTests` (`AppTests/`) checks where the form goes and when, and `AnswerToolsUITests` checks the page over the
  keyboard of a phone and an iPad.
- The sidebar still shows the raised hand. The composer and session actions use `agentStatus` to see what the agent
  is doing underneath, including whether it is actually waiting for terminal input.

## The session composer

`OctoboardFeatures/Sessions/SessionContent.swift` shows the session's terminal (`SessionTerminalView`) and composer,
or its read-only history (`ArchivedSessionView`) when archived. The terminal follows the selected session's stream.
The composer points to the terminal when the agent is waiting for input, including approvals and questions.

- **The composer sits below the terminal** (`OctoboardFeatures/Composer/ComposerBar.swift`, its state
  `OctoboardClient/Composer/SessionComposer.swift`). It takes its own height and the view above it the rest, its field
  growing a line at a time up to five: a height shared out between the two squeezed the field between line heights, a
  layout that never settled as its text wrapped while typing below the terminal. Within the view's height
  (`availableHeight`), `ComposerBudget` (`OctoboardClient/Composer/`) uses inputs independent of the growing field
  to avoid a layout loop. The full-width field sits above a fixed 44 pt action row in one card. The fixed height
  also includes padding, gaps and the measured edit label when shown. The budget
  uses the measured content height of the session state note before scrolling.
  The view above keeps a row where the composer's least (its fixed parts, a one-line field and
  a line for the state note while it shows) leaves room for it, else
  what is left. An interrupted session's "Not running" card at its foot is kept in the row's place where
  taller (`aboveHeight`, the card's own measured height). `SessionCardFitting` (`OctoboardFeatures/Sessions/`) picks the card's form above the composer's least (`ComposerBudget.cardForm`, from the forms' heights as
  last measured at their ideal height, never the room left to them, and the composer's least and keyboard as
  `ComposerBar` tells them through `onFit`): full, else compact (its sentence and Resume on one row,
  `compactSessionCard`), else, only while the composer's field has the keyboard (a phone on its side), collapsed and
  hidden but still mounted, the composer's note saying the session has no process until the keyboard is lowered; without
  the keyboard the compact form stays, over the view's row; the composer's sizing lives in
  `Composer/ComposerBar+Sizing.swift`. The state note takes at most half of what is left beyond the least and scrolls
  past it. The field grows into the rest. When height is tight in landscape, the note moves into the action row.
  `ComposerCard` orders the leading controls as Attach, Paste, Terminal shortcuts and Hide keyboard, each where
  available. `ComposerAttachControl` offers the photo library, camera and Files when `ComposerCapabilities`
  allows attachments. Paste follows image support and has a 44 pt target. `SessionTerminalView` supplies the
  binding for the Terminal shortcuts button when the terminal can receive shortcuts. **Hide keyboard** hands
  VoiceOver focus to the field.
  The session's leading tools scroll horizontally when space runs short so the trailing actions keep their
  44 pt targets. They stay in the same scroll view where height is tight and they do not scroll, so the Attach menu keeps
  its view as the keyboard comes and goes: UIKit throws when a menu opens from a view that has left its window.
  Both editors size tool icons by their visible bounds (about 17–18 pt) and use the app’s
  tint for input tools. The usage ring measures 24 pt across including its stroke. Its percentage and used arc
  follow the accent, as do the queue icon and ordinary badge, send mode and the 32 pt primary button’s fill.
  A failed queue keeps its orange badge.
  Paste checks only `UIPasteboard.hasImages` on appearance, activation and clipboard changes.
  The image button and the editor’s Paste command request image providers only on a user action, subject to
  system permission. The command prefers a structured clip, then text, then images. Both editors insert images
  in clipboard order, moving the caret past one space after each chip and reusing an existing space.
  The account usage button (`ComposerUsageButton`) precedes Stop and the queue count. It stays visible
  when either is absent. It shows the percentage used by the session's exact
  agent and account, including the default account. It prefers the short window, then the account-wide weekly
  window or a weekly credit pool. A dash means no current reading. The ring updates locally at reset.
  Tapping it opens `AccountAccessScreen` in read-only mode on the session's agent, with the same agent picker,
  refresh on entry and pull to refresh as Accounts. It lists `QuotaListing.listedUsage`, which leaves out turned-off
  accounts except the one this session runs on; Accounts lists `QuotaListing.listed`, every account.
  The trailing primary action remains Send or Add to queue, disabled until the draft can be sent.
  The mode menu names the choices and exposes the current value to VoiceOver. Editing a queued message
  replaces the mode and send controls with the Cancel and Save icons. The bar keeps the terminal background color
  behind and around the shared `ComposerCard`. The card applies regular Liquid Glass on iOS 26 and later and
  draws its own fill, outline and shadow on earlier versions.
  Each file is uploaded at once and held, with its progress, until the message is
  sent or removed; a file whose chip is deleted is kept, its upload going on, so an undo brings it back, and one whose
  chip is not in the text when the message goes (or a queue edit is saved) is dropped, its upload cancelled
  (`cancelUploads`). An image the daemon takes as it is goes by `PastedImage.save`, as an image
  segment, where the provider declares `message_images`; any other file, and an image where it does not, by
  `AttachmentUpload` (`OctoboardClient/Composer/AttachmentUpload.swift`, `create_attachment_upload` in parts), as a file
  segment holding its saved path (`AttachmentRoute`). A one-line `/name …` with no attachments goes by `send_command`
  where the provider declares `slash_commands`, its mentions written as what they send (a queued command keeps them as
  mention segments), else as a message. Uploads wait for a slot of the device's `UploadSlots`
  (`OctoboardClient/Composer/UploadSlots.swift`: two attachment and two pasted-image uploads per connection, in order),
  which the terminal's image paste shares.
- **The draft holds its chips inline** (`OctoboardClient/Composer/ComposerDraft.swift`): each chip is a marker
  (`U+FFF9` … `U+FFFB`) carrying its whole token, a mention's kind, label and content or an attachment's id, so the
  draft stays a `String` that survives edits, set-aside drafts and a queue edit without a side table. The editor
  (`OctoboardFeatures/Composer/ComposerEditor.swift`, a `UITextView` in a representable) shows each marker as one
  `U+FFFC` attachment character drawn as a chip (`ChipAttachment` and `ChipLook`, `ComposerChips.swift`); Markdown is
  styled on its text storage from `LiveMarkdown.render`, only the paragraphs whose styling changed rewritten, and
  Return, Backspace, Tab and Shift+Tab in lists and quotes come from `MarkdownLists`, a port of the desktop's CodeMirror
  commands and `listEditing.ts` whose edits touch only marks and whitespace, both counting UTF-16 units, while
  `Mentions` counts `Character`s. Both read the text's syntax tree, `MarkdownTree`
  (`OctoboardClient/Composer/MarkdownTree.swift`: its nodes and the queries on them), whose parser
  (`MarkdownTree+Parser.swift`) ports the block rules of `@lezer/markdown` as the desktop's editor configures it:
  quotes, bullet and ordered lists and their items, paragraphs (lazy continuation lines included), indented and fenced
  code, ATX and setext headings, rules, GFM tables (as a block, not their rows and cells) and task items, with their
  quote, list and heading marks, each node at the offsets and with the parent and children the desktop's tree gives it,
  so an item starting another item's text (`- - a`, `- > - a`) and the interruption rules (an empty item, or a numbered
  one not starting at 1, cannot interrupt a paragraph; a table's first row ends one) come out as on the desktop. HTML
  blocks and link reference definitions are not parsed. A leaf block's inline elements are read by `MarkdownInline`
  (`MarkdownInline.swift`), a port of `@lezer/markdown`'s inline parser with the extensions the desktop enables (GFM
  strikethrough and bare links, subscript, superscript, emoji): its parsers in the desktop's order and its delimiter
  matching (`resolveMarkers`), over the leaf's whole text with the quote marks on its later lines read as spaces, as
  that parser scrubs them, and over each table cell on its own. `MarkdownListDocument.swift` reads from the tree what
  CodeMirror's commands read (the quotes and items around a position, an item's number, a list's looseness), positions
  resolved in the tree as CodeMirror's `resolveInner` resolves them, and `LiveMarkdown` goes through the tree's nodes as
  the desktop's `render` does. The desktop's framework-independent `quoteRules.ts` supplies both rendering and Return
  with the decision for each quote level. The generator writes the complete decision table, mark and prefix patterns,
  and the stylesheet's rule width and insets to `QuoteRules.generated.swift`, used by the client and native editor.
  The desktop's results are what their tests expect: the rendering's, for each text of a
  case table (`apps/ios/scripts/markdown-cases.json`), which `markdown-cases.mjs` generates by running the desktop
  composer's `liveMarkdown.ts` with its `@lezer/markdown` in Node: per case the block nodes the app's tree models, the
  hidden marks, styles, quoted lines, rule counts and insets, and the marks and indents a long number widens,
  unfocused, and the app's own result with the reason
  where it differs on purpose. `markdown-cases.test.mjs` holds the committed table to a fresh run and
  `MarkdownDesktopCaseTests` runs the ports against it; `IOS_LIVE_MARKDOWN` in `scripts/verify/scope.mjs` selects the
  iOS checks for a change to that module or what it imports, and a new parser version changes the lock file, which
  selects them too. After adding a case (a `rule` and an `input`) or a change on the desktop, regenerate it with
  `pnpm --filter @octoboard/ios generate:markdown-cases`. Cases with `enter` offsets also run the desktop's
  `listEditing.ts` command to record the text and caret after Return. Further Return and Backspace cases live in
  `MarkdownDesktopRuleTests`. The rendering hides a line's leading marks (quote marks, a heading's opening `#`s, a
  nested item's typed spaces, its depth (the lists it is in) drawn instead as a step of about 20pt at the default body
  size, scaled with the font, plus what the lists around it are widened by) and draws its list mark whatever the
  selection, the other marks only away from it; it also gives each line's leading marks (`Rendering.leadingMarks`), out
  of which the editor keeps the caret after every selection change (`LiveMarkdown.caretOutsideLeadingMarks`): a caret
  stepped back one unit from the start of a line's text goes on to the end of the line before, so an arrow, VoiceOver or
  the keyboard's trackpad passes the marks, and one put there otherwise (a tap, Home, a braille display's routing) goes
  to the text. The styling of the text storage lives in `ComposerEditor+Styling.swift`. The rendering names the longest
  number each list mark (`longestNumbers`) and nested line (`numbersAround`) makes room for, and `ComposerDecoration`
  measures it. The editor makes every change of its own (a list edit, a chip placed, a pick merged in by its common
  prefix and suffix (`EditorUnit.common`, in `OctoboardClient`), a cut, a paste, plain or of chips) one undoable step it
  registers itself, so the system's typing undo stays in order; text the composer appends goes in unregistered, past
  every step, a caret at the end of the text moving to the new end (`EditorUnit.selection`), and
  `SessionComposer.histories` changing (a send, a save, an edit begun or ended, an attachment dropped for good) writes
  the text afresh and clears the history. The composer places an attachment's chip through the editor's `placer` (at the
  caret), or at the end of the draft where no editor shows or a message is on its way. A message goes as segments in the
  draft's order (`ComposerDraft.segments`), an attachment whose chip was deleted, or still on its way, left out; a copy
  writes each chip as what it sends (`ComposerDraft.expanded`) and, beside it under its own type, a `ComposerClip` of
  the chips, which `SessionComposer.adopt` takes back in the composer of a session on the same host of the same device
  (`ComposerClip`'s device and `Session.hostId`, as the desktop's `clipboardOrigin`), each file by the route that
  session gives it.
- **The pickers** (`OctoboardClient/Composer/Mentions.swift`, `MentionPicker.swift`; `MentionPickerView`) port the
  desktop's `mentions.ts`, `useMentionPaths.ts` and `useSessionSkills.ts`: the token at the caret (`@`, or the agent's
  `skill_mention` prefix, at the start or anywhere), the whole-path fuzzy score, the listing then whole-project search
  then name search for paths (one browse slot per project, `DeviceClient.fetch`), the skills from `list_session_skills`
  once per opening and again after a reconnect, and which picks are chips (`MentionPicker.applying`). `options` lists
  the sessions before the files, as the desktop's picker does; the folder walked into leads the files only while
  `pathDirectory` holds the directory the daemon listed for the query, and its row (`Option.walked`) takes its This
  folder note from the view, since the client layer has no strings. The message and question editors present
  `MentionPickerView` in a native sheet. `ComposerEditor+Mentions.swift` keeps the original draft, field identity,
  history and replacement token while search has focus. `MentionPicker.searchQuery` drives filtering, directory
  navigation and reconnects independently of that token. On dismissal only an explicit selection against the same
  draft can replace the word. The message field writes through to `SessionComposer.type` before reporting
  its caret so the new trigger already belongs to the session draft when the sheet checks it. Returning
  focus suppresses that token until the caret leaves it or its trigger is deleted.
- **The composer queue** is offered when the daemon keeps one
  (`DeviceStore.queueOffered`, true once a `snapshot` carried `message_queues`, held in `DeviceStore.messageQueues`).
  Then a message goes onto the session's queue with `create_queued_message`, sent now or queued by the session's send
  mode (`SessionComposer.sendMode(of:)`, shown and set by the send-mode menu in `ComposerBar`), and the queued messages
  open in a sheet (`OctoboardFeatures/Composer/QueuedMessageList.swift`) from the action row's message bubble.
  The button appears only for a nonempty queue. Its count badge shows up to 99, then 99+, and turns orange
  on a delivery failure. VoiceOver reads the full count and how many failed. Each row pairs its mode name
  with the same clock or pointer as the mode menu. The native list
  sends a drag as `move_queued_message` through `SessionComposer.moveQueued`, showing the dropped order until
  a queue update or the reply arrives. The messages waiting on the session's input box come first, in the order they are
  written in, and are not moved (`QueueRows`); each has a badge that says so and no Send now, which is under the banner
  over the terminal (`WaitingMessage`, with the time its wait ends at in `BoxWaitTimes`), as are the waiting messages on
  no queue (`DeviceStore.heldMessages`), which the sheet does not list. Every other message has Send now, and each a menu with View, Withdraw,
  its mode, its place and Transfer to (`QueueTransfer`: the desktop's targets, and its rule for which session
  a refused transfer's alert names; `QueueTransferTests` runs the daemon's case table
  `apps/daemon/testdata/transfer_scope_cases.json` through it), and edit, which puts the message in the field with Save and Cancel while the message being
  written waits aside (`QueueEdit`, `OctoboardClient/Composer/ComposerQueue.swift`). A queued message is read from its
  segments (`QueuedMessage.segments`; `MessageSegments`): the row previews `MessageSegments.line` and View displays
  `MessageSegments.shown` with the original whitespace. Both keep each mention, image and file as a chip in place
  and omit unknown segment or mention kinds. Edit is
  offered for a message whose every segment is read (`MessageSegments.editable`, the desktop's rule), its chips restored
  in place in the draft. One with an unknown segment or mention kind is listed and acted on but never edited (its Edit
  says why), and Save sends `segments` only where the editor changed, so nothing is sent back changed. Save and
  the mode put back once an edit ends carry the content they are for (`QueueEdit.base`), so the daemon refuses them for a
  message changed since. An edit whose message another client changed, its content or whether it is a command, stays as a
  new message, and a toast says so (`composer.editKeptAsNew`); the message keeps the mode it has, also where its new
  content cannot be read, when the desktop puts the mode back. `QueueHandoff` says where
  VoiceOver focus goes once a message sent, withdrawn or transferred from its row has left, and `QueueFocusHandoff` asks
  for it, through `requestQueueFocus`, which a test replaces. The composer is also offered for an
  interrupted session, whose queue waits for it to be resumed (`SessionStatuses.offersComposer`). A refusal of Add to
  queue is included in the top banner through `SessionComposer.bannerItems`. A refusal of Save raises an alert. While
  a message is on its way the field is read-only (`SessionComposer.type`) so that what was sent leaves it whole.
  Against a daemon that predates the queue the composer keeps `send_message` (unlike the desktop's, which offers none there).
- Small views the composer and other forms share: `pendingLabel` (an inline button's label held under a spinner while
  its action runs, as `docs/standards/ui.md` asks), `SoftBadge` (a short tag beside a name, tinted for a state that
  calls for attention such as a refused queued message, with a spinner for one under way such as a task's Running),
  `BadgedTitle` (a title that may wrap with such a tag after its last word, one text with the capsule drawn behind it,
  or under it as plain text where the tag is wider than the line), `CopyBox` (keeps a named copy action beside report
  content and script output as they scroll, in `CopyBox.swift` with `copyToPasteboard`), `TypeToConfirm`,
  `UnsavedChanges` and `FittingLabeledContent` (a label with its content beside it, or under it where they do not fit,
  which can first be shortened down to a least width; `LabeledPicker`'s collapsed row is laid out by it;
  `FittingLabeledContent.swift`).
- Tests: `ComposerBudgetTests` covers layout, `ComposerAttachmentTests` uploads and capabilities,
  `ComposerQueueTests` and `QueueTransferTests` the queue, and `ComposerDraftTests`, `MessageSegmentsTests`,
  `MentionsTests`, `MentionPickerTests`, `ComposerInputTests`, `ComposerClipTests`, `EditorUnitTests` and
  `LiveMarkdownTests` the editor. `ComposerUITests` checks the full-width field, action targets, keyboard,
  attachments and queue on the simulator. `ComposerCardTests` (`AppTests/`) checks that the Attach menu keeps its view
  as the card's room changes, and `ComposerAttachMenuUITests` opens it on a phone on its side and checks the
  same tools under a question's answer.

## Panels

`NavigationState.panel` holds one selection across window changes. On iPad, `TabletDetail` uses
`HomeSplitView` with a sidebar `List`. Both layouts use the row button for session selection and share the same press and
selection background. The iPad section supplies the first and last row corners.
In `DeviceScreen.swift`, `PanelColumns.layout` selects where `TabletDetail` places the panel. A covering panel
lives in the native split's detail column, so UIKit owns the divider and its resize gestures on both sides.
`TabletDetail` keeps the covered `SessionArea` mounted to preserve the live terminal and draft. It hides the
session's toolbar and disables its interaction. The native composer editor follows the session's reachability
to dismiss focus and stay out of the accessibility tree while covered.

`HomeSplitView` supplies a trailing navigation stack when the panel sits beside the session. A panel opened
directly from the list uses the native detail as well. `HomeSplitView` uses shared panel visibility to animate
opening and closing and suppresses the panel transition when the layout moves it between hosts. A forward swipe
animates the keyed page inside the clipped `PanelContent`. The window measurement excludes keyboard changes.

The optional Questions cover uses the width left by the sidebar and slides in and out at the bottom edge.
`HomeSplitView` skips the slide with Reduce Motion. `SplitPresentation` hides the underlying UIKit detail's
accessibility elements and ends native editing. `QuestionsPanel` uses the shared sidebar binding to offer
Show sessions when the sidebar is hidden.

The Questions cover uses the tab row's space. `DeviceScreen` and `DevicesRoot` share `expandedQuestions(in:)`
so the cover and the tab picker's visibility follow the same pending set. The overlay keeps measuring the
window bottom while the picker is hidden.

In `DevicesRoot.swift`, `HomeTabOverlay` centers the shared picker at the bottom of the window. It ignores the
keyboard safe area. `HomeTabInset` reports each tab's detail bottom to `HomeTabHost`, so the overlay can disable
touches and accessibility when the keyboard covers it. The detail uses `HomeTabHost.inset(at:)` to reserve the
uncovered part of the tab row. `TabClearance` applies that reservation as a bottom scroll margin for the
sidebar and the overlapping scrolling panels, with the same gap as the composer. It reserves layout space
for the session and shell terminals. The split and the panel start below the status bar. `continuesPageBackground()`
(`GroupedSections.swift`) extends the visible detail's page background behind the split. `TabletDetail` withholds the
covered session's background preference so the panel supplies the detail's background. With a covering panel and a
visible sidebar, `HomeSplitView` also extends the sidebar's surface into the top safe area up to its measured inner edge.
The shared picker tracks a fractional tab position while a touch is held. Release inside the bar and native button
activation commit through the same action.

The session measures its width to switch between direct panel buttons and `PanelMenu`. `TopBarContent` and
`SessionCapsule` keep the Report toggle between the terminal size button and the other panel controls, including
when those controls fold into More. Beside an open panel the session uses the menu, which checks the current
panel when it is among the menu entries and closes it when chosen again. The panel's own leading button closes
it through the same action. `PanelFocusHandoff` returns VoiceOver focus to the session's direct panel button
or the More menu if the toolbar stays folded. The panel supplies its own title and toolbar actions in both
the native detail and the trailing stack.

`ColumnEdges.swift` holds both edges. On iPadOS 26 and later, `PanelEdge` sequences a hold and drag to resize a
side-by-side panel and draw its held edge. `HomeSplitView` stores separate preferred widths for the wide and
paired layouts. UIKit resizes the sidebar beside either the session or a covering panel. `SidebarEdge` gates
that native pan against quick drags and draws the same line through `EdgeHold`. `SidebarResize` identifies the
native pan for the guard and for workspace swipe arbitration. `PanelEdge` and `HomeSplitView` share
`SessionShadow` at the panel's leading edge in the trailing stack and native detail, respectively. For the native
detail, `HomeSplitView` aligns the shadow to the sidebar's measured inner edge in either layout direction.

In compact layouts, the Report toggle and `PanelMenu` open one full-width `PanelPage` on the session's stack.
Only the current panel supplies navigation bar actions. More lists the other offered panels, including Terminal
when there is no shell and swipes skip it. The terminal menu acts on the selected shell.
Processes and Report leave the trailing side of the navigation bar empty.
Back, a leading-edge pop or one interior backward swipe returns to the same session. The session keeps its
terminal engine and stream while covered, so returning preserves scrollback and the composer draft. A panel
opened directly from the project list returns to the list.

`OctoboardFeatures/Panels/PanelContent.swift` routes a panel to its owner's content: a project's `FilesPanel`
(`Files/`, opening files in `Viewer/`), `TerminalPanel` (`Terminal/`), `ProcessesPanel` (`Processes/`) and, for its
selected session, `ReportPanel` (`Report/`); a hub session's `ReportPanel` and `ProcessesPanel`. A project
session's Report panel takes its availability from `ReportPresence` (`DeviceClient.reports`). The device screen
requests a listing when the session is selected or after a snapshot, and a failed project listing offers the panel
so it can explain the failure. `ReportPresence` also tracks unseen page IDs per session from `page_created` and
`page_updated`. It merges listings with live announcements and removes withdrawn pages from the count.
`PanelToggles` reads that count for the Report badge and its accessible name. `ReportModel` chooses the first
displayed page after the initial listing, preferring the oldest unseen page. `ReportPanel` marks the displayed
revision seen while the device screen's `reportVisible` environment and the active scene allow it.
State that must survive a panel switch or a return to the session
is kept per device in `PanelModels` (`@Environment(\.panelModels)`), each panel under its own key. Their
pure rules and their models are in `OctoboardClient` (`Files/`, `Report/` with `ReportModel`, `Processes/`,
`Terminal/` with `TerminalPanelModel`), tested on the host.

For both Files and Changes, `FilesHeader` places Find in files and More actions in that order in the
navigation bar. `FilesViewerHost` in `Files/FilesPanel.swift` owns the viewer's sheet and navigation path.
`TabletDetail` installs it above the split so the viewer survives a move between columns, and `PanelPage`
installs it on the pushed panel in compact layouts.
Find in files opens project-wide content search. More actions offers the current mode's file-name filter, folder
controls and Refresh. Changes also offers the layout switch and shows folder controls only in tree layout.
Collapse all folders acts on the visible tree, so folding filtered results leaves the regular tree's expansion intact.
`RowMenu` in `Files/FilesTreeView.swift` attaches the context menu preview to the visible row content inside the list cell.
The Changes list keeps the branch, copy action and comparison notices together above its sections. With no changes,
the status fills the remaining list height so pull-to-refresh still works.

The Files tree's
selected file is the one a viewer opened from it showed last (`FilesModel.selected`): its row is tinted and, once its
folder no longer lists it, stays in its place struck through, marked removed or not listed (`FileRow.Kind.missing`),
so Previous and Next move to the files beside it. The change list's flat or grouped layout is remembered per device and
project in `UserDefaults` (`ChangeListLayouts`). A download that fails is worded as the desktop's
(`DownloadFailureMessage`): the system's cause of a failed write (a full disk, a denied access) picks the remedy, and
the system's own text follows under Error details. Markdown, code
and diffs are drawn by the shared views in `OctoboardFeatures/Rendering/` (`MarkdownView` lays out a document of a few
pieces whole even as a scroll view's whole content, `eagerPieces`: a lazy stack holding a short document kept the empty
size Textual's first layout gives and drew nothing); a result worked out in the background
(a code block's highlighting) is kept with the source it was worked out from (`SourceMatched`, in
`OctoboardClient/Viewer/`), so streaming text or a file read again shows plain until its own result is in. In demo mode each panel's requests are
answered by its own `Demo/Demo<Panel>.swift`.

- **Viewer selection** (`ViewerSelection`) belongs to the sheet's navigation stack, so files opened through search or
  document links share its dismissal. Source uses one read-only text view (`ViewerSource`), with a separate gutter
  and syntax colours applied a visible page at a time. Copy and Quote can span lines and pages. In a rendered
  document, selection stays within a Textual prose piece or a code fence. In a patch it stays within a code row,
  leaving the line numbers, markers and expansion controls out. Use the source view for a contiguous selection.
  Quote checks the selected session's composer again before appending. On sheet dismissal it uses
  `ComposerReveal` to return keyboard focus to the draft. Files also uses `ComposerReveal` after Add as context,
  leaving keyboard focus alone. It calls `NavigationState.revealComposer`, which clears the panel only when it
  covers the composer’s session and that session is still selected.
- **Links and selection in rendered Markdown** go through a view of Textual's laid over the text, which can be left
  without the text's layout when a document appears and fills within one frame, as in an iPad column.
  `MarkdownView` puts `SelectableTextRefresh` on each prose piece, which hands the layout over again, and
  turns selection off, except inside code, for a piece that draws no text outside its code
  (`MarkdownBlock.drawsTextOutsideCode`), where Textual would crash; a new use of Textual with selection enabled needs
  both.
- **The viewer** (`OctoboardFeatures/Viewer/`, its state `OctoboardClient/Viewer/`): an image the whole read refused for
  its size is read in ranges instead (`LargeImage`, `read_file_range`, up to 32 MiB, only for a live file whose name says
  it is an image the viewer draws; the image types come from `ImageTypes.generated.swift`), and a failure that carries
  the system's own text (a failed save) is shown in a failure sheet over the viewer with the text behind Error details,
  where any other failure is an alert. Every temporary copy made to save or share a file goes through `FileCopies`:
  a directory of its own in the app's temporary directory, one UUID-named folder per copy, protected with
  `completeUnlessOpen` so that a transfer under way survives the device locking. A copy is discarded when the exporter
  or the share sheet reports back; `ShareLink` never does (the system copies the file for the receiver and leaves the
  original), so each time the app becomes active, its launch included, `DevicesRoot` removes the copies an earlier run
  of the app left and that were not written to for a day; those of the current run stay, however long their share sheet
  is open. Never delete one from a view's disappearance: a share may still be reading it. `DemoFileRanges` serves a
  synthetic 6 MiB file for trying both. The system decodes no SVG, so an SVG shown as its image is drawn by WebKit
  (`SVGImageView`): an `<img>` of a `data:` URL on a page whose policy loads nothing else, in a non-persistent web view
  that refuses every navigation after the page itself; a decode failure turns it into its text. Whether the rendered
  view (an SVG's image, a Markdown document) or the source is shown is `SourceChoice`, and its toolbar button is
  `SourceChoiceButton`. The change viewer (`Files/ChangeScreen.swift`) offers both choices on the file it shows whole
  (`ChangeViewerModel.wholeBody`), a Markdown document reading its images and opening its links against the file behind
  the change as the file viewer does (`DocumentLinks`).
- **A change with no lines to draw** (an empty patch, an unchanged rename) reads both sides' bodies once its change is
  read (`ChangeViewerModel.whole`, the same bodies request a comparison makes) and shows the file by its kind when they
  are the same; a refusal, a source that moved on or sides that differ keep the stand-in, with why above it.
- **Report page images** (`OctoboardClient/Report/ReportImages.swift`, `OctoboardFeatures/Report/ReportBlocks.swift`):
  Textual draws an image as a non-interactive attachment, so an image the system decodes is made a link of an app-only
  scheme that opens the image viewer, through a `MarkdownTransform` `MarkdownView` applies to each prose piece.
  Foundation's parser keeps a linked image only as its description, so the transform first rewrites the piece's text to
  put the link in a marker after the image (`ReportImages.prepared`, code left as written), then turns the marker back
  into the image's link and an expand control. A page's Markdown is one block among others in the page's scroll view,
  so it is laid out whole (`lazy: false`). Textual reads an image as nothing, so the transform also makes a prose piece
  holding images one VoiceOver element, read with each image named in its place, its blocks set apart, and offering an
  action per image and per link (`MarkdownPieceAccessibility`, `ReportImages.readable`). An SVG image is not drawn on a report page: it shows as its description.
- **Markdown in a report's and a question's short texts** (`docs/product/text-markdown.md`): `TextMarkdown`
  (`OctoboardClient/TextMarkdown.swift`) ports the desktop's `format/textMarkdown.ts` over the composer's parsers:
  `MarkdownInline` with its `shortText` rules, and `MarkdownTree` for the blocks. A label or another place of one line
  is drawn with `InlineMarkdownText` (an option's title with `BadgedTitle(markdown:)`) and an option's description or a value of several with `TextMarkdownView`
  (`OctoboardFeatures/Rendering/TextMarkdownViews.swift`); a string the system draws or reads by itself (a menu's item,
  a prompt, an accessibility label) takes `TextMarkdown.withoutMarks`, and one that may have several lines (a text
  area's prompt, a chart) `TextMarkdown.linesWithoutInlineMarks`. `text-markdown-cases.mjs` generates the
  case table `apps/ios/scripts/text-markdown-cases.json` from the desktop (a case's `description` is what the description of a
  question or a field reads otherwise), `text-markdown-cases.test.mjs` holds it to a
  fresh run and `TextMarkdownTests` runs the port against it; after adding a case or a change on the desktop, regenerate
  it with `pnpm --filter @octoboard/ios generate:text-markdown-cases`.
- **The description of a question and of a field** is drawn with `DescriptionView` (same file) from
  `TextMarkdown.description` (`OctoboardClient/TextMarkdownDescription.swift`), a port of the desktop's
  `viewer/markdown/descriptionSyntax.ts` over the same parsers with their `description` rules, not with `MarkdownView`:
  Textual has neither the guards of short texts nor their spacing. `descriptionWithoutMarks` is its text for Select all
  and Quote, a table's cells set apart by tabs. `DescriptionTable` and a report's table (`ReportTableView`) share
  `TableLayout`, with `TableWords` and `TableAlignment` (`OctoboardFeatures/Rendering/TableLayout.swift`): columns as
  wide as their text, wrapping, which fill the width or, inside each view's `ViewThatFits`, scroll sideways when they
  need more. `TextMarkdownParagraph` sets each embedded image on a line of its own as a button
  that opens the image viewer. Formulas show their source, and footnotes stay as written, as in the app's Markdown
  documents.
- **Change layout and viewer controls**: `Files/ChangeScreen.swift` owns the choice of unified or split layout and
  passes it to `Rendering/DiffView.swift`. The renderer reports available text actions through `ChangeViewActions`.
  Both viewers share `ViewerWrapButton` in `Viewer/ViewerSupport.swift` and draw paths through `PathText` in
  `SidebarText.swift`.
- **Diffs follow GitHub's, as the desktop's do** (`OctoboardFeatures/Rendering/DiffView.swift`): the changed words of a
  changed line take a deeper fill of its hue (`WordDiff` in `OctoboardClient/Browse/`, the desktop's `lineDiffType:
  "word"` rule: each removed run is paired line by line with the added run after it and compared word by word), and
  colours and fills come from the generated `CodeTheme.generated.swift` (see "How the project is built").

## Account usage

Accounts opens from a device row’s menu with that client’s current snapshot. It groups that
device’s existing accounts by configured agent using the same native picker as the workspace settings.
The disable and restore controls belong to the client and connection that opened them. Account sign-in is
handled on the computer.

The usage summary pairs the session and account-wide weekly windows. Their tracks sit
between their headlines, with other windows in separate meters. Each track shows the reported remaining quota
and, when the reset is in the future and the duration is known, a separate mark at the fraction of time left
from the leading edge. Both follow the screen's 30-second clock. Each window has one VoiceOver element that
names it and reads the remaining percentage and countdown. The headlines and countdowns stack and wrap when
space is tight.

## Scheduled tasks and memory

Both are asked for rather than carried in the `snapshot` (the daemon sends neither), so each is listed after every
`snapshot` and kept current by the broadcasts in between. Scheduled tasks open in the global tab, including when a run
notification names a task. Memory opens from the workspace and project menus.

- **Scheduled tasks** (`OctoboardClient/ScheduledTasks/`, `OctoboardFeatures/ScheduledTasks/`): `ScheduledTaskStore`
  (tasks and the kept runs of each, `DeviceClient.scheduledTasks`), `TaskDraft` (the form's draft over the saved task,
  each unchanged part following a change made elsewhere), `TaskForm` (the fields and what a save sends: only the parts
  changed, the script step whole or as removed, the catch-up window of missed runs), `TaskScript` (the script step's
  rules: its source kinds, timeout units, arguments and file path, and whether a task is at work), `ScheduleText` (the
  kinds of schedule, their words with the month and day names, and the time zone the page shows), `TaskRequests` (a
  session's request to create, change, run or delete a task, which `Prompts/TaskRequestSections.swift` shows under its
  sentence, a script in full) and `RunNotifications` (maps failed runs to notices, with
  `RunWatcher` following every connected device's runs for `SystemNotifications`). The page is `ScheduledTasksScreen`
  with the task's header, form (`TaskFormView`, its Script section in `TaskScriptViews`; the task's page and the new
  task's screen, `ScheduledTaskDetail.swift`, each refresh the clock its account picker words a used-up account's
  countdown with every 30 seconds) and run history (`TaskRunsSections`, a run's script outcome in `TaskScriptViews`).
- **Memory** (`OctoboardClient/Memory/`, `OctoboardFeatures/Memory/`): `MemoryModel` follows one workspace's or project
  place's memory (`MemoryState` names whose and holds the rules of an entry), `MemoryScreen` lets the user read,
  correct, delete and add entries. `MemoryDialogs` takes the current navigation binding for the source actions in the
  row menu and `MemoryEntryScreen`. Both use `MemoryScreen.selectSource` and
  `OctoboardFeatures/Sessions/SessionSelection.swift`. Agent memory preferences are modeled
  in `OctoboardClient/Settings/NativeMemory.swift`.

## Skills, plugins and connectors

The client package models the daemon's library. The iOS Settings tab has no library editor.

- **State** (`OctoboardClient/Extensions/`): `ExtensionLibrary` holds the packages and marketplaces, each marketplace's
  catalogue (read once per refresh), the rules shown on the rows, and the updates under way, with Update and Update all,
  and runs a server's connection test (`test_connector`), held per server while out; `ExtensionModel` holds the pure
  derivations: the tabs' grouped and searched rows, a row's actions and switches, a
  rule's line, a package's files in sections and the file opened first, a catalogue's summary, the marketplace formats
  and the Support by agent rows; `PackageRulesModel` follows one package's rules, and `RulesEdit` the Rules dialog's
  edits over them, saved with the revision they started from. The connectors' rules: `ConnectorWords.swift` (a server's
  target, an unset secret, the sign-in state, Cancel and Sign out, and the agents that start a server in its working
  directory), `ConnectorDraft.swift` with `ConnectorDraft` and `ConnectorEntry` (the editor's
  fields, their checks and the server they send, a stored secret kept unless cleared, renamed or replaced) and
  `ConnectorEdit` (the edits over the connector as held, saved with the revision they started from), and
  `McpJsonImport.swift` (which parsed servers can be created and why the others are skipped, created one after
  another). `ExtensionImport.swift` holds the import steps and requests: on a daemon that inspects a source,
  `inspect_extension_source` first, then one package through `import_extension` or the skills chosen through
  `import_extension_skills`, a source listing none leading to the note under the field; on an older daemon,
  `import_extension` alone. The connector field checks are the daemon's case table (`ConnectorFieldCasesTests`, see "Checks").
  A connector's server and a plugin's MCP server read as one `LibraryServer` (`ServerStatus.swift`), keyed by package
  and server name, whose `ServerStatus` is the one status badge of its row, in the desktop's order (`mainStatus.ts`);
  the same file words a connection test (`ConnectionWords`), an expired sign-in (`SignInWords`, an address changed
  included) and an agent's own server in its place (`OverrideWords`); `PluginServerWords.swift` holds a plugin
  server's rows and parts. `PluginServerDraft.swift` is the plugin server editor's state: `PluginServerDraft` (the
  variables, the environment variables or headers declared or the user's own, the sign-in, and the
  `update_plugin_server` they send) and `PluginServerEdit` (the edits over the server as held, saved with the
  `base_revision` they began from; a change elsewhere, or the daemon's `plugin_server_changed`, holds Save until
  Reload).
- **Session-requested sign-in** goes through `ExtensionRequests.swift` for the approval sheet and
  `DevicePrompts.swift` for its response. `LoopbackPages.authorize` opens the browser and holds the callback receiver
  until the run ends or the browser closes. `LoopbackPageBrowser.swift` confirms that the browser has been presented.

## Settings search

The Settings tab has no search field. The client keeps its search metadata (`SettingsSearch.index` in
`OctoboardClient/Settings/`) in line with the desktop through `scripts/settings-search-index.json`. The file lists
the app's entries by section and group, the corresponding desktop sections, the desktop entries and sections the app
leaves out (`omitted`, `omittedSections`) and the entries only the app has (`appOnly`). `SettingsIndexParityTests` holds the app's index to
that list and `scripts/settings-search-index.test.mjs` holds the list to the desktop's `settingsSearch.ts`, executed
through Vite with every module it imports, so a row the desktop adds, drops or regroups fails until the app follows or the
list says why not.

## Running without a daemon

A debug build launched with `-demo YES` adds two devices played by `ScriptedLink` (`DemoDevices.swift`), whose sessions
change now and then. `-demoEmptyServer YES` gives the second device an empty workspace. More launch arguments set
the state shown, for screenshots: `-demoDevice <index>`,
`-demoSession <id>` seeds the list selection. Add `-demoDetail YES` to start on that session's detail.
`-demoProjectRows YES` adds project Git summaries and nested sessions to the laptop snapshot.
`-demoSnapshotDelay <seconds>` holds the initial laptop snapshot for connection-progress tests.
`-demoOpenDevice YES` opens the laptop through the device list flow, including the failure alert when combined
with `-demoConnection disconnected`. The demo devices' loopback serves a small page on port 5173, which the demo report
links to (`Demo/DemoLoopback.swift`); `-demoLoopback nothing|refused|disconnected|failed` makes opening it fail that
way. Use `-demoPanel report|terminal|files|processes`, `-demoQuestions YES`,
`-demoConnection connecting|reconnecting|refused|disconnected|incompatible` (`refused` fails after a snapshot),
`-demoTerminal reconnecting` (drops each live stream until it exhausts its retries), `-demoLanguage <UI language tag>`,
`-demoPrompt trust|request|requests|handoff|taskRequest` (`requests` sends two at once, and `hostKey|deviceKey` ask a
connection's question over the devices), `-demoToast YES`, `-demoNotice <message>` (a titled session notice),
`-demoContextEvents YES` (changes the context size of `s-sidebar`, makes it unknown or deletes the session when a UI
test posts the Darwin notification `dev.octoboard.demo.context.grow`, `dev.octoboard.demo.context.clear` or
`dev.octoboard.demo.context.delete`),
`-demoSessionTurns YES` (sessions turn between working and done, and stop waiting or wait again, when a UI test asks,
which is told once the app has taken it),
`-demoStill YES` (no session changes by itself, for a test that presses rows by their position),
`-demoClipboard YES` (`copyToPasteboard`, the composer and an image pasted into the terminal use a clipboard of the
app's own, `PasteClipboard`, which starts with text and takes an image when a UI test posts
`dev.octoboard.demo.clipboard.image`: the Simulator shares the system's clipboard with the Mac, so a UI test that copies
passes it, and the `Octoboard` scheme passes it to the unit tests),
`-demoArchivedContexts YES` (archived sessions under another, one without a window and one with no known size),
`-demoRefuse <code>` (refuses a new workspace or an
account switch), `-demoSheet <dialog>` (shown once over the first device screen, with names in `DemoDevices.sheet`) and
`-demoArchive project|workspace` cover the workspace's dialogs and archive. `-demoDialogLog <file>` makes the laptop
record the dialogs lent to it and answer them as an application would, with `-demoDialogRefuse <type>`,
`-demoDialogVanish delete|onlyAgent` and `-demoDialogVanishFirst YES` for refusals and vanishing subjects
(`Demo/DemoClientDialogs.swift`, used by `LentDialogUITests`). `Demo/DemoAcceptance.swift` and
`Demo/DemoQueue.swift` list the arguments for states the ordinary data never reaches (failures and content this build has
no words for, a used-up account, the skill picker's states, extension requests, opened addresses shown in the app instead
of leaving it), which `DemoAcceptanceUITests` uses. `-demoWaitAfter <seconds>` makes a demo session
start waiting. The demo tasks are available from the Scheduled tasks tab. With
`-demoSheet workspaceMemory|projectMemory`, add `-demoEmptyMemory YES` to start with no memory entries. The right-pane
panel flags include `-demoFilesMode git` (the Files panel in Git mode), `-demoUnborn YES` (an empty repository before
its first commit), `-demoSidebarBranch <name>` (a different name for the demo sidebar branch), `-demoOpenFile <path>` (a file of the demo
project open in the viewer), `-demoOpenChange <index>` (a change of the Git mode open), `-demoExpand <run>` (that change's run of unchanged lines
expanded by 20), `-demoGroupByFolder YES`, `-demoEmptyReport YES`, `-demoEmptyProcesses YES`,
`-demoReportPage <n>` and `-demoChartSelect <n>` (every chart's n-th place
selected, its tooltip shown). Every demo session and shell terminal answers an attach with a paint
(`Demo/DemoTerminalOutput.swift`), echoes input (control characters in caret notation, `^[` for Escape) and follows a
client that takes it over; `-demoTerminal watching` starts them at another client's size, so a session follows it until
taken over and a running shell contributes its grid immediately. `-demoMouse YES` has their program ask for clicks
(normal tracking, SGR encoding), as Claude Code's and
Codex's TUIs do, so a click comes back echoed. `-demoTerminal permission` and `-demoTerminal question` show agent
prompts that take answers through terminal input. The laptop's daemon applies what the forms change
(`Demo/DemoRecords.swift`): creating, editing, renaming,
archiving and deleting workspaces, projects and sessions, and the settings a switch writes, each answered and broadcast
as the daemon does, and a terminal's path links name the files of the demo project. The queues
(`Demo/DemoQueue.swift`), the scheduled tasks and memory (`Demo/DemoTasksAndMemory.swift`) and the extension library
(`Demo/DemoExtensions.swift`) are answered the same way. `Demo/DemoLibraryRequests.swift` adds requests naming
an OAuth client and, only with `-demoShowAnswer YES`, closes one of them or `rules` once answered and shows the
answer as the requesting session's title, which `LibraryRequestsUITests` reads. `-resetState YES` (in
`LaunchDevices`) first forgets every saved device, every private key the keychain holds and the app's own settings.

## UI tests

`UITests/` holds XCUITest tests of the paths a person taps through, run by `pnpm --filter @octoboard/ios test:ui`
(`scripts/xcode.mjs test:ui`: the `OctoboardUITests` scheme, on the simulator `test` picks). Each test launches the
debug build in English with `-resetState YES`, `-steadyCursor YES` (the demo terminals' cursor does not blink, since
a blinking one keeps the app from ever being idle, which XCUITest waits for before each action) and, unless it asks
otherwise, the demo devices, then sets the state it starts from with the launch arguments above. A failure prints the screen's accessibility tree into the log. The tests
find controls by their accessibility labels, the English copy, so a copy change can break one; the terminal exposes the
rows on its screen as its accessibility value (`TerminalSurface`), which is how a test reads what reached it.

- For orientation-sensitive tests and screenshots, call `turnWindow(to:)` (`UITests/Support.swift`) after launch
  to wait for the window's geometry, since `XCUIDevice` can report the requested orientation before the window rotates.
- Large-text layout tests call `requireLargeText()` before launching the app. Mixed interaction and RTL tests use
  `largeTextArguments` and run at the usual size by default. Setting `TEST_RUNNER_OCTOBOARD_LARGE_TEXT=1` enables
  the dedicated tests and runs those mixed cases at the largest accessibility size.
- One file per area: the device list and a device's connection screens (`DevicesUITests`), the sidebar's navigation and
  its create, rename and delete forms (`SidebarUITests`), the sidebar header (`SidebarHeaderUITests`), the
  session rows' context rings (`SessionContextMarkUITests`), the dialogs lent to external applications
  (`LentDialogUITests`), local Settings
  (`SettingsUITests`), the terminal and composer
  (`TerminalUITests` and `ComposerUITests`), the right-hand panels (`PanelsUITests`) and the edges of the iPad's
  columns (`ColumnEdgesUITests`, which compares screenshots taken during a press with the screen at rest). The suite runs on an iPhone and an iPad
  simulator alike: a panel is opened with `-demoPanel <kind>`, and
  a step that only one layout has (the More menu opening a panel page) is checked on that one.
- Switching terminals is read from the demo terminals, which name their target in their first and last lines: a
  session switched to, or a shell tab, shows its own, and one switched back to is attached again: painted afresh by a
  live stream (its input box, which a saved preview does not draw), without what was typed into the stream before,
  and echoing what is typed into it then. The demo terminals answer what a client sends only after an attach's first
  paint, as a daemon replays before it reads what a client sends.
- `DevicesUITests` covers adding and editing devices, the scanner's manual fallback,
  the password prompt's focus, place and software keyboard in portrait and, on an iPad, in landscape (never
  submitted, so nothing is contacted), workspace state across tab and device changes, session restoration across
  launches, the connection guide, and the jump from a scheduled task run to its session. The panel tests open the
  current project's terminal, files and report from its Sessions workspace.
- `LocalNotificationsUITests` checks the workspace menu before and after visiting a session, the system settings link without a device, and the iOS permission prompt,
  returning from Settings and reopening after a permission decision.
  Set `TEST_RUNNER_OCTOBOARD_FRESH_NOTIFICATION_PERMISSION=1` and use a dedicated simulator that has yet to make a
  notification authorization decision for Octoboard. For local delivery and icon badges, run the delivery test on a
  separate simulator with permission granted or no prior decision and set
  `TEST_RUNNER_OCTOBOARD_CHECK_NOTIFICATION_DELIVERY=1`.
- `RemoteDeviceUITests` checks a first connection's prompts (the host key, the password, the offer to start the daemon)
  against a real SSH server on the Mac, which the simulator reaches at 127.0.0.1: one that accepts the password `secret`
  for any user and runs commands under a scratch home whose `.local/bin/octoboardd` has no daemon running. Its port
  goes in `TEST_RUNNER_OCTOBOARD_E2E_PORT`; without it the test is skipped. Never point it at your own account.
- `AcceptanceSessionsUITests`, `AcceptanceSessionActionsUITests` (opening a session with its launch settings, and what a
  session's menu and an archived or interrupted session offer), `AcceptanceTerminalUITests` and
  `AcceptancePanelsUITests` drive the app against a real daemon with a home of its own on the Mac, on the base class in
  `AcceptanceSupport.swift`, and compare what the app shows with what a second client reads (`DaemonPeer.swift`, which
  speaks the control and terminal protocols from the test process). The CLI cannot answer, so a conversation is a record
  the test writes into that home. `TEST_RUNNER_OCTOBOARD_ACCEPTANCE_HOST` names the scratch host's connection file, and
  `TEST_RUNNER_OCTOBOARD_ACCEPTANCE_SECOND_HOST` that of a second host for the test of two devices; without them the
  tests are skipped. `scripts/acceptance/fixtures.mjs <connection.json> --codex <path>` fills the host's home before its
  daemon first starts: repositories in every state the panels word, and a copy of the real Codex CLI without an account.
  Some tests change those repositories for good, so a run takes a fresh host. The tests keep screenshots of what no
  element tells, such as the checkerboard behind an SVG and the highlighting.
- `AcceptanceScheduledRunsUITests` checks on the same scratch host, filled with `--codex`, a scheduled task's Run now and
  run history and a session's standing notices. No model is reached: a run ends at its script, or its session stops at
  Codex's folder-trust confirmation, which the test never accepts.
- `AcceptanceNotificationsUITests` checks local notifications on the same base class: sessions of two real daemons that
  start waiting at Codex's folder-trust confirmation, the banner's device name and target, the badge's total, and no
  banner for a session on screen. It takes both hosts, each filled with `--codex` and with no session waiting, and
  `TEST_RUNNER_OCTOBOARD_CHECK_NOTIFICATION_DELIVERY=1` on a simulator of its own where the delivery test of
  `LocalNotificationsUITests` granted the permission first; without them the tests are skipped. The on-screen test needs
  an iPhone and one host, and is also skipped when the daemon answers the confirmation before the test's key arrives,
  which counts as not checked.
- `AcceptanceSkillsUITests` checks the skill picker on the same base class, for Claude Code and Codex: the prefix that
  opens it, the skills it lists beside what the daemon gives a second client, the listing after a reconnect, and a
  picked skill queued as Manual, as a slash command or as text. Its Claude Code tests are skipped unless
  `scripts/acceptance/claude.mjs <connection.json> <path>` put that CLI into the home, after `fixtures.mjs` and before
  the daemon first starts.
- `AcceptanceTerminalRowsUITests`, on the same hosts, compares the rows the app's terminal shows with those a client
  attaching at that moment is painted, before and after the link drops, and reads scrollback. The Claude Code and Grok
  Build tests are skipped unless the host's home has that CLI. Typing text that is not ASCII is left out, since XCTest
  finds no keyboard focus in the terminal, and so is pasting, which goes through the clipboard.
- The composer test checks the Paste button’s enabled state and pastes an image of its own from the demo clipboard.
- Not covered, since it reads only the system's clipboard, which the simulator shares with the Mac: the system's
  `PasteButton`, which takes connection details, and the system's paste prompt.
- Not covered, since a simulator cannot do it: scanning a QR code with the camera (the fallback to pasting and entering
  the details is covered), Face ID for the app lock and a notification while the app is suspended.

## Checks

The package scripts are `generate`, `generate:protocol`, `generate:code-theme`, `generate:markdown-cases`,
`generate:text-markdown-cases`, `generate:context-usage-cases`, `generate:account-usage-cases`, `generate:queue-cases`,
`generate:terminal-link-cases`, `build`, `test`, `test:ui`,
`test:packages` (the local package's tests on the Mac, without a simulator), `lint:swift` and `test:scripts`
([`apps/ios/README.md`](../../apps/ios/README.md) says what each does).

`pnpm verify` selects the iOS checks for a change under `apps/ios/` and for the inputs above: the lint of the scripts,
their Node tests (`test:scripts`, which include the checks that the wire types, the code theme and the image types match
what they are generated from, that the status glyphs are generated for every status the app shows, and that the settings
search index, the session order's, the context use's, the account usage's, the composer Markdown's, the short texts'
Markdown's and the web addresses' case tables, the language mapping and the language list match the desktop's), the
Swift lint (`lint:swift`, swift-format's layout and rules with warnings as errors) and the
app's tests (`test`, which builds the app and runs the scheme's tests, the app's and the package's (among them the
daemon's case tables the app's rules are held to, read by `#filePath` and registered in `IOS_READS_DAEMON` of
`scripts/verify/scope.mjs` so a change to one selects the iOS checks: the connector field cases in
`ConnectorFieldCasesTests`, the transfer scope cases, `transfer_scope_cases.json`, in `QueueTransferTests`), on the
newest available iPhone simulator, or the one `OCTOBOARD_IOS_SIMULATOR` names, so a session can test on a simulator of
its own). A quick run leaves the app's tests out, as it does the other builds and full suites. The UI tests (`test:ui`)
are not a verify step: they take several minutes on top of the app's tests and drive one simulator at a time, so they
run by hand after a change to what a screen does. The pre-commit hook formats staged Swift files with swift-format.
