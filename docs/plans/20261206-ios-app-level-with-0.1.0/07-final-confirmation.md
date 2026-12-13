# Final confirmation

> Goal: confirm on a real daemon and on screen what the milestones could only build and unit-test.
> Completion criteria: every item below has been checked against a daemon built from `main` (in the Simulator or on a
> device), and any defect found has been fixed.

- [ ] The app connects to a daemon built from `main` (protocol generation 7).
- [ ] Sending a message, a slash command, images and files, and every queue action (edit, reorder, send now, withdraw,
      each message's mode) work against that daemon, the messages going out as segments.
- [ ] A message written with mentions, images and files among its text goes out as segments in that order, shows its
      chips in place in the queue, and Edit restores them in place; a queued message with a segment or mention kind the
      app does not know shows Edit unavailable with its reason.
- [ ] The composer renders Markdown as it is typed (marks hidden away from the caret, lists continued by Return), its
      chips read by VoiceOver beside the caret, and a tap on an image or file chip opens the file viewer.
- [ ] The `@` picker walks into directories and finds files by whole path in a real project; the skill picker opens on
      each agent's prefix (Claude's `/` at the start, Codex's `$` anywhere), lists the session's skills, shows its
      loading, empty and failed states, and lists them again after a reconnect; a lone `/name` picked goes as a slash
      command.
- [ ] Add as context from a Files row and Quote from the file viewer write into the selected session's composer.
- [ ] An edit overtaken by such a message ends with its mode restored and the "kept as a new message" toast, shown
      only once the app is active and no error alert is up, and announced by VoiceOver.
- [ ] Settings' Skills, plugins and connectors section follows that daemon's live library, and every action of its
      Skills, Plugins and Marketplace tabs and their dialogs works there: the switches of a package, a plugin's skill and
      a plugin's MCP server; Rules, including a change made elsewhere while editing (Reload) and the most rules a
      package can have; Update, Update all and the Versions dialog's Update automatically and Update now; Files, a text
      file over 512 KiB and an image among them; Support by agent; Import of a folder picked through the directory
      listing and of a typed archive path; Add marketplace in each format, Refresh, Refresh all and Remove; installing a
      plugin, and one whose source is not supported; Delete; and the daemon's refusals worded as on the desktop.
- [ ] The Connectors tab works against that daemon: creating a connector of each kind (a working directory picked
      through the directory listing, values plain, a variable reference and a secret), editing one (a secret kept,
      cleared and replaced; a change made elsewhere while editing, with Reload), turning it on and off, its rules and
      Delete; Import MCP JSON pasted and from a file on the device, with skipped servers; Copy to Connectors from an
      account's MCP server; a connector's sign-in state as it changes, a sign-in started on the daemon's computer shown as
      waiting with Cancel, and Sign out; and a configuration export with connectors imported again, its review, progress
      and result.
- [ ] The extension and connector changes an agent asks for show in the session-request sheet with the desktop's
      wording, a rules change with the package's current rules beside its new ones and a connector's OAuth client, and are
      answered.
- [ ] Transfer to, in a queued message's actions menu, lists the unarchived sessions of the message's level newest first
      (each title over its agent and account, VoiceOver reading both), says when there is none, is unavailable while the
      message is edited, and moves the message to the end of the chosen session's queue, VoiceOver focus moving on as
      after Withdraw; a refusal about the target
      (its queue full, its agent not taking the message, it archived meanwhile) names the target in the error alert.
- [ ] With VoiceOver on a device, choosing a session in Transfer to moves focus to the Withdraw of the row now in the
      message's place (else of the row before it, else to the field), as Send now and Withdraw do, though the choice is
      made in the system's submenu.
- [ ] A report page's embedded images (in a `markdown` and a `callout` block, by URL and by reference definition) are
      drawn and open with a tap in the image viewer, zoomed and panned there, also after the page's form was submitted;
      a linked image follows its link and the expand control after it opens the image; VoiceOver reads a piece holding
      images as one element and offers its images and links as actions in the text's order, a linked image's link
      (named by the image) first and then Show image, and a linked image the app does not draw offering its link by its
      description; an external address, a file path, an SVG and a `data:application/octet-stream` image read as their
      description and nothing is requested.
- [ ] An SVG opened from Files, the terminal or a search result shows as its image on a checkerboard, pinch-zooms, and
      the toolbar button switches to its source and back, remembered for the next SVG apart from the Markdown choice;
      opened at a line it shows its source; one that does not decode shows its text with the image-shown-as-text note;
      Find and wrap are offered only on the source.
- [ ] In the change viewer an untracked SVG or Markdown file, the inside version of a rename across the project's
      boundary and one with no lines changed offer the same image-or-source and document-or-source choices (the
      document's images and links working), the toolbar fitting a narrow iPhone, a conflicted one shows its source; an untracked binary file shows the
      binary stand-in with its size; an empty-patch change and an unchanged rename (a PNG among them) show the file
      itself under the note saying which case it is, and the stand-in with why when its bodies cannot be read, the note
      spoken by VoiceOver once the read settles.
- [ ] The processes overview shows each row's memory and the total memory as the desktop's rail popover does, in
      decimal units, the memory and count moving under the names at an accessibility text size, VoiceOver reading the
      memory; the Processes panel's tree memory is in decimal units too.
