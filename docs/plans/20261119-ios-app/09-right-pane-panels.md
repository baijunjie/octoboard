# Right-pane panels

> Goal: the panels, sliding in from the trailing edge in a narrow window and docked in a wide one, hold their real
> content: Files (with Git mode and the file viewer), Terminal, Processes and Report.
> Completion criteria: against a real daemon each panel shows the same content as the desktop window's panel for the
> same owner and its actions work; a Markdown file and a report page render; a submitted report form reaches the
> session. The Markdown library is chosen and the comparison's result recorded in this directory's `README.md`. Unit
> tests cover the browse lane's supersede rule and the report page decoder.

## Technical design

- [x] **Files**: the project's file tree, Find in files, and Git mode with its branch selector, change list and change
      viewer.
- [x] **File viewer**: a read-only viewer for text with syntax highlighting, images with zoom, Markdown documents, and
      finding in the file; a file can be saved to the phone or shared through the system share sheet.
- [x] **Terminal**: the project's shell terminals as tabs, opening and closing a shell, using the terminal view of the
      session terminal.
- [x] **Processes**: the session filter, project processes, a process's card, Stop and Keep.
- [x] **Report**: paging through a session's pages, rendering the component catalogue natively (forms, tables and
      charts included), and submitting a form, each page at most once.
- [x] **Browse requests** share one lane per connection: a newer request in the same slot supersedes the older one,
      and at most 16 are outstanding.
- [x] **Large content** — file content, patches and change lists — is read in parts through the paged reads, with
      the download's progress shown until every part has arrived; content is shown once whole, since a reply is only
      parsed when complete.
- [x] **Markdown library**: Textual and SwiftStreamingMarkdown are compared in a prototype on static documents and on
      streamed text; one is chosen for the file viewer, report pages and the later message view.

## Implementation plan

- [x] Charts use the system's chart framework; diffs and code highlighting use a library chosen with the Markdown
      library, favouring one that serves both.
- [x] A component or value of a report page the app does not know is shown neutrally, never dropped silently.

## Notes for the developer

- **Reusable capabilities**: the terminal view and the panel navigation of earlier milestones; the paged reads of
  [06-daemon-paged-reads-and-chunked-uploads.md](06-daemon-paged-reads-and-chunked-uploads.md); the UI's report page
  renderer is the reference for each component's behaviour.
- **Development notes**: show the daemon's "too large" stand-ins as the file viewer does. There is no download route:
  a download is read in ranges over the control connection. Against a daemon without paged reads the app falls back to
  the single-frame requests.
- **Reference docs**: the "Terminals, files and the project pane" group of `docs/README.md`, in particular
  `docs/product/project-pane.md`, `docs/product/project-pane-git-mode.md`,
  `docs/product/project-pane-git-change-list.md`, `docs/product/project-pane-git-change-viewer.md`,
  `docs/product/finding-in-files.md`, `docs/product/file-viewer.md`, `docs/product/markdown-documents.md`,
  `docs/product/terminal-panel.md`, `docs/product/shell-terminals.md`, `docs/product/processes-panel.md`,
  `docs/product/background-processes.md`, `docs/product/report-panel.md`,
  `docs/product/report-page-components.md`; `apps/daemon/PROTOCOL.md` ("Browse budgets").
