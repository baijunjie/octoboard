import type { FixtureError } from "../../fixtures/sampleFiles";
import type { Preferences } from "../../fixtures/preferences";
import type { Ui, Step } from "../../fixtures/interact";
import { formatFileSize } from "../../format/fileSize";
import type { ProcessTree } from "../../protocol";
import type { Scenario } from "../scenario";
import { SAMPLE, consoleOf, keptOf, leftoverOf, processTreeOf, projectOf, sessionOf, snapshotState } from "../../fixtures/builders";

const { console: console_, web } = SAMPLE;
const GROUP = "Processes";

const preview = sessionOf("s-proc-preview", console_.id, web.id, "Serve the preview", "idle");
const summary = sessionOf("s-proc-summary", console_.id, web.id, "Fix the summary layout", "working");
const state = snapshotState({ consoles: [console_], projects: [web], sessions: [preview, summary] });
const longPreview = { ...preview, title: "Serve the website preview while reviewing the selected session filter spacing" };

const WEBSITE = "/Users/dev/code/website";
const VITE = `node ${WEBSITE}/node_modules/.bin/vite --host 0.0.0.0 --port 5173 --config ${WEBSITE}/vite.config.ts --mode development --clearScreen false --logLevel info`;

const panelPreferences: Preferences = { panelStacks: { project: { open: [], shares: {} }, report: { open: [], shares: {} } } };
const openSession: Step[] = [
  (ui) => ui.press(ui.session(preview.title)),
  (ui) => ui.press(ui.t("titleBar.processes.show")),
];
const openProject: Step[] = [
  (ui) => ui.press(ui.t("sidebar.project.actions", { name: web.name })),
  (ui) => ui.press(ui.t("sidebar.project.openPanel")),
  (ui) => ui.wait(300),
  (ui) => ui.press(ui.t("panel.processes.name")),
  (ui) => ui.wait(300),
];

// A session's trees, one of each kind a row has to draw: the long command with two ports and several processes, the
// newest one, a command the daemon could not read in a folder it could not read either, and a folder since deleted.
const sessionTrees = [
  processTreeOf("100:1", preview, VITE, 95, { process_count: 6, memory_bytes: 412_000_000, ports: [5173, 24678], http_ports: [5173] }),
  processTreeOf("101:1", preview, "pnpm test --watch", 0.2, { process_count: 3, memory_bytes: 120_000_000 }),
  processTreeOf("102:1", preview, "python3 -m http.server 8000", 14, { cwd: `${WEBSITE}/dist`, memory_bytes: 18_000_000, ports: [8000], http_ports: [8000] }),
  processTreeOf("103:1", preview, "", 3, { cwd: null, memory_bytes: 2_000_000 }),
  processTreeOf("104:1", preview, "tail -f logs/dev.log", 130, { cwd: `${WEBSITE}/.worktrees/old-nav`, cwd_missing: true, memory_bytes: 1_000_000 }),
];

// The rows whose ports decide what a card links to, beside the Vite tree (one web port among two) and the Python server
// (its only port): a monorepo's dev servers, four of five ports answering web requests so the links need a second line
// in a narrow panel, and a database, whose port answers no web request, so its card has no link line.
const portTrees = [
  processTreeOf("106:1", preview, "pnpm turbo run dev --parallel", 50, { process_count: 9, memory_bytes: 640_000_000, ports: [3000, 3001, 4000, 6006, 9229], http_ports: [3000, 3001, 4000, 6006] }),
  processTreeOf("107:1", preview, "postgres -D /opt/homebrew/var/postgresql@16", 400, { cwd: "/opt/homebrew/var", process_count: 5, memory_bytes: 96_000_000, ports: [5432], http_ports: [] }),
];

// A tree running inside one of its agent's still-running shell commands: the agent CLI kills that command's process
// group when it exits, so it ends with its session whatever keeps it and the daemon lists it as unkeepable, beside the
// first of `pair`, which can be kept. This is the reason on macOS and Linux; the Windows one (a process on the agent's
// own console) lays out the same and differs only in its wording, so a test covers it.
const unkeepableTree = processTreeOf("105:1", preview, "node scripts/export-report.mjs --watch", 20, { process_count: 2, memory_bytes: 64_000_000, keepable: false, unkeepable_reason: "agent_command_group" });

// A few ordinary dev processes, each short enough for its card and its confirmation to hold whole: two servers with one
// port each, so one link and a short facts line, and two watchers with no port.
const plainTrees = [
  processTreeOf("120:1", preview, "pnpm dev", 0.5, { memory_bytes: 85_000_000, ports: [5173], http_ports: [5173] }),
  processTreeOf("121:1", preview, "pnpm storybook dev -p 6006", 0.2, { memory_bytes: 64_000_000, ports: [6006], http_ports: [6006] }),
  processTreeOf("122:1", preview, "pnpm test --watch", 20, { process_count: 1, memory_bytes: 120_000_000 }),
  processTreeOf("123:1", preview, "tsc --watch --noEmit", 8, { process_count: 1, memory_bytes: 96_000_000 }),
];
const plainDev = plainTrees[0];

// Two trees are enough for the views of one button at work.
const pair = sessionTrees.slice(0, 2);

// A row's buttons are named with its command, so a step names the row it presses in. Both sit in the row whatever
// the pointer does (hidden until the row is hovered or focused, then shown), so a press needs no hover first.
const stopOf = (ui: Ui, tree: ProcessTree) => ui.t("processes.stopNamed", { command: tree.command });
const keepOf = (ui: Ui, tree: ProcessTree) => ui.t("processes.keepNamed", { command: tree.command });

const projectTrees = [
  processTreeOf("200:1", preview, VITE, 95, { process_count: 6, memory_bytes: 412_000_000, ports: [5173, 24678], http_ports: [5173] }),
  processTreeOf("201:1", preview, "python3 -m http.server 8000", 14, { cwd: `${WEBSITE}/dist`, memory_bytes: 18_000_000, ports: [8000], http_ports: [8000] }),
  processTreeOf("202:1", summary, "node scripts/build-summary.mjs --watch", 40, { process_count: 2, memory_bytes: 96_000_000 }),
];
// What no session owns: one tree the user kept past its session, beside two left in a directory since deleted.
const projectProcesses = [
  keptOf("302:1", "node scripts/serve-docs.mjs --port 4000", 300, { memory_bytes: 64_000_000, ports: [4000], http_ports: [4000] }),
  leftoverOf("300:1", `node ${WEBSITE}/.worktrees/old-nav/node_modules/.bin/vite --port 5180`, 600, { cwd: `${WEBSITE}/.worktrees/old-nav`, process_count: 4, memory_bytes: 230_000_000, ports: [5180], http_ports: [5180] }),
  leftoverOf("301:1", "esbuild --service=0.21.5 --ping", 610, { cwd: `${WEBSITE}/.worktrees/old-nav`, memory_bytes: 24_000_000 }),
];

// Enough rows in both categories to scroll each heading to the top and see the next replace it.
const scrollingProjectProcesses = [
  ...projectProcesses,
  keptOf("303:1", "pnpm storybook --port 6006", 240, { memory_bytes: 180_000_000, ports: [6006], http_ports: [6006] }),
  keptOf("304:1", "pnpm exec tsc --watch", 180, { memory_bytes: 92_000_000 }),
  keptOf("305:1", "node scripts/watch-content.mjs", 120, { memory_bytes: 36_000_000 }),
  keptOf("306:1", "python3 -m http.server 8080", 60, { memory_bytes: 18_000_000, ports: [8080], http_ports: [8080] }),
];

const listFailed: FixtureError = { code: "internal_error", params: { detail: "the process table could not be read" }, message: "the process table could not be read" };
// What counting every project's processes for the rail fails with: the count not finishing in time, a failure the
// application words itself.
const countTimedOut: FixtureError = { code: "process_count_timed_out", params: {}, message: "counting the processes did not finish in time" };
const stopRefused: FixtureError = { code: "internal_error", params: { detail: "the process ledger could not be updated" }, message: "the process ledger could not be updated" };

// The project's sessions again with one archived beside them, which the session filter must not offer.
const archivedPreview = sessionOf("s-proc-archived", console_.id, web.id, "Migrate the build to Vite", "archived");
const filterState = snapshotState({ consoles: [console_], projects: [web], sessions: [preview, summary, archivedPreview] });

// The rail's list of every project's processes, counted per project and console session. Website (Main) has two
// sessions' trees beside a kept one and one left behind; Search API (Main) has only a kept tree; Mobile app, in the
// Staging console, has two sessions' trees; the console session with the long title has two of its own.
const staging = consoleOf("c-staging", "Staging");
const mobile = projectOf("p-mobile", staging.id, "Mobile app");
const mobileSession = sessionOf("s-proc-mobile", staging.id, mobile.id, "Ship the beta build", "working");
const mobileTests = sessionOf("s-proc-mobile-tests", staging.id, mobile.id, "Run the device tests", "working");
const longHub = sessionOf("s-proc-hub", console_.id, undefined, "Review the nightly digest and the reports it sends to the whole team before the stand-up", "idle", { colour: "teal" });
const railState = snapshotState({
  consoles: [console_, staging],
  projects: [web, SAMPLE.api, mobile],
  sessions: [preview, summary, mobileSession, mobileTests, longHub],
});
const railTrees = [
  processTreeOf("500:1", preview, VITE, 95, { process_count: 6, memory_bytes: 412_000_000, ports: [5173, 24678], http_ports: [5173] }),
  processTreeOf("501:1", summary, "node scripts/build-summary.mjs --watch", 40, { process_count: 2, memory_bytes: 96_000_000 }),
  processTreeOf("502:1", mobileSession, "pnpm exec expo start --tunnel", 25, { cwd: "/Users/dev/code/mobile-app", process_count: 4, memory_bytes: 210_000_000, ports: [8081], http_ports: [8081] }),
  processTreeOf("504:1", mobileTests, "pnpm exec detox test --watch", 12, { cwd: "/Users/dev/code/mobile-app", process_count: 3, memory_bytes: 150_000_000 }),
  processTreeOf("503:1", longHub, "caddy run --config /Users/dev/Caddyfile --watch", 180, { cwd: "/Users/dev", memory_bytes: 1_240_000_000, ports: [2019, 8443], http_ports: [2019] }),
  processTreeOf("505:1", longHub, "tail -f /Users/dev/digest/logs/send.log", 90, { cwd: "/Users/dev/digest", memory_bytes: 1_000_000 }),
];
const railProcesses = {
  [web.id]: [
    keptOf("510:1", "node scripts/serve-docs.mjs --port 4000", 300, { memory_bytes: 64_000_000, ports: [4000], http_ports: [4000] }),
    leftoverOf("511:1", "esbuild --service=0.21.5 --ping", 610, { cwd: `${WEBSITE}/.worktrees/old-nav`, memory_bytes: 24_000_000 }),
  ],
  [SAMPLE.api.id]: [keptOf("512:1", "uvicorn app.main:app --reload --port 8000", 420, { cwd: "/Users/dev/code/search-api", process_count: 3, memory_bytes: 88_000_000, ports: [8000], http_ports: [8000] })],
};
// More than the badge can count, kept under one project.
const manyKept = Array.from({ length: 104 }, (_, index) => keptOf(`${600 + index}:1`, `node scripts/watch-${index}.mjs`, 10 + index));
// Website 4, Search API 1, Mobile app 2 and the console session 2.
const RAIL_COUNT = 9;
// A row's memory as the list words it: the memory of the rail's trees that belong to the sessions counted under it, summed.
const memoryOf = (ui: Ui, ...sessions: { id: string }[]) =>
  formatFileSize(ui.language, railTrees.filter((tree) => sessions.some((session) => session.id === tree.session_id)).reduce((sum, tree) => sum + tree.memory_bytes, 0));
const railButton = (ui: Ui, count: number) => ui.press(ui.t("rail.processes", { count }));

export const processScenarios: Scenario[] = [
  {
    id: "processes-session",
    group: GROUP,
    category: "normal",
    title: "Processes of a session, one row of each kind",
    description: "The native right panel is open beside the selected session. Its session filter is shown automatically for the selected session, and stays visible when focus leaves it. The session filter's label sits beside its picker. The long selected title fades before a visible gap to the clear (×) button. Choose 800px to inspect the narrow docked panel or 420px for the floating panel. The automatic-stop note has compact vertical spacing and shares the cards' leading edge. At a short height, scroll the list: the note stays at the top on an opaque panel background while cards pass underneath, and keyboard focus brings row actions below the whole note. Below it are that session's processes, oldest first, each in a white card whose leading success-green Play icon stays still. At the end of the command's line, hovering the row or moving keyboard focus into it reveals a danger-soft Stop and a secondary Keep button without moving the command; touch devices show both directly. The directory and the facts line below take the card's whole width, with or without the buttons. The top-bar Processes toggle uses a SquareActivity glyph; the leading command control lines up with the folder icon before its working directory. The Vite command is longer than the row: it fades at its end and its tooltip (hover it) shows it whole; under it come the working directory and one line of facts: memory, the two ports it listens on (\"5173 and 24678\"), its age and, for a tree of several processes, the number of its child processes, one fewer than the tree holds (\"5 child processes\" for the Vite tree; a single process shows no such count). The newest row reads \"started just now\". The row with no readable command says Unknown command over Working directory unknown, which starts in the text column, level with the directories above it, and the row whose directory was deleted carries a soft warning badge Directory deleted after the path. A card whose process serves web pages has a line of links between the directory and the facts, a globe glyph and one monospace localhost:<port> link for each port that answers: Vite links only localhost:5173, though its facts line still names 24678 too; the Python server links localhost:8000; the pnpm turbo tree links four ports (3000, 3001, 4000 and 6006) and not its debugger port 9229, so in the narrow panel they wrap to a second line, level with the first link and not under the globe; the Postgres row lists port 5432 in its facts but has no link line, and neither do the rows with no port at all.",
    state: snapshotState({ consoles: [console_], projects: [web], sessions: [longPreview, summary] }),
    preferences: panelPreferences,
    processes: { trees: [...sessionTrees, ...portTrees] },
    steps: [
      (ui) => ui.press(ui.session(longPreview.title)),
      (ui) => ui.press(ui.t("titleBar.processes.show")),
    ],
  },
  {
    id: "processes-session-plain",
    group: GROUP,
    category: "normal",
    title: "Processes of a session, a few dev-server processes",
    description: "The Processes panel beside the selected session, with the session filter on Serve the preview and four ordinary processes that each fit their card whole: a dev server and a Storybook, each with its port and a localhost link, a test watcher and a type-check watcher with no port. Every card has its working directory and one line of facts. Unlike Processes of a session, one row of each kind, there is no long command, deleted directory or unreadable command, so no card is cut.",
    state,
    preferences: panelPreferences,
    processes: { trees: plainTrees },
    steps: openSession,
  },
  {
    id: "processes-with-files-search",
    group: GROUP,
    category: "normal",
    title: "Processes panel under the Files search field",
    description: "In a docked window Files and Processes are stacked in the right column (a narrower window floats one panel at a time, so only Files is on screen). Files' search field holds a typed query with its clear (×) button; the Processes card below carries its session filter, Serve the preview picked and ending in its clear (×) button, in the same strip: the same inset, groove below and field height as the search field above. Both clear actions use the standard compact ghost icon button with an ×: compare their resting, hovered, pressed and keyboard-focused appearances in light and dark themes. Hovering a clear button shows a distinct fill over the gray field, including while the field is focused; pressing it strengthens that fill. At rest, and when only the surrounding field is hovered, the clear button stays transparent. The selected session keeps the Processes filter visible when focus moves elsewhere. Its header's selected Funnel X clears the selection and closes the field together. Processes lists that session's rows, whose buttons are on the command's line alone.",
    state,
    preferences: { panelStacks: { project: { open: ["files", "processes"], shares: {} }, report: { open: [], shares: {} } } },
    processes: { trees: pair },
    steps: [
      (ui) => ui.press(ui.session(preview.title)),
      (ui) => ui.showPanel("files"),
      (ui) => ui.press(ui.t("browser.filter.show")),
      (ui) => ui.type("server"),
      (ui) => ui.wait(400),
    ],
  },
  {
    id: "processes-session-empty",
    group: GROUP,
    category: "normal",
    title: "Processes of a session with none running",
    description: "The empty panel is centred horizontally and vertically in the space below the session filter. It carries the SquareActivity glyph, reads No processes and says nothing the session started is still running, with no automatic-stop note above it.",
    state,
    preferences: panelPreferences,
    steps: openSession,
  },
  {
    id: "processes-session-loading",
    group: GROUP,
    category: "normal",
    title: "Processes of a session, list not yet answered",
    description: "Until the first answer the body is the single muted line Loading processes…, with no empty panel or automatic-stop note in its place.",
    state,
    preferences: panelPreferences,
    processes: { list: "pending" },
    steps: openSession,
  },
  {
    id: "processes-project",
    group: GROUP,
    category: "normal",
    title: "Processes of a project, by session and project processes",
    description: "The empty session filter is hidden by default, with a Funnel button in the panel header. Session processes starts close below the header, with its automatic-stop note directly beneath it. Category headings are 14px semibold, smaller than the 16px semibold panel title. Session headings use the same 14px size in medium weight and the normal foreground colour, distinguishing Serve the preview, with five rows, from Fix the summary layout, with one. Project processes follows with its own note and rows that offer Stop alone. Scroll the list: each category heading and its note stay together at the top of the list on an opaque panel background. Before scrolling, the session name has 8px gaps above it and before its first card. The current session name pins directly below the category and note while its process rows pass underneath. The next session name replaces it as its group reaches the top: the outgoing name fades at its own pinned boundary while the incoming name stays clear. Project processes and its note replace both the session category and the last session name as they reach the top, fading the outgoing category and note together without revealing cards through their background. Keyboard focus brings row actions below the full stack of pinned headings and the edge fade. The same hierarchy and scrolling behaviour should remain clear at narrow widths and shorter heights, chosen with the viewing controls.",
    state,
    preferences: panelPreferences,
    processes: { trees: [...sessionTrees, projectTrees[2]], projectProcesses: { [web.id]: scrollingProjectProcesses } },
    steps: openProject,
  },
  {
    id: "processes-project-left-behind",
    group: GROUP,
    category: "normal",
    title: "Processes of a project, only project processes",
    description: "No running session of the project has a process, so Project processes is the only category, starting close below the panel header with the empty session filter hidden and no Session processes heading or session automatic-stop note above it. Its own note sits directly beneath the heading and says these processes belong to no session, are never stopped automatically and only you can stop them. At a short height, scroll the list to see the category heading and note stay together at the top of the list.",
    state,
    preferences: panelPreferences,
    processes: { projectProcesses: { [web.id]: projectProcesses } },
    steps: openProject,
  },
  {
    id: "processes-project-empty",
    group: GROUP,
    category: "normal",
    title: "Processes of a project with none running and no project processes",
    description: "The empty session filter is hidden by default. The empty panel is centred horizontally and vertically in the space below the panel header. It carries the SquareActivity glyph and No processes heading, with a concise description saying no session or project processes are running. No automatic-stop note appears above it.",
    state,
    preferences: panelPreferences,
    steps: openProject,
  },
  {
    id: "processes-console-session",
    group: GROUP,
    category: "normal",
    title: "Processes of a console session, without a session filter",
    description: "The console session's own Processes panel lists only what it started. There is no session filter, Files panel or project shell Terminal toggle; Report and Processes are the available panel toggles. The automatic-stop note shares the row's leading edge and stays pinned when a shorter viewport makes the list scroll; keyboard focus keeps the row actions below the note. Its row offers Stop alone, with no Keep, since nothing a console session started outlives it.",
    state: snapshotState({ consoles: [console_], projects: [web], sessions: [SAMPLE.consoleSession] }),
    preferences: panelPreferences,
    processes: { trees: [processTreeOf("400:1", SAMPLE.consoleSession, "caddy run --config /Users/dev/Caddyfile --watch", 180, { cwd: "/Users/dev", ports: [2019, 8443], http_ports: [2019] })] },
    steps: [
      (ui) => ui.press(ui.session(SAMPLE.consoleSession.title)),
      (ui) => ui.press(ui.t("titleBar.processes.show")),
    ],
  },
  {
    id: "processes-filter-expanded",
    group: GROUP,
    category: "normal",
    title: "Processes session filter, empty field expanded",
    description: "The header's Funnel button has opened the empty session filter and moved focus to its picker. All sessions is the placeholder, with every session's processes and project processes still listed below. The header now shows selected Funnel X. Open the picker to choose a session: the field then stays visible after focus leaves it. Leave it empty and move focus away to hide it, or press Funnel X to close it explicitly.",
    state,
    preferences: panelPreferences,
    processes: { trees: projectTrees, projectProcesses: { [web.id]: projectProcesses } },
    steps: [...openProject, (ui) => ui.press(ui.t("processes.sessionFilter"))],
  },
  {
    id: "processes-session-filter",
    group: GROUP,
    category: "normal",
    title: "Processes session filter, choices open",
    description: "The session filter's list is open and holds only the two running project sessions; the project's archived session, Migrate the build to Vite, is not offered, and there is no All sessions item. Serve the preview is selected, following the sidebar selection. Choosing the other session changes the process list without selecting that session in the sidebar and keeps the field visible after focus leaves it. Clearing the filter with the picker's clear button shows every session's processes while the focused field stays open; moving focus away then hides the empty field. The header's selected Funnel X clears the selection and closes the field together.",
    state: filterState,
    preferences: panelPreferences,
    processes: { trees: projectTrees, projectProcesses: { [web.id]: projectProcesses } },
    steps: [...openSession, (ui) => ui.pressInPanel("processes", preview.title)],
  },
  {
    id: "processes-project-menu-session-selected",
    group: GROUP,
    category: "normal",
    title: "Processes opened from the project menu with a session selected",
    description: "Serve the preview stays selected in the sidebar and its conversation remains in the centre, yet the project menu's Open panel, Processes opens the panel for the whole project: the empty session filter is hidden, the header offers a Funnel button, and the list holds Session processes, with both sessions under their own names, followed by Project processes. Refreshes keep the filter hidden. The panel's card announces itself with an accent frame that fades out within about a second. Select Fix the summary layout in the sidebar to see the field appear with that newly selected session.",
    state,
    preferences: panelPreferences,
    processes: { trees: projectTrees, projectProcesses: { [web.id]: projectProcesses } },
    steps: [(ui) => ui.press(ui.session(preview.title)), ...openProject],
  },
  {
    id: "processes-phone-empty",
    group: GROUP,
    category: "normal",
    title: "Empty Processes panel manually opened on a phone",
    description: "At phone width the explicit top-bar toggle opens the empty Processes card over the conversation. It keeps its session filter and centres the No processes message in the remaining space, with no automatic-stop note, even though gestures skip this confirmed-empty panel and a shell Terminal with no tabs. Close this card and swipe towards the start: Files is reachable, and further swipes stay on Files while those other panels are empty.",
    width: 390,
    state,
    preferences: panelPreferences,
    steps: [
      (ui) => ui.press(ui.t("titleBar.sidebar.show")),
      ...openSession,
    ],
  },
  {
    id: "processes-phone",
    group: GROUP,
    category: "normal",
    title: "Processes panel reached by swiping on a phone",
    description: "At phone width the Processes card floats over the conversation, with its session filter and process rows fitting within the card. On a touch device each row's Stop and Keep buttons stay in view beside the command even at this narrow width, while the directory and facts lines below keep the card's whole width; with a mouse, hover or focus a row to reveal them. A swipe towards the start from Files reaches this nonempty panel; swiping again cycles to Files because Report has no pages and the shell Terminal has no tabs. Loading or failed process lists also remain reachable by swiping.",
    width: 390,
    state,
    preferences: panelPreferences,
    processes: { trees: pair },
    steps: [
      (ui) => ui.press(ui.t("titleBar.sidebar.show")),
      (ui) => ui.press(ui.session(preview.title)),
      (ui) => ui.swipe("start"),
      (ui) => ui.swipe("start"),
    ],
  },
  {
    id: "processes-stop-focused",
    group: GROUP,
    category: "normal",
    title: "Stop and Keep revealed by keyboard focus",
    description: "Keyboard focus on the first row's Stop button reveals the end of the command's line: a danger-soft Stop and a secondary Keep, with the focus ring on Stop. The command keeps its starting position, the directory and facts lines below keep the card's whole width, the leading Play icon stays as it was, and the other row shows no buttons until it is hovered or focused. Hovering a row with the mouse reveals the same pair.",
    state,
    preferences: panelPreferences,
    processes: { trees: pair },
    steps: [...openSession, (ui) => ui.focusControl(stopOf(ui, pair[0]))],
  },
  {
    id: "processes-keep-unavailable",
    group: GROUP,
    category: "exceptional",
    title: "Keep unavailable for a process that ends with its session",
    description: "Two rows, the dev server and, under it, a script that cannot be kept because it runs inside one of the agent's running commands and so ends with the session whatever keeps it. Keyboard focus is on the second row's Keep, which stays in the row beside the danger-coloured Stop: it is faded and takes no hover fill, and a tooltip says why it is unavailable (the process runs inside a command the agent is still running, and the agent ends it when it exits, so it cannot be kept); a screen reader reads the same reason as its description. The reason is written nowhere else, and pressing it does nothing: no confirmation, no request, no alert. The first row's Keep, which a hover or focus on that row reveals, is the ordinary secondary button.",
    state,
    preferences: panelPreferences,
    processes: { trees: [pair[0], unkeepableTree] },
    steps: [...openSession, (ui) => ui.focusControl(keepOf(ui, unkeepableTree))],
  },
  {
    id: "processes-stop-confirmation",
    group: GROUP,
    category: "normal",
    title: "Stop a process, confirmation before sending",
    description: "Stop opens a warning confirmation over the Processes panel with the ordinary warning icon in its header. It names the process with its whole command, wrapped and never cut, led by a danger-coloured PlayOff glyph instead of the green Play of the process rows, then its working directory and the line of facts, and says the process and its child processes are stopped. Cancel sends nothing; the confirming Stop sends the request.",
    state,
    preferences: panelPreferences,
    processes: { trees: pair },
    steps: [...openSession, (ui) => ui.press(stopOf(ui, pair[0]))],
  },
  {
    id: "processes-stop-confirmation-plain",
    group: GROUP,
    category: "normal",
    title: "Stop a process, confirmation for a short command",
    description: "The same warning confirmation as \"Stop a process, confirmation before sending\", for pnpm dev: the command is short and its facts line (memory, the one port, how long ago it started) fits whole, with none of that scenario's long Vite command, two ports or fade.",
    state,
    preferences: panelPreferences,
    processes: { trees: plainTrees },
    steps: [...openSession, (ui) => ui.press(stopOf(ui, plainDev))],
  },
  {
    id: "processes-keep-confirmation",
    group: GROUP,
    category: "normal",
    title: "Keep a process, confirmation before sending",
    description: "Keep opens a confirmation titled Keep process over the Processes panel, in the normal colour with no warning sign. It names the process as Stop's confirmation does, whole command (led by the same green Play as the process rows, not the PlayOff of Stop), working directory and facts, and says the process and its child processes will no longer stop when the session ends and stay listed under the project until you stop them. Cancel sends nothing; the confirming Keep sends the request.",
    state,
    preferences: panelPreferences,
    processes: { trees: pair },
    steps: [...openSession, (ui) => ui.press(keepOf(ui, pair[0]))],
  },
  {
    id: "processes-stop-done",
    group: GROUP,
    category: "normal",
    title: "After a confirmed Stop, focus on the next row",
    description: "The first process was stopped from the confirmation: its row is gone, the toast \"Stopped the process.\" has been raised (it fades after a few seconds), and, because the Stop button held focus as the confirmation opened (opened from the keyboard, or by a pointer press while nothing else held focus), focus has moved to the next row, whose Stop and Keep buttons are revealed. The Stop was opened from the keyboard, so the focus ring is on the next row's first button, Keep, and a keyboard user can carry on down the list; after a mouse press or a tap the same handoff happens with no ring. A Stop pressed while another control held focus returns focus there instead, which this scenario does not show.",
    state,
    preferences: panelPreferences,
    processes: { trees: pair },
    steps: [...openSession, (ui) => ui.focusControl(stopOf(ui, pair[0])), (ui) => ui.press(stopOf(ui, pair[0])), (ui) => ui.confirm(), (ui) => ui.wait(400)],
  },
  {
    id: "processes-rail-overview",
    group: GROUP,
    category: "normal",
    title: "Running processes by console session and project, from the rail (opened by a touch)",
    description: "The list is opened by a touch on the rail's Processes button, so no keyboard focus ring is drawn on it or on the first row. The rail's Processes button carries a small green count at its outer top-right corner (top-left in right-to-left layouts) and has opened its list, a popover with a visible Processes heading above the rows, and the total memory of all rows (2.3 GB) at the heading's far end. The heading and the muted description below it align with the row names. The description explains that running background processes are grouped by console session and project and that selecting an item opens its details; it wraps within the popover at narrow widths. The Console sessions group comes first, one row each with the session's title over its console, its memory (1.2 GB) in muted text and then the count, a long title clipping with a fade while the memory stays whole. The Projects group follows, with one row for each project with running processes, its name over the console it belongs to, its memory (596 MB, 88 MB, 360 MB), its count and a chevron at the end, including Mobile app of the other console. The heading's total is the memory of all the rows together. Both group headings use small muted text and align with the row names. Like the sidebar group headings, each appends its number of rows: 1 console session and 3 projects, rather than their process counts. Each row uses the small bordered green status badge for its count, and the rail badge is their sum. The rows list no process.",
    state: railState,
    preferences: panelPreferences,
    processes: { trees: railTrees, projectProcesses: railProcesses },
    steps: [(ui) => ui.touchPress(ui.t("rail.processes", { count: RAIL_COUNT }))],
  },
  {
    id: "processes-rail-console-sessions-only",
    group: GROUP,
    category: "normal",
    title: "Rail list with only console sessions",
    description: "Only a console session has running background processes. Below the Processes heading and its description, Console sessions is the sole group; no Projects heading or empty group leaves a gap before it. The session's long title fades above its console name, beside its memory (1.2 GB, also the heading's total), its green count and chevron. The group heading counts 1 console session, while the row badge counts its 2 processes. The first row has focus.",
    state: railState,
    preferences: panelPreferences,
    processes: { trees: railTrees.slice(-2) },
    steps: [(ui) => railButton(ui, 2)],
  },
  {
    id: "processes-rail-count-overflow",
    group: GROUP,
    category: "normal",
    title: "Rail Processes button with more than 99 processes",
    description: "The Processes button's green badge reads 99+ in its wider pill with the component's default border. The list is closed.",
    state: railState,
    preferences: panelPreferences,
    processes: { projectProcesses: { [web.id]: manyKept } },
  },
  {
    id: "processes-rail-jump",
    group: GROUP,
    category: "normal",
    title: "Rail list row opened in its project's Processes panel",
    description: "The Mobile app row, a project of the Staging console, was pressed in the rail's list: the list has closed, Staging is now the current console and the project's Processes panel is open beside it, listing both sessions' processes, Ship the beta build and Run the device tests, with the session filter hidden although no session is selected in the sidebar. The panel's card announces itself with an accent frame that fades out within about a second. At a narrow width the panel floats over the conversation. Focus is in the Processes panel, not on the rail's button.",
    state: railState,
    preferences: panelPreferences,
    processes: { trees: railTrees, projectProcesses: railProcesses },
    steps: [
      (ui) => railButton(ui, RAIL_COUNT),
      (ui) => ui.press(ui.t("processes.global.showInWithMemory", { name: mobile.name, console: staging.name, count: 2, size: memoryOf(ui, mobileSession, mobileTests) })),
      (ui) => ui.wait(600),
    ],
  },
  {
    id: "processes-rail-jump-console-session",
    group: GROUP,
    category: "normal",
    title: "Rail list console-session row opened in its Processes panel",
    description: "The row of the console session with the long title was pressed in the rail's list: the list has closed and the console session's own Processes panel is open beside it, with its two trees and no session filter, although no session is selected in the sidebar. The panel's card announces itself with an accent frame that fades out within about a second. At a narrow width the panel floats over the conversation.",
    state: railState,
    preferences: panelPreferences,
    processes: { trees: railTrees, projectProcesses: railProcesses },
    steps: [
      (ui) => railButton(ui, RAIL_COUNT),
      (ui) => ui.press(ui.t("processes.global.showInWithMemory", { name: longHub.title, console: console_.name, count: 2, size: memoryOf(ui, longHub) })),
      (ui) => ui.wait(600),
    ],
  },
  {
    id: "processes-stop-pending",
    group: GROUP,
    category: "normal",
    title: "Stop in flight",
    description: "The user confirmed stopping the first process and the request is still pending. The confirmation stays open with its confirming button pending and cannot be dismissed (Cancel and the close button are disabled, and Escape does nothing) until the request settles, while the panel remains behind it. Keep in flight holds its confirmation the same way.",
    state,
    preferences: panelPreferences,
    processes: { trees: pair, stop: "pending" },
    steps: [...openSession, (ui) => ui.press(stopOf(ui, pair[0])), (ui) => ui.confirm()],
  },
  {
    id: "processes-list-failed",
    group: GROUP,
    category: "exceptional",
    title: "Processes list could not be read",
    description: "No list has been read yet, so a native pane failure fills the Processes panel below its session filter: the danger icon, title \"Could not list the processes\", an explanation that Octoboard did not get the list, Try again and Details. No extra modal opens. The failed first load waits for a manual retry; the panel remains open.",
    state,
    preferences: panelPreferences,
    processes: { list: listFailed },
    steps: openSession,
  },
  {
    id: "processes-list-refresh-failed",
    group: GROUP,
    category: "exceptional",
    title: "Processes list could not be refreshed",
    description: "The list was read and two rows are shown, but its latest poll failed: a warning Alert titled \"Could not refresh the list\" stands above the rows, saying the processes shown may be out of date, with a Details disclosure for the daemon's own text. The rows stay and keep their buttons. Each poll that fails keeps the Alert; the first that succeeds removes it. The Alert appears a few seconds after the panel opens, at its next poll.",
    state,
    preferences: panelPreferences,
    processes: { trees: pair, listLater: listFailed },
    // The Alert is the answer to the panel's second poll, which comes `POLL_MS` (3 s) after the first.
    steps: [...openSession, (ui) => ui.wait(3600)],
  },
  {
    id: "processes-stop-refused",
    group: GROUP,
    category: "exceptional",
    title: "Stop refused",
    description: "The user confirmed Stop on the first row, and the stop request was refused: an error alert titled \"Could not stop the process\" stands over the stop confirmation. After OK the confirmation remains available for retry or cancellation, with both process rows preserved in the panel behind it. A refused Keep is reported in the same way over its confirmation.",
    state,
    preferences: panelPreferences,
    processes: { trees: pair, stop: stopRefused },
    steps: [...openSession, (ui) => ui.press(stopOf(ui, pair[0])), (ui) => ui.confirm()],
  },
  {
    id: "processes-stop-not-stopped",
    group: GROUP,
    category: "exceptional",
    title: "Stop left the process running",
    description: "The user confirmed Stop on the first row and the daemon answered that the process was still running, which happens for a process whose security refuses Octoboard the right to end it (another account's, for example). An error alert titled \"Could not stop the process\" stands over the stop confirmation, saying Octoboard does not have permission to stop the process or some of its child processes, followed by a line saying to run Octoboard with the same permissions as those processes. After OK the confirmation remains for retry or cancellation, with both rows still listed behind it and no \"Stopped the process.\" notice.",
    state,
    preferences: panelPreferences,
    processes: { trees: pair, stop: { leavesRunning: "access_denied" } },
    steps: [...openSession, (ui) => ui.press(stopOf(ui, pair[0])), (ui) => ui.confirm()],
  },
  {
    id: "processes-rail-refresh-failed",
    group: GROUP,
    category: "exceptional",
    title: "Rail list could not be refreshed",
    description: "The rail's list was read and shows two project rows, and its latest poll failed: a warning Alert titled \"Could not refresh the list\" stands below the visible Processes heading and its description, above the Projects group, saying why (the count did not finish in time) and that the counts shown may be out of date, in one sentence pair with no Details disclosure, since the failure is one the application words. The Projects heading counts the 2 project rows, while each row badge counts its processes. Only projects have running processes, so the Console sessions heading and group are absent.",
    state: railState,
    preferences: panelPreferences,
    processes: { projectProcesses: { [web.id]: railProcesses[web.id].slice(0, 1), [SAMPLE.api.id]: railProcesses[SAMPLE.api.id] }, listLater: countTimedOut },
    // The list is asked again as it opens, which has to come after the failure sets in, a second after the first ask.
    steps: [(ui) => ui.wait(1300), (ui) => railButton(ui, 2)],
  },
];
