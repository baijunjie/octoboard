# iOS app structure (`apps/ios/`)

`@octoboard/ios`: the native iOS client, a SwiftUI app for iPhone and iPad (iOS 18 and later). Like every other client
it holds no agent, project or session data of its own and talks to a remote `octoboardd` only over the protocol in
[`apps/daemon/PROTOCOL.md`](../../apps/daemon/PROTOCOL.md). [`apps/ios/README.md`](../../apps/ios/README.md) holds what a
developer needs to build, run and test it.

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
  colours among them) with `Resources/StatusGlyphs.json`, how each status's glyph is layered and moved (see "Brand"), the ids of the agent marks
  (`Sources/Brand.generated.swift`) and the links, license and copyright About shows (`Sources/AppConfig.generated.swift`,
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
- **Signing is local.** `project.yml` includes `project.local.yml`, gitignored and copied from
  `project.local.example.yml` by the first `generate`; it holds the developer's `DEVELOPMENT_TEAM`. A simulator build
  needs nothing in it.
- **The package scripts that build or test wait for the machine-wide heavy-step slot** (`scripts/verify/heavy.mjs`), as
  the Rust and UI test scripts do. `scripts/toolchain.mjs` checks for Xcode, swift-format and XcodeGen first and names
  each missing one with how to install it; anything but macOS is refused.

## Strings

- **Two String Catalogs, English as the source language, in the desktop window's 17 languages** (Apple's identifiers,
  `zh-Hans` and `zh-Hant` for the UI's `zh-CN` and `zh-TW`):
  - `Generated/Resources/Shared.xcstrings` (table `Shared`): the strings the app shares with the desktop window,
    generated from the UI's catalogs (`packages/ui/src/i18n/catalog.ts`, loaded through Vite's `runnerImport`, so the
    UI's TypeScript modules are read exactly as its bundler reads them) for the keys `Localization/shared-keys.json`
    names and each built-in provider's label (`provider.<id>.label`). A language whose UI catalog lacks a message is
    left out of the entry and falls back to English, as in the UI.
  - `App/Localizable.xcstrings` (the default table): the strings only the app has, written and translated here into
    the same languages, following the UI's copy rules.
  - `App/InfoPlist.xcstrings`: the Info.plist's purpose strings (Face ID's, for the app lock), in the same languages.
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
- **The screens show the language the daemon holds** (`Settings.interface_language`, the system's when unset), as every
  window does: `OctoboardFeatures/Localizer.swift` looks strings up in that localization of the bundle (English for a
  string a language lacks), and `DeviceScreen` sets the locale and the layout direction from it. Screens take their
  strings from the `localizer` environment value (`shared(_:)`, `app(_:)`) and show them with `Text(verbatim:)`.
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
  provider's module gives that message (a file name), as the desktop window's `ProviderMessage` does.
- **The whole `daemon.*` catalog is shared** (the `daemon.*`, `daemon.*.*` and `daemon.*.*.*` patterns of
  `shared-keys.json`), so a daemon failure is worded in the language shown; so is the whole `settings.extensions.*`
  catalog (its four patterns, a key of up to six segments), the Skills, plugins and connectors section's, every remedy
  (`error.recovery.*`) and every provider's own remedy (`provider.*.*.remedy`, its module's `recoveryReferences` filled
  at generation). What the desktop's `errors/codes.ts` decides per code that is not in the messages reaches the app as
  data in `Generated/Resources/DaemonCodes.json`, one record per code that needs any (`DaemonCodeRecord`,
  `OctoboardClient/DaemonWording.swift`): the choice of the message variant (`daemon.<code>.<variant>`) as a decision
  tree over the params' classes and the host's operating system, derived by running the code's `variantOf` over every
  combination that tells its branches apart (`scripts/variant-rules.mjs`, so the app holds no copy of a rule); the
  params that name an account (the default one shown by its localized name) and those that hold a record's id; whether
  the code nests another failure (and shows that failure's remedy as its own), has a remedy line (`.recovery`), is
  worded by its summary beside the system's text, is a failure notice, or has an alert title (`.alertTitle`) or a label
  for the text the user wrote (`.detailLabel`); and what the desktop's `classifyError` reads of it: the remedy its alert
  gives (`recovery`), whether it states only its cause (`causeOnly`), is a notice to acknowledge (`acknowledgedNotice`)
  or names a path its host no longer has (`hostPathGone`). The fixed words a code's message takes (`uiParams`: `PATH`,
  `Enter`, an example) are filled at generation from the same record.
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
  `docs/conventions/ui-standard.md` keeps raw text out of sight; the system alert, which holds no disclosure, puts it
  as its last line. That is the error alert and every dialog's failure alert (`Localizer.alertText`, through
  `DialogFailure`'s `.daemon` content), where it comes after the sentence, the guidance the desktop's alert body adds
  (`Localizer.guidance`, see "Recovery guidance" below) and the device. The account switch's failure alert
  (`DialogFailure`'s `.accountSwitch` content,
  `Localizer.accountSwitchFailureText`) says, after the count and the account, that they stay on their current account,
  lists each session with its short reason (its summary, or "Failed unexpectedly." for an unexpected failure it has no
  words for), says each remedy once (`Localizer.accountSwitchRemedies`: a code's own remedy line once for the code, then
  the others' remedies, saving an older item set aside first), adds the guidance to report and Report issue where one
  of them is unexpected, and ends with each session's raw text under the session's name. A failed account login
  classifies a cause it has no words for as the desktop's does, offering the guidance to report and Report issue for an
  unexpected one and the remedy of the cause the system's text names otherwise, with its raw text behind Error details
  (`Localizer.detailsText`: what the agent's CLI said, else the English text its words leave out). Behind
  Error details are the panes and forms whose desktop counterpart is a `PaneFailure`, `FailureAlert`, `FailureBody`,
  `FailureReason`, `DetailsDisclosure`, a status mark holding a diagnostic (an agent CLI's problem) or a retry status
  mark: a list that failed to load (the Files and Git panes through `Localizer.failureDetail(BrowseFailure)`, a change
  that could not be read, the processes panel), a failed lookup or detection, the models a launch could not list, the
  handoff dialog's branch check, a configuration import's failed item, settings write and an inspected account or
  connector it cannot create, an account's sharing change that did not finish, an agent CLI's problem, an agent's
  connectors that could not be read, a server's Status sheet (the connection's detail and an expired sign-in's reason;
  a popover on the desktop, a form here), and the viewer's failure. The bare line stays where it already sits behind a
  disclosure or in a popover: an interaction card's failed answer, behind its Details, a failure mark's popover (whose
  browse failure takes the same `failureDetail`, and whose mark beside a local MCP server that failed to start holds
  only what the server said), a failed run's Details and a standing notice's entry in the banner's list. Where the
  desktop says the failure inside a sentence of its own or on a status line (a toast, the composer's notice, a system
  notification), the app shows the generic sentence alone (`Localizer.message`, `failureSentence`). A standing notice of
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
  configuration import's reasons, the account switch's row for the session, a standing notice's nested failure). Where
  the desktop words a failure with `daemonMessage` instead, the app leaves the cause out too: a queued message's failure
  mark, a standing notice's own line, a scheduled run's notification, the daemon update's own failure. An unexpected
  failure is titled "Unexpected error" and asks to be reported instead. A surface names a remedy for its failure where
  the desktop's counterpart does (`ErrorClassifier.appDataRecovery` for a write to the application's own data, such as a
  setting or the order of the agents or accounts, and `modelChangeRecovery` for Change model), carried with the failure
  (`PresentedError.recovery`, `DialogFailure.recovery`) into its classification, guidance and Report issue;
  `hostPathRecovery` and `pathLinkRecovery` are ported too, though no surface of the app opens a path. The code a
  message is worded under takes the desktop's own cases (`DaemonWording.messageCode`: a project folder offered for the
  trash again, a shell-environment timeout refusing a request). The remedies with a control (`ErrorRemedy`, the
  desktop's `recoveryAction`, which `ErrorCenter.recoveryOf` reads from the classification) add a button: Manage
  accounts or Add agent (`ErrorRemedy.settings`), Settings at Agent accounts on the failure's device, or Download Git
  (`LinkRemedy`), a page the interface opens. The error alert's Settings is the device's sheet, taking the place of
  Settings open on another page. The desktop's Change model button has no surface: the one failure giving it is the
  Change model dialog's own, which stays open under its alert. A dialog's failure alert offers the same control, for its
  one failure or the one remedy every failure of a batch shares (`Localizer.dialogRemedy`, the desktop's
  `sharedRecovery`), and takes the provider's own way to log in through the device the dialog is on (`\.deviceClient`),
  for a batch from the failure its remedy line is said for. Its Settings is drawn over the dialog, as the desktop draws
  Settings over an open dialog, so closing Settings returns to the dialog with what was typed in it; a dialog with
  nothing left to try (`DialogFailure.closesDialog`: an account switch batch done with failures, a handoff whose work
  moved) closes and Settings takes its place, and within Settings the open Settings is steered to Agent accounts
  (`settingsSteering`, the desktop's `openSettingsAt`) rather than another drawn over it: the sheet or page the alert
  stood over closes, with what was typed in it, as `docs/conventions/ui-standard.md` sets out, the search clears, and
  Agent accounts opens afresh (`SettingsTarget.nonce`) unless its own page already shows and no Add agent is asked for:
  a page of Settings' own stack is replaced at once, as the desktop goes straight to the section, and only a sheet is
  closed first and waited for (its `onDisappear`, since a sheet opened while another closes is dropped), told apart by
  the navigation stack the alert's view is in (`SteerMove`, `NavigationStackReference` in `Settings/SettingsSteering.swift`).
  Only an alert's buttons take its failure off, so one still queued as its view goes is not lost. The steer begins as
  its remedy is pressed (`SettingsSteering.begin`), before it moves: a steer that will move makes a page or sheet shown
  before it say no more of its queue, and what that held goes up to Settings (`SheetPresence.handUp`); one asking for
  Add agent holds Settings' own alert at once (`SettingsAlertHolds`, a slot each steer takes over, beside each page's
  own hold while it has a sheet open, each released only by its holder), so Settings says what it holds once the sheet
  over Agent accounts closes, not over the page on its way out. A dialog that closes itself when its subject
  goes takes a Settings drawn over it along. The ports are held to the desktop's modules by case tables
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
  later than the latest release. The baseline is now the first release of generation 7, 0.2.0-beta.2, with 0.2.0-beta.3,
  0.2.0-beta.4, 0.2.0 and 0.2.1 under `later/`. A field one of them does not send comes back as an optional, which the
  app reads with the meaning a released daemon had, only through `OctoboardClient/ReleasedDaemonDefaults.swift` (one
  extension per type): a session's `status_changed_at`, which none of them sends, is read as 0 (`statusEnteredAt`), as
  the desktop's `status_changed_at ?? 0` reads it. Also there are the notification switches of settings not yet received
  (`Optional<ControlOutput.Settings>` reads `notify_session_waiting` and `notify_scheduled_task_failed` as on and the
  other two as off, as a daemon that sends none notified). An absent `message_queues` in a snapshot is a daemon without
  the composer queue (`DeviceStore.queueOffered`), whose composer keeps `send_message`. A feature a daemon of the
  generation lacks is offered through an `offers…` accessor beside that extension, which `DeviceStore` names, where the
  daemon would take its requests and drop the fields it does not know; none is needed now. A feature that only the
  daemon's version from `hello` tells, because an older daemon refuses its requests, is offered through an `offers…`
  accessor on `DaemonVersion` in the same file, which `DeviceClient` names: `offersSourceInspection`, from 0.2.1 (a
  pre-release of it, or a version the app cannot read, counted as older), decides whether Import inspects a source
  (see "Skills, plugins and connectors"). `host.export_projects`, a
  capability flag the daemon sets, is read where the export screen offers its choice of projects. `ReleasedDaemonTests`
  decodes a first-release snapshot and holds the rest.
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

- **A device is a saved remote daemon** (`OctoboardTransport/Device.swift`), with the desktop application's fields:
  name, user, host, port, the pinned host key fingerprint, the `octoboardd` path, and whether it signs in with a
  password or its device key. `DeviceRepository` keeps the list as JSON in Application Support, with no secret in it.
  A device is added from the connection details a QR code carries (`ConnectionDetails`, the same reading as the
  desktop window's `connectionDetails.ts`), pasted, or typed.
- **The rest of the app reaches a device only through `DaemonLink`** (`DaemonLink.swift`): its states, a control
  connection per connection made (the `hello` already checked), terminal connections, `connect()` and
  `disconnect()`, and a `LinkPrompter` the app supplies for the password, a host key to confirm and an offer to start
  the daemon. Nothing outside the transport knows the link runs over SSH, so a relay can replace it.
- **`ManagedDaemonLink` is the link's logic, the desktop remote window's** (`apps/desktop/src-tauri/src/remote/`,
  which it follows step for step):
  - sign in with the device key, else a password held for this link's reconnections only;
  - check the host key against the pinned fingerprint, or, at the first connection, stop at the key exchange before
    any credential is sent (`HostKeyPolicy.confirmFirst`), have the user confirm the key and sign in with it pinned,
    pinning it on the device once the connection succeeds;
  - tell the remote shell apart (`echo %OS% $env:OS`) and find `octoboardd` at the device's path or the usual
    places (`RemoteShell`);
  - read the owner key with `address --json` over each new connection, never storing it, and map its exit statuses
    to `LinkFailure`s (`AddressOutcome`), offering to start a daemon where none runs;
  - refuse another protocol generation, at the `address --json` answer and at the `hello`, without reconnecting;
  - after a password sign-in the user can see, ask whether to add the device's own key (`LinkPrompter.offerDeviceKey`,
    naming the authorized keys file and the line's mark). On yes, make the Ed25519 key, append it with the desktop's
    own scripts and comment (`Octoboard on <phone name>`, `AuthorizedKeys.swift`), check that a sign-in with it is
    accepted, to the machine and pinned host key it was added for, and only then switch the device to it. A no is
    remembered with the device (`DeviceKeyRecord.declined`) and takes back a key still held; a question left
    unanswered (cancelled, disconnected) is remembered as nothing. The add and its take-out run in a task a
    disconnect does not cancel, since a cancelled SSH command is never sent, so whether to undo is decided on what the
    add really did; a disconnect or a change of the device's account or machine meanwhile undoes it, a connection
    being signed in to is left to the key change that runs over it (`keyChangeHost`), and the private key is
    deleted only once its line is known to be gone, so a key whose line may still be on the host stays for the
    next add and for the clean-up before uninstalling;
  - run each protocol connection over its own `octoboardd proxy`, speaking HTTP and WebSocket itself
    (`WebSocket.swift`: a loopback `Host`, no `Origin`, the owner key in the query);
  - reconnect after a drop with the desktop's backoff (1, 2, 4, 8, 16, then 30 seconds; the failure count starts over
    only once a connection has carried its `snapshot`), waiting 5 minutes after a refusal, and read the owner key again
    when the daemon refuses it.
  Each step is bounded by a timeout, and a result that arrives after the link gave up on it is closed, not leaked.
  The heartbeat is the client's (`DeviceClient`), which closes a connection that falls silent; the link waits for a
  connection to end (`ControlSocket.ended()`) without reading its events.
- **The authorized keys' commands are the desktop's.** `OctoboardTransport/AuthorizedKeys.swift` holds the scripts that
  add and take out the device key's line, for POSIX and Windows hosts, copied word for word from
  `apps/desktop/src-tauri/src/remote/authorized_keys.rs` and held to it by `AuthorizedKeysParityTests`
  (`IOS_READS_NATIVE` in `scripts/verify/scope.mjs` selects the iOS checks when that file changes).
  `DeviceKeyRemoval.swift` takes a device's key back as the desktop's `key_removal.rs` does, when a device is removed,
  pointed at another account or machine, or its key turned off: sign in with the key, take its line out, then delete
  the private key; a host that cannot be reached or does not hold the line holds nothing up, and the result says which
  line stays where (`DeviceKeyRemoval.Outcome`).
- **`OctoboardSSH` carries it over SSH with Citadel** (`CitadelConnector`, exact 0.12.1, for `withExec`, an exec
  channel with standard input). Device keys live in the Keychain (`KeychainDeviceKeys`: this device only, while
  unlocked, never synced); removing a device takes its key back first (`DeviceKeyRemoval`) and then deletes it. Keyboard-interactive sign-in is not supported (SwiftNIO
  SSH has no such method), and a server that accepts no password sign-in cannot be told apart from a refused
  password: Citadel gives its authentication delegate one call, so the methods a server lists after a refusal never
  reach it, and both are `authenticationFailed`, whose message names the possibility.
- **The device list** (`OctoboardFeatures/Devices/`): `SavedDevices` owns the saved devices and their links and is the
  `LinkPrompter`; the list shows every saved device with its state, the QR scanner (VisionKit's data scanner, with
  paste and manual entry where it is unavailable, as on the simulator), the add and edit form, the prompts and one
  message per `LinkFailure` (`FailureMessage.swift`), the notice of what taking a device's key back left behind
  (`KeyRemovalWording.swift`), and the entry to the clean-up before uninstalling (`Settings/UninstallCleanup.swift`,
  state in `OctoboardClient/Settings/DeviceKeyCleanup.swift`): it takes back every installed key at once and removes
  the private keys the Keychain still holds, reachable from the list without connecting to any daemon, where a
  daemon's Settings only say where it is. `LaunchDevices` (debug builds) sets devices up from launch
  arguments to check the app against a daemon without driving its screens.
- Tests: `OctoboardTransportTests` runs the link against scripted machines and a scripted daemon channel (with
  `AuthorizedKeysParityTests`, `DeviceKeyTests` and `WebSocketFramingTests` beside it);
  `OctoboardSSHTests` runs Citadel against a scripted Citadel SSH server (sign-in, host keys, commands, the device key)
  up to the protocol connection, which that server's exec cannot carry (its exec's standard input does not reach the
  command reliably); the protocol connection over SSH was checked against OpenSSH and a real daemon.

## Brand

`scripts/brand-assets.mjs` builds `Generated/Resources/Brand.xcassets` from what the desktop window draws with:

- `AccentColor`, the app's global accent: the `--accent` of HeroUI's default theme, which the UI's stylesheet imports,
  converted from `oklch()` to sRGB.
- `AgentMark/<id>`: each built-in provider's mark (`packages/ui/src/providers/agentMarks.ts`) as a vector image, a
  template (drawn in the text colour) when the UI draws it in `currentColor`, its own colour otherwise. The minified path
  data is spaced out first, since Core SVG does not read an arc's run-together flags.
- The application icon is the desktop application's Icon Composer document,
  `apps/desktop/src-tauri/icons/AppIcon.icon`, referenced by the manifest.
- The session status glyphs, generated by `scripts/status-glyphs.mjs` from the desktop window's `StatusIcon`
  (`packages/ui/src/components/status/StatusIcon.tsx`): it renders the component for every status the window shows
  (`ShownStatus` in `OctoboardClient/SessionStatus.swift`) to markup, executing it with everything it imports, and reads
  the markup back as `StatusGlyph/<image>` (a template image of each drawn SVG), `StatusGlyph/<colour token>` (each
  colour resolved from HeroUI's theme and the UI's palette, light and dark) and `Resources/StatusGlyphs.json`, which says
  per status, at the regular and the compact size, which layers are drawn in what size and colour and which motions
  they run, read from the stylesheets' `--animate-*` declarations and keyframes.

Everything else is system controls and system fonts. `OctoboardFeatures/StatusGlyph.swift` draws a glyph from that
description (nothing where the bundle has none), with the window's motion, still under reduced motion. The app's
`StatusGlyphTests` hold the bundle to a description and its assets for every status, and
`scripts/status-glyphs.test.mjs` holds every status the app shows to a generated glyph.

## Directory map

| Path | Role |
|---|---|
| `project.yml`, `project.local.example.yml` | The XcodeGen manifest (the app target `Octoboard`, the test targets `OctoboardTests` and `OctoboardUITests`, the schemes `Octoboard`, which also runs the local package's four test targets, and `OctoboardUITests`) and the template of the local signing settings |
| `App/` | The app target: the entry point, the screen shown with no device (`NoDevicesView.swift`), `AppIdentity.swift` and the app-only String Catalogs |
| `AppTests/` | The app's unit tests (Swift Testing), hosted in the app on a simulator, for what needs the app bundle: its localizations and plural messages, the daemon failure wording, the error alert, the case tables of the failure classification and the issue report, how a steer within Settings moves and tells its own stack's pages from a sheet (`SettingsSteeringTests`), value isolation, the demo queue, the notice toast, the status glyphs' assets, and where a tap on the composer's leading marks puts the caret (UIKit, absent from the package tests) |
| `UITests/` | The UI tests (XCUITest, target and scheme `OctoboardUITests`): one file per area, on the base class in `Support.swift` |
| `Packages/OctoboardKit/Sources/OctoboardProtocol/` | The wire types: the generated `*.generated.swift` and the hand-written `ProtocolSupport.swift` |
| `Packages/OctoboardKit/Tests/OctoboardProtocolTests/` | The wire types' tests and their JSON fixtures |
| `Packages/OctoboardKit/Sources/OctoboardTransport/` | The transport's interface (`DaemonLink.swift`, `Device.swift`) and its SSH-independent logic: `ManagedDaemonLink`, `RemoteHost.swift` (the seam an SSH implementation fills), `RemoteCommands.swift` (shells, commands, `address --json` outcomes, the generation check, fingerprints), `AuthorizedKeys.swift` (the commands that add and take out the device key's line, the desktop's word for word) and `DeviceKeyRemoval.swift` (taking a device's key back), `WebSocket.swift`, `Sockets.swift`, `ConnectionDetails.swift`, `DeviceRepository.swift` |
| `Packages/OctoboardKit/Sources/OctoboardSSH/` | The SSH implementation on Citadel (`CitadelConnector.swift`) and device keys (`DeviceKeys.swift`: the Keychain store and the Ed25519 key maker) |
| `Packages/OctoboardKit/Tests/OctoboardTransportTests/`, `OctoboardSSHTests/` | The transport's tests: parsing and commands, the link's flow against scripted machines, the authorized-keys commands against the desktop's, Citadel against a scripted SSH server |
| `Packages/OctoboardKit/Tests/OctoboardTestSupport/` | A library target the test targets share, so none depends on another: `Time.swift` (`eventually`, which waits on the state a test asserts, and `ManualTime`, the injected time of code with a timer) |
| `Packages/OctoboardKit/Sources/OctoboardFeatures/Devices/` | The device list, adding by QR, paste or form, the connection prompts, the per-failure messages, `LaunchDevices` (debug builds) |
| `Packages/OctoboardKit/Sources/OctoboardClient/` | Each device's client state: `DeviceStore` (the daemon's records, filled from `snapshot` and the deltas), `DeviceClient` (takes each control connection of the device's `DaemonLink`, pairs requests with replies, keeps the heartbeat, maps the link's state to `ConnectionState`, and delivers a console's or project's deletion also as a `session_deleted` for each session it takes, so what is kept per session listens to that event alone), `ConnectedDevices` (every device kept connected, the one shown, the shared `ErrorCenter`), the status and order derivations (`SessionStatus.swift`, `SessionOrder.swift`, ported from the UI's `sessions/sessionStatus.ts` and `sessions/order.ts`, with the console avatar's badge as `ConsoleBadge`; `DeviceStore.rankEntries` is the app's record of when it saw each session enter its rank, kept per device across snapshots as a desktop window's store keeps it), `DaemonWording.swift` and `ListWording.swift` (how a daemon failure is looked up and how a list is joined, see "Strings"), `ErrorClassification.swift`, `IssueReport.swift` and `IssueReportCleaning.swift` (the failure classification and the prefilled Issue, see "Recovery guidance" and "Report issue"), `MessageSplit.swift` (a message split around its one argument, for a line drawn in pieces that give way in turn, such as a quota headline), `Navigation.swift` (the interface's navigation state, panel availability, swipe precedence, docking capacity, the swipe tracker; pure, so tested on the host), `PerDevice.swift` (the registry of what is made once per device's client, such as its terminals, followed conversations and session holds, dropped with the device), `JavaScriptSpace.swift` (JavaScript's whitespace, which the ports of the desktop's composer and terminal link patterns share), and the test double `ScriptedLink` with `ProtocolFixtures` |
| `Packages/OctoboardKit/Tests/OctoboardClientTests/` | The client state's tests: snapshot, deltas and replacing snapshot, requests, heartbeat, reconnecting, the derivations and the navigation rules, and a file per feature area beside them. `SessionTestSupport.swift` holds the fixture builders they share and `afterQueuedWork`; waiting and time come from `OctoboardTestSupport` (`eventually`, `ManualTime`). `SessionOrderCaseTests` runs the case table `scripts/session-order-cases.json` (sessions with the daemon's status stamps and the rank entries a client observed) through the app's order and statuses, and `MarkdownDesktopCaseTests` the composer Markdown's case table `scripts/markdown-cases.json` (texts with the desktop editor's block nodes, hidden marks, styles and quoted lines) through `MarkdownTree`, `MarkdownInline` and `LiveMarkdown` |
| `Packages/OctoboardKit/Sources/OctoboardClient/Sessions/`, `Projects/`, `PromptStore.swift`, `NavigationFocus.swift` | Session management's pure logic, ported from the desktop UI and tested on the host: the session dialog's account, agent, model and launch rules and request builders, resuming a conversation by its ID (`ResumeConversation`, with the lookup of where it is held, `ResumeLookup`), what the app has under way for a device's sessions (`SessionHolds`: resumes asked for, account switches not finished), handoff, account switching, the session menu's rules and requests, archive scope and rows, history states, focus-mode content; the project and console forms (validation, edits sent with `base_versions`, following changes made elsewhere), host paths, git badge and pull outcomes, project removal; the prompts the daemon addresses to the user (folder trust, session requests, among them the requests to change the extension library, a connector or a plugin's MCP server, whose sentence and carried values, the rules a change gives among them, `Prompts/ExtensionRequests.swift` words and `OctoboardFeatures/Prompts/ExtensionRequestSections.swift` shows, a package's current rules read through `PackageRulesModel`, answered with plain Approve or Refuse), cleared by each `snapshot` and refilled by its replay; focus mode and archive view navigation |
| `Packages/OctoboardKit/Sources/OctoboardFeatures/Sessions/`, `Projects/`, `Prompts/`, `Archive/` | Session management's screens: the session dialog and the dialogs that change a session, the session menu and its confirmation sheets, stopped-session cards and history; project and console dialogs, menus and the git badge; the prompt sheets; the archive view and focus mode. They plug into the sidebar and the session area through fixed types (`SessionMenu`, `ProjectMenu`, `ConsoleMenu`, `ProjectBadge`, `SessionContent`, `ArchiveView`, `FocusSidebar`, `.devicePrompts`) and present dialogs as `SheetRoute`s through the device's `SheetPresenter` (`@Environment(\.sheets)`) |
| `Packages/OctoboardKit/Sources/OctoboardClient/Settings/` | Settings' pure logic, tested on the host: the sections a remote client offers and the search index of their rows (`SettingsSearch.swift`, with the daemon's switches and their copy as `DaemonSwitch`), the checked settings write (`SettingsWrites.swift`: each write names the versions it was based on, and a press is dropped while the store has not caught up with the last one), the settings the app holds itself (`ClientSettings.swift`: theme, Markdown style, terminal font size, sorting and the app lock, one JSON object in `UserDefaults`, read field by field, global across the saved devices on purpose, where a desktop window keeps its own per daemon), the raised hand's notification and badge rule and the watcher that follows every connected device, honouring each daemon's `notify_session_waiting` (`WaitingNotifications.swift`), the app lock's state (`AppLock.swift`), the daemon's own update state and its restart with the handover check (`DaemonUpdateState.swift`, `DaemonUpdateController.swift`, `RestartConfirmation.swift`), configuration export and import (`Configuration*.swift`, with `ClientSettingsDocument.swift` mapping the client-held settings into and out of a document), the clean-up before uninstalling (`DeviceKeyCleanup.swift`: the keys in effect, taking them all back), and under `Accounts/` the agents and accounts: their order, request builders, account forms, login presentation and questions, the sign-in hint, account capabilities, sharing, CLI versions, removal, provider settings, the no-agent state and the MCP inventory; the skills, plugins and connectors library is under `OctoboardClient/Extensions/` (see "Skills, plugins and connectors") |
| `Packages/OctoboardKit/Sources/OctoboardClient/ErrorRemedies.swift` | The control a failure's remedy offers, by the classification's remedy (`ErrorRemedy.of(recovery:)`): Manage accounts and Add agent, Settings at Agent accounts on the failure's device (`ErrorCenter` opens it through `DeviceClient.settingsRequest` as the device's sheet, replacing whatever sheet is open; a dialog's failure alert draws it over the dialog, puts it in a closing dialog's place, or steers the Settings it is in), and Download Git, a link the interface opens |
| `Packages/OctoboardKit/Sources/OctoboardClient/Activity/`, `OctoboardFeatures/Activity/` | The account usage panel (agent tabs, quota windows and states, usage-limit resets) and the processes overview (process trees and their memory counted per project and console session, polled; the jump to an owner's Processes panel), opened from the sidebar's foot |
| `Packages/OctoboardKit/Sources/OctoboardFeatures/Settings/` | Settings: one sheet (`SettingsDialogs.settings`, opened from the sidebar's foot, `SidebarFooter`) listing the sections, with a search over every section's rows; each section a grouped form in a file of its own (`DaemonSettingsSections.swift` for General, Agent behavior, Git, Trusted folders and About, `ClientSettingsSections.swift` for Appearance, Notifications and App lock, `AccountsSettings.swift` with `Accounts/`, `UpdatesSettings.swift`, `ConfigurationSettings.swift` with `Configuration/`, `Extensions/` for Skills, plugins and connectors; there is no Access section, which the daemon refuses to change from a remote client). Dialogs inside Settings are pushed onto its own navigation stack or presented as a sheet over a section (the Accounts and the Skills, plugins and connectors sections' dialogs), never through the `SheetPresenter`, which holds Settings itself. A dialog's failure alert can also draw Settings over its dialog, as a sheet of the dialog's own, and a failure within Settings steers it to Agent accounts (`SettingsSteering.swift`: the steer, how it moves from a page or a sheet, Settings' navigation stack read from UIKit, and the holds on Settings' alert; see "Recovery guidance"). Also the app-wide environment (`AppEnvironment.swift`: `AppInfo`, the client-held settings, the lock, the system notifications), the system's notifications (`SystemNotifications.swift`), the lock's cover, in a window of its own above the app's alerts and sheets, and LocalAuthentication (`AppLockGate.swift`), `UninstallCleanup.swift` (the clean-up screen the device list opens, and the row in Settings' Cleanup section that says where it is), and the demo device's data for these screens (`Demo/`) |
| `Packages/OctoboardKit/Sources/OctoboardClient/Terminal/`, `OctoboardFeatures/Terminal/` | Terminals: the stream and its engine interface, `DeviceTerminals`, pasted images, path links (`Links/`), standing notices, `QuotedText`, the Terminal panel's tab rules (`ShellTabs`); the SwiftTerm surface, `TerminalScreen`, the session terminal, the standing notice banner, the Terminal panel (see "Terminals") |
| `Packages/OctoboardKit/Sources/OctoboardClient/Composer/`, `OctoboardFeatures/Composer/` | The session composer shared by the message view and the conversation view (see "The message view"): the draft and its chips (`ComposerDraft`), attachments and uploads (`SessionComposer`, `AttachmentUpload`, `UploadSlots`), the pickers' logic (`Mentions`, `MentionPicker`), live Markdown (the syntax tree `MarkdownTree` with its parser in `MarkdownTree+Parser.swift`, the inline parser `MarkdownInline`, `LiveMarkdown`, `MarkdownLists` with `MarkdownListDocument`, what its commands read from the tree), the composer queue, transferring a queued message and its VoiceOver hand-off (`ComposerQueue`, `QueueTransfer`, `QueueHandoff`); `ComposerBar` with the attach control and send-mode menu, its text view `ComposerEditor`, `MentionPickerView`, `QueuedMessageList`, and `ComposerInput`, through which Files and the viewer write into the selected session's composer |
| `Packages/OctoboardKit/Sources/OctoboardClient/ScheduledTasks/`, `Memory/`, `OctoboardFeatures/ScheduledTasks/`, `Memory/` | The scheduled tasks page and the memory screens with their state (see "Scheduled tasks and memory") |
| `Packages/OctoboardKit/Sources/OctoboardClient/Conversation/`, `OctoboardFeatures/Conversation/` | The message view (see "The message view"): the feed a client holds (`ConversationFeed`), its rows (`ConversationRows`), what an opened tool call shows (`ToolCallDetail`), following one session (`SessionConversation`, per device `DeviceConversations`), the view each session is shown in (`SessionViewChoices`), the answer form of a pending interaction (`InteractionCard`); the list, its rows, tool call cards and interaction cards (`InteractionCardView`) |
| `Packages/OctoboardKit/Sources/OctoboardFeatures/` | The screens: `DevicesRoot` (the device list or the selected device, the error alert), `DeviceScreen` (connection screens, the narrow sliding layout and the wide docked layout, the top bar), `SidebarView` (console switcher, session and project rows), `PanelViews`, `StatusGlyph`, `SideSwipeGesture` (a UIKit pan recognizer), `ConnectionViews`, `Localizer` with `DaemonErrorWording.swift` (its daemon failure wording), `NoticeToast` (a daemon notice about a session as a toast), `DialogFailures.swift` (a dialog's failure alert, its remedies, the failures a sheet hands up, and the queue a page steered away from stops saying), the shared small views and modifiers (`pendingLabel`, `SoftBadge`, `CopyButton`, `TypeToConfirm`, `UnsavedChanges`, `FittingLabeledContent`, `ConfirmSheet`, `PlainTextInput.swift`, `AccessibilityModifiers.swift`, `GroupedSections.swift`, `SelectedFraction.swift`, see "Where new code goes"), and `DemoDevices` with `Demo/`, the scripted daemon's answers per area (debug builds only) |
| `Packages/OctoboardKit/` | The local Swift package with the app's code outside the app target, one library per responsibility: `OctoboardProtocol` (the wire types), `OctoboardTransport` (the SSH transport and the connections over it), `OctoboardClient` (the client state of each device) and `OctoboardFeatures` (the screens) |
| `protocol-baseline/` | The protocol baseline the generator holds the wire types to: the output schemas and `release.json` of the first release of the current protocol generation, and under `later/<version>/` those of each later release of it (see "Wire types") |
| `Localization/shared-keys.json` | The UI catalog keys the app takes, besides the providers' labels |
| `scripts/` | `generate.mjs`, `protocol-bindings.mjs`, `shared-strings.mjs`, `variant-rules.mjs` (a daemon code's variant rule as data), `brand-assets.mjs`, `code-theme.mjs`, `xcode.mjs` (build, test and UI test), `swift-format.mjs` (the Swift lint), `toolchain.mjs`, with their Node tests beside them, and `settings-search-index.json` with its parity test, `status-glyphs.mjs` (the session status glyphs, see "Brand") and the tests that hold the app's copies to the desktop's sources (`session-order.test.mjs` with the case table `session-order-cases.json`, `markdown-cases.test.mjs` with the case table `markdown-cases.json` its generator `markdown-cases.mjs` writes, `error-cases.mjs` writing the failure classification's and issue report's tables, `error-cases.test.mjs` holding them to a fresh run, the desktop's modules loaded as one graph through `error-ports.ts`, `apple-localization.test.mjs`, `language-names.test.mjs`) |
| `.swift-format` | The swift-format configuration, used by the pre-commit formatter and the Swift lint |
| `Generated/`, `Octoboard.xcodeproj`, `project.local.yml`, `build/` | Generated or local, gitignored |

## Dependency direction

- In `OctoboardKit`, each library depends only on the ones below it: features on the client state, the client state on
  the transport and the protocol, the transport on the protocol; the app target depends on the features. The package
  also lists macOS, so the libraries below the features can be tested on the host with `swift test`.
- Third-party dependencies are Swift packages pinned to exact versions (`exact:` in `Package.swift`), their own
  dependencies included. SwiftTerm runs a build tool plugin of its own, so `scripts/xcode.mjs` passes
  `-skipPackagePluginValidation` to `xcodebuild`, which would otherwise stop until the plugin is trusted in Xcode.
- The generator reads the UI's catalogs and provider modules, the daemon codes' records (`errors/codes.ts` and what it
  imports, `errors/causes.ts`), the UI's manifest (to resolve HeroUI's theme), the desktop scripts' language mapping and
  `config/app.json`; the code theme generator reads the viewer's `viewer/code/codeTheme.ts` and `viewer/content.ts` and
  the Shiki themes the UI pins; the status glyph generator runs the desktop's `StatusIcon.tsx` with every module it
  imports and reads the stylesheets that declare the animations and colour tokens; the settings search parity test runs
  `settings/settingsSearch.ts`, and the session order test `sessions/order.ts` and `sessionStatus.ts`, each with every
  module it imports; the manifest takes the desktop application's icon, and the authorized-keys parity test reads
  `remote/authorized_keys.rs`; the connector field test and the queue transfer test read
  the daemon's case tables `apps/daemon/testdata/connector_field_cases.json` and `transfer_scope_cases.json`; the protocol generator reads `contracts/protocol/` and
  `protocol-baseline/`. These reads are declared in `scripts/verify/scope.mjs` (`IOS_READS_UI`, whose import closures
  of `settingsSearch.ts`, `StatusIcon.tsx` and the order modules `uiImportClosure` derives, so a module they start to
  import needs no edit there; `IOS_IMPORTS_DESKTOP`, `IOS_READS_NATIVE`, `IOS_READS_DAEMON`, and the iOS app among the
  consumers of `PROTOCOL_SCHEMA`), which selects the iOS checks when one of those files changes. The other way, a verify test imports the generators
  (`VERIFY_READS_IOS`: `status-glyphs.mjs` and `brand-assets.mjs`) to hold `IOS_READS_UI` to the UI sources they name.

## Where new code goes

- A screen goes in `OctoboardFeatures`; state and requests in `OctoboardClient`, including navigation rules that can be
  stated without SwiftUI, so that they are tested on the host; connections in `OctoboardTransport`;
  wire types in `OctoboardProtocol`. The app target keeps only the entry point and what needs the app bundle.
- A string the desktop window already has is added to `Localization/shared-keys.json`, never copied; a string only the
  app has goes in `App/Localizable.xcstrings`, translated into every language.
- Notices that need no answer are toasts (`OctoboardClient/ToastCenter.swift`, one for the app in
  `ConnectedDevices`, shown by `OctoboardFeatures/ToastStack.swift` at the root and over sheets, reached through
  `@Environment(\.toasts)`); failures never are: they go to the error center or a dialog's own alert.
- A generated input goes under `Generated/`, written by `scripts/generate.mjs`.
- What is made once per device's client (a registry of models, such as the terminals) is a `PerDevice`
  (`OctoboardClient/PerDevice.swift`), so removing the device drops it with the rest.
- Shared view entry points in `OctoboardFeatures/`: a control's 44 pt touch area, a disclosure's expanded state and
  chevron, the narrow layout's VoiceOver focus targets, announcements, a menu item that shows why it is disabled and the
  Reduce Motion rule are in `AccessibilityModifiers.swift` (`touchTarget`, `accessibilityExpanded`, `DisclosureChevron`,
  `PaneFocus`, `announcedOnAppear`, `ReasonedMenuButton`, `motion`); every field for text that is not prose takes
  `plainTextInput` and one that must keep focus while a save is in flight `LockableText` (`PlainTextInput.swift`); one
  option of a radio list is a `RadioRow` (`RadioRow.swift`), a line of small print under a row a `Footnote`, a line
  saying what is wrong with what was typed a `FormError`, a field with its name shown above it a `LabelledField` and the
  system's own words behind Details a `DetailsDisclosure` (`SmallPrint.swift`); how many of a list's checkboxes are
  ticked is a `SelectedFraction` (`SelectedFraction.swift`); subviews in a row that wraps by the space there is are a
  `FlowLayout` (`FlowLayout.swift`); a failure over a dialog is a `DialogFailure` (`dialogFailure`), and one of work a
  sheet started that may end after the sheet is gone goes through its `SheetPresence` (the sheet wired with
  `sheetFailures`), which hands it up to the first view under the sheet still up that holds failures (`heldFailures`:
  the Extensions section, then Settings) (`DialogFailures.swift`, with the failure alert's remedies and
  `SettingsSteering`); a confirmation over a device's screen is a `ConfirmSheet`; a page of many grouped sections is
  `GroupedSections` (`GroupedSections.swift`), with `LabeledPicker` for its pickers, in place of a `Form`: a `Form` with
  that many sections crashes UIKit's focus system on an iPad with a hardware keyboard while it scrolls, so a new form of
  more than about seven sections takes it.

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
  preview. It attaches as a watcher, laying the engine out at the size the `size` frames say; `takeOver()` sends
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
  carries the key row above the keyboard (`KeyAccessoryBar`: Escape, Tab, a held Control, the arrows). Nothing else
  imports SwiftTerm.
- **Links**: SwiftTerm finds and opens web addresses itself (OSC 8 and plain text), handed to the system browser. File
  paths are the stream's `pathLinks` (`OctoboardClient/Terminal/Links/`), ported from the desktop window's
  `terminal/links/`: `TerminalLines` reads rows as logical lines (soft wraps, a line the program broke, table cells),
  `PathLinks` finds the candidates and where they are, and `PathLinkCache` asks the daemon (`probe_path_links`, for the
  session's or shell terminal's project) in batches of at most 64, two at a time, keeping answers 30 s (found) or 10 s
  (not), and is cleared whenever the screen is drawn afresh. The app answers as a remote window of the desktop
  application does: a folder is a link only with a README or index file, and nothing opens on the host. The surface
  reads its rows through SwiftTerm's content snapshots, underlines the found cells in the accent colour over the text
  (SwiftTerm cannot colour other cells), and a tap on one (`TerminalEngine.linksChanged()` redraws them) opens the file
  in the viewer over the terminal (`PathLinkOpening`): a project file from its place, at the path's line; a file in a
  temporary directory through `read_path_link` (`FileTarget.linkedPath`, which a download reads with
  `read_file_range`'s path-link form); a folder's entry file. The engine's own tap waits for the link tap to fail, so a
  tap on a link neither raises the keyboard nor reaches the program; a tap beside a grid scaled to fit, outside the
  engine, takes the input as a tap on the screen does. A tap on the grid always takes the input, as a click in the
  desktop window's terminal does, also where the program asks for clicks, when SwiftTerm on its own would only send the
  click: the engine reports the click first, at the place tapped as the grid then stands, and the surface raises the
  keyboard after it, so the grid the keyboard shrinks does not move the click; a tap on a web or path link only opens
  it. For VoiceOver the surface is a container
  (`TerminalSurface`): one element for the rows on screen and one per path link after it, each link keeping its element,
  and so VoiceOver focus, as the screen scrolls (`ShownPathLinkElements`, in `OctoboardClient/Terminal/Links/`, which
  pairs the links shown now with those held by name and place; a touch finds the link under the finger, else the rows).
- **`TerminalScreen`** (`OctoboardFeatures/Terminal/TerminalScreen.swift`) is the reusable view of any target: the
  surface, the Take over and Watch control, and the covers (the process out of reach, switching, reconnecting, the
  disconnected panel with Reconnect while the device is connected, loading until the first output or 10 s open). A
  session's (`SessionTerminalView.swift`) attaches once the session is past `starting`, shows the saved preview of a
  session with no process under its card, shows the session's standing notices as a banner above it, and has the
  composer below (see "The message view"). An image pasted into the terminal itself (`TerminalImagePaste`, in
  `OctoboardFeatures/Terminal/TerminalImagePaste.swift`) is saved through `PastedImage.save` (in 256 KiB parts, or in one
  frame to a daemon that predates them) and its path pasted into the terminal, bracketed and quoted when it holds
  whitespace; one in a format the daemon does not take is converted to PNG, a format it takes goes as it is
  (`ImageConversion`, `OctoboardClient/Terminal/ImageConversion.swift`, which the composer's attachments share). It takes an image slot of the device's `UploadSlots`, the same per-connection queue the composer's attachments
  wait in, so the two never hold more uploads than the daemon takes. The Terminal panel (`TerminalPanel.swift`, its state `TerminalPanelModel`
  in `OctoboardClient/Terminal/`: the tab shown, the start under way, the terminals being closed) shows a shell terminal
  the same way in its `ShellTerminalArea`.
- **Standing notices** (`OctoboardClient/Terminal/StandingNotices.swift`, `StandingNoticeArrivals.swift`,
  `OctoboardFeatures/Terminal/StandingNoticeBanner.swift`): the notices a session's record carries
  (`Session.standing_notices`). `StandingNotices` gives those the user has not dismissed, the dismissal being this app's
  own and kept while it runs, keyed by session, code, detail and the time raised, so a notice raised again is not hidden
  by an earlier dismissal; `StandingNoticeArrivals` decides when VoiceOver is told of one (once, as it arrives for the
  session on screen, held while the view is out of reach, and speaks its whole sentence); the banner shows the newest
  notice's summary (`StandingNoticeText.summary`, as the head of each entry in its list), and offers that list where
  there are several notices or the lone one's entry holds more than its summary (`StandingNoticeText.offersList`).
- **Quote** puts the terminal's selected text into the composer as a Markdown block quote (`QuotedText`, ported from the
  UI's `quotedText`; `SessionComposer.quote`), offered in the terminal's editing menu only where the session has a
  composer.
- **Closing the Terminal panel explicitly** (its Close panel, its toggle, the dimmed strip or a closing swipe, not
  replacing it with another panel) closes the project's shells while Close idle terminals when closing the panel is on
  (`ShellTabs.closesWithPanel`), each close sent `only_if_idle` so the daemon decides on the live process state; a new shell starts in the worktree the Files panel's Git mode shows
  (`ShellTabs.startWorktree`).
- Tests: `PathLinksTests` and `PathLinkCacheTests` cover finding, joining and asking about paths and
  `ShownPathLinkElementsTests` the pairing of shown links;
  `TerminalStreamTests` runs the stream against an in-memory engine and terminal stream (`ScriptedTerminal`, also
  behind the demo's terminals), `PastedImageTests` the upload and its fallback, `ImageConversionTests` the conversion,
  `ShellTabsTests` the tab rules, `StandingNoticesTests`,
  `StandingNoticeArrivalsTests` and `QuotedTextTests` their own rules.

## The message view

The message view (`docs/product/message-view.md`) is the app's own list of a session's messages, built from the live
conversation feed; the conversation view is the session's terminal (`SessionTerminalView`), as the desktop names it.
Code keeps "conversation" for the feed and what follows it, "message view" for the list (`SessionMessageView`), and
"terminal" for the conversation view (`SessionViewMode.terminal`).

- **A session is shown in its message view or its conversation view**
  (`OctoboardFeatures/Sessions/SessionContent.swift`): the view the person last switched it to (`SessionViewChoices`,
  remembered per device and session in `UserDefaults`, at most 500), else the client-held default
  (`ClientSettings.sessionView`, Appearance's Session view, the message view unless changed; not part of the
  configuration document). Both stores read the value earlier builds wrote for the message view, `conversation`, as
  `messages` (`SessionViewMode(stored:)`). The top bar's switch shows only where the feed is offered; where it is not,
  the conversation view is the only view, with no error. An archived session keeps its history view.
- **Whether the feed is offered is learnt by asking.** A daemon that predates `subscribe_session_conversation` refuses
  it with an `unreadable_request` carrying no id; `DeviceClient` takes such a refusal, naming a waiting request's
  `type` as unknown (``unknown variant `<type>` ``), as that request's reply, so it throws instead of waiting for ever and
  no error is shown. `DeviceConversations` then holds that the daemon lacks the feed until a daemon of another version
  connects. A `provider_unsupported` refusal leaves only that session on its terminal.
- **`SessionConversation` follows one session** while a view of it is shown (views are counted by a viewer id, so one
  that replaces another of the same session may appear before the other leaves): it subscribes on the first viewer
  and unsubscribes after the last (one after the other, in order), sends nothing again while a subscription's reply is
  still to come (`subscribing`, which the view shows as progress), subscribes again after each new connection's `snapshot`, and reads the page
  before the earliest entry held as the list's top comes into view. Its replies and events are taken from the device's
  event stream in order (`DeviceClient.addObserver`), never from a request's awaited reply, so an event that follows a
  reply is never applied before it. The end of the feed (`session_conversation_ended`) and a refused subscription are
  shown in the list with Reload; nothing follows again by itself.
- **`ConversationFeed` holds the protocol's rules**: a first page or a replacement is taken whole under its epoch; an
  event or page of another epoch is dropped; an appended entry at a position held replaces it; an update of an entry
  not held is dropped; pending entries are replaced whole when an event carries them. `ConversationRows` lists the
  entries of known kinds, then the pending ones; a tool call's row is keyed by its call id, so a card keeps its place
  (and whether it is open) from pending to recorded. An unknown tool status reads as running.
- **The list** (`OctoboardFeatures/Conversation/`) is a lazy `ScrollView` that starts at the bottom and stays pinned
  there as entries arrive and pending text grows, until the person scrolls away; it pins again when they scroll back.
  User messages are bubbles, Octoboard's messages folded boxes, assistant text `MarkdownView` (pending text drawn as it
  grows; a row lays its pieces out eagerly, `lazy: false`, since a lazy stack nested in the list kept the empty first
  size Textual gives a prose piece, and a short reply that arrived while shown took no height), todos and compactions
  their own rows. A tool call is a generic card for any tool: the category's symbol, the daemon's title, the status;
  opened, the files it changed, its change as a diff (`DiffView`), its input as fields and its output.
  The change is read from the neutral shape alone (`ToolCallDetail.patch`): the daemon's `changes` of
  the call, a unified-diff section per file (`ToolCallDetail.patch(of:)` frames them, `UnifiedPatch` reads them), and
  those alone where it sends any, a note saying where it cut them to its budget; for a daemon that sends none, a string
  of the input or the output that reads as a unified patch, else an input holding one pair of strings `old…` and
  `new…`, diffed line by line. The working indicator follows the session's shown status, and the composer (`ComposerBar`) sits below.
- **The composer is shared by both views** (`OctoboardFeatures/Composer/ComposerBar.swift`, its state
  `OctoboardClient/Composer/SessionComposer.swift`). It takes its own height and the view above it the rest, its field
  growing a line at a time up to five: a height shared out between the two squeezed the field between line heights, a
  layout that never settled as its text wrapped under a conversation longer than the screen. Within the view's height
  (`availableHeight`) it shares its own out by `ComposerBudget` (`OctoboardClient/Composer/`), from its parts as last
  measured, none of which may follow what it sizes (the main thread loops otherwise): the view's offered height, not its
  own; the buttons beside the field measured on their own; the queue list's content (up to the most it grows to) and its
  first row, which follow only its width. The view above keeps a row where the composer's least (its fixed parts, a
  one-line field, the count line while anything is queued, a line of notices while any show) leaves room for it, else
  what is left; in either view an interrupted session's "Not running" card at its foot is kept in the row's place where
  taller (`aboveHeight`, the card's own measured height). `SessionCardFitting` (`OctoboardFeatures/Sessions/`), shared
  by both views, picks the card's form above the composer's least (`ComposerBudget.cardForm`, from the forms' heights as
  last measured at their ideal height, never the room left to them, and the composer's least and keyboard as
  `ComposerBar` tells them through `onFit`): full, else compact (its sentence and Resume on one row,
  `compactSessionCard`), else, only while the composer's field has the keyboard (a phone on its side), collapsed and
  hidden but still mounted, the composer's note saying the session has no process until the keyboard is lowered; without
  the keyboard the compact form stays, over the view's row; the composer's sizing lives in
  `Composer/ComposerBar+Sizing.swift`. The notes and notices take at most half of what is left beyond the least,
  scrolling past it; the queued messages are listed where a whole row of them fits in what is left and the count line's
  room, else counted on one line; the field grows into the rest. In a short view (a phone on its side with the keyboard
  up, the largest text sizes) the queue is counted and the field keeps a line or two while the count shows. Two ways
  lower the keyboard, which brings the list of queued messages back: dragging the message list
  (`scrollDismissesKeyboard`), and Hide keyboard among the composer's buttons while the field has the keyboard, in
  either view and without a drag (VoiceOver, Switch Control), which hands VoiceOver focus to the field; it is not on a
  keyboard toolbar, which iOS 26 floats over the composer's buttons. The buttons move under the field wherever beside it
  they would leave it less than about fifteen characters a line (`stacked`, from the composer's width and its buttons',
  which neither arrangement changes), as on a phone upright with Hide keyboard shown. Its attach control
  (`ComposerAttachControl`: a menu of the photo library, the camera and Files, and the system's `PasteButton` for a
  clipboard image) is the one place what can be attached is offered, leaving out what the session's provider and daemon
  cannot take (`ComposerCapabilities`). Each file is uploaded at once and held, with its progress, until the message is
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
  the desktop's `render` does. The desktop's results are what their tests expect: the rendering's, for each text of a
  case table (`apps/ios/scripts/markdown-cases.json`), which `markdown-cases.mjs` generates by running the desktop
  composer's `liveMarkdown.ts` with its `@lezer/markdown` in Node: per case the block nodes the app's tree models, the
  hidden marks, the styles and the lines in the quote's colour, unfocused, and the app's own result with the reason
  where it differs on purpose. `markdown-cases.test.mjs` holds the committed table to a fresh run and
  `MarkdownDesktopCaseTests` runs the ports against it; `IOS_LIVE_MARKDOWN` in `scripts/verify/scope.mjs` selects the
  iOS checks for a change to that module or what it imports, and a new parser version changes the lock file, which
  selects them too. After adding a case (a `rule` and an `input`) or a change on the desktop, regenerate it with
  `pnpm --filter @octoboard/ios generate:markdown-cases`. The keys' results, Return and Backspace, are typed into
  `MarkdownDesktopRuleTests`. The rendering hides a line's leading marks (quote marks, a heading's opening `#`s, a
  nested item's typed spaces, its depth (the lists it is in) drawn instead as a step of about 20pt at the default body
  size, scaled with the font) and draws its list mark whatever the selection, the other marks only away from it; it also
  gives each line's leading marks (`Rendering.leadingMarks`), out of which the editor keeps the caret after every
  selection change (`LiveMarkdown.caretOutsideLeadingMarks`): a caret stepped back one unit from the start of a line's
  text goes on to the end of the line before, so an arrow, VoiceOver or the keyboard's trackpad passes the marks, and
  one put there otherwise (a tap, Home, a braille display's routing) goes to the text. The styling of the text storage
  lives in `ComposerEditor+Styling.swift`. The editor makes every change of its own (a list edit, a chip placed, a pick
  merged in by its common prefix and suffix (`EditorUnit.common`, in `OctoboardClient`), a cut, a paste, plain or of
  chips) one undoable step it registers itself, so the system's typing undo stays in order; text the composer appends
  goes in unregistered, past every step, a caret at the end of the text moving to the new end (`EditorUnit.selection`),
  and `SessionComposer.histories` changing (a send, a save, an edit begun or ended, an attachment dropped for good)
  writes the text afresh and clears the history. The composer places an attachment's chip through the editor's `placer`
  (at the caret), or at the end of the draft where no editor shows or a message is on its way. A message goes as
  segments in the draft's order (`ComposerDraft.segments`), an attachment whose chip was deleted, or still on its way,
  left out; a copy writes each chip as what it sends (`ComposerDraft.expanded`) and, beside it under its own type, a
  `ComposerClip` of the chips, which `SessionComposer.adopt` takes back in the composer of a session on the same host of
  the same device (`ComposerClip`'s device and `Session.hostId`, as the desktop's `clipboardOrigin`), each file by the
  route that session gives it.
- **The pickers** (`OctoboardClient/Composer/Mentions.swift`, `MentionPicker.swift`; `MentionPickerView`) port the
  desktop's `mentions.ts`, `useMentionPaths.ts` and `useSessionSkills.ts`: the token at the caret (`@`, or the agent's
  `skill_mention` prefix, at the start or anywhere), the whole-path fuzzy score, the listing then whole-project search
  then name search for paths (one browse slot per project, `DeviceClient.fetch`), the skills from `list_session_skills`
  once per opening and again after a reconnect, and which picks are chips (`MentionPicker.applying`). `options` lists
  the sessions before the files, as the desktop's picker does; the folder walked into leads the files only while
  `pathDirectory` holds the directory the daemon listed for the query, and its row (`Option.walked`) takes its This
  folder note from the view, since the client layer has no strings.
- **The composer queue** is offered when the daemon keeps one
  (`DeviceStore.queueOffered`, true once a `snapshot` carried `message_queues`, held in `DeviceStore.messageQueues`).
  Then a message goes onto the session's queue with `create_queued_message`, sent now or queued by the session's send
  mode (`SessionComposer.sendMode(of:)`, shown and set by the send-mode menu in `ComposerBar`), and the queued messages
  are listed above the field (`OctoboardFeatures/Composer/QueuedMessageList.swift`): each with Send now and Withdraw, a
  menu of its mode, its place and Transfer to (`QueueTransfer`: the desktop's targets, and its rule for which session
  a refused transfer's alert names; `QueueTransferTests` runs the daemon's case table
  `apps/daemon/testdata/transfer_scope_cases.json` through it), and edit, which puts the message in the field with Save and Cancel while the message being
  written waits aside (`QueueEdit`, `OctoboardClient/Composer/ComposerQueue.swift`). A queued message is read from its
  segments (`QueuedMessage.segments`; `MessageSegments`): the row shows its texts with each mention, image and file as a
  chip in place (`MessageSegments.shown`; a segment or mention kind this build does not know is left out). Edit is
  offered for a message whose every segment is read (`MessageSegments.editable`, the desktop's rule), its chips restored
  in place in the draft. One with an unknown segment or mention kind is listed and acted on but never edited (its Edit
  says why), and Save sends `segments` only where the editor changed, so nothing is sent back changed. An edit whose message
  another client changed to such content ends as the desktop's does: the edit stays as a new message, the mode it held
  back comes back, and a toast says so (`composer.editKeptAsNew`). `QueueHandoff` says where
  VoiceOver focus goes once a message sent or withdrawn from its row has left. The composer is also offered for an
  interrupted session, whose queue waits for it to be resumed (`SessionStatuses.offersComposer`). A refusal of Add to
  queue is shown in place above the field, one of Save is raised as an alert, and while a message is on its way the
  field is read-only (`SessionComposer.type`) so that what was sent leaves it whole. Against a daemon that predates the
  queue the composer keeps `send_message` (unlike the desktop's, which offers none there).
- Small views the composer and other forms share: `pendingLabel` (a button's label held under a spinner while its
  action runs, as `docs/conventions/ui-standard.md` asks), `SoftBadge` (a short tag beside a name, tinted for a state
  that calls for attention such as a refused queued message, with a spinner for one under way such as a task's
  Running), `CopyButton` (puts a text on the pasteboard and says it did, named by what it copies where a screen has
  several; `CopyButton.swift`, with `copyToPasteboard`), `TypeToConfirm`, `UnsavedChanges` and `FittingLabeledContent`
  (a label with its content beside it, or under it where they do not fit; `FittingLabeledContent.swift`).
- **Pending interactions are cards in the message view** (`InteractionCardView`, its state `InteractionCardState` and
  `InteractionForm` in `OctoboardClient/Conversation/InteractionCard.swift`): shown under the tool call the prompt's
  `call_id` names, else at the end, answered with `answer_interaction`, and gone when the daemon withdraws the prompt;
  a prompt with no form, or whose answer could not be pressed (`InteractionCard.leavesAnswerToTerminal`), offers the
  conversation view. The conversation view keeps showing the agent's own prompt.
- **The terminal is not attached while the message view is shown**: the message view detaches the session's stream on
  appearing; the conversation view attaches it again, to a fresh paint, when switched back.
- The demo device answers the feed (`Demo/DemoConversation.swift`): every session has a conversation with earlier
  pages, and `s-sidebar` writes a reply as growing pending text and waits on a permission prompt for its running test
  call. Its daemon takes attachments and keeps a composer queue (`Demo/DemoQueue.swift`), and Claude Code and Codex declare images, slash commands and interactions. `-demoView messages|terminal` switches the
  selected session's view and `-demoOpenCalls <call ids>` opens its tool call cards; against a real daemon,
  `-selectSession <console>/<session>` (`LaunchDevices`) selects a session.
- **Following the newest entry** (`ConversationFollow`, `OctoboardClient/Conversation/ConversationFollow.swift`): while
  pinned, something new, a change of the list's size or of the text size, and content that grows past the height last
  followed while the bottom is out of sight scroll to the bottom. A scroll to the bottom of the lazy list lays out rows it
  had estimated and changes the content's height again, so a change of the content's height alone never scrolls again
  for a height already followed: following each one re-entered the scroll without end.
- Tests: `ConversationFeedTests` (append, update, pending, epochs, replacement, pages, rows, tool call details), `ConversationFollowTests` (when the list follows its newest entry, and that its own scroll does not loop), `ComposerBudgetTests` (how the composer shares out its height), `UnifiedPatchTests` the patch reader,
  `ComposerAttachmentTests` (upload parts and progress, cancelling, routes, capabilities, slash commands, sending
  attachments), `ComposerQueueTests` (the queue's sends, edits, modes and refusals, the hand-off), `ComposerDraftTests` (markers, segments in order, copies), `MessageSegmentsTests` (what a queued message shows and restores), `MentionsTests` and `MentionPickerTests` (the tokens, path and skill matching, the browse and skill requests, picks), `ComposerInputTests` (Quote and Add as context written into the composer), `ComposerClipTests` (the chips a copy carries and a paste takes back), `EditorUnitTests` (the common ends a pick is merged in by), `LiveMarkdownTests` (the marks hidden and the styles, list continuation), `InteractionCardTests` (the answer forms, the card's state and placement) and `SessionConversationTests` (following, leaving, replacement, the end, reconnecting, paging, a daemon without the feed,
  the view choices).

## Panels

The top bar's panel toggles are `PanelToggles` (`OctoboardFeatures/PanelViews.swift`) in the wide layout and, in the
narrow one, folded into `PanelMenu`, one More button whose menu holds the same toggles, so the title keeps its room
(`TopBarLayout` counts it as one trailing button). VoiceOver focus that was in a floating panel goes back to the menu
button (`PaneFocus.panelMenu`).

`OctoboardFeatures/Panels/PanelContent.swift` routes a card to its owner's content: a project's `FilesPanel`
(`Files/`, opening files in `Viewer/`), `TerminalPanel` (`Terminal/`), `ProcessesPanel` (`Processes/`) and, for its
selected session, `ReportPanel` (`Report/`); a console session's `ReportPanel` and `ProcessesPanel`. A project
session's Report panel is offered only while the session has pages (`ReportPresence`, `DeviceClient.reports`: listed
when the session is selected, kept by `page_created` and `pages_deleted`; a failed listing offers it, so its card can say
why). What must survive a narrow window rebuilding the card each time
it slides in is kept per device in `PanelModels` (`@Environment(\.panelModels)`), each panel under its own key. Their
pure rules and their models are in `OctoboardClient` (`Files/`, `Report/` with `ReportModel`, `Processes/`,
`Terminal/` with `TerminalPanelModel`), tested on the host. The Files tree's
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

- **The viewer** (`OctoboardFeatures/Viewer/`, its state `OctoboardClient/Viewer/`): an image the whole read refused for
  its size is read in ranges instead (`LargeImage`, `read_file_range`, up to 32 MiB, only for a live file whose name says
  it is an image the viewer draws; the image types come from `ImageTypes.generated.swift`), and a failure that carries
  the system's own text (a failed save) is shown in a failure sheet over the viewer with the text behind Error details,
  where any other failure is an alert. `DemoFileRanges` serves a synthetic 6 MiB file for trying both. The system
  decodes no SVG, so an SVG shown as its image is drawn by WebKit (`SVGImageView`): an `<img>` of a `data:` URL on a page
  whose policy loads nothing else, in a non-persistent web view that refuses every navigation after the page itself; a
  decode failure turns it into its text. Whether the rendered view (an SVG's image, a Markdown document) or the source is
  shown is `SourceChoice`, and its toolbar button is `SourceChoiceButton`. The change viewer (`Files/ChangeScreen.swift`)
  offers both choices on the file it shows whole (`ChangeViewerModel.wholeBody`), a Markdown document reading its images
  and opening its links against the file behind the change as the file viewer does (`DocumentLinks`).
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
- **Diffs follow GitHub's, as the desktop's do** (`OctoboardFeatures/Rendering/DiffView.swift`): the changed words of a
  changed line take a deeper fill of its hue (`WordDiff` in `OctoboardClient/Browse/`, the desktop's `lineDiffType:
  "word"` rule: each removed run is paired line by line with the added run after it and compared word by word), and
  colours and fills come from the generated `CodeTheme.generated.swift` (see "How the project is built").

## Scheduled tasks and memory

Both are asked for rather than carried in the `snapshot` (the daemon sends neither), so each is listed after every
`snapshot` and kept current by the broadcasts in between, as the desktop window does. Scheduled tasks are opened from the
sidebar's foot (`Settings/SidebarFooter.swift`); memory from the console and project menus and from Settings.

- **Scheduled tasks** (`OctoboardClient/ScheduledTasks/`, `OctoboardFeatures/ScheduledTasks/`): `ScheduledTaskStore`
  (tasks and the kept runs of each, `DeviceClient.scheduledTasks`), `TaskDraft` (the form's draft over the saved task,
  each unchanged part following a change made elsewhere), `TaskForm` (the fields and what a save sends: only the parts
  changed, the script step whole or as removed, the catch-up window of missed runs), `TaskScript` (the script step's
  rules: its source kinds, timeout units, arguments and file path, and whether a task is at work), `ScheduleText` (the
  kinds of schedule, their words with the month and day names, and the time zone the page shows), `TaskRequests` (a
  session's request to create, change, run or delete a task, which `Prompts/TaskRequestSections.swift` shows under its
  sentence, a script in full) and `RunNotifications` (which run outcomes notify, by the daemon's switches, and
  `RunWatcher` following every connected device's runs for `SystemNotifications`). The page is `ScheduledTasksScreen`
  with the task's header, form (`TaskFormView`, its Script section in `TaskScriptViews`; the task's page and the new
  task's screen, `ScheduledTaskDetail.swift`, each refresh the clock its account picker words a used-up account's
  countdown with every 30 seconds) and run history (`TaskRunsSections`, a run's script outcome in `TaskScriptViews`).
- **Memory** (`OctoboardClient/Memory/`, `OctoboardFeatures/Memory/`): `MemoryModel` follows one console's or project
  place's memory (`MemoryState` names whose and holds the rules of an entry), `MemoryScreen` lets the user read,
  correct, delete and add entries; Settings' Memory section is `Settings/MemorySettings.swift`, with the agents whose own
  memory a session turns off or leaves as set in `OctoboardClient/Settings/NativeMemory.swift`.

## Skills, plugins and connectors

The daemon's library is asked for rather than carried in the `snapshot`, so, as with scheduled tasks and memory, it is
listed after every `snapshot`, when the section opens and when the app returns to the foreground (which rechecks the
agents' own servers that take a library server's place), and kept current by the `extension_list`,
`extension_marketplace_list` and `extension_rules` broadcasts in between. One listing of the packages is out at a time:
one asked for meanwhile waits for it and follows unless a later answer serves it, and a reply that a broadcast
overtook is dropped and asked again once.

- **State** (`OctoboardClient/Extensions/`): `ExtensionLibrary` holds the packages and marketplaces, each marketplace's
  catalogue (read once per refresh), the rules shown on the rows, and the updates under way, with Update and Update all,
  and runs a server's connection test (`test_connector`), held per server while out; `ExtensionModel` holds the pure
  derivations: the tabs' grouped and searched rows, a row's actions and switches, a
  rule's line, a package's files in sections and the file opened first, a catalogue's summary, the marketplace formats
  and the Support by agent rows; `PackageRulesModel` follows one package's rules, and `RulesEdit` the Rules dialog's
  edits over them, saved with the revision they started from. The connectors' rules: `ConnectorWords.swift` (a server's
  target, an unset secret, where a sign-in stands and the sign-in actions the app offers: Cancel, and Sign out, held
  while a sign-in waits, never Sign in, as the sign-in page returns to the daemon's computer; the agents that start a
  server in its working directory), `ConnectorDraft.swift` with `ConnectorDraft` and `ConnectorEntry` (the editor's
  fields, their checks and the server they send, a stored secret kept unless cleared, renamed or replaced) and
  `ConnectorEdit` (the edits over the connector as held, saved with the revision they started from), and
  `McpJsonImport.swift` (which parsed servers can be created and why the others are skipped, created one after
  another). `ExtensionImport.swift` holds the Import sheet's steps and requests: on a daemon that inspects a source,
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
- **Views** (`OctoboardFeatures/Settings/Extensions/`): `ExtensionsSettings.swift` (the section's form, tabs and
  toolbar, the sheets it opens, and `ReadStatus`, the one view of a listing's or a read's loading and failure with Try
  again), `InstalledList.swift` (the Skills and Plugins tabs and their rows), `MarketplaceList.swift` (the Marketplace
  tab), `ExtensionRowParts.swift` (what the rows share: the badges, the switch, the details, a group's heading with its
  count),
  `ExtensionSheetContent.swift` (the sheet open over the section, which closes once its package or marketplace is gone,
  and the confirmations), `ExtensionFilesSheet.swift`, `ExtensionInfoSheets.swift` (Versions with the update it runs,
  Support by agent), `ImportExtensionSheet.swift` (Import, titled by the app's short
  `settings.extensions.import.sheetTitle` with the desktop's title as its navigation subtitle on iOS 26, its primary
  button by the app's short `settings.extensions.import.submitShort` (the desktop's word but in Russian, whose verb
  would hide the title), and whose field, against a daemon older than 0.2.1, takes the app's own folder-or-archive copy,
  `settings.extensions.import.folderOrArchive.*`, the desktop window's words at 0.2.0, since the shared catalog has only
  the words for a repository), `MarketplaceSheets.swift` (Add marketplace, which Import opens with its source, and a
  marketplace's plugins),
  `ExtensionRulesSheet.swift`, `ConnectorList.swift` (the Connectors tab: the connectors, then the group From plugins of
  the plugins' MCP servers, each row with its status line), `ServerStatusViews.swift` (the status badge, Cancel and Sign
  out, and the details sheet the badge opens, with Test connection), `ConnectorFields.swift` (what the two editors
  share, as the desktop's `connectorFields.tsx`: when to pick each kind of value, the sign-in with OAuth, an entry
  name's problem, a part's heading, a secret's value, and bringing a refused Save's first problem into view), `ConnectorEditorSheet.swift` (also opened by Copy
  to Connectors in `Settings/Accounts/McpInventoryScreen.swift`), `PluginServerEditorSheet.swift` (Configure of a
  plugin's MCP server) and `ImportMcpJsonSheet.swift`. A configuration's
  connectors are reviewed in `Settings/Configuration/ImportConnectorsReview.swift`.
- **The section is a form of its own**, not rows of the section screen's form: `SettingsSectionScreen` shows
  `ExtensionsSettings` in place of its `Form`, and the library is followed (`.task`), and the toolbar and the sheets
  are held, by that form. A `Form` or `List` lays its rows out lazily, so a `.task`, `.toolbar` or `.sheet` hung on one
  of its sections goes when that section is scrolled away: the task is cancelled, and the broadcasts it was following
  are missed. Whatever must last while a screen is shown hangs on the screen's container, never on a row; for the same
  reason a row says a change of its state with `onChange` rather than `announcedOnAppear`, which a lazy row repeats each
  time it is scrolled back into view.
- **Demo** (`OctoboardFeatures/Demo/DemoExtensions.swift`): the demo laptop's library, with skills, a plugin from a
  marketplace and its catalogue with two MCP servers (one missing a variable, one whose sign-in expired as its address
  changed, overridden by an agent's own server), and connectors signed in and tested, waiting for a sign-in, expired
  and local, answered and broadcast as the daemon does, a connection test, a plugin server's save (refused from a
  revision it moved on from) and a server's switch, sign-out and cancel included, and Import: the sources
  `DemoExtensions.sources` names (`acme/agent-skills`, skills from a source that is also a marketplace;
  `acme/agent-plugins`, a marketplace alone; `acme/monorepo` and `acme/huge-plugins`, searches cut short;
  `acme/release-kit`, one plugin), any other source being a folder holding one skill, imported all or none and refused
  for a name the imported packages hold.

## Settings search

The search over Settings' rows is the app's own index (`SettingsSearch.index`, `OctoboardClient/Settings/`), kept in line
with the desktop's by one list, `scripts/settings-search-index.json`: the app's entries by section and group, which
desktop section each app section stands for, the desktop entries and sections the app leaves out (`omitted`,
`omittedSections`) and the entries only the app has (`appOnly`). `SettingsIndexParityTests` holds the app's index to
that list and `scripts/settings-search-index.test.mjs` holds the list to the desktop's `settingsSearch.ts`, executed
through Vite with every module it imports, so a row the desktop adds, drops or regroups fails until the app follows or the
list says why not.

## Running without a daemon

A debug build launched with `-demo YES` adds two devices played by `ScriptedLink` (`DemoDevices.swift`), whose sessions
change now and then. More launch arguments set the state shown, for screenshots: `-demoDevice <index>`,
`-demoSession <id>`, `-demoOverlay sidebar|report|terminal|files|processes`, `-demoPanels files,processes`,
`-demoConnection connecting|reconnecting|disconnected|incompatible`, `-demoLanguage <UI language tag>`,
`-demoPrompt trust|request|handoff|taskRequest`, `-demoToast YES` (a toast), `-demoRefuse <code>` (a new console, an account switch, a new account and a trusted folder's removal refused with that code, for a failure alert and its remedy, on a dialog, a sheet of Settings and a page of it; the trusted folder is there only with it), `-demoSheet <dialog>` (shown once, over the first device screen to appear; the names are in `DemoDevices.sheet`, Settings among them as `settings` or
`settings:<section>`, and the scheduled tasks and memory screens as `scheduledTasks`, `scheduledTask`,
`scheduledTaskScript` (the task with a script and its runs' script outcomes), `consoleMemory` and `projectMemory`), `-demoFocus project` and `-demoArchive project|console`. For Settings and the panels beside it:
`-demoAccounts agent|account|mcp|login`, `-demoError <code>` (a refusal with its remedy), `-demoUpdate
available|installed|manual|failed|current`, `-demoExport YES`, `-demoImport YES`, `-demoImportSource <source>` (Extensions' Skills tab with the Import sheet
over it, the source typed and Import pressed; an empty one opens the sheet as it starts), `-demoQueuedFailures page|sheet|twice` (failures queued over the Extensions section or its Import sheet, the first with Add agent as its remedy; `twice` (over the section) adds a second with Add agent, pressed over Settings' own alert) and `-demoWaitAfter <seconds>` (a
session starts waiting for the user, which raises its notification). For the right-pane panels: `-demoFilesMode git`
(the Files panel in Git mode), `-demoOpenFile <path>` (a file of the demo project open in the viewer) and
`-demoOpenChange <index>` (a change of the Git mode open), `-demoExpand <run>` (that change's run of unchanged lines
expanded by 20), `-demoGroupByFolder YES`, `-demoReportPage <n>` and `-demoChartSelect <n>` (every chart's n-th place
selected, its tooltip shown). Every demo session and shell terminal answers an attach with a paint
(`Demo/DemoTerminalOutput.swift`), echoes input (control characters in caret notation, `^[` for Escape) and follows a
client that takes it over; `-demoTerminal watching` starts them at another client's size, so they are watched until
taken over, and `-demoMouse YES` has their program ask for clicks (normal tracking, SGR encoding), as Claude Code's and
Codex's TUIs do, so a click comes back echoed. The working session's message view streams a reply as pending text;
`-demoDirectReplies YES` has it append short replies and the next prompts whole instead, as Claude Code, Codex and Grok
Build do. The laptop's daemon applies what the forms change (`Demo/DemoRecords.swift`): creating, editing, renaming,
archiving and deleting consoles, projects and sessions, and the settings a switch writes, each answered and broadcast
as the daemon does, and a terminal's path links name the files of the demo project. The queues
(`Demo/DemoQueue.swift`), the scheduled tasks and memory (`Demo/DemoTasksAndMemory.swift`) and the extension library
(`Demo/DemoExtensions.swift`) are answered the same way. `-resetState YES` (in
`LaunchDevices`) first forgets every saved device, every private key the keychain holds and the app's own settings, and
`-strayDeviceKey YES` stores a private key of a device that is not saved, an item for the clean-up before
uninstalling.

## UI tests

`UITests/` holds XCUITest tests of the paths a person taps through, run by `pnpm --filter @octoboard/ios test:ui`
(`scripts/xcode.mjs test:ui`: the `OctoboardUITests` scheme, on the simulator `test` picks). Each test launches the
debug build in English with `-resetState YES`, `-steadyCursor YES` (the demo terminals' cursor does not blink, since
a blinking one keeps the app from ever being idle, which XCUITest waits for before each action) and, unless it asks
otherwise, the demo devices, then sets the state it starts from with the launch arguments above. A failure prints the screen's accessibility tree into the log. The tests
find controls by their accessibility labels, the English copy, so a copy change can break one; the terminal exposes the
rows on its screen as its accessibility value (`TerminalSurface`), which is how a test reads what reached it.

- One file per area: the device list and a device's connection screens (`DevicesUITests`), the sidebar's navigation and
  its create, rename and delete forms (`SidebarUITests`), Settings (`SettingsUITests`), the terminal and composer
  (`TerminalUITests`, on `-demoView terminal`), the view switch and the composer's attach control
  (`MessageViewUITests`) and the right-hand panels (`PanelsUITests`). The suite runs on an iPhone and an iPad
  simulator alike: a panel is opened with both `-demoOverlay` (the narrow layout) and `-demoPanels` (the wide one), and
  a step that only one layout has (the sidebar closing once a session is chosen) is checked on that one.
- Switching terminals is read from the demo terminals, which name their target in their first and last lines: a
  session switched to, or a shell tab, shows its own, and one switched back to is attached again: painted afresh by a
  live stream (its input box, which a saved preview does not draw), without what was typed into the stream before,
  and echoing what is typed into it then. The demo terminals answer what a client sends only after an attach's first
  paint, as a daemon replays before it reads what a client sends.
- The clean-up before uninstalling (`DevicesUITests`) starts from `-strayDeviceKey YES`.
- `RemoteDeviceUITests` checks a first connection's prompts (the host key, the password, the offer to start the daemon)
  against a real SSH server on the Mac, which the simulator reaches at 127.0.0.1: one that accepts the password `secret`
  for any user and runs commands under a scratch home whose `.local/bin/octoboardd` has no daemon running. Its port
  goes in `TEST_RUNNER_OCTOBOARD_E2E_PORT`; without it the test is skipped. Never point it at your own account.
- The notification test presses the Notifications row's Enable first (the app asks for permission only on that action)
  and answers the system's permission alert itself, by its last button (Allow) rather than its label, since the system
  words the alert in the simulator's own language; a simulator that already answered offers no Enable. It opens the
  notification from its banner: one tapped in Notification Center does not open the app on the simulator.
- The composer's Paste button is drawn by the system outside the app's process, and XCUITest reads it as enabled
  whatever the clipboard holds, so a test checks what a tap attaches instead.
- The system's Paste buttons (the connection details' and the composer's) read the clipboard on the person's own tap,
  so they raise no paste prompt and a test drives them with what it put on the clipboard.
- Not covered, since a simulator cannot do it: scanning a QR code with the camera (the fallback to pasting and entering
  the details is covered), Face ID for the app lock and a notification while the app is suspended.

## Checks

The package scripts are `generate`, `generate:protocol`, `generate:code-theme`, `generate:markdown-cases`, `build`,
`test`, `test:ui`, `test:packages` (the local package's tests on the Mac, without a simulator), `lint:swift` and
`test:scripts` ([`apps/ios/README.md`](../../apps/ios/README.md) says what each does).

`pnpm verify` selects the iOS checks for a change under `apps/ios/` and for the inputs above: the lint of the scripts,
their Node tests (`test:scripts`, which include the checks that the wire types, the code theme and the image types match
what they are generated from, that the status glyphs are generated for every status the app shows, and that the settings
search index, the session order's and the composer Markdown's case tables, the language mapping and the language list
match the desktop's), the Swift lint (`lint:swift`, swift-format's layout and rules with warnings as errors) and the
app's tests (`test`, which builds the app and runs the scheme's tests, the app's and the package's (among them the
daemon's case tables the app's rules are held to, read by `#filePath` and registered in `IOS_READS_DAEMON` of
`scripts/verify/scope.mjs` so a change to one selects the iOS checks: the connector field cases in
`ConnectorFieldCasesTests`, the transfer scope cases, `transfer_scope_cases.json`, in `QueueTransferTests`), on the
newest available iPhone simulator, or the one `OCTOBOARD_IOS_SIMULATOR` names, so a session can test on a simulator of
its own). A quick run leaves the app's tests out, as it does the other builds and full suites. The UI tests (`test:ui`)
are not a verify step: they take several minutes on top of the app's tests and drive one simulator at a time, so they
run by hand after a change to what a screen does. The pre-commit hook formats staged Swift files with swift-format.
