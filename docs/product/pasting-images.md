# Pasting an image into the conversation view

An image on the clipboard pasted into a session's conversation view reaches the agent as an attached image: Octoboard
saves it as a file on the machine the daemon runs on and pastes that file's absolute path into the conversation view, as a
system terminal pastes the path of an image file dragged onto it. This is done for an agent whose provider declares
that it takes a pasted image file's path as an attached image (`message_images` in its capabilities): Claude Code,
Codex and Grok Build each do (`[Image #1]` in their input). Because the agent reads the file, not the clipboard, it
works also when the daemon runs on another machine than the window, and in a browser as well as in the desktop app.
On macOS the desktop app also pastes a clipboard image on `Ctrl+V`, the key some agents read their own clipboard on
(see "Ctrl+V on macOS" below).
Pasting text, and the editing menu itself, are described in
`docs/product/terminal-copy-paste-and-selection.md`; dropping image files onto the conversation view, in
`docs/product/dropping-files-onto-a-terminal.md`.

## Which pastes paste an image

- **Only the conversation view**: that of the selected project or console session, whose program is its agent.
  A shell terminal in the Terminal panel pastes no image: a clipboard holding only an image is pasted there as an empty
  paste, as before.
- **Only an agent that takes images.** A session whose agent's provider does not declare `message_images`, or whose
  agent's provider the daemon does not serve, pastes no image either: its conversation view behaves as a shell terminal does, the
  clipboard is not read for an image and nothing is saved. A daemon that does not send `message_images` at all (one
  older than the capability) is taken as declaring it for every agent it serves.
- **Both ways of pasting**: the platform's paste shortcut (Cmd+V on macOS, Ctrl+V elsewhere) and Paste in the
  conversation view's editing menu. `Ctrl+V` on macOS, which is no paste there, follows rules of its own (see "Ctrl+V
  on macOS" below).
- **Only a paste with no text.** When the clipboard holds text, the text is pasted, whether or not it also holds an
  image.
- **The image** is the one the paste itself carries, or, where it carries none, the one read from the clipboard when
  the paste is made, never earlier. In a browser that read may ask for permission to read the clipboard.
- **Nothing to save means an empty paste, silently.** Where the platform cannot read an image from the clipboard (a
  browser that offers no clipboard reading), the clipboard holds no image, or reading it fails or is refused, an empty
  paste is sent, with no alert. An agent may answer an empty paste by reading the clipboard itself, which only works
  on the machine the agent runs on.

## Ctrl+V on macOS

On macOS `Ctrl+V` is not the paste shortcut but a key the terminal sends to its program; agents such as Codex read
their own clipboard on it, which only reaches the clipboard of the machine the agent runs on, so in a session on a
daemon on another machine they find no image there. The desktop app therefore reads the clipboard for an image itself
on that key:

- **Where.** Only on macOS, only in the desktop app (its main window and its remote windows alike), only for `Ctrl+V`
  with no other modifier, and only in the conversation view of a session whose agent takes images, as for a paste
  (see "Which pastes paste an image" above). In a browser, whose clipboard read on a key press could ask for
  permission, on other systems, where `Ctrl+V` is the paste shortcut already covered above, in a shell terminal, and
  for an agent that takes no images, `Ctrl+V` reaches the program unchanged.
- **When.** The clipboard is read when the key is pressed, never earlier. A held key reads and pastes once: its
  repeats do nothing.
- **An image wins over text.** Unlike the paste shortcut, the image is pasted even when the clipboard also holds text,
  as an agent's own `Ctrl+V`, which reads images, would do.
- **With an image**, it is saved and its path pasted exactly as a pasted image is: the same formats, limit, file
  location, failures and destination checks (see "What is pasted", "Where the image is kept" and "When pasting an
  image fails" below).
- **With no image, or a read that fails**, there is no alert: the key itself (the `Ctrl+V` byte, `0x16`) is sent to
  the agent as typed input after all, so whatever the agent does on `Ctrl+V` still happens. It is sent once the read
  has answered, so it follows any key typed while the clipboard was being read; when by then another session is
  selected or the session can no longer take input, it is not sent.

## What is pasted

- **The path of the saved file**, as typed input subject to the program's bracketed paste mode, like any paste. It is
  pasted bare, or, when it contains whitespace, in single quotes as a POSIX shell quotes it (a single quote inside it
  written `'\''`), since an agent does not read an unquoted path with a space as an image.
- **Formats.** A PNG, JPEG, GIF or WebP image is saved as it is; an image in any other format is converted to PNG first.
  The file's extension follows its contents (`png`, `jpg`, `gif`, `webp`). The iOS app takes the image in the first of
  the pasteboard's types, in the pasteboard's own order, that is one of these four, so an image the copying app offers
  in one of them is not re-encoded; only an image offered in none of them is converted to PNG.
- **At most 10 MiB per image**, measured after any conversion.
- **The destination is checked again** once the image is read and once it is saved, either of which can take a
  permission prompt or a transfer: when by then another session is selected or the session can no longer take input,
  nothing is pasted, and the paste is never redirected to another session. Found so once the image is read, nothing is
  saved either; found so only once it is saved, the file already saved stays until it is removed with the rest (see
  "Where the image is kept" below).
- **Typing does not wait for the image.** The path is pasted once the file is saved, so text typed straight after an
  image paste can reach the agent before the image's path.

## Where the image is kept

Each image is a new file in the session's scratch directory, `~/.octoboard/run/<session id>/pasted/`, on the daemon's
host, named `paste-<milliseconds>-<n>.<extension>`, where `<n>` tells apart images saved within the same millisecond;
the name holds nothing an agent's path detection splits on. The file is readable by its owner alone. A queued message
keeps a copy in the session's composer directory. Once the queue accepts the message or edit, the daemon removes
the original unless the copy has already been withdrawn or replaced (see "Files of queued messages" in
`docs/product/composer-queue.md`). Any original still there goes with the scratch directory when the session's
process ends, or at the next daemon start for a session whose process that start does not take over (see
`~/.octoboard/run/<session id>/` in `docs/product/files-octoboard-owns.md`). For an interrupted session, the
image is saved straight into its composer directory, `~/.octoboard/composer/<session id>/`, for the message composer
to queue with a message.

## When pasting an image fails

A failure pastes nothing and shows an error alert saying the image could not be pasted (see "The error alert" in
`docs/product/error-alerts.md`), with no remedy:

- an image over the limit: the alert says it is larger than 10 MiB;
- an image that cannot be converted to PNG: the alert says the image on the clipboard is in a format that cannot be
  converted;
- a session whose process has ended by the time the image reaches the daemon: refused as `session_not_running`, and the
  alert says the session is not running;
- any other failure of the daemon to save the file is shown as that failure.

**A large image over a slow connection.** The image goes to the daemon in a single message on the window's connection,
and nothing else from the window reaches the daemon while it is being sent. Where sending it takes longer than the
daemon waits on a silent connection, 45 seconds (see "Losing the daemon connection" in
`docs/product/application-lifecycle.md`) — a daemon on another machine reached over an uplink slower than about
2.5 Mbit/s, for an image near the limit — the daemon drops the connection, the window reconnects and the paste fails.

## The request

The window saves an image with the control request `save_pasted_image`:

| Field | Value |
|---|---|
| `session` | The session whose conversation view the image is pasted or dropped into |
| `data` | The image file's bytes, base64-encoded: a PNG, JPEG, GIF or WebP file (judged by its signature, which also gives the file's extension), at most 10 MiB decoded |
| `upload` | In place of `data`, an upload of the same connection whose parts hold the image (see "Uploading the image in parts" below). Exactly one of `data` and `upload` is given; the window always sends `data` |

It is answered with `pasted_image_saved`, carrying `id` and `path`, the absolute path of the saved file as the
daemon's host spells paths. It is refused with `unknown_session` for an id that names no session,
`session_not_running` for an archived session or one starting or ending (an interrupted session is taken, see "Where
the image is kept" above), and `provider_unsupported` (operation `message_images`) for a
session whose agent's provider does not declare `message_images`, whose agent would read the path as text; a refusal
writes nothing. Data over 10 MiB, data that is not one of the four formats or not
valid base64, and a write that fails are errors with no code.

### Uploading the image in parts

For a client whose link cannot carry the whole image in one message within the daemon's 45 seconds of silence, the
daemon also takes the image in parts; the window never uploads this way. The client starts an upload of the image's
size (`create_pasted_image_upload`), sends its bytes in order in parts of at most 1 MiB each
(`write_pasted_image_part`), and then saves it with `save_pasted_image` naming the upload. The saved file, its
formats, its 10 MiB limit and the answer are those of the single-message request, and starting an upload takes the
same sessions, an interrupted one included, and is refused with `session_not_running` and `provider_unsupported` as
that request is.

The parts are held in the daemon's memory only, so an upload that is not saved leaves nothing behind. An upload
belongs to the connection that started it and is discarded when it is deleted (`delete_pasted_image_upload`), when
any of its requests is refused, 60 seconds after it was started or last received a part, or when the connection
closes; a request naming a discarded upload is refused with `upload_unavailable`, and parts that do not continue
where the received bytes end, run past the declared size, or end short of it at the save are refused with
`upload_parts_mismatch`. A connection holds at most 2 image uploads at once, and all connections' image uploads
together at most 64 MiB of declared sizes; past either, starting an upload is refused with `limit_exceeded`. Files
attached to a session are uploaded in parts the same way, with limits of their own counted apart from these (see
"Limits" in `docs/product/attaching-files.md`); an image upload's handle given to an attachment request, or the reverse,
is refused with `upload_unavailable`. The requests' fields and refusals in full are in "Uploading a pasted image in
parts" in `apps/daemon/PROTOCOL.md`.
