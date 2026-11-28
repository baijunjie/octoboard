# Tool call file changes in the conversation feed

> Goal: a tool call that changes files carries its change as a diff per file, made by the agent's provider, so the
> iOS message view shows the change of every file-changing tool of every agent, new and rewritten files and
> calls that make several edits included.
> Completion criteria: each provider with a conversation feed fills the change of its file-changing tools; the feed
> bounds the diffs as it bounds inputs and outputs; the iOS card shows the daemon's diff where the call carries one and
> keeps reading the change from the input and output for a daemon that sends none; daemon and Swift tests cover each
> conversion and the fallback; the generated schema and bindings are current.

## Technical design

- [x] **The wire field**: a tool call gains an optional `changes`, one entry per file with its `path`, its `patch`
      (unified diff hunks, no file headers) and `truncated` where the feed cut it. Additive within the generation:
      a client that does not know it ignores it, and an older daemon leaves it out.
- [x] **Shared conversions in the feed**: the generic feed code turns the shapes agents give into hunks (a replaced
      text and its replacement, a whole file written, a unified diff, a patch in the `*** Begin Patch` format) and
      cuts them to a budget at whole hunks; each provider decides which of its tools changes which file and which
      conversion applies, and may replace the change once the call's result gives the real one.
- [x] **Every provider with a feed**: Claude Code, Codex, Grok Build, GitHub Copilot CLI, Qwen Code, Pi and
      Antigravity CLI fill the change of their file-changing tools; OpenCode has no feed reader.
- [x] **The iOS card**: the daemon's changes are shown as one patch, a section per file; without them the card reads
      the change from the input and output as before.

## Notes for the developer

- **Development notes**: added at the user's request after milestone 13, because the card's guess from the input
  missed new and rewritten files, calls with several edits and tools whose fields differ by agent. Line numbers are
  the file's where the agent's record gives them (a unified diff, Claude Code's result), else counted from 1 within the
  change, as the card's own fallback does.
- **Reference**: `docs/product/conversation-view.md` ("Which change a card shows") and
  `docs/product/live-conversation-feed.md` ("Tool calls"); `docs/conventions/provider-neutral-core.md`.
