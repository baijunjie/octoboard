import { accountOf, minutesAgo, queuedMessage, SAMPLE, sessionOf, snapshotState } from "../../fixtures/builders";
import { FIXTURE_AGENTS } from "../../fixtures/fixtureProviders";
import { SAMPLE_FILES, sourceUnavailable } from "../../fixtures/sampleFiles";
import { IMAGES } from "../../fixtures/viewerImages";
import type { Ui } from "../../fixtures/interact";
import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import type { QueuedMessage, Session } from "../../protocol";
import type { Scenario } from "../scenario";

const GROUP = "Terminal";

const { console: console_, web, api } = SAMPLE;
/** An account whose last sharing change did not finish and none runs now, so resuming a session on it asks first. */
const UNFINISHED_ACCOUNT = accountOf("a-client", "claude", "Client", "/Users/dev/.claude-client", { share_default_config_incomplete: true });
const IDLE_TITLE = "Update the dependencies";

/** The sample's sessions, the Website's idle one changed by `extra`. */
function sessionsWith(extra: Partial<Session> = {}): Session[] {
  return SAMPLE.sessions.map((session) => (session.id === "s-web-2" ? { ...session, ...extra } : session));
}

function stateWith(queue: QueuedMessage[], extra: Partial<Session> = {}) {
  return snapshotState({ consoles: [console_], projects: [web, api], sessions: sessionsWith(extra), messageQueues: { "s-web-2": queue } });
}

const UPGRADE_NOTES = "/Users/dev/.octoboard/composer/s-web-2/attachments/upgrade-notes.md";
const PASTED_IMAGE = "/Users/dev/.octoboard/composer/s-web-2/paste-1.png";

const QUEUE: QueuedMessage[] = [
  queuedMessage({ id: "q-1", text: "Once the lockfile is regenerated, run the whole test suite and list anything that fails with the error it gives." }),
  queuedMessage({ id: "q-2", text: "Then open a draft pull request with a summary of the version bumps.", mode: "manual", files: [UPGRADE_NOTES], images: [PASTED_IMAGE] }),
  queuedMessage({ id: "q-3", text: "/compact keep the upgrade plan", command: true }),
];

const preferences = { sessionComposer: true, panelStacks: { project: { open: [], shares: {} } }, sidebarConsole: console_.id, sidebarFocus: `project:${web.id}` } satisfies Scenario["preferences"];
const MANY_FILES = [
  "login-error.png", "upgrade-notes.md", "package-lock.json", "server-config.yaml", "a-very-long-file-name-for-the-release-checklist-2026.md",
  "screenshot-2.png", "routes.ts", "schema.sql", "README.md", "diagram.png", "changelog.txt", "build.log", "tsconfig.json", "notes.md", "error-trace.txt",
];
const openIdle = (ui: Ui) => ui.press(ui.session(IDLE_TITLE));
const base = { group: GROUP, category: "normal", preferences } satisfies Partial<Scenario>;

export const composerScenarios: Scenario[] = [
  {
    ...base,
    id: "composer-empty",
    title: "Message composer, nothing queued",
    description: "With the message composer switched on in Settings, an idle session's conversation view has the composer below it: an empty editor with its placeholder, and under it one toolbar row: the paperclip that attaches files alone at the left, the When to send selector (a plain text button, no field frame) on Send now at the right and Send, disabled while there is nothing to send, after it. Hover Send for its Enter key cap (⌘ Enter or Ctrl Enter once the send key is changed in Settings). The editor's top edge is a handle: hover it for the resize cursor and the accent line lying over the composer's border, drag it to change the editor's height, or double-click it to restore the default. The conversation view above still takes typing.",
    state: stateWith([]),
    steps: [openIdle],
  },
  {
    ...base,
    id: "composer-queue",
    title: "Message composer with the queue list open",
    description: "The session sends new messages once its agent is idle, so the selector reads When idle and the button Add to queue. The button before the send-mode selector counts the queued messages and opens the list above the toolbar. The list shows the messages in queue order: a message waiting for the agent to be idle, a manual one carrying a file and an image (the paperclip and 2 files), and a slash command shown monospace with its Command badge. Each row has its drag handle (drag a row to reorder; it lifts opaque, with a shadow), Send now, Withdraw and a menu (Edit, the two modes, Transfer to, Move earlier and Move later), the handle, the first line of text and the buttons on one centre line. Edit is offered because the composer is on in this window. The editor below holds a half-written message, which stays when you switch to another session and back.",
    state: stateWith(QUEUE, { send_mode: "when_idle" }),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Also check whether the lint rules changed between the two versions"), (ui) => ui.press(ui.t("queue.count", { count: 3 }))],
  },
  {
    ...base,
    id: "composer-queue-transfer",
    title: "Queued message's Transfer to submenu",
    description: "The first message's menu in the queue popover is open on its Transfer to submenu (between the mode items and Move earlier, set apart by a separator on each side). It is one list, newest first, with no headings: the other sessions of Website, each with its agent's mark. This session itself, an archived session of the project, and the sessions of the console and of Search API are not listed, since a message goes only to a session of its own project. A title longer than the item fades out where it is clipped.",
    state: snapshotState({
      consoles: [console_],
      projects: [web, api],
      sessions: [
        ...SAMPLE.sessions,
        sessionOf("s-hub-2", console_.id, undefined, "Review the release notes", "working", { agent: "codex", started_at: minutesAgo(5) }),
        sessionOf("s-web-3", console_.id, web.id, "Add the dark mode tokens", "waiting_user", { agent: "codex", started_at: minutesAgo(20) }),
        sessionOf("s-web-4", console_.id, web.id, "Rework the whole onboarding flow so that a new visitor reaches the first project in two steps", "interrupted", { started_at: minutesAgo(120) }),
        sessionOf("s-web-6", console_.id, web.id, "Check the image sizes", "idle", { agent: "grok", started_at: minutesAgo(180) }),
        sessionOf("s-web-5", console_.id, web.id, "Port the CSV reader", "archived"),
      ],
      messageQueues: { "s-web-2": QUEUE },
    }),
    steps: [openIdle, (ui) => ui.press(ui.t("queue.count", { count: 3 })), (ui) => ui.press(ui.t("queue.actions")), (ui) => ui.press(ui.t("queue.transfer"))],
  },
  {
    ...base,
    id: "composer-editing",
    title: "Message composer editing a queued message",
    description: "Edit, in a queued message's menu in the queue popover, moved its text and attachments into the editor and closed the popover. The reopened popover shows an Editing badge on the row and disables Edit and Send now. In the editor the field is named Queued message. Each attachment is an outlined tag in the toolbar, with a file or image icon, the file name and a remove button. Beside Cancel and Save, the When to send selector offers When idle and Manual, the modes the message can wait in once the edit ends (the row's own mode menu shows the same choices). Pressing a tag opens the attachment in the file viewer (upgrade-notes.md as a rendered Markdown document, the image as a picture), and closing the viewer returns focus to the tag. Cancel brings back what was being written before.",
    state: stateWith([QUEUE[1]!]),
    // What the daemon's host holds at the attachments' paths, which the viewer reads as it reads a terminal's path link.
    pathLinks: {
      [UPGRADE_NOTES]: { content: { text: "# Upgrade notes\n\n- Regenerate the lockfile first.\n- Run the whole test suite afterwards and list what fails.\n" } },
      [PASTED_IMAGE]: { content: { image: { mediaType: "image/png", data: IMAGES.before_png.data } } },
    },
    steps: [
      openIdle,
      (ui) => ui.press(ui.t("queue.count", { count: 1 })),
      (ui) => ui.press(ui.t("queue.actions")),
      (ui) => ui.pressMenuItem(ui.t("queue.edit")),
      // Edit closes the list; it is opened again for the row marked as being edited.
      (ui) => ui.press(ui.t("queue.count", { count: 1 })),
    ],
  },
  {
    ...base,
    id: "composer-no-process",
    title: "Message composer for a session with no process",
    description: "An interrupted session keeps its composer, with no note above the editor: hover Send for its tooltip, which says the session is not running, that queued messages wait until it is resumed and that sending now resumes it. The toolbar's queue button counts the one waiting message. The terminal's own \"Not running\" bar offers Resume.",
    state: snapshotState({
      consoles: [console_],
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
    title: "Message composer with dropped files being attached",
    description: "A screenshot was dropped on the composer and the daemon has not taken it yet. Its tag next to the paperclip shows a small spinner in place of the image icon, alongside the file name and remove button. The conversation view shows its upload notice with a Cancel button, and the editor stays usable.",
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
    title: "Message composer with more attachments than the toolbar holds",
    description: "Fifteen files are attached: the tags stay in the toolbar's one row right of the paperclip, which scrolls sideways, faded at the edge that overflows, while the selector and Send keep their place at the right; the longest name is cut short at the tag's maximum width, its full name on hover. At Phone (390px) the toolbar is still one row.",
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
    description: "Quote, chosen in the conversation view's menu with output selected, wrote the selection into the composer as a block quote, each line behind a > mark, instead of into the conversation view's input. The editor keeps its height and scrolls to hold it. Quote in the file viewer's text menu does the same.",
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
    description: "In the queue popover, a message being handed over shows a spinner in place of its Send now icon, while its second line still shows its mode like the others'. Its menu button is disabled (the menu does not open), its drag handle is dimmed and cannot be dragged, and its Withdraw stays available. One that delivery reported not taken came back as manual with a Not delivered badge, and one whose send now was refused keeps its mode with a Refused badge; each badge has a mark whose popover says why in the user's language, the daemon's own text under it.",
    state: stateWith([
      queuedMessage({ id: "q-sending", text: "Run the migration on the staging database.", state: "sending" }),
      queuedMessage({ id: "q-back", text: "Summarise what changed in the API since yesterday.", mode: "manual", failure: { kind: "not_delivered", code: "message_not_taken", params: { agent: "claude" }, message: "Claude Code did not take a message from Octoboard that was written while its turn ran" } }),
      queuedMessage({ id: "q-refused", text: "Ship it.", failure: { kind: "refused", code: "session_locked", params: { session: "s-web-2" }, message: "the session is locked" } }),
    ]),
    steps: [openIdle, (ui) => ui.press(ui.t("queue.count", { count: 3 }))],
  },
  {
    ...base,
    id: "composer-mention",
    title: "Message composer's @ picker",
    description: "Typing @ in the composer opens a list above the editor: under Files, the entries of the session's project directory, folders first; under Sessions, every other unarchived session, those of the same project first, then those of the same console, then those of other consoles, each with where it is. The first option is highlighted; the arrow keys move the highlight, Enter or Tab picks it and Escape closes the list, while focus stays in the editor. A picked file inserts its path relative to the project's root, a picked session @「title」(session id).",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Compare the server setup with @"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-mention-filtered",
    title: "Message composer's @ picker narrowed by what follows",
    description: "What follows the @ narrows the list: the files whose name contains it, found anywhere in the project, with the folders above them whose name contains it, and the sessions whose title contains it. A query with a / lists the entries of the folder it names instead (try @src/).",
    state: stateWith([]),
    steps: [openIdle, (ui) => ui.focus(ui.t("composer.label")), (ui) => ui.type("Ask about @se"), (ui) => ui.wait(300)],
  },
  {
    ...base,
    id: "composer-mention-files-loading",
    title: "Message composer's @ picker while the files are being looked for",
    description: "The project's files have not been listed yet: the Sessions list is there already, and in the Files' place a spinner stands before \"Searching project files\" on a line of its own.",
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
    description: "The project-wide file search failed: a red error glyph stands before \"Could not search project files\" in the Files' place, above the Sessions that still match what follows the @.",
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
    description: "A session with messages queued shows the compact line over the top of its conversation view even with the composer off in this window (the messages came from another window, say). View lists them, each with Send now, Withdraw, the drag handle and a menu of the two modes, Transfer to, and Move earlier and later, but no Edit, since there is no composer here to edit into.",
    preferences: { ...preferences, sessionComposer: false },
    state: stateWith(QUEUE.slice(0, 2)),
    steps: [openIdle, (ui) => ui.press(ui.t("queue.view.label", { count: 2 }))],
  },
];
