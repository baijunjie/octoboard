# Protocol and contract conventions

The rules a change to the daemon's wire protocol, the MCP contract, or the versions of the protocol, the store and the
configuration document follows. File placement is in `docs/structure/daemon.md` and `docs/structure/ui.md`, "Where new
code goes".

## General principles

- **`apps/daemon/PROTOCOL.md` is the contract, and this doc says only what code must do to keep it.** Each request,
  event and record, the names and the compatibility rules are written there once; a rule restated here drifts from it.

## Wire types and generated files

- **A wire type derives `JsonSchema` beside `TS` (both under `cfg(test)`)**, and a doc comment on the type or its field
  is the description native clients read. A field whose Rust type says less than the protocol is narrowed in both
  renderings; `protocol::crosscheck` fails when only one is.
- **Structure goes in tool arguments, natural language in content.** Agents are not asked to emit JSON in reply text;
  fields a program acts on are arguments, validated against a schema.

## The envelope and field conventions

What every client implements is specified in `apps/daemon/PROTOCOL.md`, "What every client implements"; a change to a
request or a field keeps it (no request field named `id`; a new update field is tri-state in Rust, the schema and the
bindings). What goes beyond it:

- **Derived state reaches clients as an event of its own carrying the whole record**, replayed inside `snapshot`
  (workspace and project state), or, for one record, as a field of it the store never reads or writes, filled in by the
  one function every send of that record goes through (`AppState::wire_session` for a `Session`). Why: every `*_upserted`
  event carries the whole record, so a field some write path has to fill is blanked at the next upsert. Where the state
  is held is in `docs/standards/daemon.md`, "State".
- **A new field of a form-edited record gets a versioned path in the same change** (`src/state/field_versions/paths.rs`;
  for the settings, `SETTINGS_FIELDS` and the flag in `SettingsChanges::paths` at the same position), and its control
  sends `base_versions` for it. Why: without the path everything compiles and passes, and the field is written
  unchecked, so two clients overwrite each other. Add it to the versions in `packages/ui/src/fixtures/builders.ts` too.
  A provider setting needs none (its path comes from its descriptor).
- **A write that takes `base_versions` goes through `AppState::checked_write` with a `RecordKey`** and holds its guard
  until the change is published; the UI side is `useSettingsWrite` (`docs/structure/ui.md`, "Shared entry points") and `useCheckedEdit`
  (`docs/standards/ui-components.md`, "Dialogs and fields").
- **A setting whose effect happens on the daemon's machine, and that not every such machine can carry out, is offered by
  the daemon's host facts** (`snapshot.host`; add the fact to `HostInfo` in `src/protocol/host.rs`), never by the
  client's `PlatformAdapter` capabilities. Why: the window may run on another machine than the daemon, and a browser
  client has no native capabilities yet must still offer it. Not: copying the platform gating of the client's own
  settings (launch at login, the menu bar icon) onto it.

## MCP tools and the MCP contract

- **A tool that waits in front of the user and must be withdrawn on cancel is named in `WITHDRAWN_ON_CANCEL`**; one that
  runs through `session_request::run_to_the_end` so its caller is told the outcome by message goes into
  `runs_on_the_call` (both in `src/session_tools/catalogue/mod.rs`). Why: otherwise they silently lose their cancel
  path.
- **Judge a tool from the agent's side.** An agent knows only the tool descriptions, its role text and the results, so a
  tool's description matches its real result word by word (every field it names is returned, nothing it tells the agent
  to use is data no tool gives it), and its parameters and result match the same operation in the UI and
  `apps/daemon/PROTOCOL.md`.
- **A new setting the user can change (application, workspace or project) is exposed in the agents' settings tools in the
  same change:** the read tool returns it and the update tool takes it (`get_settings` and `update_settings` in
  `src/mcp/tools/settings.rs`, their schema in `src/session_tools/catalogue/settings.rs`, the MCP field list in
  `apps/daemon/PROTOCOL.md`). Only the rule in `docs/product/agent-settings-tools.md`, "Who reads and changes what", can
  make it the user's alone, and it goes by the Settings section the setting sits in and whether it is a permission
  setting. A setting the tools leave out is not a precedent for another.
- **Read report pages and question sets only through `PageContent::parse`, and a question set's answers only through
  `check_answers`** (which builds on `check_submission`).

## Versions and compatibility

The compatibility rules (a generation only grows, what raises `GENERATION`, the frozen `hello`, what each side
tolerates) are in `apps/daemon/PROTOCOL.md`, "Versions and compatibility". What code must do to meet them:

- **A field added to a served output type within a generation is read as possibly absent, whatever the generated type
  says**: a capability or switch takes the meaning released daemons had (present, for a capability every released
  provider has), so a client never takes an action away from an older daemon; any other value shows as unknown or is
  left out, never as zero or empty. Not: `capabilities.owned_accounts === true`, which hides Add account against a
  daemon that predates it. A new setting's `DEFAULT_SETTINGS` entry is therefore the released daemons' meaning, and a
  control whose request field an older daemon would ignore is offered only where the daemon sends a field that came
  with it (the iOS composer queue and scheduled task scripts).
- **Regenerate the iOS Swift wire types after a schema change** with `pnpm --filter @octoboard/ios generate:protocol`.
- **Raise a version, and write its migration, only between released versions, at most once per release**:
  `GENERATION`, `SCHEMA_VERSION` (with `MIGRATIONS`, `schema/v{N}.sql`, `PAST_SCHEMAS`) and `CONFIGURATION_VERSION`.
  What no release has carried is changed in place (`SCHEMA` in `src/store/schema.rs` while the schema version is
  unreleased): no bump, no step, no kept past schema, no migration test, however many commits it spans. A developer
  database an earlier build brought to the amended version is moved aside, never bridged.
- **A version is released once a `desktop-v*` tag is on a commit that carries it**; check the remote's tags
  (`git ls-remote --tags origin 'desktop-v[0-9]*'`), not only local ones. A prerelease tag counts. A branch that
  amended an unreleased version in place re-checks this after every catch-up with its target branch: a version found
  released by then has the in-place changes moved into a new step, with the tag's schema kept as `schema/v{N}.sql`.
- **After a release, a removed, moved or renamed field or column is bridged by the raised version and its step**, never
  by keeping the old one readable beside the new. A renamed stored value (an enum-like string such as a language tag) is
  bridged the same way: by the raised version's step in the daemon store and in the configuration document, while a
  client-side cache maps the old value on read (`RETIRED_TAGS` in `packages/ui/src/i18n/language.ts`).
- **A UI reader of a daemon output enum (`Received<Foo>`) reads it through that value's normaliser, never the raw
  value**: a `knownValues<Foo>` predicate (`packages/ui/src/values/knownValue.ts`) beside the rule that owns the value
  (`isKnownSessionStatus`). It yields a known value only where `apps/daemon/PROTOCOL.md` states a fallback, the enum has
  an `unknown` member, or the reader names a neutral reading that offers, enables and counts nothing; otherwise the
  record shows neutrally (`docs/product/values-a-newer-daemon-sends.md`). An equality test against one value needs none.
  Not: an `as Foo` cast, a `switch` without a default, `Record<Foo, X>[raw]`, a key built from the raw value,
  `.find(...)!`. A tagged union's readers handle an unknown tag by hand. Why: one unguarded reader throws during render,
  and the single error boundary takes the window down.
- **Every entry point to an action follows the rule of the menu that offers it**: a dialog reachable from an alert or a
  shortcut refuses what the menu hides.

## Store schema

- **What belongs to one provider of a workspace or a project is a row of a child table keyed by the owner and the
  provider** (`workspace_providers`, `workspace_launches`, `project_providers`), not a column. The exception is the JSON
  `compatibility` column, keyed by setting id, on `workspace_launches`, `project_providers` and `sessions`, so a new
  overridable setting needs no column. Rows of a provider this build does not register are kept and left out of
  loads.

## The configuration document

- **A setting of General, Appearance, Git, Agent behavior, Keyboard shortcuts, Cleanup or Agent accounts, and a
  provider's own (`exported: true`), travels in a configuration export**, unless turning it on itself changes files
  outside `~/.octoboard/`. A path value, a permission setting or a setting hidden from agents is no reason to leave it
  out.
- **A setting is a document field on the side that holds it (the daemon's `DocumentSettings`, or
  `DocumentAgentSettings` for Agent accounts, never both; a client setting an optional `DocumentSettings` field the
  daemon neither builds nor reads, applied only from `settings_applied`), and every setting has its line in the import
  review and result**: a switch's `COPY` entry (`configuration/booleanSettings.ts`, `consequence` `null` only where the
  line would say no more than "turns on"), any other setting a line in `SettingsGroups.tsx` or
  `AgentSettingsCard.tsx`, an optional one shown only when the document carries it. A setting with no line is left out
  of the review silently.
- **A field added to the document is an `Option` with `#[serde(default)]`, applied only when present**, unless the
  current `CONFIGURATION_VERSION` is in no release and its upgrade step writes it into every older document. Moving,
  renaming or removing a field goes by the version rule above.
