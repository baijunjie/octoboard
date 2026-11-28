# Daemon: paged reads and chunked uploads

> Goal: a client on a slow link can read large content and upload an image without any single frame running into the
> daemon's write and silence limits.
> Completion criteria: a file, a patch and a change list at the top of their budgets can each be read in bounded
> parts, and an image at the top of its size limit uploaded in bounded parts, over a link throttled to mobile speeds
> without the connection being dropped. Daemon tests cover reading in parts, an upload abandoned half-way and one
> whose parts do not add up; the protocol schema and `PROTOCOL.md` describe the additions; existing requests keep
> working unchanged.

## Technical design

- [x] **Paged reads**: file content shown in the viewer, patches and change lists can be asked for in parts of a
      bounded size, with what a client needs to ask for the next part and to know when it has everything.
- [x] **Chunked image upload**: an image is uploaded in parts and assembled by the daemon, with the same size limit,
      formats and result as the single-frame upload; an upload that is not completed leaves nothing behind.
- [x] **Compatibility**: the additions stay within the current protocol generation; the single-frame requests remain
      for existing clients.

## Implementation plan

- [x] Paged reads keep the browse lane's rules: a newer request in the same slot supersedes the older one, and the
      per-connection budgets still hold.
- [x] Content that changes between two parts of one read is detected and reported, not stitched together silently.

## Notes for the developer

- **Reusable capabilities**: the ranged file read the daemon already offers for downloads; the browse lane and its
  budgets; the pasted-image store.
- **Development notes**: the wire shapes are not settled by this plan — design them first and have them confirmed
  before implementing. The conversation so far is paged by the conversation feed's own milestone, not here. Developed
  on a branch of its own from `main` and merged there.
- **Reference docs**: `apps/daemon/PROTOCOL.md` ("Browse budgets", "Transport"), `docs/product/pasting-images.md`,
  `docs/product/file-viewer.md`, `docs/product/project-pane-git-change-viewer.md`,
  `docs/conventions/protocol-and-contracts.md`, `docs/conventions/daemon-processes-and-io.md`.
