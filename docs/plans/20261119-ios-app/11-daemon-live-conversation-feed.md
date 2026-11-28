# Daemon: live conversation feed

> Goal: a client can follow a running session's conversation as structured data, live, for every supported agent.
> Completion criteria: a client that subscribes to a running session receives the conversation so far and then each
> new entry as the agent produces it — user messages, assistant text, tool calls and their results — for Claude Code,
> Codex and Grok Build; a rewind or compaction tells the client to replace what it holds. Daemon tests cover each
> provider's parser on recorded transcripts and the feed's subscribe, append and replace behaviour; the protocol schema
> and `PROTOCOL.md` describe the new messages.

## Technical design

- [x] **Subscription**: a client subscribes to and unsubscribes from one session's conversation on the control
      connection; nothing is sent for sessions nobody follows.
- [x] **Entries**: user messages, messages Octoboard wrote into the session, assistant text, tool calls with their
      inputs, tool results, and the entry kinds the common conversation model already has (summaries, todos, changed
      files).
- [x] **In-progress text**: assistant text that is still being produced is published as far as the agent's records
      allow, and finalised when the entry is complete.
- [x] **Replace signal**: when the agent rewrites its history (a rewind, a compaction that keeps only a summary), the
      client is told to drop what it holds and take the conversation again.
- [x] **Paging**: the conversation so far is delivered in pages from the latest, so that a long session does not
      arrive as one frame.
- [x] **Compatibility**: the additions stay within the current protocol generation; an entry kind a client does not
      know is ignorable.

## Implementation plan

- [x] Agent-specific transcript parsing stays in each provider, behind the record store's interface, extended to yield
      tool calls and results; a provider that cannot supply something claims nothing for it.
- [x] Tailing, subscription bookkeeping and publishing are generic and never branch on which agent it is.
- [x] The one-shot history request keeps working unchanged for existing clients.

## Notes for the developer

- **Reusable capabilities**: the generic records layer (the common conversation entries, the incremental line reader,
  the watcher mechanism) and each provider's record store; the per-provider live watchers that today serve status
  only; the hooks each agent reports tool use through; Codex's private app server, already used for message delivery,
  as a possible live source for Codex.
- **Development notes**: the wire shape of the feed is not settled by this plan — design it first and have it
  confirmed before implementing. Wire types live in the daemon's protocol module and are documented in `PROTOCOL.md`;
  bindings and schema are regenerated, never edited. The collector that reads transcripts for context and titles
  deliberately retains no conversation content; the feed must not turn it into a store of conversations either.
- **Reference docs**: `docs/conventions/provider-neutral-core.md`, `docs/conventions/protocol-and-contracts.md`,
  `docs/conventions/daemon.md`, `docs/conventions/daemon-processes-and-io.md`, `docs/structure/daemon.md`,
  `docs/product/session-history.md`, `docs/agent-cli-reference.md`, `apps/daemon/PROTOCOL.md`.
