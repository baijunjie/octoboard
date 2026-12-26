import { accountOf, heldMessage, minutesAgo, queuedMessage, SAMPLE, sessionOf, snapshotState, standingNoticeOf } from "../../fixtures/builders";
import { FIXTURE_AGENTS } from "../../fixtures/fixtureProviders";
import { SAMPLE_FILES, sourceUnavailable, type FixtureFile } from "../../fixtures/sampleFiles";
import { IMAGES } from "../../fixtures/viewerImages";
import { describing, type Ui } from "../../fixtures/interact";
import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import type { MentionChip } from "../../composer/draftSegments";
import type { HeldMessage, QueuedMessage, Session, StandingNotice } from "../../protocol";
import type { Scenario } from "../scenario";

const GROUP = "Terminal";

const { workspace: workspace_, web, api } = SAMPLE;
/** An account whose last sharing change did not finish and none runs now, so resuming a session on it asks first. */
const UNFINISHED_ACCOUNT = accountOf("a-client", "claude", "Client", "/Users/dev/.claude-client", { share_default_config_incomplete: true });
const IDLE_TITLE = "Update the dependencies";

/** The sample's sessions, the Website's idle one changed by `extra`. */
function sessionsWith(extra: Partial<Session> = {}): Session[] {
  return SAMPLE.sessions.map((session) => (session.id === "s-web-2" ? { ...session, ...extra } : session));
}

function stateWith(queue: QueuedMessage[], extra: Partial<Session> = {}) {
  return snapshotState({ workspaces: [workspace_], projects: [web, api], sessions: sessionsWith(extra), messageQueues: { "s-web-2": queue } });
}

const UPGRADE_NOTES = "/Users/dev/.octoboard/composer/s-web-2/attachments/upgrade-notes.md";
const PASTED_IMAGE = "/Users/dev/.octoboard/composer/s-web-2/paste-1.png";

/** What the daemon's host holds at the paths of attachments, which the viewer reads as it reads a terminal's path link: a
 * picture for an image, a short Markdown document for a Markdown file, a line of text for any other. */
export function attachmentFiles(...paths: string[]): NonNullable<Scenario["pathLinks"]> {
  return Object.fromEntries(
    paths.map((path) => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const content: FixtureFile = name.endsWith(".png")
        ? { image: { mediaType: "image/png", data: IMAGES.before_png.data } }
        : name.endsWith(".md")
          ? { text: `# ${name}\n\n- Regenerate the lockfile first.\n- Run the whole test suite afterwards and list what fails.\n` }
          : { text: `${name}\n` };
      return [path, { content }];
    }),
  );
}

const SUMMARY_REQUEST = "Summarise what changed in the API since yesterday.";

/** A message that came back to its row as the daemon sends the notice: `agent` the agent's display name, `detail` the
 * message's text, `queue: "back"` saying the row carries it, and the daemon's own English text, which holds the message too. */
function notTaken(text: string): NonNullable<QueuedMessage["failure"]> {
  return {
    kind: "not_delivered",
    code: "message_not_taken",
    params: { agent: "Claude Code", detail: text, queue: "back" },
    message: `Claude Code did not take a message Octoboard wrote while its turn ran: the turn ended without it, so it was not sent and may still be in the input box. It is not written again. It read:\n${text}`,
  };
}

const QUEUE: QueuedMessage[] = [
  queuedMessage({ id: "q-1", segments: [
    { kind: "text", text: "Check " },
    { kind: "mention", mention: "directory", label: "src", content: "src" },
    { kind: "text", text: " and " },
    { kind: "mention", mention: "file", label: "package-lock.json", content: "package-lock.json" },
    { kind: "text", text: ", then tell " },
    { kind: "mention", mention: "session", label: "Fix the summary layout", content: "s-web-1" },
  ] }),
  queuedMessage({ id: "q-2", segments: [{ kind: "text", text: "Then open a draft PR as in " }, { kind: "image", path: PASTED_IMAGE }, { kind: "text", text: ", following " }, { kind: "file", path: UPGRADE_NOTES }], mode: "manual" }),
  queuedMessage({ id: "q-3", text: "/compact keep the upgrade plan", command: true }),
];

/** The queue of the idle session with its first message waiting on the input box and an ordinary one after it. */
const WAITING_QUEUE: QueuedMessage[] = [
  queuedMessage({ id: "q-1", text: "Update the lockfile, then run the whole test suite again.", mode: "manual", state: "sending", wait: { reason: "text", place: 0, within_ms: 28_000 } }),
  queuedMessage({ id: "q-2", text: "Then open a draft pull request.", mode: "manual" }),
];
/** A message another session sent, which goes in after the first of `WAITING_QUEUE`. */
const HELD_MESSAGE: HeldMessage = heldMessage({ id: "l:2", source: { kind: "session", session: "s-web-1" }, text: "The summary layout is fixed. The new build needs the updated chart package, so before you run the tests:\n\n1. Raise the chart package to its latest version, in the lockfile too, since the old one draws the legend over the last column on a narrow window.\n2. Rebuild the summary page and compare it with the pictures in docs/summary-layout.\n\nTell me when it is done, and whether the comparison showed a difference.", wait: { reason: "behind", place: 1 } });
const waitingState = (queue: QueuedMessage[], held: HeldMessage[], standing_notices: StandingNotice[] = []) =>
  snapshotState({
    workspaces: [workspace_],
    projects: [web, api],
    sessions: sessionsWith().map((session) => (session.id === "s-web-2" ? { ...session, standing_notices } : session)),
    messageQueues: { "s-web-2": queue },
    heldMessages: { "s-web-2": held },
  });

const QUEUE_ATTACHMENTS = attachmentFiles(UPGRADE_NOTES, PASTED_IMAGE);
const preferences = { sessionComposer: true, panelStacks: { project: { open: [], shares: {} } }, sidebarWorkspace: workspace_.id, sidebarFocus: `project:${web.id}` } satisfies Scenario["preferences"];
const MANY_FILES = [
  "login-error.png", "upgrade-notes.md", "package-lock.json", "server-config.yaml", "a-very-long-file-name-for-the-release-checklist-2026.md",
  "screenshot-2.png", "routes.ts", "schema.sql", "README.md", "diagram.png", "changelog.txt", "build.log", "tsconfig.json", "notes.md", "error-trace.txt",
];
/** A session with a title far longer than a chip, and a file with a name that is. */
const LONG_TITLE = "Rework the whole onboarding flow so that a new visitor reaches the first project in two steps";
const LONG_NAME = "PlanComparisonTableRowGroup.tsx";
const fileChip = (path: string, label = path.slice(path.lastIndexOf("/") + 1)): MentionChip => ({ kind: "mention", mention: "file", label, content: path });
const sessionChip = (id: string, label: string): MentionChip => ({ kind: "mention", mention: "session", label, content: id });

const openIdle = (ui: Ui) => ui.press(ui.session(IDLE_TITLE));
/** Presses the composer toolbar's queue button by how many messages wait, which its name says among other things: the
 * button's label before it where the toolbar has room for labels, and how many were not delivered after it. */
const pressQueueButton = (count: number) => (ui: Ui) => {
  const queued = ui.t("queue.count", { count });
  return ui.press(describing(`queue button (${queued})`, (name) => name.includes(queued)));
};
const base = { group: GROUP, category: "normal", preferences } satisfies Partial<Scenario>;

export const composerScenarios: Scenario[] = [
  {
    ...base,
    id: "composer-empty",
    title: "Message composer, nothing queued",
    description: "With the message composer switched on in Settings, an idle session's conversation view has the composer below it. Under the empty editor, Attach files at the left and the When to send button at the right have matching gray fills. When to send reads Send now, with a chevron, and opens the mode menu; its tooltip says When to send. Set the width to 320px, where the controls no longer fit on one line with their labels: Attach files turns into a paperclip and the selector into its mode's icon and the chevron, each with a tooltip saying what is no longer written. Send follows the selector, keeps its text at every width and is disabled while there is nothing to send. Hover Send for its Enter key cap (⌘ Enter or Ctrl Enter once the send key is changed in Settings). The editor's top edge is a handle: hover it for the resize cursor and the accent line lying over the composer's border, drag it to change the editor's height, or double-click it to restore the default. The conversation view above still takes typing.",
    state: stateWith([]),
    steps: [openIdle],
  },
  {
    ...base,
    id: "composer-draft-chips",
    title: "Message composer with a draft of mention chips and Markdown",
    description: "The editor holds a half-written message. A file, a folder and a session each stand in the text as one chip, with their glyph and a short name: the file's or folder's name (the full path in the tooltip on hover) and the session's title. A chip is capped in width and fades out where its label is clipped: the file with the long name and the session with the long title, whose full text shows on hover. The editor is not focused, so every line reads rendered and no Markdown mark shows: the heading larger, the bold text bold, the inline code and the fenced code block on a tinted background in the monospace face, the list items led by a bullet, which is always drawn and never shows as source, and the quote muted behind a bar at its start, its nested line behind a second bar beside the first. The heading's ## and the quote's > stay hidden when you click into their lines: the caret cannot rest before the text, and Left from the text's start goes to the end of the line above. Backspace at the heading's text start removes its ## and turns it into a plain paragraph; at the text start of the quote's first line it takes off one quote level, and at the start of its second line it joins that line to the one above, removing the marks and the line break. A # typed at a line's start, or a > with nothing after it yet, reads as plain text, with no bar or heading size, until a space (or, after a >, text) follows it. Click inside or at the edge of the bold text or the inline code to see its ** or backticks, which show only while the caret is at that element, so the rest of the same line stays rendered. A click in the fenced block shows the fence lines too, and the other lines stay rendered. Press Tab in a list item to indent it and Shift+Tab to outdent it. A new line at the end of a list item continues the list with the next bullet, and one Backspace on that empty item ends it. The caret moves over and deletes a chip as one character.",
    // The editor is dragged tall enough to hold the whole draft: 11 lines of 22px, 4px more for the level 2 heading's
    // line, and 14px of padding and border.
    preferences: { ...preferences, composerHeight: 260 },
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web, api],
      sessions: [...sessionsWith(), sessionOf("s-web-4", workspace_.id, web.id, LONG_TITLE, "interrupted", { started_at: minutesAgo(120) })],
    }),
    steps: [
      openIdle,
      (ui) => ui.writeInComposer([
        "## Server setup\n\nCheck **the port handling** in ", fileChip("src/server.ts"), " against `loadConfig`, then go through ", { kind: "mention", mention: "directory", label: "docs", content: "docs" },
        " and ask ", sessionChip("s-api-1", "Add idempotency keys"), ":\n\n- ", fileChip(`src/pricing/components/PlanComparisonTable/${LONG_NAME}`), "\n- ", sessionChip("s-web-4", LONG_TITLE), "\n\n> Keep the old port as a fallback until the rollout is done.\n> > Drop it once every client reads the new one.\n\n```ts\nconst port = 8080;\n```",
      ]),
    ],
  },
  {
    ...base,
    id: "composer-queue",
    title: "Message composer with the queue list open",
    description: "The session sends new messages once its agent is idle, so the selector reads When idle and the button Add to queue. The button before the send-mode selector reads Queued messages, with the count 3 as a badge on its corner, and opens the list above the toolbar. Choose Phone (390px), where the labels do not all fit: the icon buttons turn into icons together, Attach files a paperclip, the queue button its icon with the same badge, the selector its mode's icon and chevron, each with a tooltip, while Add to queue keeps its text. The list shows the messages in queue order, each excerpt a line of text with its chips where they stand: a message waiting for the agent to be idle, with a file, a folder and a session as chips; a manual one with an image and a file as chips among its text (and the paperclip and 2 files after it); and a slash command shown monospace with its Command badge. Each row has its drag handle (drag a row to reorder; it lifts opaque, with a shadow), Send now and a menu (Edit, the two modes, Transfer to, Move earlier, Move later and Withdraw), the handle, the first line of text and the buttons on one centre line. Edit is offered because the composer is on in this window. The editor below holds a half-written message, which stays when you switch to another session and back.",
    state: stateWith(QUEUE, { send_mode: "when_idle" }),
    pathLinks: QUEUE_ATTACHMENTS,
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Also check whether the lint rules changed between the two versions"), pressQueueButton(3)],
  },
  {
    ...base,
    id: "composer-queue-waiting",
    title: "Queue list with a message waiting on the input box",
    description: "The session's input box still holds text, so the user's first queued message waits for it. It stays in the list, first, with a Waiting for the input box badge in place of its mode and nothing more: why it waits, until when and Send now are in the banner over the terminal behind the list. Its menu still withdraws it. The other is an ordinary manual message. Another session's message waits after it: it is not in this list, and the button counts two.",
    state: waitingState(WAITING_QUEUE, [HELD_MESSAGE]),
    steps: [openIdle, pressQueueButton(2)],
  },
  {
    ...base,
    id: "message-waiting-bar",
    title: "One message waiting on the input box, on the warning bar",
    description: "One of the user's messages waits because the input box still holds text. The warning bar at the top of the terminal says that a message is waiting for the input box, with Details and an × and no Send now of its own.",
    state: waitingState(WAITING_QUEUE, []),
    steps: [openIdle],
  },
  {
    ...base,
    id: "message-waiting-details",
    title: "One message waiting on the input box, Details open",
    description: "Details of the bar has been pressed. The popover holds the message alone: whose it is, the whole message, why it waits with what to do about it and the time it goes in at the latest, and a Send now at the end of the entry, with no line above it. Press Send now: the message is written and the bar goes.",
    state: waitingState(WAITING_QUEUE, []),
    steps: [openIdle, (ui) => ui.press(ui.t("error.details"))],
  },
  {
    ...base,
    id: "messages-waiting-list",
    title: "Two waiting messages and a standing notice, listed",
    description: "Two messages wait on the input box and a standing notice stands too, so the bar says \"3 items to note\" and All has been pressed. The messages come first, in the order they go in: the user's own with its reason, and one another session sent, named by its title, its text whole, wrapped and with its own line breaks and numbered lines, which only says that it goes in after the one before it and that sending it now sends that one too. Each has its Send now at the end of its own entry. The notice comes last, with none. A hairline stands between one entry and the next only. Press the second Send now: both messages go. The × dismisses all three in this window, and the messages go on waiting.",
    state: waitingState(WAITING_QUEUE, [HELD_MESSAGE], [standingNoticeOf("draft_save_unconfirmed", { agent: "Claude Code" }, "Claude Code may still hold the draft from this session's input box aside, since it did not confirm saving it. It puts the draft back once a prompt is sent in this session, and this notice goes away.", 1_767_225_600_000)]),
    steps: [openIdle, (ui) => ui.press(ui.t("terminal.standingNotice.all"))],
  },
  {
    ...base,
    id: "composer-queue-transfer",
    title: "Queued message's Transfer to submenu",
    description: "The first message's menu in the queue popover is open on its Transfer to submenu (between the mode items and Move earlier, set apart by a separator on each side). It is one list, newest first, with no headings: the other sessions of Website, each with its agent's mark. This session itself, an archived session of the project, and the sessions of the workspace and of Search API are not listed, since a message goes only to a session of its own project. A title longer than the item fades out where it is clipped.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web, api],
      sessions: [
        ...SAMPLE.sessions,
        sessionOf("s-hub-2", workspace_.id, undefined, "Review the release notes", "working", { agent: "codex", started_at: minutesAgo(5) }),
        sessionOf("s-web-3", workspace_.id, web.id, "Add the dark mode tokens", "waiting_user", { agent: "codex", started_at: minutesAgo(20) }),
        sessionOf("s-web-4", workspace_.id, web.id, "Rework the whole onboarding flow so that a new visitor reaches the first project in two steps", "interrupted", { started_at: minutesAgo(120) }),
        sessionOf("s-web-6", workspace_.id, web.id, "Check the image sizes", "idle", { agent: "grok", started_at: minutesAgo(180) }),
        sessionOf("s-web-5", workspace_.id, web.id, "Port the CSV reader", "archived"),
      ],
      messageQueues: { "s-web-2": QUEUE },
    }),
    pathLinks: QUEUE_ATTACHMENTS,
    steps: [openIdle, pressQueueButton(3), (ui) => ui.press(ui.t("queue.actions")), (ui) => ui.press(ui.t("queue.transfer"))],
  },
  {
    ...base,
    id: "composer-editing",
    title: "Message composer editing a queued message",
    description: "Edit, in a queued message's menu in the queue popover, moved its text into the editor and closed the popover. The reopened popover shows an Editing badge on the row and disables Edit and Send now. In the editor the field is named Queued message. The image and file chips show the same paths in the editor and the queue, with the file names visible at the right. The toolbar lists no attachments. Beside Cancel and Save, the When to send selector offers When idle and Manual, the modes the message can wait in once the edit ends (the row's own mode menu shows the same choices). Pressing a chip opens the attachment in the file viewer (upgrade-notes.md as a rendered Markdown document, the image as a picture), and closing the viewer returns focus to the editor. Cancel brings back what was being written before.",
    state: stateWith([QUEUE[1]!]),
    // The editor is dragged tall enough that the reopened popover leaves the text's first lines in view.
    preferences: { ...preferences, composerHeight: 170 },
    pathLinks: QUEUE_ATTACHMENTS,
    steps: [
      openIdle,
      pressQueueButton(1),
      (ui) => ui.press(ui.t("queue.actions")),
      (ui) => ui.pressMenuItem(ui.t("queue.edit")),
      // Edit closes the list; it is opened again for the row marked as being edited.
      pressQueueButton(1),
    ],
  },
  {
    ...base,
    id: "composer-no-process",
    title: "Message composer for a session with no process",
    description: "An interrupted session keeps its composer, with no note above the editor: hover Send for its tooltip, which says the session is not running, that queued messages wait until it is resumed and that sending now resumes it. The toolbar's queue button counts the one waiting message. The terminal's own \"Not running\" bar offers Resume.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web, api],
      sessions: sessionsWith({ status: "interrupted", account_id: UNFINISHED_ACCOUNT.id, config_dir: UNFINISHED_ACCOUNT.config_dir }),
      messageQueues: { "s-web-2": [QUEUE[0]!] },
      settings: { ...DEFAULT_SETTINGS, added_agents: [...FIXTURE_AGENTS], accounts: [UNFINISHED_ACCOUNT] },
    }),
    // Selecting an interrupted session resumes it, so the session is on an account whose last sharing change did not
    // finish: that asks first, and closing the question leaves the session not running.
    steps: [openIdle, (ui) => ui.press(ui.t("common.close")), (ui) => ui.closeDrawer()],
  },
  {
    ...base,
    id: "composer-waiting-user",
    title: "Message composer while the agent waits on the user",
    description: "The agent is waiting for an answer (a permission prompt or a question), where the selector still reads Send now: the button reads Add to queue instead, as the message is queued When idle and goes out after the answer. Hover Send for its tooltip saying why. A message can still be written and queued meanwhile; nothing else in the composer changes.",
    state: stateWith([], { status: "waiting_user" }),
    steps: [openIdle],
  },
  {
    ...base,
    id: "composer-attaching",
    title: "Message composer with a dropped file being attached",
    description: "A screenshot was dropped on the composer and the daemon has not taken it yet. Its chip stands in the editor's text at the caret, a small spinner in place of the image glyph before the file name; the toolbar lists nothing. The conversation view shows its upload notice with a Cancel button, and the editor stays usable.",
    pastedImageSave: "pending",
    state: stateWith([]),
    steps: [
      openIdle,
      (ui) => ui.dropFilesOnComposer([{ name: "login-error.png", bytes: 2048, type: "image/png" }]),
    ],
  },
  {
    ...base,
    id: "composer-attachments-overflow",
    title: "Message composer with many attachments placed in the text",
    description: "The fifteen attachment chips wrap onto further lines while the toolbar stays on one row with the selector and Send at the right. Long paths fade at the left edge of each chip, keeping the file extension visible. Hover over a path to see it in full. Pressing a chip opens the file in the viewer.",
    state: stateWith([]),
    steps: [
      openIdle,
      (ui) => ui.dropFilesOnComposer(MANY_FILES.map((name) => ({ name, bytes: 2048, type: name.endsWith(".png") ? "image/png" : "text/plain" }))),
    ],
  },
  {
    ...base,
    id: "composer-add-context",
    title: "Message composer with a file added as context",
    description: "Add as context, the first entry of a file row's menu in the Files panel (a folder's comes after Find in folder), appended main.ts's path, relative to the project's root, to the half-written message, on a line of its own at the end of the text. The menu is closed and the composer is where the path went; with the composer off the same entry writes the path into the conversation view's input instead.",
    state: stateWith([]),
    steps: [
      openIdle,
      (ui) => ui.focus(ui.t("composer.label")),
      (ui) => ui.type("Check the server setup against"),
      (ui) => ui.showPanel("files"),
      (ui) => ui.press("src"),
      (ui) => ui.contextMenu("main.ts"),
      (ui) => ui.pressMenuItem(ui.t("browser.addAsContext")),
    ],
  },
  {
    ...base,
    id: "composer-quote",
    title: "Message composer with the conversation view's output quoted",
    description: "Quote, chosen in the conversation view's menu with output selected, wrote the selection into the composer as a block quote, each line muted behind a bar at its start (the > marks are hidden), instead of into the conversation view's input. The editor keeps its height and scrolls to hold it. Quote in the file viewer's text menu does the same.",
    state: stateWith([]),
    steps: [
      openIdle,
      (ui) => ui.terminalContextMenu(),
      (ui) => ui.press(ui.t("terminal.selectAll")),
      (ui) => ui.terminalContextMenu(),
      (ui) => ui.pressMenuItem(ui.t("common.quote")),
    ],
  },
  {
    ...base,
    id: "composer-failures",
    category: "exceptional",
    title: "Queued messages being sent, not delivered and refused",
    description: "In the queue popover, a message being handed over shows a spinner in place of its Send now icon, while its second line still shows its mode like the others'. Its drag handle is dimmed and cannot be dragged. Only Withdraw stays available in its menu. One that delivery reported not taken came back as manual with a Not delivered badge, and one whose send now was refused keeps its mode with a Refused badge; each badge has a mark (open each). Its popover line says why in the user's language and ends with a step written for the row: for the Not delivered one, to remove the message from the input box if it is still there before sending it again from the queue, and for the Refused one, the session's own remedy. The Not delivered popover is that line alone, never repeating the message's text, which the row already shows; the Refused one has the daemon's own English text under its line. Behind the popover, the toolbar's queue button reads Queued messages, with the count 3 as a badge on its corner, and ends with a soft warning badge counting the two marked messages (2 not delivered), and its accessible name says so. Choose Phone (390px): the label goes, leaving the warning badge after the icon and the count still on the corner, and the two badges stay legible.",
    state: stateWith([
      queuedMessage({ id: "q-sending", text: "Run the migration on the staging database.", state: "sending" }),
      queuedMessage({ id: "q-back", text: SUMMARY_REQUEST, mode: "manual", failure: notTaken(SUMMARY_REQUEST) }),
      queuedMessage({ id: "q-refused", text: "Ship it.", failure: { kind: "refused", code: "session_locked", params: { session: "s-web-2", queue: "back" }, message: "the session is locked" } }),
    ]),
    steps: [openIdle, pressQueueButton(3)],
  },
  {
    ...base,
    id: "composer-mention",
    title: "Message composer's @ picker",
    description: "Typing @ in the composer opens a list above the editor. Under Sessions, with nothing typed after the @: every other unarchived session, those of the same project first, then those of the same workspace, then those of other workspaces, each with where it is. Under Files, after them: the entries of the session's project directory, folders first. The first option, the first session, is highlighted; the arrow keys move the highlight, Enter or Tab picks it and Escape closes the list, while focus stays in the editor. A picked file or session becomes a chip in the text; a picked folder writes its path and keeps the list open on its entries.",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Compare the server setup with @"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-mention-directory",
    title: "Message composer's @ picker inside a folder",
    description: "A folder picked from the @ list, or a path typed up to its /, makes the list show that folder's entries, folders first, their paths written in full from the project's root. Under Files the first row is the folder itself, src/ with the folder glyph and a faded \"This folder\" note at its right, ahead of its entries; picking it turns the @src/ into a folder chip and closes the list, the way to mention a folder itself. Picking a file there turns the @src/ into its chip; picking one of the folders under it goes one level further.",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Look into @src/"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-mention-filtered",
    title: "Message composer's @ picker narrowed by what follows",
    description: "What follows the @ narrows the list by the whole path: the characters typed are looked for in order anywhere along a path, across its folders and its file name, so srcts reaches src/config.ts, src/server.ts and the others, the best match first (matches at the start of a folder or a word count for most).",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Ask about @srcts"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-mention-files-loading",
    title: "Message composer's @ picker while the files are being looked for",
    description: "The project's files have not been listed yet: the Sessions list is there already, and below it, in the Files' place, a spinner stands before \"Searching project files\" on a line of its own.",
    state: stateWith([]),
    // The project's root listing is never answered, so the picker keeps waiting for it.
    filesByProject: { [web.id]: { ...SAMPLE_FILES, "": { dir: true, pending: true } } },
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Compare the server setup with @"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-mention-no-match",
    title: "Message composer's @ picker with nothing matching",
    description: "A query that names no file, folder or session: the picker is one plain line, \"No matching files\", with no glyph before it and no option to highlight.",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Ask about @zzz"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-mention-files-failed",
    category: "exceptional",
    title: "Message composer's @ picker when the file search failed",
    description: "The project-wide file search failed: a red error glyph stands before \"Could not search project files\" in the Files' place, below the Sessions that still match what follows the @.",
    state: stateWith([]),
    searchError: sourceUnavailable("", "missing", "No such file or directory (os error 2)"),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Ask about @hub"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-skills",
    title: "Message composer's skill picker",
    description: "Typing the agent's skill prefix, / for Claude Code, at the start of the composer opens a list above the editor under Skills: each skill with its sparkles glyph, its name written with the prefix and, faded at the right, what it is for, a long description fading out instead of wrapping; a skill that has none shows its name alone, a nested command (frontend:component) shows its full name, and the list scrolls to the rest, among them a plugin's skills (superpowers:brainstorming). The first option is highlighted; the arrow keys move the highlight, Enter or Tab picks it and Escape closes the list, while focus stays in the editor. A picked skill replaces what was typed with its name and a space.",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("/"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-skills-filtered",
    title: "Message composer's skill picker narrowed by what follows",
    description: "What follows the / narrows the list: the skills whose name starts with it come first, then those whose name only contains it (review above security-review).",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("/rev"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-skills-loading",
    title: "Message composer's skill picker while the skills are being listed",
    description: "The session's skills have not been listed yet: a spinner stands before \"Loading skills…\" on a line of its own, with no option to highlight.",
    state: stateWith([]),
    // The listing is never answered, so the picker keeps waiting for it.
    sessionSkills: "pending",
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("/"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-skills-no-match",
    title: "Message composer's skill picker with nothing matching",
    description: "A query that names no skill: the picker is one plain line, \"No matching skills\", with no glyph before it and no option to highlight.",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("/zzz"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-skills-anywhere",
    title: "Message composer's skill picker after some text, for an agent that takes skills anywhere",
    description: "A Codex session names a skill by $ and takes one anywhere in the message, not only at its start: with $ typed after some text, the picker opens with its skills written with the $ prefix. Claude Code's / opens the picker at the start of the message only.",
    state: stateWith([], { agent: "codex" }),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Before starting, use $"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-skills-failed",
    category: "exceptional",
    title: "Message composer's skill picker when the skills could not be listed",
    description: "The daemon could not list the session's skills: a red error glyph stands before \"Could not list skills\" on a line of its own, with no option to highlight.",
    state: stateWith([]),
    // The session's project is gone, so its working directory, where the daemon looks for skills, cannot be found.
    sessionSkills: { code: "unknown_project", params: { project: web.id }, message: `unknown project ${web.id}` },
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("/"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "queue-line",
    title: "Queued messages with the composer off",
    description: "A session with messages queued shows the compact line over the top of its conversation view even with the composer off in this window (the messages came from another window, say). View lists them, each with Send now, the drag handle and a menu of the two modes, Transfer to, Move earlier, Move later and Withdraw, but no Edit, since there is no composer here to edit into.",
    preferences: { ...preferences, sessionComposer: false },
    state: stateWith(QUEUE.slice(0, 2)),
    steps: [openIdle, (ui) => ui.press(ui.t("queue.view.label", { count: 2 }))],
  },
  {
    ...base,
    id: "queue-line-failures",
    category: "exceptional",
    title: "Queued messages with the composer off, one not delivered",
    description: "The compact queue line over the top of the conversation view while one of the two queued messages came back marked Not delivered: the line is a warning (the warning triangle and warning colours instead of the plain line), its count followed by a soft warning badge reading 1 not delivered, and the View button after it. Its accessible name says the count of marked messages too. The marked row itself, with the reason and step its mark gives, is in the list View opens (the scenario with the composer on shows it).",
    preferences: { ...preferences, sessionComposer: false },
    state: stateWith([
      QUEUE[0]!,
      queuedMessage({ id: "q-back", text: SUMMARY_REQUEST, mode: "manual", failure: notTaken(SUMMARY_REQUEST) }),
    ]),
    steps: [openIdle],
  },
];
