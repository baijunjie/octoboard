# Multi-line text fields

How tall a multi-line plain text field is, in a dialog, on a page of the main window, or on a stored report page. The
Questions panel's written field is a rich text editor with a height rule of its own (see "The written field" in
`docs/product/questions-panel.md`).

## A multi-line text field's height

**A multi-line plain text field grows with its text.** It starts as tall as its own number of lines, grows as text is
typed, pasted or filled into it, up to **12 lines**, and past them scrolls inside the field. A field that starts above
12 lines stays that tall and does not grow. Where the field can be resized, the user can still drag it taller, but not
shorter than its text needs, counted up to 12 lines.

This holds for every such field:

- in dialogs: a memory entry's content, a project's description, a console's Console session instructions, the
  connector editor's arguments, the Import MCP JSON dialog's text, the Connection details dialog's text (see "Filling
  in from connection details" in `docs/product/remote-devices-page.md`) and the Paste private key dialog's key (see
  "What a connection asks or reports" in `docs/product/remote-daemons.md`);
- on the Scheduled tasks page, a task's prompt, script and script arguments;
- on a stored report page, a `textarea` field, which starts as tall as its `rows` (4 lines when left out) and, being
  locked, cannot be dragged to another size (see "Pages stored with a form" in
  `docs/product/report-page-components.md`).
