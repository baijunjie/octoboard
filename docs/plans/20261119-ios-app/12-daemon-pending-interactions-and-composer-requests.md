# Daemon: pending interactions and composer requests

> Goal: a client can see what a session waiting on the user is asking and answer it without the TUI, and a composer
> can send what a user types in an agent's own input box.
> Completion criteria: for each supported agent, a permission prompt and a question with options reach a subscribed
> client as structured data and an answer sent by request is accepted by the agent, shown by the session leaving
> `waiting_user`; a slash command and a message with an attached image sent by request reach the agent as they would
> when typed. Daemon tests cover each provider's prompt reading and answering; the protocol schema and `PROTOCOL.md`
> describe the new messages.

## Technical design

- [x] **Pending interaction**: what the session is waiting on, published while it waits — a permission prompt (the
      tool, what it wants to do, the choices offered) or a question (its text and options, several questions where
      the agent asks several).
- [x] **Answering**: a request that picks a choice or gives a free-text answer; the daemon presses it into the agent
      as the provider says, as it does for a folder trust confirmation.
- [x] **Composer requests**: a way for a user's composer to send a slash command as a command, and to attach images
      to a message, which `send_message` does not allow today.
- [x] **Compatibility**: the additions stay within the current protocol generation; an interaction kind a client does
      not know leaves the client showing the terminal.

## Implementation plan

- [x] How a prompt is read and how an answer is pressed is each provider's own; generic code sees a declared
      capability and a neutral shape, and a provider that cannot supply an interaction structurally claims nothing, so
      the client falls back to the terminal.
- [x] Message delivery's existing holds, draft preservation and refusals keep applying to what a composer sends.

## Notes for the developer

- **Reusable capabilities**: the hooks that already report permission requests and tool use; the folder trust
  confirmation as the pattern for an answer the daemon presses into an agent; the message delivery queue.
- **Development notes**: the wire shapes are not settled by this plan — design them first and have them confirmed
  before implementing. What each agent's CLI actually exposes about a prompt must be established by probing the CLI
  in isolation, not assumed.
- **Reference docs**: `docs/conventions/provider-neutral-core.md`, `docs/conventions/protocol-and-contracts.md`,
  `docs/product/message-delivery.md`, `docs/product/draft-preservation.md`, `docs/product/folder-trust.md`,
  `docs/product/agent-behavior-settings.md`, `docs/product/session-statuses.md`, `docs/agent-cli-reference.md`,
  `docs/memory/probing-agent-clis.md`, `docs/memory/isolating-agent-cli-probes.md`,
  `docs/memory/writing-text-into-a-session.md`.
