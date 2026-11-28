# Session terminal and composer

> Goal: the selected session's terminal is shown and usable in a native terminal view, with a native composer that
> sends a message to the session.
> Completion criteria: against real Claude Code, Codex and Grok Build sessions the TUI renders correctly, scrolls back,
> takes typed and pasted input (Chinese input method included), and survives a reconnect without lost or repeated
> output; opening the terminal on the phone does not make the same session's TUI redraw on the desktop until the user
> takes the terminal over; a message typed in the composer reaches the agent; Stop interrupts the turn; an attached
> image reaches the agent. Unit tests cover the attach sequence, flow-control acknowledgements and query replies.

## Technical design

- [x] **Attach**: the terminal channel is opened asking for scrollback; the app reads the `replay` frame, paints the
      daemon's first paint, then live output. A session with no process shows its saved preview; a starting session
      waits for its record to change before attaching.
- [x] **Flow control**: an acknowledgement when the socket opens and about every 64 KiB of output after that.
- [x] **Queries**: the daemon answers the common terminal queries itself; every other query the emulator answers is
      sent back as a reply tagged with its offset, within five seconds, and only for output after the replay mark.
- [x] **Input**: keystrokes as raw input; an accessory row above the keyboard for the keys a phone keyboard lacks
      (Escape, Tab, Control, arrows); focus reports as input; mouse reporting, bracketed paste and the alternate screen
      working, since the agents' TUIs depend on them.
- [x] **Clipboard**: a program's OSC 52 write is honoured; reads, clears and anything in pre-attach output are ignored.
- [x] **Watching by default**: the app attaches as a watcher and shows the terminal at the size it has, scaled to fit
      or scrolled sideways. A Take over control resizes the terminal to the phone's grid; leaving it goes back to
      watching. A terminal no other client has sized takes the phone's size at once.
- [x] **Colours and font**: the app sends its display colours; the terminal follows the app's light and dark
      appearance and the client-held font size.
- [x] **Links**: web addresses open in the system browser; file paths open in the app's file viewer once it exists.
- [x] **Composer**: a native text field below the session view that sends its text with `send_message`. It shows the
      daemon's refusals and notices in place: the session is waiting on the user, trust is pending, the message was
      held, the message was not sent.
- [x] **Stop**: a button that sends `interrupt_session`.
- [x] **Images**: a picked or pasted image is uploaded in parts through the chunked upload and the returned path is
      pasted into the terminal under bracketed paste, quoted when it holds whitespace.
- [x] **Reconnecting**: the reconnecting cover, the disconnected state and the notice for input lost during a planned
      restart, as the session terminal has them.

## Implementation plan

- [x] The terminal view wraps SwiftTerm behind an interface of our own, so the engine can be replaced.
- [x] While the session is waiting on the user the composer cannot answer, so the terminal stays the way to answer a
      prompt until the daemon gains structured pending interactions.

## Notes for the developer

- **Reusable capabilities**: the UI's terminal controller is the reference for the attach sequence, acknowledgements,
  replies and resizing; SwiftTerm for emulation; the daemon additions of
  [05-daemon-terminal-observation.md](05-daemon-terminal-observation.md) and
  [06-daemon-paged-reads-and-chunked-uploads.md](06-daemon-paged-reads-and-chunked-uploads.md).
- **Development notes**: `send_message` puts a space before a leading `/`, so slash commands are typed in the terminal
  until the daemon offers a request for them; on Claude Code an image path sent through `send_message` is wrapped in
  backticks and does not attach, which is why images go through the terminal paste. Against a daemon that offers no
  watching or no chunked upload the app falls back to what every client does today: its size counts, and an image
  goes up in one frame.
- **Reference docs**: `apps/daemon/PROTOCOL.md` ("`GET /ws/term/:session`"), `docs/product/conversation-view.md`,
  `docs/product/terminal-output-scrollback-and-size.md`, `docs/product/terminals-on-several-clients.md`,
  `docs/product/terminal-queries.md`, `docs/product/terminal-copy-paste-and-selection.md`,
  `docs/product/conversation-view-reconnecting-and-loading.md`, `docs/product/message-delivery.md`,
  `docs/product/draft-preservation.md`, `docs/product/pasting-images.md`, `docs/product/interrupting-turns.md`,
  `docs/product/terminal-links.md`, `docs/product/appearance.md`.
