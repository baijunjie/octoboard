# Daemon: watching a terminal without resizing it

> Goal: a client can show a terminal at the size it currently has, without taking part in deciding that size.
> Completion criteria: a client that attaches as a watcher receives the terminal's size at attach and on every change
> and never changes it, shown by a second client's program not redrawing when the watcher attaches; the same client
> can take the terminal over and its size then counts as any client's does. Daemon tests cover the size decision with
> watchers present; the protocol schema and `PROTOCOL.md` describe the additions; the desktop window behaves as before.

## Technical design

- [x] **Size published**: a terminal's current columns and rows reach an attached client at attach and whenever they
      change.
- [x] **Watching**: a client can attach without sending a size and takes no part in the size decision for as long as
      it only watches; its input still reaches the program.
- [x] **Taking over**: a watching client can start sending its size, after which the existing rule (the most recently
      active client among those that sent a size) applies to it; it can go back to watching.
- [x] **Compatibility**: the additions stay within the current protocol generation; clients that do not know them
      behave as today.

## Implementation plan

- [x] The rule that attaching counts as activity for a short time must not let a watcher's attach change the size.
- [x] Applies to session terminals and shell terminals alike.

## Notes for the developer

- **Reusable capabilities**: the daemon's existing size decision among several clients and its terminal channel
  messages.
- **Development notes**: the wire shape is not settled by this plan — design it first and have it confirmed before
  implementing. Developed on a branch of its own from `main` and merged there.
- **Reference docs**: `apps/daemon/PROTOCOL.md` ("`GET /ws/term/:session`"),
  `docs/product/terminals-on-several-clients.md`, `docs/product/terminal-output-scrollback-and-size.md`,
  `docs/conventions/protocol-and-contracts.md`, `docs/conventions/daemon.md`, `docs/structure/daemon.md`.
