# Right-to-left layout

How the window is laid out under a right-to-left language, and what is never mirrored. Which languages are right-to-left
is in "What follows the language" in `docs/product/language.md`; the window's layout itself is in
`docs/product/window-layout.md`.

## What is mirrored

Under a right-to-left language — Arabic, see "What follows the language" in `docs/product/language.md` — the whole
window is mirrored. Every left and right named in `docs/product/window-layout.md` swaps, and so do the sides the other
product docs name for parts of the window:

- The rail is down the window's right edge — at 768 px and below, where it comes in with the floating sidebar, along the
  sidebar overlay card's right side (see "At 768 px and below: the rail comes in with the sidebar" in
  `docs/product/sidebar-drawer.md`) — the sidebar on the right inside the content panel, beside the rail, and the right
  pane on the left; the content panel's rounded corner is its top right. The top bar's Back, Forward and sidebar toggle
  are at its right end, in mirrored order, the panel toggles at its left end, and the breadcrumb runs leftward from
  them, starting over the conversation view's area while the sidebar is shown and ending where the right pane does, on the
  window's left, while the right pane is docked, following each pane's inner edge while that pane is resized or eases,
  as in "The top bar" in `docs/product/window-layout.md`.
- Above 768 px the floating sidebar and the floating cards keep their vertical fade and drift in either reading
  direction. At 768 px and below the sidebar overlay slides in from the window's right edge and a panel floating over
  the conversation view from its left edge, and the touch swipes that open and close them are mirrored with them (see
  `docs/product/touch-swipes.md`).
- Each resize handle stays on its pane's inner edge, the sidebar's left edge and the right pane's right one. Dragging
  toward the conversation view still widens the pane, and so does the arrow key pointing away from the pane.
- Settings and the other dialogs are mirrored the same way, and toasts sit at the bottom left. So is the file viewer's
  layout: an image change's Before and After images, side by side, have Before on the right, and an image's zoom bar
  floats over its top left corner. The image's own area is not mirrored, an image having no reading direction (see
  `docs/product/zooming-images-in-the-file-viewer.md`).
- A number field, such as the Conversation view font size row's in Settings, is mirrored with its row: its **−** button
  at the field's start, on the right, and its **+** button at its end, on the left, with the row's **Reset font size**
  button before the field, on its right (see "Conversation view font size" in `docs/product/settings.md`).
- A name or breadcrumb too long for its space fades out where it ends in its own direction: a name the user typed is
  laid out in the direction of its own text, so a Latin name in an Arabic window still fades at its right edge. A path
  and a branch name fade where they begin instead (see "Names too long for their space" in
  `docs/product/labels-and-tooltips.md`).
- Paths always read left to right, in the fields that take one and in the settings list. So does a branch name shown on
  its own, as a label — in a project's branch badge, in the Git mode's branch selector, its current choice and its
  listed options alike, and in the project menu's Switch branch submenu — whatever characters it starts with, so a name
  opening with Arabic letters still reads from the left. So does an account's sign-in email. Where such a path, branch
  name or email is cut, the tooltip giving its full text reads left to right too, as one left-to-right block whose
  wrapped lines all start at the tooltip's left edge (see "Names too long for their space" and "How a tooltip behaves"
  in `docs/product/labels-and-tooltips.md`). Settings' Default clone directory field reads left to right as one control:
  its folder mark stays beside the path at the field's left edge, rather than sitting at the field's leading edge with
  the path pushed away from it, and the tooltip giving the full path the field abbreviates reads left to right the same
  way, its leading `/` at the left (see "Default clone directory" in `docs/product/git-settings.md`). The Browse button
  beside the field keeps to the reading direction's end, so it is at the field's left.
- **A value named inside a sentence keeps its own order**, wherever that sentence appears — a message, a tooltip, a
  `title`, a toast or an accessible name. A path, a branch name, a commit id, a `git` or operating-system message quoted
  inside localized wording (see "What follows the language" in `docs/product/language.md`), an agent's name and a name
  the user typed all read in the direction of their own text inside right-to-left prose — one the sentence sets as code
  reads left to right — and the quotation marks, parentheses and full stop the sentence puts around them stay where the
  sentence puts them.
- The rail's waiting count carries its badge at the button's top left rather than its top right, and so does the rail's
  Processes button, so the badge points into the content panel and the overflow pill stays clear of the window's edge,
  the rail being down the window's right edge (see "The rail" in `docs/product/window-layout.md`).
- The badge an agent tab's actions button wears in Settings' Agent accounts section while an update of the agent's CLI
  is available sits at the button's top left rather than its top right (see "The agent strip" in
  `docs/product/agent-accounts.md`).
- The rail's Account usage indicator fills its capsules from the right (see "The selected session's quota indicator" in
  `docs/product/account-quotas.md`).
- Icons that point a direction or show a side are mirrored: Back and Forward, the sidebar toggle, whose pane is drawn on
  its own side, the breadcrumb's separators, the report panel's previous-page and next-page buttons, the file viewer's
  Previous file and Next file buttons and its wrap control, focus mode's back button, the directory browser's
  parent-directory entry, the Open panel item's icon in a project's action menu, a window with a panel at its side, an
  action menu's submenu chevron, which points towards the side the submenu opens on — left here — the chevron of a
  collapsed project row and the chevron at the end of a row in the rail's Processes popover, which point left. An
  expanded row's chevron points down, as in left-to-right.
- Glyphs that hang their rows or lines off the leading side are mirrored too: the Projects heading's Expand all projects
  / Collapse all projects button, whose own chevrons stay vertical, the Git mode's Group by folder toggle in either of
  its two states, and the "View all" glyph of an archive submenu and of a focus mode's archived list.

## What is not mirrored

- **The macOS window buttons** — close, minimise and zoom stay at the window's top left, and the top bar keeps its clear
  space for them there (see "The top bar" in `docs/product/window-layout.md`).
- **The notifications bell's badge** stays at the button's top right, unlike the waiting count's and the Processes
  button's badges above it on the rail.
- **Notation read in a fixed order**: a keyboard shortcut's key caps, wherever they are shown (see "How a combination is
  written and matched" in `docs/product/keyboard-shortcuts.md`), stay in the order the shortcut is written in; the
  report panel's position reads "current / total", so "1 / 12" is page 1 of 12 (see "Paging through the history" in
  `docs/product/report-panel.md`); and the overflow label of the waiting count and of the Processes button reads
  "99+".
- **A literal to type, and program text**: the query parameter and the environment-variable names the startup screen
  gives when it has no daemon address or key to connect with (`?port=`, `?key=`, `VITE_DAEMON_PORT`, `VITE_DAEMON_KEY`,
  `OCTOBOARD_DAEMON_PORT`) and the
  command it names, the command the screen for an address that does not open the daemon names (`octoboardd address`), and the stack trace on the screen for a failed UI, which also keeps its left alignment and so its
  indentation.
- **The terminal**, which is never mirrored (see "What follows the language" in `docs/product/language.md`).
- **A report page's own text**: the page is mirrored with the panel around it, but each block of the session's text
  takes the direction of its own text, aligned with the interface, and code and a diff read left to right (see
  "Language and direction in a page" in `docs/product/report-page-components.md`).
- **A file's content in the file viewer**: code, a diff — whose split layout keeps the old side on the left — the file's
  name and path, and the paths a change names, read left to right, and a binary change's sizes run from before to after
  left to right; only the viewer around them is mirrored. A file or folder name in the file tree, a name and what
  follows it in the Git mode's change list and the text of the separator a diff shows where it collapsed unchanged
  lines (see "Expanding the collapsed lines" in `docs/product/project-pane-git-change-viewer.md`) are laid out in the
  direction of their own text, as a name the user typed is, and so is a commit's subject on its commit row; a commit's
  id reads left to right. The viewer's subtitle, where a committed change names the branches and commits it is read
  from, is a sentence, so those values follow "a value named inside a sentence keeps its own order" under "What is
  mirrored" above (see "Opening a change" in `docs/product/project-pane-git-change-viewer.md`).
- **A rendered Markdown document in the file viewer** (see `docs/product/markdown-documents.md`), which is laid out in
  the direction of its own text, block by block: each paragraph, heading, list, quote and table takes the direction of
  its own first strong character, so a right-to-left passage in a left-to-right document reads from its own side, with
  its markers, quote bar and columns on that side, and an English block in an Arabic document reads from the left.
  Inline code, a fenced block, a diagram and a formula always read left to right, and an inline formula is isolated
  inside its paragraph so it does not reorder the words around it. The document as a whole, frame included, follows the
  window only where it holds no strong directional character at all.
