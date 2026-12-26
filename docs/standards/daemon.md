# Daemon conventions

How Rust code in the daemon (`apps/daemon/`) is written in general: modules, state, the store, timing and concurrency,
and agent accounts. Processes, paths, git and writing into a session are in
[`daemon-processes-and-io.md`](daemon-processes-and-io.md); where agent-specific code goes is in
[`provider-neutral-core.md`](provider-neutral-core.md); wire types, settings and MCP tools are in
[`protocol-and-contracts.md`](protocol-and-contracts.md). Where a file sits, the layers and the shared entry points are
in [`docs/structure/daemon.md`](../structure/daemon.md).

## General principles

- **State that outlives the process is a store column, and each write touches only its own columns.** Process memory
  loses it with the process, and a whole-row write from an earlier copy undoes what other tasks (hooks, renames,
  archives, the exit watcher, account switches) wrote meanwhile.
- **Every check that matters is made again where the act happens: under the claim, or after the long step.** Every
  request runs on a task of its own on a multi-threaded runtime, so a check made earlier is stale by the time it acts.
- **Nothing slow or unbounded runs under a lock or claim that request handling takes.** Parsing an agent's records,
  looking at directories and waiting on something that may never come (polling a record, a sign-in ending) run outside,
  with one confirming read, or the result's placement, under the lock: one slow record or stuck disk would otherwise
  stall every request.

## Modules and entry points

- **An operation that changes or ends a terminal, or removes what one works in, takes `AppState::admit_change` at its
  shared entry point**, before it changes a record or the disk, and holds it until done, so a planned stop never
  interleaves with it.
- **A live session is dropped only through `coordinator::exit_watch::unregister_live`, and a finished session is
  archived only through `coordinator::lifecycle::archive_finished`.** Each does the surrounding bookkeeping (the
  withdrawal of the session's request, the finish rule) that a direct `remove_live` or archive write skips.
- **Wording that goes to an owner or into a model-facing message lives in `messaging/`.** Notices to an owner, delivery
  outcomes, session names and takeover text come from `owner_notices.rs`, `Delivery::note`, `naming.rs` and `texts.rs`,
  not from a string built at the call site; one place keeps the wording consistent and testable.

## State

- **Only a state the process ending always moves a session out of (working, a live waiting-for-user prompt, dormant,
  background tasks, an account switch under way) may live on `LiveSession` or `AppState`**; one it can rest in after the
  process is gone (paused, done, interrupted) is a `sessions` column.
- **A state that follows from how a turn ended is set by every write that records the process ending, not by the hook
  alone.** Judge it on the agent's own status at that moment (the stored one may be held by something else), using the
  stored status only where nothing else is left to judge by (a daemon that went down without stopping its sessions), and
  keep it revisable by a late end of the same turn, told apart by its turn id, since a hook the agent does not wait for
  can arrive after the exit. A process killed mid-turn fires no hook.
- **State the daemon writes outside a hook (a status it reads off the screen, the hand coming down once a published
  interaction leaves the screen) never invalidates hook logic armed on the state before it.** What a hook armed (a
  turn it waits to end, a prompt it waits to be answered) keeps the identity it was armed with, and the daemon's own
  write neither clears it nor makes a later hook of the same turn look stale.
- **A status change that must not undo another is a conditional write**: a status the agent reports never moves a
  session out of `interrupted` or `archived`, and the process ending never out of `archived`.
- **Per-entity state derived from the outside world and not persisted is its own map on `AppState`
  (`src/state/mod.rs`), never a `Workspace`, `Project` or `Session` column, and its entry is dropped wherever the record
  is removed** (the client reducer drops it on `*_deleted`, cascading from a workspace to its projects); how it reaches
  clients is `docs/standards/protocol-and-contracts.md`, "The envelope and field conventions".

## Store

- **A store method that can write more than one row opens one `conn.transaction()` for the lot, with its dependent reads
  inside it.** The store is one `Connection` behind a mutex and each statement outside a transaction is its own
  journalled fsync pair while every other caller waits; a read-modify-write split across two takes of the mutex also
  loses a concurrent caller's write. `Store::apply_branch_origins` is the shape.

## Timing and concurrency

- **Work that only matters while a client shows something is a one-shot protocol request with no daemon timer.** The
  client owns the interval and asks again on every fresh `snapshot`; the daemon bounds the work itself with a per-entity
  floor on how recently it last completed, since several clients each run the interval on their own phase and an
  in-flight claim alone never fires.
- **A `subscribe_X` push stream is the one allowed exception**: the daemon works on its own while some connection is
  subscribed, its subscribers share one read (one task per followed entity, not one per connection), and the
  subscriptions are limited per connection (`subscribe_session_conversation`: `AppState::conversation_feeds`,
  `conversation_feed::SUBSCRIPTION_LIMIT`).
- **An in-flight claim for such work is a guard released on `Drop`, never a `begin`/`end` pair**, since the work can
  panic and the entity would stay excluded for the daemon's life. A wait on the claim to share one computation is
  bounded and answers the last result noted, or fails; it never answers an empty result, which a client shows as
  "nothing".
- **A remembered result is not noted if what clears it ran since the work began.** Read a generation counter before the
  work, advance it in the clearing, and drop the note when it changed (`coordinator::processes::list_all` with
  `ProcessLedger::lists_generation`); or, where the work holds a claim, mark the claim in the clearing under the claim's
  lock and drop the note of a marked claim (`state::connection_checks`).
- **A period of hours or days that the daemon schedules for itself is counted on the wall clock.** Wake hourly, compare
  wall time with the last run, treat a clock gone backwards as due and run once at start; a `tokio::time::interval`,
  `sleep` or `Instant` of that length does not advance while the machine sleeps and fires days late
  (`coordinator/archive_cleanup.rs` is the shape).
- **A worker that waits for a shared condition (a bound reached, a count dropping) holds nothing that counts toward
  that condition while it waits.** What it holds is handed over first, or it does not wait: a condition only the
  waiters can satisfy is satisfied only by the timeout.
- **Claims.** Where acting on a stale check would do harm, the act takes a claim on `AppState` that the competing path
  checks too (`begin_launch`; `begin_switch` where the operation may still refuse and must not cancel pending recoveries
  first, or needs the session while its process still runs), or redoes the check after the long step.
  - **The checks repeated under the claim include the caller's own** (an MCP tool's check that the session is its own)
    **and each member of a group**, not only one row. The check for a destructive act is made after the last wait, and
    the writes that go with the operation are made under the claim, after its checks, and put back on each failure path.
  - **Work started from an event that will not come again waits for a claim with a bound and re-reads, instead of
    returning**, or the event is lost; the refusal that suits a request the user can repeat does not suit it.

## Agent accounts

- **An account's sign-in state reaches its consumers only through the account's reading.** For a provider with a plan
  quota that reading is its quota probe's; for one with none, the account poll publishes `AccountOps::sign_in_state`
  in the same `AccountQuota`, so every place that reads a quota reading reads the sign-in state with it. Not: a second
  channel for sign-in beside the reading, or a consumer that asks the provider itself.
