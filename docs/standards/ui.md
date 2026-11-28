# UI

The visual and interaction bar `packages/ui` is held to, as the user confirmed it, and the principles every UI change
follows. What each view shows and does is in `docs/product/`; a component's own design is in its doc comment. The
companion documents:

- `docs/standards/ui-accessibility.md`: keyboard, focus, key handling, names and roles, announcements, target size,
  colour and text direction.
- `docs/standards/ui-components.md`: the wrapper layer, HeroUI and React Aria, shared components, dialogs and fields,
  scrollers and styling mechanisms.
- `docs/standards/ui-code.md`: the React Compiler, the store and daemon state, requests and performance in the app's
  WebKit.
- `docs/standards/i18n-in-code.md`: localized text in code.
- [iOS UI](ios-ui.md) covers native SwiftUI controls, form layout, feedback, and accessibility.

UI copy is the `knowledge-i18n-copy` skill; where the two disagree this document wins: a name referenced within copy
takes an `InlineReference`, never the skill's quotation marks.

The documentation site (`apps/docs/`) is bound by only part of this document, as `docs/standards/sites.md`, "Documentation site", sets out.
The iOS app follows the Controls, Errors and Motion rules with its own views.

## General principles

- **HeroUI's look is kept; the application's own styles aim at WCAG 2.2 AA in both appearances, the contrast figures a
  reference.** A ratio under a threshold is weighed, not on its own a defect, and never a reason to override HeroUI's
  colours, opacity, borders or other treatments.
- **Nothing under a title says the title again.** A dialog, card or alert whose title already names its content drops
  whatever only repeats it: a lone field's visible label (hidden with `hideLabel`, kept as the accessible name), a
  heading, or an opening sentence (an error alert's body then starts with what the title leaves unexplained, or the
  remedy, as `docs/product/error-alerts.md` describes).
- **Copy calls another machine the app connects to a remote device, never a remote daemon**: the user adds and
  connects to a computer, and the daemon behind it is not something they know. Code identifiers keep their names, and
  copy about the daemon process itself (starting or reaching it, its version, the update and restart actions) may
  still say daemon.
- **A kept exception is marked at its code and needs the user**: a comment with its figures; leave a marked one as it
  is and add none without the user's say.

## Conformance level and exceptions

- **Thresholds, for reference**: text 4.5:1 against its background (3:1 large); an icon or state indicator 3:1 against
  what it sits on; a boundary 3:1 where it alone shows where a control is. Application-authored text on a custom
  surface is checked against its actual background in both appearances.
- **A shortfall in application styling is fixed at its custom part, surface or shared token, never by changing a HeroUI
  component's text, placeholder, hover, fill, foreground or shadow**; layout and sizing adaptations license no visual
  replacement, and an existing override licenses no other.
- **A border that identifies a control or shows a selected state stays when HeroUI's look is kept:** it is not
  decorative, and keeps its 3:1 colour.
- **A colour mark that only echoes what words beside it, its tooltip or its row's name say is decorative** and not held
  to 3:1; a mark that is the only carrier of a state is.

## Colour

### One definition per semantic colour

Every colour that carries a meaning comes from one definition: HeroUI 3's semantic tokens where HeroUI has one, else a
project token defined once in `packages/ui/src/styles/`. No component hard-codes a semantic colour, keeps a second
recipe for a role that has a token, or overrides a HeroUI component's semantic colours locally.

| Role | Source |
| --- | --- |
| Solid fill and the text on it (a primary button, a count badge, a selected segment, the resize line) | HeroUI `--{colour}` and `--{colour}-foreground` |
| Soft fill (an Alert's background, a chip's and a badge's fill) | HeroUI `--{colour}-soft`; the neutral fill of a chip or badge is the project's neutral tint |
| An icon or glyph of that meaning on a surface (a failure mark, a status dot, a lock, a Git badge); a destructive menu item's icon takes its label's `--danger` | HeroUI `--{colour}-soft-foreground` |
| Text in that colour (a chip's and a badge's text, line counts, the diff's added and removed text) | The project's tint text token: the soft foreground pulled toward the foreground just enough to keep 4.5:1 on every surface |
| A hairline edge (a bordered badge) | The project's tint edge token, mixed from HeroUI's solid colour |
| Focus | HeroUI `--focus`, for HeroUI controls and the application's own rings alike |
| Accent, links included | HeroUI `--accent`; link text in copy takes the accent text token |
| Secondary text | The project's `--app-muted` (`text-app-muted`), HeroUI's `--muted` missing 4.5:1 on a selected sidebar row |
| Help, the project's purple for help and hints | The project's `--help`, with its soft fill, text and edge derived like the others |

- **The terminal's ANSI palette, syntax highlighting, provider and identity colours are not semantic** and keep their
  own palettes.
- **Secondary text takes `text-app-muted` on its own element, never inherited from a container.**
- **A solid semantic fill stands behind a line of copy only in the window's full-width status strips** (the update
  notice, the connection banner), which are bands, not Alerts, and hold no primary button; elsewhere a solid warning or
  danger fill is only a glyph-sized mark.
- **Every floating surface in dark is drawn on the project's `--floating`**, and a new kind joins the floating-surface
  rule's list in `packages/ui/src/style.css` (a bar of the app's own takes its `floating-surface` class). A tooltip or
  popover that can hold a control drawn from `--default` carries `control-fills`, being portalled out of the pane's.

### Badge, reference or plain name

- **A status or qualifier after a name is a `StatusBadge`**, never parenthesised text in the name's style and never an
  `InlineReference`: borderless (`soft`) for a state, bordered for a qualifier annotating the name before it. A bare
  count after a row's name is a `CountBadge`; a count in a section heading is plain secondary text in the heading's
  type. A badge sits at the end of a name, row or label line, never in wrapping running copy.
- **The one badge of an option's label (Recommended) runs on from the label's last word**, and starts the next line whole
  where the line has no room for it. **The state and qualifier badges after a name that may wrap are laid out by
  `BadgeRow`**: they stand beside a name that leaves them room, and go under one that takes the whole width. Under it
  they are 8px from the name and from what follows, and 4px from each other's lines; beside the name they change neither
  the row's height nor the space under it.
- **A reference mixed into running copy is an `InlineReference`**, where prose would use quotation marks: a name,
  title, control label or technical literal in prose, headings, descriptions, Alerts, field errors, tooltips or toasts.
  A name uses the non-monospace chip with `dir="auto"`; a technical literal (a path, URL, branch, commit, ID, command,
  setting value) its monospace, left-to-right form. Never a raw `code`, the layer's `Code` or `Chip`, or a hand-built
  pill. A product name the host supplies to a message (an agent's label `{agent}`, `{git}`, `{appName}`) stays plain
  text, isolated where it can carry left-to-right content, and takes no chip.
- **A name shown on its own takes no chip**: a row's title, a list entry, a heading that is just the name, a label, a
  value on its own line, and a run of names joined only by a symbol such as `・` or `｜` (one chip around the whole run
  when that run is itself referenced).
- **A navigation path through menus or settings is one `InlinePath`** (the sentence takes it as one parameter), never
  separate chips joined by words.
- **Plain-text surfaces (accessible names, native labels, announcements, notifications) carry no chip markup**, and
  collection keys, `textValue`, sorting and submitted values stay raw.

### Icon vocabulary

| Meaning | Glyph |
| --- | --- |
| A refresh that re-fetches data (Git status, Files, MCP inventory, a marketplace's catalogue), reloading the page, and Update all, which checks and installs (Skills and plugins) | Lucide `RefreshCw`, rotating `motion-safe:animate-spin-slow` for at least `MIN_SPIN_MS` (`useMinimumSpin`) |
| A wait shown with a glyph (a session starting, switching account or reconnecting, a pane or list loading, a terminal's cover, signing in, loading menu items or a select's options, a device or the daemon reconnecting, the operation a `pending` button began) | The layer's HeroUI `Spinner`, muted grey; on a surface with a fill of its own (a button, a tinted badge, a status strip) it takes that surface's text colour (`color="current"`) |
| A menu entry that opens a settings dialog | Lucide `Settings2` (the gear `Settings` is only the rail's Settings button) |
| A submenu's disabled item saying it has nothing to list (no sessions to bind to or transfer to, no archived sessions, no branches) | Lucide `Inbox`, never the parent entry's glyph repeated |
| Restart to apply an installed update | Lucide `Power` |

Activity glyphs are 14px in compact markers, the device badge and the connection banner, 16px in regular status slots
and beside a line of text, and 24px in a state that takes a whole pane.

## Controls

### Buttons

- **Copy explains; a button acts.** An instruction pointing elsewhere ("go to Settings → Agent accounts") is a button
  that takes the user there. One view offers one entry per action (the file viewer's stand-in repeating the header's
  open button is the user's exception).
- **Button order follows the group's alignment.** A trailing-aligned group (a footer, an Alert's buttons, a settings
  row's controls, which stay trailing-aligned when they stack) puts the secondary buttons first and the primary at the
  trailing edge; a start-aligned or centred group (an empty state's row, a status strip) puts the primary first. A
  group has at most one primary, and a centred row at most two buttons.
- **A dialog's footer holds at most two buttons.** With two actions besides dismissing, the dialog's × dismisses it and
  the footer drops Cancel. Quiet status about the dialog's content (a count) goes in `footerStart`, text only, except a
  selection count, which stands beside its own Select all over the list it counts (`SelectionSummary`). The
  trailing buttons wrap together, never one without the other.
- **A running action holds its own button `pending`, never `disabled` and never a progressive label**: disabling blurs
  it and takes the dialog's Escape and Tab with it.
- **An action the agent's provider cannot offer at all is left out, not shown unavailable**: one resting on a
  capability the provider does not declare (Add account for an agent with only its default account, Log in for one
  Octoboard cannot log in, Connectors and MCP, Open in the agent's app) is not drawn.
- **A control unavailable for a reason the user needs takes the reason as `unavailable` (`Button`, `Switch`,
  `Checkbox`) and says it nowhere else; a select option or menu item shows it as secondary text within the item
  (`disabledBehavior: "selection"`).** One disabled only while its own operation runs, or whose cause the screen already
  shows, carries none.

### Fields and choices

- **A form control on a surface (a dialog, a popover, a menu, a card) takes HeroUI's `variant="secondary"`; on a pane's
  own background (the sidebar, a right-pane panel, the file viewer, a report page) the default variant.**
- **A date or a time is entered in the application's segmented fields** (`TimeField`, `DatePicker`), never the
  browser's native picker, whose look differs by platform.
- **Every select is an `OptionSelect`**, which owns the option layout; a caller never sets an option's height or
  padding. A select whose options load shows it inside the control (the spinner for the chevron, `aria-busy`, a
  chosen value kept), never as a line below.
- **A field that has a default is never required: left blank it stands for that default, which is used and saved as
  blank**. Show the default alone in the placeholder. For free text, ask for the intended content in one short,
  direct sentence. Use an example only to clarify a required format. See "Input placeholders" in the copy skill.
- **A field's description is a light hint of one short sentence**; the full explanation (how a blank field is
  resolved, where a value comes from, what to do when it does not work) goes into a `HelpTip` beside the label or the
  documentation site, never a paragraph under the field.
- **A field's clear action is `FieldClearButton`**, beside a select's trigger, never inside it.
- **A form's rarely set fields (a dialog's Advanced section, the welcome screen's tools not detected) fold under
  `QuietDisclosureTrigger` + `FlushDisclosureContent`; every other disclosure in a dialog's or page's body is a
  `TextDisclosure`** (its label as text after a `DisclosureTriangle`, never a button look or chevron); tree rows, a
  pane's collapsible headings and menu items keep chevrons.
- **A disclosure attached to a row (`OptionDetails`) shares the parent layout column of the row's subject**, so its
  triangle starts at the subject's leading edge.

### A modal's title is a plain name

A modal's title (a form dialog, a confirmation, a warning, an error alert, a failure modal) is a short plain phrase
naming what it does or what failed, the same whatever it is opened on: no session title, name, path, count, quoted
value or chip. What it is about goes in the body's first sentence; the title is the modal's accessible name, read each
time focus comes back. A setting's risk confirmation may ask a short question ("Bypass permissions?"). A component
showing one piece of content in a modal layer (the file viewer) keeps that content's name.

### Tooltips and hints

- **An icon-only control's tooltip that must say more than the action is a `HeadedTooltip`** (the action's name, a
  divider, the sentence, which also reaches the control as a hidden description); the reason a control is unavailable
  replaces its tooltip as plain text, with no heading.
- **A mark whose meaning nothing else on screen carries gets a tooltip**, worded from the string that already names the
  mark; a text beside it that names it, or a tooltip already covering that spot, counts as carrying it.
- **A tooltip that is a value in full (a clipped label, a path, a URI) keeps its label's font family** through
  `ValueTooltipText`; a sentence keeps the tooltip's own font.
- **An explanation moved off the screen into a "?" is a `HelpTip`**, beside the label, never in it, and only for a
  principle-level explanation or one item's extra line; a warning, error or note takes its mark or Alert.

### Clipped text

- **A clipped label's marquee runs only while the pointer is over its own text region**: independent labels in a row
  have independent regions, and `data-marquee-scope` is only for a single-target control holding one label (a menu
  item, a selector, a picked tag), never a general row, card or header.

### Cards, grooves and hairlines

- **A card takes no decorative outline**: a card in the layout takes the panel shadow (`shadow-(--panel-shadow)`) with
  a transparent border holding the place a selected state's border takes, its selected state the accent icon colour; a
  floating non-panel surface keeps `shadow-lg` / `shadow-xl` minus the outline; a panel card takes `PANEL_CARD_CLASS`.
- **A card on a dialog's own surface is a `FlatCard`**: a hairline round it, no shadow, filled header bands with no
  line of their own, so a caller writes no divider, inset or fill class.
- **A groove (`groove-b` and its other sides) is only for the dimensional parts**: panes, panel headers and toolbars,
  the rail and sidebar, a floating panel with a shadow, a sticky heading over a pane's list, a section band in a pane.
  A flat card, a table or a list of rows in a dialog or a Settings page divides with a hairline (`hairline-b` and its
  other sides), and a heading over those rows (a Settings group's sticky heading, a tab strip) takes the same hairline:
  the lines of one list, table or card and the heading over it are of one kind.

### Tab strips

- **Every horizontal tab strip takes its content width, start-aligned, and scrolls when it does not fit**; tabs never
  stretch to fill the row.

### Settings pages

- **A Settings section of more than one block puts each in a `SettingsGroup` with its own heading**, spaced only by the
  group and its rows; groups are ordered by how often each is used, the section's ungrouped rows first.
- **Within a Settings page, switching between views of the page is the underline tab strip** (`AgentTabList`,
  `TextTabStrip` with `underline="hairline"`), never a segmented control, with the page's actions as icon buttons in the
  strip's `trailing`; so are tabs inside a dialog's frame, which keep the strip's hairline without adding a gap of
  their own above or below it. The filled strip is only the Settings dialog's own sections at narrow widths. In the iOS
  app the views of a page are switched by the system's segmented control.

### Menus

- **Copy actions are top-level items in a group of their own**; a text-editing menu keeps Copy, Paste and Select all
  together. A menu shows at once, and an item awaiting data stays disabled without a reason until it arrives (a failed
  lookup leaves it disabled with one).
- **A chosen item's check mark sits at the item's end**, after its label and anything else at the end, never at its
  start: every item's icon and label keep one column whether or not it is a choice. A choice's mark keeps its place
  while it is not shown.
- **An incomplete or failed submenu list puts one status glyph on its trigger, after the label and before the
  chevron** (triangle for truncated, still offering what came back; circled error for failed, closing the submenu);
  opening again reads the list anew.

### External links

- **A link that leaves the app is `ExternalLink`**, with a real destination and its trailing external-link icon, never
  a `target` (the shell would open it twice). Its appearance follows what stands around it: the text appearance in
  prose or on its own, the button appearance beside buttons or among a place's button actions, and the text appearance
  for an address shown as data. Callers never remove the icon or restyle it.
- **A chip that names a separate control is not interactive**; a chip is never itself a link.

### Empty states

- **Every place with nothing to show is an `EmptyPanel`**, never centred text of its own or HeroUI's bare
  `EmptyState`.
- **A normal absence takes a neutral or purpose glyph, never a warning glyph.**
- **A subject that could not be loaded is a danger `EmptyPanel`; what the subject is (not a repository, a gone
  worktree) is an empty state, since no retry would change it.** Inside a dialog's running text the state is one line at
  that text's start edge.
- **Where another region already speaks the state, the panel takes `silent`**, with no action.

## Errors

### Where an error is shown

Where an error or a warning is shown follows from how it arises, not from the screen it arises on:

1. **An error the user's own action directly causes** (a submit, a Save or a confirm, a switch, a menu or row action,
   copying, opening) opens the error alert dialog, over a dialog that keeps its input; its recovery action keeps that
   input too (what it opens is drawn over the dialog), except where the failure ends the dialog, whose recovery then
   opens on its own, and where the dialog is inside Settings, whose recovery takes that Settings to its section and
   closes the dialog, as an open Settings does with any request to show a section.
2. **An error located at one input field** (validation at submit, or a lookup the form makes or a refusal of the
   submitted value that finds the field's value wrong or unusable) stands under its field as its `FieldError`, the
   value kept, and no dialog opens; a refusal saying the operation itself can no longer go on is item 1.
3. **An important error from automatic behaviour** (one that blocks what follows, or that a component cannot do its job
   without) is an Alert on the screen; in place of a whole page, pane or list, the danger empty state.
4. **An error or a warning that is not important** is a mark at the point it concerns; one with no point is an Alert in
   a shared place (the top of a dialog's body or a section). A warning about the consequence of a choice the user is
   making is a `ChoiceWarning` under that choice while it is selected.
5. **A result view showing a failed result** shows it as an Alert, as the view's own content.
6. **A destructive confirmation** (removing, deleting, archiving) is a warning modal, never an ordinary modal with a
   warning Alert in it.

- **A notice that says a protection is not in force, or names a step the user must take, is acknowledged**
  (`acknowledgedNotice`), never a timed toast; a notice that only informs may be a toast.
- **A condition of a running session that lasts (a standing notice) is shown in that session's banner, over its
  conversation view, never as a toast or an alert to
  acknowledge**: the record keeps it, so a window that connects later shows it too; the
  banner's × hides it in this window only, and it goes when the daemon withdraws it.
- **A refusal the window could have foreseen is prevented, not alerted**: the confirm or submit is disabled while the
  state holds, the reason standing where the action is (an Alert under the choice, a `FieldError`, or a consequence
  line), and announced as it appears. The error alert is for what could not be known beforehand: a state that changed
  since, the operation failing, or what only a slow check would find.

### The error alert dialog

- **An error alert's body is the application's own prose**: system, Git, daemon or agent text goes behind **Error
  details**; only text handed back to keep or resend stands in the body, as a `DiagnosticBlock` under a label.
  In iOS system alerts, diagnostic text goes on a separate final line. Use a failure sheet with Error details for
  text that needs reading at length or copying. For failed pushes, open the full log from the system alert’s
  **Error details** button and return to that alert on close.
- **A recovery is a footer button, never in the body**; a failure the user can resolve names its remedy.
- **A failure that ends a dialog's purpose turns that dialog into a failure modal** (not a second alert); a
  confirmation whose subject has gone closes without a word.

### Alerts and marks

- **An Alert is a title saying what happened, then at most two sentences (why, and the one main thing to do), then at
  most two buttons**: **Details** (opening the rest: further explanation, then raw text) and the recovery action. Raw
  text never shows outside Details, and Try again appears only where trying again can change the answer.
- **A mark is a `StatusMark`: a button opening a `PopoverHint`, never also a tooltip**, named for what it is about,
  its 14px glyph a circled `!` for an error, a triangle for a warning, a circled `i` for a note. A mark that draws a
  word beside its glyph with nothing more to say is plain text.
- **A tinted layer around the trigger under the pointer, pressed or open belongs only to a standalone icon-only trigger
  opening a popover** (a mark's glyph, a help tip's "?"); a badge, status word or glyph-and-word that opens one draws no
  layer around itself in any state, only the keyboard focus ring, so a status never reads as a selected control.
- **A mark stands right after the name, heading or line it qualifies** (in a `MarkLineBox`, centred on that line), for
  a field after its label or inside its group before its own trailing buttons, for a setting in the row's control area;
  never at a row's trailing edge, so a long name clips and the mark stays visible.
- **Several errors or warnings at one point are one mark**, in the more severe tone, its popover listing each.
- **No sentence of error text is written into a row**, except in a report of outcomes (the import's progress and
  result), where a failed row writes its reason and remedy under it and keeps Details for the rest.

## Motion

- **An animation or transition that is not essential stops under `prefers-reduced-motion: reduce`**
  (`motion-safe:` / `motion-reduce:`); motion driven from script reads `prefersReducedMotion()` before it starts and
  cuts a running effect short through `onReducedMotion()`.
- **Items added, removed, reordered or folded in a visible collection move through `useListMotion`** (or
  `useBrowserListMotion`, `MotionListBox`), keyed by stable identities, never array indices or labels, with its timing
  and preference handling left to the shared implementation; a removed item stops taking input at once. A filtered
  menu's items, a replacement page or listing and a fixed result snapshot take no collection motion; a list whose rows
  leave or join when a result arrives in the background, and a live filter, do.
- **A divider hidden after a collection's last item uses `[&:not(:has(~[data-list-motion]))]:border-b-0`**, never
  `last:`, since exit copies are appended after the last real item.
