# Daemon: file attachments

> Goal: a client that does not share the daemon's file system can hand a session any file, not only an image: the
> file is uploaded to the daemon's machine and its path given to the agent, which reads it with its own tools.
> Completion criteria: a PDF, a log and a source file picked on the phone each reach a session as a path the agent can
> read; an upload over a link throttled to mobile speeds completes without the connection being dropped; an upload
> that is abandoned or whose parts do not add up leaves nothing behind. Daemon tests cover the upload, its limits and
> the file's name; the protocol schema and `PROTOCOL.md` describe the additions; the pasted-image requests keep working
> unchanged.

## Technical design

- [x] **Upload any file**: a file of any type is uploaded in bounded parts, as a chunked pasted image is, and saved in
      the session's scratch directory under a safe form of its original name; the answer carries the saved file's
      absolute path. A size limit fits files a phone sends (documents, logs, archives), not bulk transfer.
- [x] **Lifetime**: an attached file lives and is removed with the session's scratch directory, as pasted images do.
- [x] **Handing it to the agent**: the client puts the path into the message it sends or pastes it into the terminal.
      An image keeps its own path (`send_message.images`, or the terminal paste), so an agent attaches it as an image.
- [x] **Compatibility**: within the current protocol generation; a client checks that the daemon offers attachments
      before showing the action.

## Implementation plan

- [x] Built on the chunked upload store of milestone 06; the image-only checks stay with images.
- [x] The iOS composer gains an attach menu (photo library, camera where available, and Files), in both the conversation
      view and the message view; the desktop remote window adopting it is a later step.

## Notes for the developer

- **Reusable capabilities**: the chunked pasted-image upload and the session scratch directory
  (`docs/product/pasting-images.md`, `docs/product/files-octoboard-owns.md`).
- **Development notes**: developed on a branch of its own from `main` and merged there; it touches the same request
  family as milestone 12's `send_message.images`, so it is rebased onto that once it lands. Added at the user's request
  after milestone 13 had started.
- **Reference docs**: `apps/daemon/PROTOCOL.md` ("Transport", the pasted-image section),
  `docs/conventions/protocol-and-contracts.md`, `docs/conventions/daemon-processes-and-io.md`,
  `docs/conventions/daemon.md`.
