# iOS UI

Apply these rules to Octoboard’s native iPhone and iPad app. Use the same conventions in new screens, edit screens,
and sheets so a setting or action keeps its meaning wherever it appears.

## Native controls and layout

- Use SwiftUI’s `NavigationStack`, `List`, `Form`, `Section`, `Button`, `Toggle`, `Picker`, and system
  alerts and sheets where the platform provides the interaction. Keep the system’s control styles, margins,
  separators, and accessibility behavior. Draw a custom control only when there is no native equivalent, as with
  the session terminal, and give its actions native button semantics and keyboard access.
- Give a primary button `.buttonStyle(.primary)`, never `.borderedProminent` or `.glassProminent`: the system draws
  their label white whatever the fill, which cannot be read on the light accents of the dark appearance. The shared style
  draws it black or white, whichever contrasts more with the fill, and leaves the rest to the system. Set no color on
  the label.
- Draw a letter, symbol or text on a fill of the accent or of a chart with `.ink(on:)`, naming each fill behind it, never
  in a fixed white or black. It takes whichever of the two reads better where the fill suits it least. The system draws a
  swipe action's symbol white whatever its style: on the accent, give it `LucideIcon.image(colored:)` in that ink.
- Present SwiftUI content in a sheet or a cover with `toastSheet`, or apply `appAccent()` to it, and give a popover's
  content `popoverContent()`: it does not reliably inherit the app’s `Color.accentColor`, nor its switches.
- Set no style or tint on a switch: `appAccent()` fills it with the accent, or with the system green where the accent is
  white and would hide the knob. A toggle in a menu inherits that style and falls apart into several items: give it
  `.toggleStyle(.automatic)`.
- Group related fields in a native section. Order the groups by what the user needs to do. In Add remote daemon,
  the address comes first, the optional daemon path goes in Advanced, and the server’s host key has its own group.
  Use the system’s text sizes for ordinary labels and values. Leave native `Section` header and footer typography,
  capitalization, spacing, and color at their SwiftUI defaults. Use consistent alignment within each form. Let
  labeled rows stack when they need more room, single-choice pickers as "Single-choice form rows" says. Give
  standalone multiline inputs the full row.
- Use navigation titles to name the task and section headers to name the fields or settings beneath them. When a
  title already names a control, hide the redundant visual label and keep its accessible name. For example, use
  `.labelsHidden()` on an inline picker whose section names it. Give a text field a stable accessible name even
  when a label or placeholder is visually absent.
- Name an action for what the user can do after tapping it. **Import from Link** opens the link-entry form.
  Use the same system body font and single-line starting height for Direct and SSH link fields. Mask the
  Direct invitation and let the SSH field grow with its contents. Keep the borderless **Paste** text button
  at the trailing edge, with its 44 pt touch target inside the standard row height. Disable it when the
  clipboard has no text. Read the text only on tap and keep the native edit menu available.
- Use `FormSectionHeader` inside a native `Section` header for a title with a compact trailing action. Center the
  title and action vertically when they fit on one line. At larger sizes or with longer translations, stack the
  action below the title, aligned to the trailing edge, and let its label wrap. Use a plain section title when
  there is no action.
- Keep the complete localized label in its original case and use the app's tint for its text. Use a borderless `Button`
  with the SF Symbol and text in a compact `HStack` to avoid the icon column that `Form` gives a `Label`. Apply
  `.touchTarget()` to the label to extend its hit area while preserving the native header height and row spacing.
- Use `ListActionIcon.more` for every list row’s More menu, including devices, terminals and queued
  messages. It shows the system `ellipsis.circle` in the app’s tint. Keep the plain three dots in navigation bars
  and toolbars. Use `ListActionIcon` with the relevant glyph for adjacent actions. Center peers vertically and
  use the same body font and medium symbol scale. Reserve a separate target of at least 44 × 44 pt per action
  independently of the symbol size, except for adjacent Git recovery and New session as described under Project rows.
  Native navigation controls, brand marks and status icons keep their own sizes.

## Sheet introductions

- Use `SheetIntroduction` for a confirmation subject or a summary of the whole sheet, such as total memory in
  Processes. Set the main statement in primary body text and its optional explanation 8 pt below in secondary
  subheadline text. Group both in a single native rounded row with no divider. Keep the system row insets,
  align both lines with the row text below and let them wrap at larger text sizes. A short summary and its
  explanation belong together even when the summary fits on one line.
- Apply `sheetIntroductionSpacing()` to the enclosing form or list. Use a 12 pt top content margin and 16 pt
  section spacing.
- In a confirmation sentence, give each referenced name its own subtle rounded backing on each line.
  Keep the words between names unshaded and at regular weight. VoiceOver reads the whole sentence together.
- Keep related choices and navigable items in their native groups. Use the group's header or footer for help
  specific to that group. Keep refresh failures separate from the summary.

## Dialogs that ask for a decision

- Choose the system component by what the question holds, and leave its look to the system. Do not draw a button bar, a
  title or a colored button of your own:

  | The question | Component |
  |---|---|
  | One or two sentences | `confirmationDialog` |
  | A word to type before it can be confirmed | `alert` with a text field (`typeToConfirmDeletion`) |
  | A list, a switch, fields to edit or a longer explanation | A form sheet: `ConfirmSheet`, or a `NavigationStack` with a `Form` |

- Choose for the action, not for one occasion of it: archiving keeps its form sheet when there is nothing to list, and
  session requests share one form sheet. A short question that needs inline references still uses the sheet.
  Reserve system alerts for errors and plain questions with no row or button to belong to. These rules apply to
  decisions. Forms for entering information, such as a password, have their own layout.
- Attach a `confirmationDialog` to the row or button that asked. Its answer closes it at once, so run the action through
  `ConfirmedActions` (or the model that already tracks it), which ignores a second start, disable the menu item
  meanwhile, and report a refusal in the app’s error alert under the title of that step.
- Do not ask on a row what is asked only once the daemon has answered: the row can be scrolled away or another
  question open by then. Put it in `ScreenQuestions`, which asks over the device’s screen, one at a time and once
  nothing else is up over the window, puts back a question the system did not show, and drops one whose connection or
  subject is gone.
- Mark each system dialog of a device’s screen that is outside its sheet with `countedAsQuestion(_:)`. A prompt that
  opens by itself waits for it, so it takes the place of no question and of no word being typed.
- A form sheet has its title, its cancelling action and its confirming action in the navigation bar, in
  `.cancellationAction` and `.confirmationAction`. One that carries out its action itself waits for the answer with both
  disabled, and a refusal leaves it open for another try. One that hands its action to the app, as archiving and
  deleting do, closes, and the app’s error alert says the refusal.
- Give a form sheet its heights with `decisionSheet()`: `.medium` first, pulled up to `.large`, and only `.large` at the
  accessibility sizes and on an iPad that shows its columns, which centers the sheet. An iPad window too narrow for
  the columns follows the iPhone. A decision that brings up the keyboard takes only `.large`.
- Give the confirming button of a destructive action the destructive role. Refusing or cancelling is not destructive,
  and neither is archiving, which can be undone, unless a choice that deletes is on. The navigation bar does not color
  the role, so `ConfirmSheet` tints the button red from its `destructive`, never each dialog on its own.
- A navigation bar has room for short names. Where the two names leave no room for each other in some language at
  375 pt, label the button with its verb in every language, say the rest in the title or the text, and keep the whole
  name for VoiceOver with `spokenInFull(_:short:)`. A title may be cut short, since the first sentence of the text says
  what is asked.
- Turn off swiping a sheet away with `interactiveDismissDisabled()` where the question needs an explicit answer: a
  request, folder trust, the device key offer.
- Where a question opens by itself (a request, folder trust, a connection’s host key or device key), put
  `holdingDialogActions(replacing:)` around the sheet with the question’s id, and disable both buttons while
  `dialogActionsHeld` is set: for half a second once the sheet has come up, and again after the next question replaces
  the last or the app comes back from the background. A tap meant for what was there before then cannot answer a
  question nobody has read. A sheet the user opened needs no hold,
  and an alert that opens by itself, as the merge of a pull does, takes none: the system’s alert has no place for one.
- Enter a new dialog in `scripts/dialog-actions.test.mjs`, which fails on one it does not know.

## Scroll edges

- Apply `.scrollEdgeFade()` directly to each vertical `ScrollView`, `List` and `Form`. Pass `.horizontal` for a
  strip or `[.horizontal, .vertical]` for a two-axis viewport. Each nested scroller owns its own fade. Keep
  backgrounds, fixed actions and safe area bars outside the mask. Use `excluding:` for edges with their own transition.
- Use edge fades alone to signal overflow in compact horizontal strips such as terminal shortcut keys, composer
  tools, sidebar titles and report tabs. Hide the native indicator and pass `showsIndicators: false` to
  `scrollEdgeFade` so the fade spans the full height. Keep native indicators in lists, logs, code, tables and
  other content views.
- Fade content to transparency over 24 pt only where more lies beyond the viewport. Cap the band at half the
  available extent. Keep a fitting axis clear even during bounce. Reevaluate after content, inset, layout or
  reading direction changes. Use one transition per edge. On iOS 26 and later,
  preserve native transitions where the viewport extends beneath a top or bottom bar.
- Give every popover's content `popoverContent()`, never `presentationCompactAdaptation(.popover)` directly. The
  popover's arrow is a safe area but no bar: the modifier tells `scrollEdgeFade()` to keep its own fade there and the
  content out of the arrow. The iOS `popover-content.test.mjs` check guards against the direct call.
- Use `MultilineInput` for vertical text fields and text editors. Choose `.lines` for bounded growth, `.fixed`
  for reserved rows, `.editor` for a native text editor or `.growing` for unlimited growth inside a form.
  Only an internally scrolling editor gets an inner fade. Keep empty prompts, fitting text, field borders,
  selection handles and the caret clear. Focus alone never removes the fade. Leave scrolling, marked text,
  selection, paste and sizing with the native control. The specialized session and question composer uses
  `FadingTextView` with the same `NativeScrollEdgeFade.updateEditor` policy. The iOS
  `multiline-input.test.mjs` check guards against raw multiline controls in screens.
- For custom drawing surfaces, reuse `ScrollEdgeFade.ends` and `ScrollEdgeFade.length` or apply
  `ScrollEdgeFadeMask` to the scrolling region alone. Preserve focus, hit targets, snapping and scroll positions.

## Inline icons

- For a small icon beside a warning, explanation or metadata, apply `.labelStyle(.compactInline)` to the
  individual label. Keep 4 pt between icon and text even inside a `List` or `Form`. Keep native styles for
  navigation rows, menu actions and empty states. Preserve intentional column widths and control targets.
- Center the icon on the first line at every Dynamic Type size. For a title with separate detail text or
  adjacent controls, use `HStack(alignment: .firstLineCenter, spacing: 4)` and apply `.firstLineCenterGuide()`
  to the first `Text` inside the stack. Let SwiftUI mirror the order in RTL. Check wrapped titles at large sizes.
- In both account usage views, show the last successful reading time once. When a reading is stale, the
  warning carries that time. Keep the reason and the last known meters visible.
- Set every line under an account’s name in both views in `.caption`, a size smaller than the name: the meters’
  own lines, and what stands in their place while loading, signed out or without a reading.

## Composer cards

- Use one regular Liquid Glass surface for the field and tool row in the session composer and written answers
  on iOS 26 and later. Keep the editor transparent and the card’s continuous 24 pt corners. On earlier versions,
  use the terminal background fill, thin outline and shadow.
- Keep the terminal background color behind the session composer so terminal text stays clear of the input area.

## Session warnings

- Use one `SessionWarning` above the terminal for standing notices, send refusals and other session warnings.
  Never put a warning above the composer.
  Match the 10 pt horizontal margins, regular material, 10 pt corners and warning outline at 45% opacity.
  Align the 15 pt warning triangle, footnote and 16 pt × on the first line. Allow both icons to scale.
- Balance the visible insets, including whitespace in the artwork. At default size leave 8 pt between the
  Details capsule and the × icon frame. Keep the controls in adjacent, independent targets of at least 44 × 44 pt.
  The dismiss target can extend 8 pt into the outer margin. Mirror the layout in RTL.
- Wrap the full message when there is no Details action, with the same 13 pt above its first line and below its last
  at every text size. The × target may reach past the top edge but never adds to the height of a wrapped message; a
  single line stays centered in 44 pt. The warning has no place for text handed back to copy: raise that in the
  error alert (see "Notices about the session" in `docs/product/message-composer.md`, with its exceptions). At
  accessibility sizes, move Details below the summary. Keep the banner's actions separately accessible.
- In the list of the standing notices, an entry's button takes only its capsule's height in the layout: its 44 pt target
  reaches past it into the space around it (`touchTarget()`), short of the next entry's. Balance the visible space on
  the two sides of a divider: from the capsule's edge above it, and to the top of the letters below it.

## Icon colors

- Use the app’s current tint for standalone icon buttons and menu triggers in navigation bars, toolbars, lists,
  forms and both editors. Use `LucideIcon.actionIcon(size:)` for an action glyph and `ListActionIcon` for trailing
  row actions, including the project’s New session button. Let native action buttons inherit the tint. In UIKit, update the
  find toolbar’s tint when the accent changes, even if the query stays the same.
- Close and Back are the exception: see “Close and Back buttons”.
- Apply `.foregroundStyle(.tint)` to custom action glyphs. Tint the composer’s usage percentage and used arc,
  keeping the track subdued. Keep the contextual help and viewer notes buttons tinted. In the pending questions
  banner, both icons inherit the action text’s tint.
- An icon that opens error or warning details keeps the state color even inside a button. Match an inline
  info icon and a failed run’s Details link to the failure text with `SemanticForeground.dangerText`.
  Use `dangerMark` or `warningMark` for alert glyphs. Keep retry text, ordinary help and More in the app tint,
  and keep disclosure chevrons secondary.
- In standing notices and composer warnings, use `SemanticForeground.warningMark.color` for the warning symbol
  only. Keep ordinary action buttons and retry text in the app tint.
- Use `SidebarDestinationLabelStyle` for iPad Settings destinations. Match the icon and title to the app accent when
  selected and dynamic primary otherwise. Use the list’s effective selection, including its initial default. Keep the
  native selection background. A row with a description under its title, as in Scheduled tasks and Remote devices,
  keeps the colors of both when selected: draw them in `Color.primary` and `Color.secondary`, since the hierarchical
  styles take the selected row's accent. A device row's state icon keeps its state's color when selected.
- Keep static icons in their label colors, even inside a tappable row. Use `PrimaryIconLabelStyle` for a primary
  icon beside an independently styled title. Keep folder and branch marks, secondary disclosure indicators,
  muted pins, status and destructive colors, brand artwork, disabled states and filled-button contrast intact.
  Use `LucideIcon.view(size:)` for glyphs that inherit those colors and plain template images in system menus.
  Keep tint changes local so ordinary text, links and carets retain their styles.

## Close and Back buttons

- Show every control that closes a page, sheet, viewer, bar or notice as the SF Symbol `xmark`, never as the word.
  **Cancel** in the navigation bar of a page or sheet is one of them, as `CloseButton(title:)` with **Cancel** as its
  accessible name. It keeps its action, its disabled state and any question about unsaved changes.
  Use `CloseButton`, or `CloseIcon` where the control lays out its own hit area, as in `SessionWarning` and the
  terminal shortcut bar. Keep the localized **Close** (or the dismissal it performs) as the accessible name and a
  target of at least 44 × 44 pt. Outside a toolbar use `CloseButton(inContent: true)`, whose
  label is laid out at that size: a reach past the label’s layout, as `.touchTarget()` gives, took no taps in a notice.
- Put a trailing `CloseButton` in `.topBarTrailingCompat`. `.confirmationAction` gives it prominent glass on iOS 26.
- Keep system Back on pushed pages, including its history menu, swipe gesture and RTL direction. On iOS 26 it ignores
  the accent, so give it no item or tint. Before iOS 26 it takes the accent from the stack: `transparentNavigationBar()`
  adds `SystemBackTint`, which sets only the color. Where the app has to decide whether a page is left (unsaved
  changes, an incompatible device), use `BackButton`, which draws `chevron.backward`.
- Color these buttons as the system does in an uncustomized navigation bar, with `Color.systemBarButton`: the label
  color on iOS 26 and later, system blue before. They take neither the app’s accent nor a fixed black or white, and the
  buttons beside them keep the app tint. The questions panel’s collapse chevron leaves its cover and the button that
  hides a panel column leaves the column, so both take the same color.
- Keep words for the choices of an alert, a confirmation or a question in the page, **Cancel** included, and for
  actions that mean more than closing: **Discard** in an inline form, **Not now**, **OK**. Keep the icon of an
  action that only sounds alike, such as **Close terminal**, **Close find**, clearing a field or removing an
  attachment, and of the previous and next steps of a viewer. System alerts, menus, the share sheet and the photo, file
  and camera pickers draw their own buttons.
- `scripts/navigation-buttons.test.mjs` guards the shared controls. `NavigationButtonsUITests` checks the colors under
  a purple accent. Run it on an iPhone and an iPad.

## Semantic foregrounds

- Use `SemanticForeground` for state marks and text in both appearances. Success, warning and danger icons use
  the desktop’s `--{colour}-soft-foreground`. State badge text, change counts and report trends use
  `--tint-{colour}-fg`. Inline field validation uses `--danger`. Neutral marks use `--app-muted`.
- Preserve ordinary primary and secondary labels, the chosen accent for actions, native destructive roles,
  solid fills with contrasting content, and the terminal, code, brand and user-selected palettes.
  Keep a state’s glyph or wording and its accessible description when applying a color.

## Badges

- Keep the position, size and center of each aligned control and icon unchanged when adding decorations.
  A badge may partly cover its host if the icon stays recognizable and the count remains legible. If either
  becomes unclear, redesign or reposition the decoration. Check alignment and overlap across the entire row,
  including overflow counts.
- Use `SoftBadge` for short, noninteractive labels. Show attributes and categories in unfilled capsules with a
  thin gray outline and dynamic primary text and icons. Keep secondary metadata such as a daemon version subdued
  with the bordered style. Preserve the outlined account badges where the row fill already conveys information.
- Give meaningful states a light fill and matching semantic text, such as green for success, the app accent for
  work in progress and red for failure. An inactive device stays neutral and outlined. Keep the state in words,
  let adjacent badges move to separate lines and put longer explanations in wrapping text outside the capsule.
- Let a tag that says something about a wrapping title follow the title’s last word: use `BadgedTitle`, at every
  Dynamic Type size, so the title keeps the full width and a tag without room moves whole to the next line. A tag wider
  than the line itself drops its capsule under the title, breaks only between words and shrinks for a single word.
- Never set a wrapping title and a tag side by side as columns. A state that stands on its own, such as Running with
  its spinner, uses `SoftBadge`: beside a title of one line, else on a line below. Keep `SoftBadge` for a title held to
  one line too.
- Reserve solid fills with contrasting content for counts or alerts that need emphasis. Use native buttons for
  actions, with their own tap targets and accessible names.

## Device rows

A device row shows the same content in an iPad sidebar and in the compact list: the state's icon, the name, the
address, the daemon version when known, and More. The icon is the row's only mark of the connection state, so rows
carry no status badge. It takes one fixed box, centered in a 32 pt column, so the name never moves
(`DeviceStatusGlyph`), and each state differs in shape as well as color: `server` in the success mark color when
connected, the inline spinner in system blue while connecting or reconnecting, `server-crash` in the danger mark color
for a failure or a version mismatch, and `server-off` in secondary when not connected. Hide the icon from VoiceOver and
read the state with the row, right after the name. Keep the address on one line with `SidebarText`, which fades and
scrolls an address too long for it. At accessibility sizes put the icon on a line of its own above the name, so the
name keeps the row's width; stacked, the icon drops its 32 pt column, and the icon, the name and the lines under it
all start at the leading edge.

In iPad columns, the sidebar row is a native selection; make its information one VoiceOver element named by the
device, with the state, address and version as its value, and keep More, without Edit, as its own button. Leave a failure's reason to the detail, which shows it under the
action. Keep the
connection section, failure details and the More menu in the detail column above the editable groups. Its first row is
one line: the read-only status badge at the start and the action at the end. Connected, the whole line is one button
that opens Sessions, ends in a disclosure chevron and reads the state, then Sessions; otherwise the end is a borderless
button, Connect, Retry or Cancel connection in the tint (which asks to confirm), and the badge does nothing. Give both
a touch target's height, so the line keeps one height across states. Where the two do not fit side by side, move the
action under the badge at the leading edge, judged by width (`ViewThatFits`), never by language or text size. Selecting a sidebar row only changes the
detail. Keep failure diagnostics in a separate button under the action.
With no devices, show the Add menu beside the sidebar title while the sidebar is visible. Move it to the
detail toolbar when the sidebar is hidden.
While there is no device, keep the sidebar hidden by default from the first frame, which centers the empty state in the
window. Show it by default once there is a device. Using the toggle in any tab replaces these defaults for the window.

In both layouts, end a saved device's More menu with **Remove** in its own group. Ask the same question as the row's
swipe, from the control that was used, so that it also opens while the sidebar is hidden.
Put **Settings** after **Accounts** in both layouts' More menu and keep it enabled while the device is not connected:
it opens a system alert with a short explanation and one acknowledge button, and asks nothing, so opening it leaves
a connection under way alone.

In compact layouts:

- Use system blue for the Connecting and Reconnecting spinner, and in the iPad detail's badge for its text and soft
  background. Follow light and dark appearance independently of the chosen app accent.
- Make the row's information and the space after it one button. Open Sessions and connect or retry when needed.
  Reuse an active connection or an attempt in progress. Offer Disconnect only in More. Let VoiceOver read
  the device, state, address and version together.
- Keep the wrapping failure reason under the address. Only for a failure, place a compact red Lucide info
  button beside the reason. Give Details its own 44 × 44 pt target outside the retry button’s label. Keep More
  centered alongside the information and let the content determine row height.

## Disclosure and group headings

- Keep native section headers at their system defaults. Use `groupHeading()` for custom group titles, retaining
  their typography and using semantic secondary text. Ordinary field labels stay primary. Apply the heading
  style to the title alone when a button sits beside it.
- Use `DisclosureChevron` for a single disclosure indicator. It uses semantic secondary color, points forward
  when closed and down when open, and mirrors in right-to-left layouts. Keep action icons in their own colors.
  Expose the state on the button with `accessibilityExpanded(_:)` and keep its target at least 44 pt tall.
- Where a disclosure is one line of small text among others in a row, as in a scheduled task's run history, give
  `NestedDisclosureStyle` a `compact` reach: the line keeps the spacing of its neighbors in every state, folded or open.
  Never space the lines out for the sake of a tap area. Elsewhere keep the default, 44 pt tall in the layout.
  - The tap area goes past the line to 44 pt over what takes no taps: a plain line of text, a heading, the row's padding.
  - It stops short of selectable text and of other controls, which come first. Only there may it be less than 44 pt, and
    it still covers the whole line, from the label to the chevron.
- In forms, show expanded fields as peer rows. Align controls, headings and separators with the disclosure
  label inside the card. Reserve indentation for true hierarchies such as a file tree. In Git changes each
  level advances by the scaled chevron width and its gap so a file lines up with its parent folder icon.

## Tab navigation

- On iPad at 680 pt or wider, use `HomeSplitView` for the sidebar and detail. Use native
  `NavigationSplitView` columns and their toggle except on the Sessions tab on iPadOS 27 and later.
  There the system can hold the detail at 448 pt. Keep both stacks mounted during rotation when visible, provide equivalent
  sidebar controls, and remember the chosen sidebar width independently for portrait and landscape.
  Except in Devices without a device (see Device rows), show the sidebar
  by default in each new window. Share visibility across all four tabs
  from the first frame, whether a tab opens for the first time or again. Keep selections, drafts and panel widths
  independent. Only the active tab in a regular layout can change the choice, and only by someone using it, never by the
  layout its split opens with. Preserve it across rotation, compact layouts and panel changes.
  The sidebar takes space beside the detail in either orientation. Slide the panel in and out from the trailing
  edge, respecting Reduce Motion. In landscape with room for three columns, hiding the sidebar keeps both
  remaining columns. In other column layouts, the panel covers just the session while the sidebar is open.
  With the sidebar hidden, start the panel at half width beside the session. Keep its resized width across
  sidebar changes, independently of its width in the wider layout. When the sidebar changes visibility, keep
  an open panel in place without replaying its entrance or exit.
  Request a 370 pt sidebar, reducing the preferred width to leave 440 pt for detail or 680 pt for
  the terminal and panel together. In landscape, constrain the sidebar to 260–400 pt. In the wide layout,
  limit the trailing panel to 220–400 pt, reserving space for the widest sidebar, its inset and 240 pt
  of session width. A panel drag must not move the sidebar. In portrait,
  give the sidebar and detail the same 240 pt minimum and let the sidebar grow until only that minimum
  remains for the detail, accounting for the trailing panel and system insets. Keep native resizing on native splits.
  From iOS 26 on, draw no line, grip or other mark on a column's edge at rest. Before, where the panel cannot be
  resized, keep a hairline between the session and the panel, without a grip. While a resizable edge is held, from the
  press until the release or cancellation, mark it with the same 2 pt gray line at the sidebar and at the panel, and
  let the line follow the edge. Show it wherever the system would resize from. On a column's content, show it only
  once the touch has rested briefly, so that a quick tap or a scroll does not flash it. Require a brief hold
  before dragging either edge to resize. A resize never counts as a panel swipe.
  From iOS 26 on, keep the full-height inner shadow at the panel's leading edge beside either the session or
  the sidebar. Match the width and strength of the floating sidebar's shadow in light and dark. In dark,
  give the sidebar the same opaque gray in all four tabs (`Color.sidebarPage`, its groups `Color.sidebarCard`), one step
  above the raised page background, which all but equals the session's.
  Use a sidebar-style `List` and keep grouped forms in the detail. Use native selection except in Sessions (see Project rows).
  Only add a third column when the landscape workspace has room. Keep all four tabs available across columns,
  including when a detail pushes another page. Expanded Questions covers the tabs and uses their space until
  the user returns to a detail without expanded Questions. Center the four tabs at the bottom of the app window,
  below the composer. Slide one selection capsule between tabs. Lift it on press and follow the finger
  continuously while highlighting the nearest icon and title. Commit once on release inside the bar and
  return to the active tab on cancellation. Keep the bar fixed as tabs change and columns open, close or resize.
  Respect Reduce Motion. Keep the bar at the window bottom behind a docked keyboard and give the reserved space
  back to the detail. Keep the bar available when the keyboard leaves the bottom edge clear.
  Keep the sidebar and scrolling panels full height behind the tab bar. Where the bar overlaps a column,
  reserve room at the end of its scrolling content so the last row clears the bar and aligns with the composer.
  Keep a shell terminal above the bar.
  Give a panel beside the sidebar or session its own title and actions, with a button that hides it,
  `sidebar.trailing` at the leading end of its bar, named as the panel's toggle is (**Hide files panel**).
  A pushed panel or page keeps its Back button. Once the panel is hidden, move
  VoiceOver focus to the button that shows it again, after the session's bar has unfolded it. Make the panel's edge an
  adjustable element with a name and its share of the window as the value.
  Run each page's own background from the top edge of the window to the bottom, behind the status bar and the tabs,
  with the sidebar shown or hidden. A page on anything but the plain system background says which with
  `groupedPageBackground()` or, where it draws the background itself, `declaresPageBackground(_:)`. Do not paint one
  color behind every page.
  Bind the buttons to the same selection as the tab view. Keep the status glyph immediately before the
  leading session title. Use `SidebarText` so an overflowing title fades and scrolls horizontally while the status
  glyph stays fixed. Group Terminal size and More on the trailing
  side when a panel is beside the session or the column is narrow. Otherwise show the panel buttons directly.
  Keep one trailing glass capsule as the panel opens or closes. Move Terminal size with its leading edge
  and fold the panel icons toward More. Fade out the outgoing icons before showing the incoming ones.
  Keep the title clear of the capsule and expose only the visible controls to touch and VoiceOver.
  Follow the panel animation and skip the transition with Reduce Motion.
  On iPhone and in narrower windows use bottom tabs and a single navigation stack per tab.
- Show the raised hand on the Sessions icon while any session on the current device is waiting. Keep the
  accessible count and omit the numeric badge.

- On the Sessions root, omit the title row on iPhone and keep it on iPad. Place the device-wide Processes
  button in its own capsule between the workspace switcher and the New hub session and workspace menu group.
  When no processes are running, omit the capsule and its gap and let the workspace name use the space.
  In compact layouts use system Back to return from a pushed session or archive. Use the same `SidebarText` for the centered
  session title as in iPad columns.
  In iPad columns use `homeSidebarTitle` across all four tabs. Align the single-line headline with the leading
  edge of the sidebar content, mirroring in RTL. Keep the same inset, height and weight with or without an
  add action. Leave the title free of button glass, retain the navigation bar name and expose one accessible
  heading. Keep the add action where present and the sidebar toggle on the trailing side. Use the localized
  Sessions title without a waiting suffix in the sidebar. Keep the waiting indicator on the tab itself.
  Give the workspace switcher its own glass capsule and group the workspace actions in another one.
  Use regular material on older systems. Keep all capsules 44 pt tall with 8 pt outer insets,
  at least 8 pt between them and 8 pt inside each end of the switcher to align the avatar with the title.
  Keep the avatar, secondary picker indicator, waiting marks and independent 44 pt action targets visible.
  Give the name the remaining width, truncate it on one line and retain the full name in the menu and for
  VoiceOver. Use the desktop’s solid green success badge for the running count and keep the process icon
  in the app tint. Keep the session list at the root and the global tabs available in iPad columns.

- Show the global tab bar on each tab’s root screen. Hide it while a compact destination is open and restore
  it on return to the root. Derive visibility from the current navigation state so system Back, gestures and
  programmatic navigation follow the same rule.
- Present modal flows with native sheets. The sheet covers the underlying tab controls while it is presented.

## Sidebar menus

- Put network repository links under **Open in**. Show the host logo or a globe before the name.
  Use the brand name or hostname alone as the link title. Strip credentials, queries, fragments and transport-only
  ports before opening the URL.
- **View archive** opens the full list directly, even when empty. A workspace's archive
  shows archived hub sessions. A project's archive shows archived sessions for that project. Offer **Archive**
  or **Delete** for the individual session in its row menu. Archived rows offer **Reopen**, **Copy session ID**
  and **Delete**. Use an inset grouped list with the scope and count in the section header. Keep **Reopen**
  on the leading swipe and **Delete** on the trailing swipe, with full swipe disabled. Locked rows omit the
  delete swipe and disable bulk deletion. Keep the archive title and bulk action in the navigation bar.
- Group project menu actions by pinning and archive, copying the project name and absolute
  path, opening panels and Git, project settings, and removal. Resolve the absolute path on the daemon when the
  user chooses to copy it. Separate destructive workspace and project removal from their settings and memory actions.

## Scheduled task rows

Lead each row with its state in one fixed box (`TaskStateGlyph`), centered on the title's line, so the title never
moves: `alarm-clock` in primary when enabled, `alarm-clock-off` in secondary when off, and `LoadingIndicator.inline`
while the task runs. Never gray the title of a task that is off. Hide the icon from VoiceOver and give the row the
state's text as its value. A list that opens or selects the row itself passes `SidebarText` an `onTap`, since an
overflowing title's scroll view keeps the tap from the list.

## Project rows

- Use `SidebarIconColumns` for trailing project and session icons. Pack present icons from the trailing edge
  without empty columns. Center each in a 22 pt column that grows with the body text size. Leave 16 pt after
  the last column and mirror the layout in RTL. At default size, centers are 27 and 49 pt from the trailing edge.
  Include every trailing mark. In reading order, show the color dot, lock, pin and context ring for workspace and
  project sessions, and the collapsed status, Git recovery, pin and New session for projects.
- Keep the context ring (`SessionContextMark`) as a session row’s only trailing action, in the last column, with a
  centered target of at least 44 × 44 pt that never overlaps the row’s button. Give it its own VoiceOver label and
  leave the context size out of the row’s.
- Give a row’s button and every control beside it the row’s own tap (`RowTapStyle`, or `DimmingTapButton` for a
  control with no row highlight), never a system button style, which also takes taps that land beside it.
- At the accessibility text sizes put a session row’s trailing marks on a line of their own below its text, aligned to
  the trailing edge, in the archived list too. An archived row’s arrow stays beside the text.
- Keep Git recovery and New session targets at least 44 × 44 pt when separate. They may extend into the trailing
  inset or decorative columns, never into disclosure or each other. When directly adjacent, split their targets
  midway between the icons. Each is 33 × 44 pt at default size and grows in width with the columns.
- Use compact project rows in the Sessions list. Align the open or closed folder with the project name.
  Place the Git glyph before the branch or status text in the same leading column. Give both icons
  a shared 16 pt square that scales with the subheadline and leave 8 pt before the text. Keep the text aligned
  when a failed check has a separate recovery button. Leave 3 pt between the name and the Git summary.
- Keep project names, branches, session titles and scheduled tasks' titles on one line each at every Dynamic Type size.
  Use `SidebarText` to fade and horizontally scroll only overflowing text, without indicators. Return to the start after
  three idle seconds. Keep icons stationary and allow row swipes from the icons and insets.
- Make the folder, title and Git summary one disclosure button of at least 44 pt in height. VoiceOver reads the
  full title, Git summary and disclosure state together. At the default text size a short title and branch take
  about 60–72 pt including list insets. A project without a Git summary takes less room.
- Show a compact, `--app-muted` pin indicator beside the trailing plus button.
  VoiceOver includes the pinned state in the disclosure label. A Git failure has its own danger-colored
  recovery button when shown. The plus opens **New session** directly. Long-press the disclosure for
  the project menu. Omit **New session** from that menu.
- Give the leading session status and agent marks independent 44 pt tap targets. Show the status label or
  the agent’s account, model and effort in a popover without selecting the session.
- Session rows show a compact warning lock (`--warning-soft-foreground`) followed by a muted pin (`--app-muted`)
  when those states apply. Use the same warning lock for archived sessions. VoiceOver
  reads the states with the row. Change session pinning or locking through the session menu. On unlocked live rows,
  either swipe direction offers the menu’s **Archive** or **Delete** action. Allow a full swipe to delete
  an unused session or start archiving when the session state requires no confirmation. Keep **Archive**
  available by tap for running sessions and parents with active children. Queued messages require
  confirmation for either action. Recheck eligibility on activation
  and require confirmation if branch and process inspection fails or finds work requiring a decision.
- Use a compact empty session row in both the Projects and Hub Sessions sections. Place the secondary-color
  plus bubble before the secondary-color message with 8 pt between them. Align the project's bubble to the
  ordinary project session's status glyph column and mirror the layout in right-to-left languages. Use the same
  native list row height as a regular session at the default text size, with a touch target of at least 44 pt and
  room to grow with Dynamic Type. The entire row, including trailing space, opens the session dialog for its
  project or workspace when session creation is available.
- In the persistent iPad Sessions sidebar, keep both sections expanded. Use static native headers with counts
  and no disclosure arrows. Only individual projects can collapse. Separate hub sessions with the list’s
  automatic separators on both layouts.
- In both layouts, highlight the selected session with a 15% accent fill and a primary title. Keep the selected
  accessibility trait. For session and project buttons, show a 13% primary overlay immediately on touch and
  fade it out over 0.15 seconds on release or cancellation. Clip both fills to the group corners on iPad.
- In both the iPad sidebar and the compact Sessions list, start each project after the first with a system divider
  aligned to the folder column (16 pt from the leading edge), whether the preceding project is expanded, collapsed,
  or empty. Within an expanded project, start session dividers at the ordinary status column (32 pt from the leading
  edge), including before the first session, between a parent and its first child, and when returning to an ordinary
  session. Only between consecutive children of the same parent, skip the turn arrow and its spacing to reach the
  child's status column.
  Include the divider before an empty project’s add-session row. Keep the same boundaries around selected rows.
  Count the sidebar’s row insets once. Leave the start and end of the project section clear. Use leading alignment
  so all dividers mirror in right-to-left layouts. Apply the hierarchy only to the Projects section.

## Single-choice form rows

- Apply `systemPickerTint()` locally to standalone native pickers to isolate their tint from the app accent.
  Use `PickerIndicator` for custom up/down chevrons in semantic secondary.
  Preserve menu option colors, brand marks, accent samples and the tint of separate action buttons.
- Use `LabeledPicker(selection:content:label:)` for a form field that opens a single-choice menu, in both `Form`
  and `GroupedSections`. The row opens the native menu except at a separate help button. The menu checks the current
  option and keeps disabled options visible. Give the leading title an explicit semantic primary color so the menu’s
  tint applies to actions. Use the semantic secondary color for the selected value and up/down chevron.
- In General, use the same full-row `LabeledPicker` and dynamic secondary `PickerIndicator` for Language
  in both layouts. Keep the checkmark in the native menu and the chevrons independent of the app accent.
- In a native `Form`, single-line picker cells match the height of standard rows such as a `NavigationLink`.
  Size the tap target across the cell and keep it at least 44 pt tall. Let Dynamic Type grow the line height.
  Include the row padding in the menu label's hit area so the control responds at the edges.
- Tag each option with its binding value, including rows built by `ForEach`. Tag an actual empty choice with the
  appropriate optional `nil`. When the binding matches no option, the row shows **Choose an option** and the menu
  offers the available choices. Keep display-only placeholders out of the menu. Give native menu options a
  `Text` title or a `Label` with a text title and an image. Mark unavailable options with
  `pickerOptionDisabled(_:)` and disable the whole control with `disabled(_:)`. Use `showsPickerValue` when
  the selected value needs a different layout or when menu options include explanations.
- For options with two pieces of information, pass the name and explanation separately to
  `pickerOption(name:detail:value:)`. Use `pickerDetail(name:detail:)` on a custom title with an icon.
  The native menu shows the name in the primary color and the short commit hash, account note, status or resolved
  setting as a secondary subtitle. Native menus flatten inline text colors. Use checked menu toggles for these
  options because an inline picker can drop the subtitle. Include both parts in the action’s accessibility label, or
  the name and `spoken` where that is given in place of the explanation.
  Keep standalone names intact, including spaces and punctuation. Never parse a display string to infer details.
  Show only the branch or account name in the collapsed row. Supply a separate value when a resolved setting or
  status is essential there. Check the open menu and collapsed row in light and dark mode on a simulator.
- Show an agent's brand mark at 16 pt with 8 pt between mark and name.
- An account that a session can be started on or switched to is an `accountOption`: its usage bar before its name, in
  the menu and in the collapsed row. A native menu draws only text and images, so the bar is an image
  (`AccountMenuMark`), drawn for the current appearance, contrast and direction, and faded on a disabled option, whose
  image the menu does not fade. It is 26 pt wide on iPhone and iPad, narrower than the desktop's 32 px: the system menu
  centers the image in a fixed column beside its checkmark, and on iPad a 32 pt bar leaves about 3 pt between the two,
  a 26 pt one about 6. Every other mark in that menu takes the bar's canvas, which keeps the names in line. VoiceOver
  skips the bar and reads what remains, or the note where that says why the account cannot be used. In a menu, never
  hide the image with `accessibilityHidden`: that removes the whole action from accessibility. The default accounts of
  a workspace or project are plain names, as in the desktop window.
- Never cut the title of a collapsed row. Keep title, selection and chevron on one line where both texts fit, and shorten
  a longer selection in the middle beside its title. Where too little of the selection would be left, it moves under the
  title, with the chevron at the end of its line, and each has the full width. The measured widths decide, never the
  language or the text size: `LabeledPicker` does this through `FittingLabeledContent`, counting the room of a mark
  apart from the name's, so give an option with a mark its width with `pickerMark(width:)`.
  Preserve space for adjacent actions, and leave option titles unabridged in the menu and for VoiceOver. Mirror the
  row in RTL, expose the title and value together and keep the chevron and brand mark decorative.
- An open menu stays where it was scrolled to and takes the tap under way while sessions change behind it, in a sheet as
  well (`SteadyMenuItems`, which `LabeledPicker` uses).
- Keep native inline choices, segmented controls, navigation pickers, dates and times, and compact filters in
  their respective layouts. A toolbar, context menu, or command list uses its own action labels.
- Use the system segmented picker for agents in Accounts and in the Advanced section of the workspace forms.
  Use a native menu for longer lists, long names, accessibility text sizes or availability notes. In Accounts,
  leave the segmented control on the grouped page background and omit it for a single agent. Keep each agent’s
  workspace and project launch settings while switching. Default agents have separate fields outside Advanced.

## Recognizing form inputs

- Give every form input a visible localized field name that stays in place when empty, focused, filled, or
  prefilled for editing. This includes `TextField`, `SecureField`, `TextEditor`, and custom or wrapped inputs.
  A screen title, group subject such as **Session**, placeholder, example, default value, or accessible name alone
  cannot identify a field. In Scheduled tasks, **Name** stays above the field even after the default session
  name disappears.
- For a standalone input, use its name as the native `Section` header. Inside a group, use `LabelledField` above
  long or multiline values, or `LabeledContent` for compact values that fit beside their label. Show the name
  once. In a `Form` or `GroupedSections`, let the row provide the boundary for single-line, multiline and secure
  inputs. Keep the native field style and row height, including inside shared controls. Outside a group, retain
  a rounded border where the input needs a visible boundary, such as on a report page. Keep examples and defaults
  in the prompt, group help in the footer, and field-specific help or errors outside the editable area.
  In a system alert, keep the typing instruction in the message while the user types.
- On a question's page, put every field's name and description above its card, at the page title's edge and 8 pt
  above the control, whatever the type. Inside the card they read as the first option. A switch keeps its name in
  its own row, with its description above the card. A question named by its field shows the name once, as the page
  title. Leave 24 pt between the page's introduction and its first field and between fields, and 4 pt between a field's
  name and its description, so each field reads as one group. Only the page title and the field names are primary:
  every description is secondary throughout, its headings, table headers and bold text apart by weight alone, and its
  links in the link color. Only the page title is a heading to VoiceOver. Scroll to a field with an error from its name down.
- Give the control its own stable `fieldName` or equivalent accessible label. Hide a duplicate inline label from
  VoiceOver and retain native section headings. Let labels wrap and stack at large Dynamic Type sizes, preserve
  focus across layout changes, and mirror the layout in RTL. Limit left-to-right direction to technical values.
- Search and filter bars, the session composer and terminal input can rely on their dedicated context when their
  purpose is clear. Keep their accessible names. Where two inputs can be confused, label each one.
- Check the rendered form both empty and filled. Verify the visible label separately from the control’s
  accessibility name, including with long translations, RTL and accessibility text sizes.

## Form values, help, and errors

- Keep a field’s short description visible in the usual secondary style. When the desktop field has a separate
  help tip that also applies on iOS, put a Lucide circle question mark beside the field title. Give it a separate
  44 × 44 pt target and a localized VoiceOver name. Open the explanation in a dismissible sheet with a heading,
  scrollable body and a close button. Opening or closing help preserves the form draft and the control’s value.
- Keep fields, current values, and controls inside the group. A state such as **Not pinned** is a short value.
  Put the explanation of when the server’s host key is pinned in the native `Section` footer, outside the group,
  in the system’s footnote style. Help is secondary text and should add information the value or label leaves out.
- Use a footer for the optional daemon path, the current behavior of **This app’s key**, and other help that
  applies to a setting or group. Update help when the selected option changes. Let the form draw row separators
  and let the system place the footer. Supplement a control’s accessible hint when the footer explains its
  operation, and expose the explanation once to VoiceOver.
- Prefer system UI for static explanations. Introduce a form or group in the native header of its first section
  with controls, and put related help in a native footer. In Open session, the project or workspace context heads
  the conversation selector when present and the name field group otherwise. Keep names in their original case
  and isolate them in localized labels. Use semantic text styles, let text wrap with Dynamic Type, and expose
  headings and help once to VoiceOver. Avoid empty sections and transparent placeholder rows for text that
  belongs to a real group. Keep full introductions and other necessary prose readable when no control group
  applies. Current values, validation, warnings, selectable text and empty states retain their own presentation.
- Use `SectionHint` for explanatory prose in a native header or footer. It keeps sentence case and wraps at large
  text sizes while inheriting the section’s typography and color. Standalone help uses the system’s secondary
  color once. A system empty-state description inherits its color from the system view.
- Show a field error next to the affected field, in words that describe how to fix it. In **Import from Link**,
  flag invalid text below the link input. Keep the computer pairing instructions in the Direct footer
  and the command that provides an SSH link in the SSH footer.
  Keep entered values after a failed submission. Announce actionable validation errors when focus is elsewhere.
- Show a failure affecting a whole group above it, outside its rows, with a retry action if one is available.
  Use a page-level failure state when the page itself could not load, and an alert for a consequential action that
  fails and needs immediate attention. Keep any usable content on screen. Use localized, actionable error text and
  keep internal diagnostics subordinate to it.

## Process details

- Show a process's command, working directory, facts (memory, ports, age, child processes) and the labels of its
  actions at one size, as the desktop does: the footnote style, with the command in monospace. Use
  `Font.processCommand` and `Font.processDetail` wherever a process is listed: its card, its confirmation, the
  processes an archive stops, and the workspace name and memory in each overview row.
- Tell the command apart by its monospace and primary colour, and the rest by secondary colour, never by size. Wrap
  the command whole in the card and the confirmation.

## Destructive actions and warnings

- Use a native destructive button role for actions such as **Clear** and **Remove**. Describe the consequence near
  the action and use a native confirmation when it removes persistent data or changes a remote system. Turning off
  an installed Octoboard device key explains that it removes the key from the server and from the app.
- For a swipe that asks before deleting, use `deleteSwipe`. It keeps the row visible, disables full swipe and
  sets the system red tint explicitly.
- Show host-key clearing help only when there is a fingerprint to clear. Keep the fingerprint selectable and explain
  in the footer when clearing it is appropriate. When the host key is unpinned, show the first-connection explanation.
- Put a conditional warning close to the affected group and give it readable text. Preserve the warning in the
  accessibility tree. For a device with an installed app key, a new address adds to the key's footer when the key is
  used there; a change that gives the key up is confirmed on save, naming the account the key was added for.
- Confirm clearing the pinned host key at its **Clear** button.

## Loading indicators

- Keep loading indicators out of navigation bars, toolbars and pinned headers. Preserve toolbar action labels
  and disable repeat submission. Omit the starting, switching and reconnecting spinners beside the session
  title. Keep the other status glyphs, row badges, counts, warnings and recovery actions.
- Request a centred loading toast from the page or form with `loadingToast(_:)`. The front presentation shows
  one after 250 ms, using the notice surface and a single VoiceOver announcement. It passes touches through
  and takes no layout space. Show actionable failures separately with their diagnostics and retry control.

- Use the shared native `LoadingIndicator` for a page, content area, cover or loading row. Match the system
  pull-to-refresh spinner with a visible diameter of 30 pt (90 pixels at 3×) in dynamic system gray. Reserve the
  same space in layout. A frame alone does not resize the drawing. Keep any localized text and VoiceOver label.
- Leave pull-to-refresh to `refreshable` and keep progress bars for measured work.
- In an icon's place, before a title or in a button, badge or compact status line, use `LoadingIndicator.inline`: the
  desktop's arc, which fades towards its tail and has the line and outline of a Lucide icon. Give it the size of the
  icon it stands for, 20 pt unless said otherwise. Do not put a small `ProgressView` there or draw another arc. It
  scales with the text, turns the same way in either reading direction, and stands still with Reduce Motion.
- In a wide row whose text stands at its start, show the arc at that start, followed by what is loading. Keep
  `pendingLabel`, which centers the arc over the hidden label, for a button's own label or an icon.
- Draw an icon that moves for as long as it is shown with `MovingDrawing`, which leaves the loop to Core Animation. Do
  not redraw it with a `TimelineView` or a timer: that lays the view out again in every frame and keeps a core busy.
  Lay it over a `drawingGroup()`, not in it: a flattened view draws a black box in its place.
- Keep it gray by default. Match a status spinner to its label’s dynamic text color, including the disabled state, with
  `tint`. In a filled button use `LoadingIndicator.inlineOnFill`, which takes the button's contrasting foreground color.

## Empty states

- Keep the same system grouped background, and the controls above the list at the same height and position, across
  loading, empty, failed and populated states of a grouped list.
  Use `groupedPageBackground()` on the page content. Do not put `clipped()` around a page: it cuts the background and
  the scrolling content off at the safe area. `PanelPageClip` clips panel pages and takes in the bottom safe area.
- Reuse `EmptyStateView` for a full-screen empty state. Say what is empty and give the next step. Keep the
  system's default title and description styles in every column. Use `EmptyStateActionButton` for actions.
  The primary action uses the `.primary` style.
  Pass `prominent: false` for a secondary action to use `.bordered`. Both use the shared large capsule style.
  Keep the primary action first when the actions stack.
- Keep the toolbar’s **Add** button available when a list is empty. Empty-state shortcuts supplement it.
  On Devices, **Add** offers every connection method, including SSH. Show **Scan QR code** as the primary
  empty-state action with a borderless **Import from Link** text button underneath. Keep **Add** accessible
  when the iPad sidebar is collapsed.
- A genuinely empty section can use a short status in its group. Use a distinct failure presentation when data
  could not be loaded, with **Retry** as the primary action when a retry is possible.

## Appearance, accessibility, and localization

- Use semantic system colors for backgrounds, labels, and footnotes. Use the app’s tint for action text and semantic
  warning and error colors for their respective states. Give every such state a text description. Verify contrast
  and readability in Light, Dark, and System appearance and with different Octoboard accent colors.
- Use Dynamic Type and the system’s semantic text styles. Allow labels, values, errors, and footnotes to wrap.
  Reflow horizontal controls into vertical arrangements when they run out of room, including at accessibility
  sizes. Give decorative SF Symbols no separate VoiceOver stop. Use the visible localized button title as its
  accessible name.
- Give a chart `ReportChartAxes` and draw the text on its fills in `ReportChartText`’s font. Leave out labels, then wrap
  them, before cutting any, and never leave only an ellipsis. The tooltip gives every name and value in full.
- Give regular app buttons tap targets of at least 44 × 44 pt. See Project rows for adjacent Git recovery and
  New session. The compact accent-color palette in Appearance
  has a specific exception. Each swatch has a 34 × 44 pt tap target within its 34 pt horizontal pitch, so adjacent
  targets stay distinct and never overlap. Give each swatch a localized accessibility name and expose the active
  swatch with the VoiceOver selected trait (`.isSelected`).
- Use leading and trailing alignment so the interface mirrors in right-to-left languages. Keep technical input
  such as SSH addresses and connection links in their readable direction, and isolate technical values
  interpolated into localized sentences. Localize complete messages and labels through the string catalogs.
  Check longer translations and an RTL locale for legibility, accessibility order, and access to every action.
