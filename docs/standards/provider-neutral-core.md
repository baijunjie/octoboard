# Provider-neutral core conventions

Octoboard drives several agents (the list is in `docs/product/supported-agents.md`), and everything that differs between
them lives in that agent's provider, so the rest of the code stays the same when an agent is added or changes. Where each
file goes is in the structure docs (`docs/structure/daemon.md` and `docs/structure/ui.md`, "Where new code goes").

## General principles

- **Anything that differs between agents lives in that agent's provider**: daemon facts and declared capabilities in the
  descriptor `apps/daemon/src/providers/<id>.rs`, behaviour in the adapter `apps/daemon/src/adapter/<id>/`; UI names, mark,
  colour and `provider.<id>.*` copy in `packages/ui/src/providers/<id>.ts` with its served-info fixture `<id>.fixture.ts`.
  A new provider is then those files and one line in each registry (`REGISTRY`, `PROVIDERS`, `BUILT_IN`); a change
  needed anywhere else marks a place keyed by agent id, a violation to fix first.
- **Generic code never branches on which agent it is, nor names an agent's CLI flags, URL schemes, files, directories
  or environment variables.** It reads descriptor fields (`layout`, `instruction_file`, `tool_name_prefix`, `detection`,
  `Capabilities::native_app_scheme`, ...), branches on declared capabilities, or calls the provider's interface
  (`AgentProvider` and the traits it hands out): a branch on an id is a hidden second description of the agent, missed
  when it changes. This holds where only one agent needs different handling: that handling sits behind a capability or
  an interface method. Not: an `if` on `AgentId::CODEX` in the message path because only Codex delivers through a
  private server; the path asks `MessageTransport`, which Codex's adapter provides.
- **A per-agent difference with no home yet gets one before it is used, never an id branch meanwhile**: a fact clients
  are served, or that launch planning or a refusal reads, is a field of `Capabilities` or the descriptor, set in every
  descriptor; a fact read only by the daemon code handling one behaviour (terminal, hooks, reports) is a default method
  of that behaviour's trait, or a `Capabilities` field kept off the wire (`#[serde(skip)]`, `ts(skip)`) where that code
  sits below `adapter`; a behaviour of its own is a method of `AgentProvider` or the trait it hands out. A fact the UI
  needs travels in what the daemon serves, never in a table keyed by id.
- **A version floor (a capability switched on from version X) needs proof that X introduced it**: the release that added
  it says so, or a run of the release before X shows it missing; the oldest version tested is no proof. A version that
  cannot be read, or one newer than any measured, has the capability, and under a floor the terminal itself keeps
  working (P10).
- **A feature is implemented for every provider whose CLI offers a way to it** (measured, P7), and declared unavailable
  for the others, the measured blocker recorded in the feature's product doc.

## Daemon

- **Where providers map their own kinds onto a neutral enum (a tool call's `ToolCategory`), like things get the same
  value in every provider**: a shell command, a file edit or a search is the same category whichever agent ran it.
  Check the other providers' mappings when adding one. Why: clients render and group by the neutral value, so two
  providers that differ on it show the same act two ways.
- **A default method of `AgentProvider` or of a trait it hands out is the answer of a provider with none of the
  thing**: it recognises, hints, proves and acts on nothing. Never write it as what the built-in providers happen to
  share, least of all where the answer leads to a refusal or a deletion. Behaviour several providers share goes in a
  helper their overrides call. Why: a provider that does not override a method gets its default silently.
  Not: a `RecordStore` default that takes a missing record as conclusive, which made every session of a provider whose
  records it cannot recognise count as gone.
- **Refuse an operation a provider does not offer with `CodedError::require_offered`** (the code
  `provider_unsupported`), after checking the declared capability, rather than by comparing agent ids.
- **A setting of one provider is declared in its descriptor's `settings`** (a `SettingDescriptor` in
  `apps/daemon/src/providers/mod.rs`) and read from `LaunchSpec::settings` by the provider at launch. Add no field,
  request, store column, document field, MCP field or UI component for it: the store, wire, configuration document,
  MCP tool and UI follow the schema. Which settings a workspace, a project or a session may override is decided only by
  `SettingDescriptor::overridable` and the queries built on it, never by a list of settings elsewhere.
- **A provider setting that decides what sessions may do without asking is `shown_to_agents: false`, and `confirm: true`
  where a choice lets sessions run every action without asking.** Its heading copy
  `provider.<id>.setting.<setting>.heading` lands in the same change: Settings silently leaves out a setting with none.
- **A provider setting that says which model something runs on names a family or tier, never a version**; the newest
  one the account offers is chosen at run time. Why: a new release then needs no change of code.

## UI

- **A provider the daemon serves with no module here is shown by its served label and a generic mark**, so generic code
  never assumes a module exists.

## Checking a change against this rule

Generic code is everything in the daemon outside `apps/daemon/src/providers/` and an agent's `apps/daemon/src/adapter/<id>/`
(shared adapter files such as `hooks.rs`, `account_cli.rs`, `files.rs` and `compatibility_offer.rs` are generic), and in
the UI everything outside `packages/ui/src/providers/`; tests, fixtures, the gallery, the fixture daemon and the website
preview stand in for agents and are outside. The provider-neutral core step of `pnpm verify` searches it for agent ids
and spellings (`scripts/verify/README.md`, "Provider-neutral core search"). It knows spellings, not intent: a reviewer
still checks new literals, wording that names an agent outside its module, and that each new per-agent difference lives
in a descriptor field or capability, an interface method, or the presentation module, and extends `VOCABULARY` when a new
spelling needs guarding.
