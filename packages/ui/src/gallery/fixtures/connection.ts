import type { Step } from "../../fixtures/interact";
import type { Scenario } from "../scenario";
import { consoleOf, failureTitle, projectOf, sessionOf, snapshotState, standingNoticeNotification, standingNoticeOf, switchingAccount } from "../../fixtures/builders";
import { droppedFilesParams, type DroppedFileEntry } from "../../errors/droppedFileEntries";
import { PROTOCOL_GENERATION } from "../../protocol";
import { staging, homeLab } from "./remoteDaemons";
import { sessionHolderLink } from "./liveChanges";
import { PATH_LINK_FIXTURE, TEMP_IMAGE_PATH } from "./pathLinkFiles";

const console_ = consoleOf("c-1", "Main");
const project = projectOf("p-1", console_.id, "Website");
const sessions = [
  sessionOf("s-console", console_.id, undefined, "Hub", "idle"),
  sessionOf("s-working", console_.id, project.id, "Fix the summary layout", "working"),
  sessionOf("s-interrupted", console_.id, project.id, "Interrupted by a restart", "interrupted"),
  sessionOf("s-archived", console_.id, project.id, "Archived and done", "archived"),
];
const connected = (connectionState: "open" | "reconnecting" | "closed") =>
  snapshotState({ consoles: [console_], projects: [project], sessions, connectionState });

// A session whose process a restarted daemon took over: its screen is rebuilt, so the daemon flags it (`screen_inexact`)
// until the process ends.
const recovered = sessionOf("s-recovered", console_.id, project.id, "Kept through a restart", "working", { screen_inexact: true });

// Sessions whose process still runs but the daemon cannot reach (`holder_link: "pending"`), whatever status it last stored.
const pending = sessionOf("s-pending", console_.id, project.id, "Kept running, out of reach", "working", { holder_link: "pending" });
const pendingWaiting = sessionOf("s-pending-waiting", console_.id, project.id, "Review the release notes", "waiting_user", { holder_link: "pending" });
const pendingRecovered = sessionOf("s-pending-recovered", console_.id, project.id, "Kept through a restart, out of reach", "working", {
  screen_inexact: true,
  holder_link: "pending",
});

/** The live changes of a session that is pending: the daemon finding its process again, and losing it once more. */
const holderLinkChanges = (session: string) => [
  sessionHolderLink("reach-process", "The daemon reaches the process again", session, "reachable"),
  sessionHolderLink("lose-process", "The daemon loses the process again", session, "pending"),
];

const starting = sessionOf("s-starting", console_.id, project.id, "Just created, still launching", "starting");

// The standing notices of a launch that runs without some of the app's additions (`Session.standing_notices`), one of each
// layout an entry of the banner's list takes; the newest is the one the terminal's banner shows. The enhanced launch could
// not be prepared for the reason the agent's own failure gives (a nested reason with its path and remedy), the resume went
// ahead on a record not found (a sentence alone), the account was last read as logged out (the account's own remedy under
// its sentence), and the newest is of a code this window has no words for, shown by the daemon's English text.
const ANTIGRAVITY_SETTINGS = "/Users/dev/.antigravity/settings.json";
const degradedNotices = [
  standingNoticeOf("launch_enhancements_unavailable", {
    agent: "Antigravity CLI",
    reason: `The Antigravity CLI file ${ANTIGRAVITY_SETTINGS} cannot be used.`,
    reason_code: "provider.antigravity.user_config_unusable",
    path: ANTIGRAVITY_SETTINGS,
  }, "The app's additions to Antigravity CLI could not be prepared, so it started as it does in a plain terminal.", 1_767_225_600_000),
  standingNoticeOf("conversation_record_not_found", { agent: "Antigravity CLI" }, "The conversation's record was not found; it was resumed anyway.", 1_767_225_601_000),
  standingNoticeOf("account_sign_in_unconfirmed", {
    agent: "Antigravity CLI",
    agent_id: "antigravity",
    account: "Work",
    config_dir: "/Users/dev/.antigravity-work",
  }, "Work (Antigravity CLI) was last read as logged out, so this session may not be logged in. If Antigravity CLI asks for a login, log in in the conversation view.", 1_767_225_602_000),
  standingNoticeOf("provider.antigravity.extensions_skipped", { agent: "Antigravity CLI" }, "Antigravity CLI skipped the extensions the app adds, so this session runs without them.", 1_767_225_603_000),
];
const degraded = sessionOf("s-degraded", console_.id, project.id, "Resume the parser rewrite", "idle", {
  agent: "antigravity",
  standing_notices: degradedNotices,
});

// A session whose launch left out one skill, for another of its name from another of the library's plugins.
const skippedSkill = sessionOf("s-skipped-skill", console_.id, project.id, "Add a changelog entry", "idle", {
  agent: "codex",
  standing_notices: [
    standingNoticeOf("items_skipped", { agent: "Codex", kind: "skill", count: "1" }, "This session runs without some of what it was to be given: commit (another given to the session has the name).", 1_767_225_600_000, [
      { kind: "skill", name: "commit", reason: "name_repeated", source: { place: "library", plugin: "team-skills" }, kept: { place: "library", plugin: "git-setup" } },
    ]),
  ],
});

// A session whose launch left out skills, an agent and a command, for several reasons and from several places, one with
// the agent's own words, and whose agents that could not be matched to a model run on their starter's: the two notices a
// launch raises for these, in the order the daemon raises them, so the second is the one the banner shows.
const skippedItems = sessionOf("s-skipped-items", console_.id, project.id, "Tidy the release scripts", "idle", {
  agent: "codex",
  standing_notices: [
    standingNoticeOf("agent_models_unmatched", { agent: "Codex", agents: "reviewer (opus), kit:security (claude-fable-5)" }, "Codex has no model matching the one these agents ask for: reviewer (opus), kit:security (claude-fable-5). They run on the model of the agent that starts them.", 1_767_225_600_000),
    standingNoticeOf("items_skipped", { agent: "Codex", kind: "mixed", count: "9" }, "This session runs without some of what it was to be given.", 1_767_225_601_000, [
      { kind: "skill", name: "release-notes", reason: "name_taken", source: { place: "library" } },
      { kind: "skill", name: "lint", reason: "name_repeated", source: { place: "library", plugin: "team-skills" }, kept: { place: "library", plugin: "code-quality" } },
      { kind: "skill", name: "deploy-preview", reason: "turned_off" },
      { kind: "skill", name: "a-skill-with-a-name-as-long-as-codex-refuses-it-so-that-it-wraps-in-the-list", reason: "not_accepted", detail: "invalid name: exceeds maximum length of 64 characters" },
      { kind: "skill", name: "changelog", reason: "runs_commands" },
      { kind: "skill", name: "guarded-deploy", reason: "own_hooks" },
      { kind: "skill", name: "team-notes", reason: "outside_project", source: { place: "project", agent: "Claude Code" } },
      { kind: "agent", name: "explorer", reason: "name_taken", source: { place: "user", agent: "Claude Code" } },
      { kind: "command", name: "web:release-check", reason: "runs_commands", source: { place: "user", agent: "Claude Code", plugin: "web" } },
    ]),
  ],
});

/** What the path link scenarios share: the sample output naming files, and which of them the fixture
 * daemon finds (and, for a file the viewer shows, where it reads it from). They are the desktop app's own window: only
 * there is a folder without a README a link, and the file manager and default application are offered. */
const PATH_LINK_SCENARIO = {
  ...PATH_LINK_FIXTURE,
  hostActions: true,
  state: connected("open"),
} satisfies Partial<Scenario>;

const LONG_NAME_MOV = "Quarterly-review-recording-and-supporting-documents-FINAL-v3-UnbrokenFileNameForLayout.mov";
/** What a drop of several files met: the window refused three before sending anything, and the daemon failed one, with the
 * failure it sends for a write it could not make (no code the window knows, so `internal_error`). */
const REFUSED_FILES: DroppedFileEntry[] = [
  { name: LONG_NAME_MOV, code: "dropped_file_too_large", params: { name: LONG_NAME_MOV, limit_mib: "100" }, message: "" },
  { name: "empty.log", code: "dropped_file_empty", params: { name: "empty.log" }, message: "" },
  { name: "build output", code: "dropped_file_folder", params: { name: "build output" }, message: "" },
  { name: "disk-image.iso", code: "internal_error", params: { detail: "No space left on device (os error 28)" }, message: "No space left on device (os error 28)" },
];

const STARTUP_AND_CONNECTION = "Startup and connection";
const TERMINAL = "Terminal";

/** Selects the session titled `title`, whose terminal the scenarios look at, then closes the drawer a pick leaves up
 * when the sidebar floats (at 768px and narrower a pick closes it), where it would cover the terminal's left side. */
const pickSessionTitled = (title: string): Step => async (ui) => {
  await ui.press(ui.session(title));
  await ui.closeDrawer();
};
const pickSession = pickSessionTitled("Fix the summary layout");

export const connectionScenarios: Scenario[] = [
  {
    id: "daemon-connecting",
    group: STARTUP_AND_CONNECTION,
    category: "normal",
    title: "Connecting, no snapshot yet",
    state: { connectionState: "connecting" },
  },
  {
    id: "daemon-other-generation",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "Daemon of another protocol generation",
    description: "The desktop app's main window keeps its frame while the local daemon cannot be used, whatever the connection had loaded before: the top bar, and a rail holding only the Remote devices button (the remote connections need no daemon), with the danger-toned screen in the content area and no sidebar or connection banner: the title, the line saying the window cannot read the daemon, the remedy for the desktop app (restart the app), then the report guidance sentence and under it the versions of the window (0.1.0) and the daemon (0.2.0). The primary action is Restart, as in the desktop app, with Report issue beside it. The Remote devices page opened from the rail is `remote-devices-offline`; a browser has no such frame: see the scenario after this one. The key-refused and failed-to-start screens stand in the same frame; the failed-to-start one has Restart too, and the key-refused one only Report issue.",
    updater: { currentVersion: "0.1.0" },
    desktopApp: true,
    remoteDaemons: { entries: [staging, homeLab] },
    state: snapshotState({ consoles: [console_], projects: [project], sessions, connectionState: "incompatible", daemon: { version: "0.2.0", generation: PROTOCOL_GENERATION + 1 } }),
  },
  {
    id: "daemon-other-generation-browser",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "Daemon of another protocol generation, in a browser, no hello",
    description: "The same screen as in a browser, which cannot restart or update: the primary action is Reload, with Report issue beside it, and the remedy line is the browser's (reload the page, then update Octoboard so that the page and the daemon are the same version). The window's version is unknown, and so is the daemon's, as for a daemon too old to send a hello.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions, connectionState: "incompatible", daemon: null }),
  },
  {
    id: "daemon-key-refused",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "Address whose key the daemon no longer accepts",
    description: "The whole window is the danger-toned screen, whatever the connection had loaded before, with no sidebar or connection banner: the title, the line saying its key has changed, and the remedy naming octoboardd address as inline code, then the report guidance sentence with Report issue. There is no other button, since reloading meets the same refusal. The address opened with no key at all has its own heading and line; that page is drawn outside the app and is not shown here.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions, connectionState: "keyRefused" }),
  },
  {
    id: "daemon-closed-before-snapshot",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "Never connected, attempts spent",
    description: "The banner with Try again over a window with nothing to show. A browser has no rail; the desktop app's window is the next scenario.",
    state: { connectionState: "closed" },
  },
  {
    id: "daemon-closed-before-snapshot-desktop",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "Never connected, attempts spent, in the desktop app",
    description: "The main window's frame with the rail holding only the Remote devices button, a line in the content area saying the daemon is not answering, and the banner with Try again along the bottom. The other waiting state, still connecting, differs only in its line and has no banner.",
    desktopApp: true,
    remoteDaemons: { entries: [staging, homeLab] },
    state: { connectionState: "closed" },
  },
  {
    id: "daemon-reconnecting",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "Reconnecting",
    description: "The connection banner along the bottom over the last known state shows a spinner in the banner's text colour, with no Try again while the automatic attempts last. A remote device's window offers Try again here too: see `remote-window-reconnecting`.",
    state: connected("reconnecting"),
    steps: [pickSession],
  },
  {
    id: "daemon-lost",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "Reconnect budget spent",
    description: "The banner offers Try again.",
    state: connected("closed"),
    steps: [pickSession],
  },
  {
    id: "daemon-exited",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "The daemon exited by itself",
    description: "The error alert dialog, titled \"The daemon exited unexpectedly\", says the daemon runs your sessions and terminals and Octoboard cannot work without it, and to restart the app to continue; the shell's own text is behind Error details, closed. The footer holds Report issue (with its guidance, as for any unexpected failure) and the primary Restart button, with no OK: the close button acknowledges. The window behind is dimmed, with the connection banner of the lost daemon.",
    state: connected("closed"),
    daemonExited: "the daemon process exited with status 101",
    steps: [pickSession],
  },
  {
    id: "daemon-lost-behind-dialog",
    group: STARTUP_AND_CONNECTION,
    category: "exceptional",
    title: "Reconnect budget spent with a dialog open",
    description: "Try again has keyboard focus while the file viewer stays open. F6 moves between the viewer and the banner. Enter retries without dismissing the viewer, and so does a pointer press on Try again. After returning, Tab stays inside the viewer and Escape still closes it. Narrow the window: the viewer ends above the banner with its bottom edge and rounded corners visible.",
    state: connected("open"),
    steps: [
      pickSession,
      (ui) => ui.showPanel("files"),
      (ui) => ui.wait(400),
      (ui) => ui.press("src"),
      (ui) => ui.press("main.ts"),
      (ui) => ui.wait(600),
      (ui) => ui.dropConnection(),
      (ui) => ui.key("F6"),
    ],
  },
  {
    id: "terminal-edit-menu",
    group: TERMINAL,
    category: "normal",
    title: "Terminal edit menu without a selection",
    description: "The right-click menu offers Copy, Paste, Quote and Select all, with Copy and Quote disabled and no hint under either, since nothing is selected and the program does not report the mouse. Paste uses a private sample clipboard containing echo hello, and copying updates only that clipboard.",
    clipboard: { text: "echo hello" },
    state: connected("open"),
    steps: [pickSession, (ui) => ui.terminalContextMenu()],
  },
  {
    id: "terminal-edit-menu-mouse-reporting",
    group: TERMINAL,
    category: "normal",
    title: "Terminal edit menu while the program reports the mouse",
    description: "Copy is disabled with nothing selected and nothing the program copied; since a plain drag goes to the program, a hint under Copy says how to select instead (Option-drag on macOS, Shift-drag elsewhere).",
    terminal: "mouse",
    clipboard: { text: "echo hello" },
    state: connected("open"),
    // The menu reads the mouse mode when it opens, and the program turns it on after its first output.
    steps: [pickSession, (ui) => ui.terminalMouseReporting(), (ui) => ui.terminalContextMenu()],
  },
  {
    id: "terminal-edit-menu-selected",
    group: TERMINAL,
    category: "normal",
    title: "Terminal edit menu with selected output",
    description: "Selected terminal output stays highlighted while the menu is open, and Copy is enabled above Paste, Quote and Select all. Quote, with the quote-mark icon between Paste and Select all, is enabled too: the session is an agent that can take it into its input. Copy and Paste share the private sample clipboard.",
    clipboard: { text: "echo hello" },
    state: connected("open"),
    steps: [
      pickSession,
      (ui) => ui.terminalContextMenu(),
      (ui) => ui.press(ui.t("terminal.selectAll")),
      (ui) => ui.terminalContextMenu(),
    ],
  },
  {
    id: "terminal-edit-menu-no-clipboard",
    group: TERMINAL,
    category: "normal",
    title: "Terminal edit menu with Paste and Quote unavailable",
    description: "With output selected, Copy is enabled while Paste and Quote are each disabled with a reason under their names: \"Clipboard unavailable\" for Paste, since only reading the clipboard needs the platform's clipboard, and \"Program not accepting pasted lines\" for Quote, since the full-screen program has not turned on bracketed paste and a quote's line breaks would send it line by line.",
    clipboard: "unavailable",
    terminal: "fullscreen",
    state: connected("open"),
    steps: [
      pickSession,
      (ui) => ui.terminalContextMenu(),
      (ui) => ui.press(ui.t("terminal.selectAll")),
      (ui) => ui.terminalContextMenu(),
    ],
  },
  {
    id: "terminal-edit-menu-path-link",
    group: TERMINAL,
    category: "normal",
    title: "Terminal edit menu over a file path",
    description: "The right-click was made on src/summary/Summary.tsx:42:7, so the menu starts with Open in, set apart by a separator from the plain menu below it: Copy, Paste, Quote and Select all. Its submenu is open, with File manager (folder icon) and Default application (external-link icon). Right-click anywhere else in the output and Open in is not there. Choosing either acts on the host, which the gallery cannot show.",
    ...PATH_LINK_SCENARIO,
    clipboard: { text: "echo hello" },
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.terminalContextMenu("src/summary/Summary.tsx:42:7"), (ui) => ui.press(ui.t("common.openIn"))],
  },
  {
    id: "terminal-edit-menu-path-link-folder",
    group: TERMINAL,
    category: "normal",
    title: "Terminal edit menu over a folder path",
    description: "The right-click was made on docs/plans/summary-layout, a folder, so Open in holds File manager alone: there is no Default application for a folder. The rest of the menu is as over a file.",
    ...PATH_LINK_SCENARIO,
    clipboard: { text: "echo hello" },
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.terminalContextMenu("docs/plans/summary-layout"), (ui) => ui.press(ui.t("common.openIn"))],
  },
  {
    id: "terminal-edit-menu-path-link-launchable",
    group: TERMINAL,
    category: "normal",
    title: "Terminal edit menu over a program the system could launch",
    description: "The right-click was made on bin/helper, a built program, so Open in holds File manager alone: Default application is left out for a file the system could run rather than show, not shown disabled.",
    ...PATH_LINK_SCENARIO,
    clipboard: { text: "echo hello" },
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.terminalContextMenu("bin/helper"), (ui) => ui.press(ui.t("common.openIn"))],
  },
  {
    id: "terminal-native-session",
    group: TERMINAL,
    category: "normal",
    title: "A project session's conversation view, the agent's own CLI",
    description: "The session's conversation view is the agent's own command-line interface, drawn as it runs in a terminal: Claude Code's welcome box with the project folder, one exchange in which the agent reads the project's CLAUDE.md, and the empty prompt box with the shortcuts hint under it. The other terminal scenarios draw the scrolling sample output; this one is a quiet, settled CLI screen with no panel open.",
    terminal: "native",
    preferences: { panelStacks: { project: { open: [], shares: {} }, report: { open: [], shares: {} } } },
    state: snapshotState({
      consoles: [console_],
      projects: [project],
      sessions: [sessionOf("s-native", console_.id, project.id, "Project setup", "idle")],
    }),
    steps: [(ui) => ui.press(ui.session("Project setup"))],
  },
  {
    id: "terminal-cursor-selection",
    group: TERMINAL,
    category: "normal",
    title: "Block cursor beside reversed text",
    description: "Only the first two Chinese characters are reversed. The focused terminal's gray block cursor covers the third character, whose glyph stays black, so the cursor is distinct from the reversed text. Switch themes to compare both backgrounds; click a control outside the terminal to see the inactive cursor outline, then click the terminal to restore its block. The program requests a steady block so the comparison stays visible.",
    terminal: "cursor-selection",
    preferences: { panelStacks: { project: { open: [], shares: {} }, report: { open: [], shares: {} } } },
    state: snapshotState({ consoles: [console_], projects: [project], sessions: sessions.map((session) => session.id === "s-working" ? { ...session, agent: "codex" as const } : session) }),
    steps: [pickSession, (ui) => ui.focusTerminal()],
  },
  {
    id: "terminal-file-drop-target",
    group: TERMINAL,
    category: "normal",
    title: "A file dragged over the terminal",
    description: "A file is held over the session's conversation view, as when it is dragged in from the system's file manager: the whole conversation view takes a soft accent tint under an accent ring inset at its edge, which marks it as taking the drop. The tint lies over the output and the cursor without moving them, and the ring with the tint tells the drop target from the keyboard focus ring, which is the ring alone.",
    state: connected("open"),
    steps: [pickSession, (ui) => ui.dragFileOverTerminal()],
  },
  {
    id: "terminal-file-drop-uploading",
    group: TERMINAL,
    category: "normal",
    title: "Dropped files uploading",
    description: "Three files were dropped on the session's conversation view and the first, 4 MiB with a long unbroken name, is half uploaded: a single notice line sits at the top of the conversation view with a progress ring about half full, \"Uploading 1 of 3:\", the file name in monospace and a small Cancel at the end. The name stays on the line and fades at its edge where it does not fit, with its full name in a tooltip on hover; narrow the window to see it fade sooner. F6 reaches Cancel.",
    attachmentUpload: { answeredParts: 2 },
    state: connected("open"),
    steps: [
      pickSession,
      (ui) => ui.dropFilesOnTerminal([
        { name: "Quarterly-review-recording-and-supporting-documents-FINAL-v3-UnbrokenFileNameForLayout.zip", bytes: 4 * 1024 * 1024 },
        { name: "notes.txt" },
        { name: "budget.csv" },
      ]),
    ],
  },
  {
    id: "terminal-standing-notice",
    group: TERMINAL,
    category: "normal",
    title: "A standing notice over the terminal",
    description: "The daemon has told the window that Claude Code has not reported through its hooks (a standing notice), so a warning bar floats at the top of the terminal instead of a toast: the warning triangle, the notice's sentence on one line and an × that dismisses it in this window only. There is no Details button, since the notice has nothing to add to its sentence. The sentence fades where it does not fit, with the whole of it in a tooltip on hover; narrow the window, or choose Arabic, to see it fade and mirror. F6 reaches the ×, just before the terminal.",
    notifications: [standingNoticeNotification("s-working", "hooks_not_received", { agent: "Claude Code" }, "Claude Code has not reported through its hooks, so the session runs as it would in a plain terminal: its status comes from what the program itself shows.")],
    state: connected("open"),
    steps: [pickSession],
  },
  {
    id: "terminal-standing-notice-details",
    group: TERMINAL,
    category: "normal",
    title: "A standing notice with its Details open",
    description: "A message from the app waits on the session's input box because Claude Code did not confirm saving the draft there (the draft protection's waiting state), so the warning bar says so on one line and, unlike a notice that has nothing to add, has a Details button before the ×; it has been pressed. Its popover holds the summary, then what to do (send or clear the draft) and, last, when the notice goes away. The other waiting states of the draft protection, a message waiting on an input box that cannot be read, a draft restore not confirmed and typing held back, stand in the same bar and popover with their own wording.",
    notifications: [standingNoticeNotification("s-working", "draft_save_unconfirmed", { agent: "Claude Code" }, "A message from the app is waiting because Claude Code did not confirm saving the draft in this session's input box. If Claude Code saved the draft after all, it puts the draft back once a prompt is sent in this session, and this notice goes away. The message waits until the input box is empty. Send or clear the draft, or the app will clear it shortly and show what it held.")],
    state: connected("open"),
    steps: [pickSession, (ui) => ui.press(ui.t("error.details"))],
  },
  {
    id: "terminal-standing-notice-skipped-one",
    group: TERMINAL,
    category: "normal",
    title: "One skill left out for a repeated name, with Details open",
    description: "Codex's launch left out one skill because another in the session has its name. The bar says \"1 skill was left out of this session.\" and Details has been pressed. The popover holds that sentence, then the name commit with its Skill badge, why only one of the two can be used, \"In use\" naming the git-setup plugin of Octoboard extensions, \"Left out\" naming the team-skills plugin, and how to switch to the one left out. Judge whether someone who has not met the notice can tell from it what happened and what to do.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions: [...sessions, skippedSkill] }),
    steps: [pickSessionTitled("Add a changelog entry"), (ui) => ui.press(ui.t("error.details"))],
  },
  {
    id: "terminal-standing-notices-list",
    group: TERMINAL,
    category: "normal",
    title: "Several standing notices, listed",
    description: "Four standing notices stand on the session, so the bar's button reads All notices, and it has been pressed: the list opens under it, newest first, each entry laid out as its notice needs. The newest is of a code this window has no words for, shown by the daemon's English text alone; then an account read as logged out, its sentence followed by the account's own advice on what to do; then the resume that went ahead on a record not found, a sentence alone; last the launch whose additions could not be prepared, with the agent's own failure as its reason (the file's path set as code) and that failure's remedy under it. The bar itself shows the newest notice's sentence.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions: [...sessions, degraded] }),
    steps: [pickSessionTitled("Resume the parser rewrite"), (ui) => ui.press(ui.t("terminal.standingNotice.all"))],
  },
  {
    id: "terminal-standing-notice-skipped",
    group: TERMINAL,
    category: "normal",
    title: "Standing notices of items left out and of agent models not matched",
    description: "Codex's launch left out some of the skills, agents and commands the session was to have, and could not match the model two agents ask for. The bar shows the newer notice's summary, \"9 skills, agents or commands were left out of this session.\"; All notices has been pressed. In the list, newest first: that summary and each item's name as plain text with its kind in a bordered badge (Skill, Agent or Command) and the reason under it in grey, one of them with a long name that wraps and Codex's own words in a diagnostic block. Where an item comes from stands under its reason as a From line (Octoboard extensions, the Claude Code project or user configuration, a plugin) on the items that tell it, the others having none; lint, left out for its name, has In use and Left out lines and how to switch instead. Then \"Some agents run on the model of the agent that starts them.\" with the two agents named and the reason under it. The list is long, so it scrolls inside the popover with a fade; choose a short Height to check that its end can still be reached. The × dismisses the notice the bar shows, in this window only; the other then takes its place with a Details button instead of All notices.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions: [...sessions, skippedItems] }),
    steps: [pickSessionTitled("Tidy the release scripts"), (ui) => ui.press(ui.t("terminal.standingNotice.all"))],
  },
  {
    id: "terminal-standing-notice-beside-uploads",
    group: TERMINAL,
    category: "normal",
    title: "A standing notice above dropped files uploading",
    description: "The session has a standing notice and files dropped on its terminal are uploading, so the two bars share the top of the terminal: the notice's warning bar first, the upload's progress line under it, each as wide as it needs and centred. F6 visits the notice's × (it has no Details button), then Cancel, before the terminal.",
    attachmentUpload: { answeredParts: 2 },
    notifications: [standingNoticeNotification("s-working", "hooks_not_received", { agent: "Claude Code" }, "Claude Code has not reported through its hooks, so the session runs as it would in a plain terminal: its status comes from what the program itself shows.")],
    state: connected("open"),
    steps: [
      pickSession,
      (ui) => ui.dropFilesOnTerminal([{ name: "Quarterly-review.zip", bytes: 4 * 1024 * 1024 }, { name: "notes.txt" }]),
    ],
  },
  {
    id: "terminal-fullscreen-links",
    group: TERMINAL,
    category: "normal",
    title: "Links in a full-screen terminal response",
    description: "The localhost address and the labelled \"layout notes\" hyperlink are in the accent text colour without hovering, even inside muted output, while the prose around them stays muted. Clicking opens their addresses.",
    terminal: "fullscreen",
    preferences: { panelStacks: { project: { open: [], shares: {} }, report: { open: [], shares: {} } } },
    state: connected("open"),
    steps: [pickSession, (ui) => ui.wait(400)],
  },
  {
    id: "terminal-link-tooltip",
    group: TERMINAL,
    category: "normal",
    title: "Hovering a terminal hyperlink",
    description: "The pointer is on the \"layout notes\" hyperlink: a tooltip names the link's real address, which its text does not say, and the address reads left to right in Arabic too.",
    state: connected("open"),
    steps: [pickSession, (ui) => ui.hoverTerminalLink("layout notes")],
  },
  {
    id: "terminal-status-touch-popover",
    group: TERMINAL,
    category: "normal",
    title: "Tapping the top bar's status glyph",
    description: "The glyph at the end of the top bar's breadcrumb has been tapped with a finger, so its text, Working, stays open in a popover drawn like the tooltip, above it and with no tooltip on top of it; unlike the tooltip, it stays until Escape or an outside tap.",
    state: connected("open"),
    steps: [pickSession, (ui) => ui.tapTopBarStatus()],
  },
  {
    id: "terminal-recovered-display",
    group: TERMINAL,
    category: "normal",
    title: "Session whose terminal display was recovered",
    description:
      "The selected session's process was taken over by a restarted daemon, so its screen was rebuilt and the daemon flags it: a note mark sits in the top bar right after the session's title, before its status glyph, and is no part of the status. Hover it, focus it with the keyboard or tap it to read what it says. Choose Phone (390px) or a narrow window to see a long breadcrumb fade out before the mark while the mark and the glyph stay whole, and RTL to see the order mirrored.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions: [...sessions, recovered] }),
    steps: [pickSessionTitled(recovered.title)],
  },
  {
    id: "terminal-broken-url-hover",
    group: TERMINAL,
    category: "normal",
    title: "Hovering a URL the program broke across rows",
    description: "The pointer is on the last row of an address the program broke at the right edge, so the first piece fills the row: the whole address, on every row it spans, is underlined, and clicking opens the full address. The window's width decides where it breaks.",
    state: connected("open"),
    steps: [pickSession, (ui) => ui.hoverTerminalUrl("lang=zh-Hans")],
  },
  {
    id: "terminal-broken-url-short-hover",
    group: TERMINAL,
    category: "normal",
    title: "Hovering a URL broken short of the right edge",
    description: "The pointer is on the last row of the address that stops short of the right edge, so blank cells remain after its first piece. The address above it still fills its row. The link colour covers only the address text, not those blank cells. The underline runs across every row this address spans: on the first row it continues through the blank cells to the right edge, and on the last row it includes the indent and stops at the end of the address. Clicking opens the full address.",
    state: connected("open"),
    steps: [pickSession, (ui) => ui.hoverTerminalUrl("account&theme=light")],
  },
  {
    id: "terminal-path-links",
    group: TERMINAL,
    category: "normal",
    title: "File paths in terminal output",
    description:
      "The paths the daemon finds are in the same accent text colour as the address on the last line, without hovering: the one in Read(...), the absolute project path, src/summary/Summary.tsx:42:7, docs/summary-notes.md:13, the side worktree's src/ui.ts:7, bin/helper, the folder docs/plans/summary-layout, the temp-folder path and the one after @, where the colour starts at src, not at the @. " +
      "The closing parenthesis, the full stop after :42:7, the commas after :13 and after the temp path and the semicolon after the @ mention stay in the output's own colour. " +
      "Three paths stay plain: src/summary/Draft.ts, which does not exist, src/shared/index.ts, which the daemon answers none for as it would one that more than one of the project's folders holds, and app/[id]/page.tsx, a route that is not looked up at all. " +
      "The pointer is on src/summary/Summary.tsx:42:7, which is underlined from its first character to the 7, not the full stop.",
    ...PATH_LINK_SCENARIO,
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.hoverTerminalUrl("src/summary/Summary.tsx:42:7")],
  },
  {
    id: "terminal-path-link-code",
    group: TERMINAL,
    category: "normal",
    title: "A path with a line opens its code file in the viewer",
    description:
      "Clicking src/summary/Summary.tsx:42:7 opened Summary.tsx in the file viewer over the window, with the terminal left as it was behind it: line 42 is marked and scrolled into view, and the column is ignored. " +
      "There are no Previous and Next buttons. At the far end of the header row, after the copy and wrap buttons, are File manager and Default application. A Markdown file opens in its source view the same way, and so does a file that exists only in a side worktree.",
    ...PATH_LINK_SCENARIO,
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink("src/summary/Summary.tsx:42:7")],
  },
  {
    id: "terminal-path-link-directory",
    group: TERMINAL,
    category: "normal",
    title: "A folder with a README opens the README in the viewer",
    description:
      "Clicking docs/plans/summary-layout, a folder, opened its README.md in the file viewer rather than the file manager: the plan's heading and milestones, rendered as a document. " +
      "Clicking the same link with Command (Control off macOS) held opens the folder on the host instead, which the gallery cannot show.",
    ...PATH_LINK_SCENARIO,
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink("docs/plans/summary-layout")],
  },
  {
    id: "terminal-path-link-launchable",
    group: TERMINAL,
    category: "normal",
    title: "A program a click could launch opens in the viewer, not on the host",
    description:
      "Clicking bin/helper, a built program of no type the viewer can show, opened the viewer on it all the same, with a \"This file cannot be displayed\" panel and its size in place of any content. " +
      "The panel has no Open in default application button, and the header ends with File manager alone, with no Default application: a file the system could run is never offered to the default application. " +
      "Nothing is launched on the host and no other window opens.",
    ...PATH_LINK_SCENARIO,
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink("bin/helper")],
  },
  {
    id: "terminal-path-link-temp-file",
    group: TERMINAL,
    category: "normal",
    title: "A file in a temporary folder opens in the viewer",
    description:
      "Clicking /private/tmp/octoboard/scratchpad/icon/sheet3.png, a screenshot the agent wrote outside the project, opened it in the file viewer over the window, drawn as an image, rather than launching it in an application. " +
      "The header shows the path on the host, in full, with the file's size, and ends with File manager and Default application, which act on that path.",
    ...PATH_LINK_SCENARIO,
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink(TEMP_IMAGE_PATH)],
  },
  {
    id: "terminal-starting",
    group: TERMINAL,
    category: "normal",
    title: "Terminal of a session still starting",
    description: "The selected session's agent is still being launched: the terminal is covered by a grey spinner and \"Starting session…\", with no Reconnect button. Its sidebar row shows the grey spinner.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions: [...sessions, starting] }),
    steps: [pickSessionTitled(starting.title)],
  },
  {
    id: "terminal-switching-account",
    group: TERMINAL,
    category: "normal",
    title: "Terminal of a session switching its account",
    description: "The selected session's account switch is running, as the daemon reports it: its process is down meanwhile, so the session reads interrupted, yet the terminal is covered by a grey spinner and \"Switching account\" and takes no input, with no \"Not running\" bar or Resume offered. In the sidebar row and the title bar's breadcrumb the interrupted pause sign gives way to the grey spinner, whose tooltip reads \"Switching account\"; Hub, in the same batch, shows it too.",
    state: switchingAccount(
      snapshotState({
        consoles: [console_],
        projects: [project],
        sessions: sessions.map((session) => (session.id === "s-console" ? { ...session, status: "interrupted" as const } : session)),
      }),
      ["s-interrupted", "s-console"],
    ),
    steps: [pickSessionTitled("Interrupted by a restart")],
  },
  {
    id: "terminal-path-link-removed",
    group: TERMINAL,
    category: "exceptional",
    title: "A project folder removed since the link was drawn",
    description:
      "Clicking docs/plans/summary-layout, a folder the daemon found when the output was drawn but which is gone now, opened the error alert instead of the file manager, titled \"Could not open the path\" and saying docs/plans/summary-layout does not exist any more. " +
      "Its remedy says it may have been moved, renamed or deleted, and to find it in the project's files and try again from there; it does not offer Browse. A folder refused for being in more than one worktree, or one others can change, uses the same alert with its own sentence and remedy. A file of the project that is gone opens in the viewer, which says so in its own pane.",
    ...PATH_LINK_SCENARIO,
    pathLinks: { ...PATH_LINK_SCENARIO.pathLinks, "/Users/dev/code/website/docs/plans/summary-layout": { kind: "directory", gone: true } },
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink("docs/plans/summary-layout")],
  },
  {
    id: "terminal-path-link-removed-outside",
    group: TERMINAL,
    category: "exceptional",
    title: "A temporary file removed since the link was drawn",
    description:
      "Clicking /private/tmp/octoboard/scratchpad/icon/sheet3.png, a temporary file the daemon found when the output was drawn but which is gone now, opened the file viewer with the empty-state failure in place of the file: a danger glyph, the heading and the sentence that the path does not exist any more, without repeating the path the header names. No alert is raised. " +
      "There is no remedy line: unlike a project path, there are no project files to find it in. A path that is neither a file nor a folder reads alike.",
    ...PATH_LINK_SCENARIO,
    pathLinks: { ...PATH_LINK_SCENARIO.pathLinks, [TEMP_IMAGE_PATH]: { kind: "file", gone: true } },
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink(TEMP_IMAGE_PATH)],
  },
  {
    id: "terminal-path-link-refused-unreadable",
    group: TERMINAL,
    category: "exceptional",
    title: "A temporary file that could not be read",
    description:
      "Clicking /private/tmp/octoboard/scratchpad/icon/sheet3.png, which was a file when the output was drawn but which the system fails to look at now, opened the file viewer with the empty-state failure in place of the file, saying it could not be read, so it is not opened, with the system's own text, Input/output error (os error 5), on a surface of its own under the sentence. No alert is raised, and there is no remedy line.",
    ...PATH_LINK_SCENARIO,
    pathLinks: { ...PATH_LINK_SCENARIO.pathLinks, [TEMP_IMAGE_PATH]: { kind: "file", refused: "unreadable", detail: "Input/output error (os error 5)" } },
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink(TEMP_IMAGE_PATH)],
  },
  {
    id: "terminal-file-drop-refused",
    group: TERMINAL,
    category: "exceptional",
    title: "Several dropped files refused",
    description: "An alert for a drop in which several files were refused, titled \"Could not attach the files\", with the session and its project as chips above it. The lead sentence, \"These files were not attached, each for its own reason:\", introduces a bulleted list, one row to a file: the window's own refusals say why in a sentence that names the file, and the file the daemon failed has its name as a monospace chip, then says it could not be attached and why. The long unbroken name wraps inside its row. OK is the only button.",
    state: connected("open"),
    notifications: [{
      kind: "raised",
      title: failureTitle("terminal.dropFilesFailedTitle"),
      code: "dropped_files_refused",
      params: droppedFilesParams(REFUSED_FILES),
      message: "",
      session: "s-working",
    }],
  },
  {
    id: "terminal-reconnecting",
    group: TERMINAL,
    category: "exceptional",
    title: "Terminal reconnecting",
    description: "The session is live but its terminal socket never connects: after the first failed attempt the terminal stays covered by a grey spinner and \"Reconnecting the terminal…\".",
    terminal: "refuse",
    state: connected("open"),
    steps: [pickSession, (ui) => ui.wait(1500)],
  },
  {
    id: "terminal-disconnected",
    group: TERMINAL,
    category: "exceptional",
    title: "Terminal disconnected",
    description: "The automatic attempts are spent: the terminal is covered by an unplugged icon, \"Terminal disconnected\" and a centred Reconnect button, reachable with F6. Pressing it reconnects and puts focus on the terminal.",
    terminal: "refuse",
    terminalRetriesImmediate: true,
    state: connected("open"),
    steps: [pickSession, (ui) => ui.wait(2000)],
  },
  {
    id: "terminal-holder-pending",
    group: TERMINAL,
    category: "exceptional",
    title: "Session whose process cannot be reached",
    description:
      "The selected session's process is still running but the daemon cannot reach it, so its terminal is covered by a grey spinner, \"Reconnecting to the session…\", and a line saying input is unavailable until the connection returns and that reconnection is automatic; there is no button and no way to type. In the top bar's breadcrumb and in the sidebar rows, the status glyph is the grey spinner, named Reconnecting in its tooltip, in place of the stored status (Working here, Waiting for you on the other pending row, which is not selected); with reduced motion the spinner holds still. \"The daemon reaches the process again\" among the \"Live changes\" buttons clears the cover: the terminal connects and draws, and the glyph returns to the stored status, with focus not pulled from where it was. \"The daemon loses the process again\" covers it once more, now over the output already drawn, which is no longer shown as live.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions: [...sessions, pending, pendingWaiting] }),
    steps: [pickSessionTitled(pending.title)],
    liveChanges: holderLinkChanges(pending.id),
  },
  {
    id: "terminal-holder-pending-recovered-display",
    group: TERMINAL,
    category: "exceptional",
    title: "Session out of reach whose display was also recovered",
    description:
      "Both flags are on the selected session: the note mark of a rebuilt display sits in the top bar right after the session's title, as in the recovered-display scenario, and the status glyph after it is the grey spinner of Reconnecting. The two say different things and stay side by side; the terminal has the one cover. \"The daemon reaches the process again\" clears the cover and the spinner while the note stays, and \"The daemon loses the process again\" brings them back.",
    state: snapshotState({ consoles: [console_], projects: [project], sessions: [...sessions, pendingRecovered] }),
    steps: [pickSessionTitled(pendingRecovered.title)],
    liveChanges: holderLinkChanges(pendingRecovered.id),
  },
];
