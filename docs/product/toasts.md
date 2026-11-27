# Toasts

Notices that need no answer are shown as **toasts**. Failures never are; where each is shown instead is in
"Error alerts" in `docs/product/error-alerts.md`. Nor is a notice its agent's provider marks as one to acknowledge,
which is shown in the error alert until dismissed (see "Notices to acknowledge" there), nor a standing notice, which
describes what a running session lacks for as long as that holds and is shown in the banner over its conversation view instead
(see `docs/product/standing-session-notices.md`).

- **At the window's bottom right** (bottom left under a right-to-left language), or, at a window width of 768 px or
  less, **at the top, centred, just below the top bar**: there the footers of dialogs and the connection banner span the
  width, and a phone's on-screen keyboard, which the conversation view is typed into, covers the bottom edge. They float over
  whatever is there, on the main screen and on the screen shown while connecting to the daemon alike, whether or not
  Settings or another dialog is open. They never move the layout; at the bottom the stack rides above the connection
  banner and the update notice while they are shown (see "The update notice" in `docs/product/in-app-updates.md`), and
  above the innermost dialog's footer only when the toast stack would overlap it at its ordinary bottom position. A
  centred dialog leaves the stack there when it fits below the footer. Space for the stack fully expanded is reserved
  even while it is collapsed, so hovering to expand it does not shift its position. A toast slides in from the edge it
  sits at, and the newest is at the front.
- A toast about a particular session is titled with where that session is — the project it runs in, or the console whose
  console session it is — with the message under it; any other toast is just the message.
- **A toast dismisses itself**: after about 5 seconds. The countdown pauses while the pointer is over the toasts or
  keyboard focus is inside them. Each toast also has a close button.
- **An identical toast** — the same kind, message and session — arriving while one is still shown does not stack a
  second copy: the existing one is replaced by a fresh one at the front, its countdown started over.
- **A toast's text can be selected and copied.** A press on a toast still leaves keyboard focus where it was, so typing
  goes on reaching the conversation view: a press on the close button or on the toast around its text never takes focus, and a
  plain click on the text, which takes it for a moment, hands it straight back. A drag that leaves text selected keeps
  focus in the toast so `Cmd+C` copies it, and the copy hands focus back. Focus goes back to whatever had it before, or
  to the conversation view when that is gone.
- The toasts are reached from the keyboard with `F6` and `Shift+F6`: while at least one is shown they are the last stop
  of the window's region cycle, landing on the newest toast (see "Moving focus between regions with F6" in
  `docs/product/moving-focus-between-regions.md`).
