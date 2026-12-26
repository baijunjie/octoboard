import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import type { Preferences } from "../../fixtures/preferences";
import type { Scenario } from "../scenario";
import type { Ui } from "../../fixtures/interact";
import { workspaceShellTerminalOf, pageOf, processTreeOf, SAMPLE, shellTerminalOf, snapshotState } from "../../fixtures/builders";
import { terminalClosed, terminalHolderLink, terminalOpened } from "./liveChanges";

const GROUP = "Terminal panel";

const { workspace: workspace_, web, api, hubSession, sessions } = SAMPLE;

const stateOf = (shellTerminals: ReturnType<typeof shellTerminalOf>[]) =>
  snapshotState({ workspaces: [workspace_], projects: [web, api], sessions, shellTerminals });

/** The Terminal panel alone in the stack (Files closed), so the panel takes the pane's height. */
const TERMINAL_ONLY: Preferences = { panelStacks: { project: { open: ["terminal"], shares: {} } } };

/** The Terminal panel alone, with room to compare several complete tab labels. */
const WIDE_TERMINAL: Preferences = { ...TERMINAL_ONLY, asideWidth: 560 };

const openWebsite = (ui: Ui) => ui.press(ui.session("Fix the summary layout"));
/** Reveals Terminal when its floating group is hidden; at 768px and narrower, opens its mobile card. */
const showTerminal = (ui: Ui) => ui.showPanel("terminal");
/** Opens the session, then lets the Files panel read its folder, which draws nothing until it has. */
const openWebsiteWithFiles = [openWebsite, (ui: Ui) => ui.wait(400)];

/** The tab row's actions button for the shown terminal, named after it. */
const terminalMenu = (ui: Ui, title: string) => ui.press(ui.t("shellTerminal.actions", { title }));

// The workspace's own terminals, in its home folder, beside a project's that the workspace's panel must not list.
const workspaceShells = [
  workspaceShellTerminalOf("csh-1", workspace_, "zsh", 0),
  workspaceShellTerminalOf("csh-2", workspace_, "brew upgrade", 1, { busy: true }),
];
const projectShell = shellTerminalOf("sh-1", web, "git log", 2);

const oneShell = [shellTerminalOf("sh-1", web, "zsh", 0)];

// The newest tab is the one shown, as it is for a project whose last chosen tab is gone.
const severalShells = [
  shellTerminalOf("sh-1", web, "zsh", 0),
  shellTerminalOf("sh-2", web, "pnpm dev", 1, { busy: true }),
  shellTerminalOf("sh-3", web, "git log", 2),
];

// Terminals a restarted daemon took over: it rebuilt their screens and flags each (`screen_inexact`) until its process ends.
// The shown one is the newest, and the strip is long enough to scroll beside it.
const recoveredShells = [
  shellTerminalOf("sh-1", web, "zsh", 0),
  shellTerminalOf("sh-2", web, "pnpm dev", 1, { busy: true }),
  shellTerminalOf("sh-3", web, "git log", 2),
  shellTerminalOf("sh-4", web, "cargo watch", 3),
  shellTerminalOf("sh-5", web, "docker compose logs", 4),
  shellTerminalOf("sh-6", web, "ssh staging", 5, { screen_inexact: true }),
];

// Shells whose process still runs but the daemon cannot reach (`holder_link: "pending"`); the shown one is the newest, the
// others are reached as usual.
const outOfReachShells = [...severalShells.slice(0, 2), shellTerminalOf("sh-3", web, "git log", 2, { holder_link: "pending" })];
const outOfReachRecoveredShells = [
  ...severalShells.slice(0, 2),
  shellTerminalOf("sh-3", web, "git log", 2, { holder_link: "pending", screen_inexact: true }),
];
const holderLinkChanges = (terminal: string) => [
  terminalHolderLink("reach-process", "The daemon reaches the process again", terminal, "reachable"),
  terminalHolderLink("lose-process", "The daemon loses the process again", terminal, "pending"),
];

const MANY_TITLES = [
  "zsh", "pnpm dev", "git log", "cargo watch", "docker compose logs", "ssh staging", "htop", "~/code/website/src/summary",
  "vitest --watch", "tail -f server.log", "psql", "node",
];
const manyShells = MANY_TITLES.map((title, index) => shellTerminalOf(`sh-${index + 1}`, web, title, index));

export const terminalPanelScenarios: Scenario[] = [
  {
    id: "shell-panel-one-tab",
    group: GROUP,
    category: "normal",
    title: "Terminal panel with one tab",
    description:
      "The Terminal panel alone in the right pane, as the top bar's Terminal toggle (pressed) opens it. Its first row runs the Terminal name and open tab count, Maximize panel and Close panel. The selected shell and its always-visible close mark sit at the start of a separate row below; New terminal and the terminal actions menu stay fixed at that row's end. The selected tab is a rounded rectangle with a blue outline and tinted fill. Terminal offers maximize even as the only panel. The shell draws on the card's own terminal background, inset as the conversation view is. Its text is drawn at the 12px code size of the other panels and does not follow the Conversation view font size setting. Choose Phone (390px) to see it float over the conversation view as a card, with a dimmed strip of the conversation view beside it, and no Maximize panel, which a floating card does not offer; Escape closes the card only outside the shell: typing in the shell leaves it open. Below 390px the strip narrows from 48px to 24px to leave the card room, and the first row still shows the Terminal name and panel controls, with the tab and terminal controls kept on the second row. Compare Desktop, Phone (390px) and 389px with the width controls.",
    state: stateOf(oneShell),
    preferences: TERMINAL_ONLY,
    steps: [openWebsite, (ui) => ui.showPanel("terminal")],
  },
  {
    id: "shell-panel-tabs",
    group: GROUP,
    category: "normal",
    title: "Several tabs",
    description:
      "Three evenly spaced, rounded rectangular tabs in the order the shells were started, the newest selected with a blue outline and tinted fill. Every tab keeps its close mark visible. The pane is widened to 560px so the three tabs fit whole on their own row below the title and panel controls. New terminal and the terminal actions menu stay fixed at the end of that row; press New terminal for another tab, selected at once. The \"Live changes\" buttons make what another window would: its new terminal joins the strip at the end without being selected, and closing the shown one hands the view to a neighbour, and reopening it afterwards brings it back without selecting it, so the view stays on the neighbour. Tabs fade in or out while the ones after them slide into place; with reduced motion they appear and disappear at once. Automatic idle-terminal cleanup is enabled: close the panel and reopen it to see that zsh and git log have closed while the busy pnpm dev terminal remains.",
    state: { ...stateOf(severalShells), settings: { ...DEFAULT_SETTINGS, auto_close_idle_shell_terminals: true } },
    preferences: WIDE_TERMINAL,
    steps: [openWebsite, showTerminal],
    liveChanges: [
      terminalOpened("open-htop", "Another window opens htop", shellTerminalOf("sh-4", web, "htop", 3)),
      terminalClosed("close-htop", "Another window closes htop", "sh-4"),
      terminalClosed("close-git-log", "Another window closes git log", "sh-3"),
      terminalOpened("open-git-log", "Another window reopens git log", severalShells[2]),
    ],
  },
  {
    id: "shell-panel-path-titles",
    group: GROUP,
    category: "normal",
    title: "Short directory titles with full paths on hover",
    description:
      "Automatic directory titles show only the last folder: website from a user@host-prefixed absolute path, and src (exited) from a home-relative path. Hover either shortened title to see its full original title, even when the short name fits. The command git log and the manually named ~/keep tab stay unchanged. The pane is widened to 560px. Evenly spaced, rounded rectangular tabs occupy their own row below the always-visible Terminal title and panel controls. The selected ~/keep tab has a blue outline and tinted fill; every tab shows its close mark, and New terminal and the terminal actions menu stay fixed at the end, outside the scrolling strip. Hover a close mark to see its background, then hold the pointer down to see a stronger pressed fill. Compare light and dark themes at desktop, 420px and 360px widths, using the strip's scroll buttons where needed.",
    state: stateOf([
      shellTerminalOf("sh-1", web, "developer@workstation:/Volumes/Projects/website", 0),
      shellTerminalOf("sh-2", web, "~/code/website/src", 1, { state: "exited" }),
      shellTerminalOf("sh-3", web, "git log", 2),
      shellTerminalOf("sh-4", web, "~/keep", 3, { renamed: true }),
    ]),
    preferences: WIDE_TERMINAL,
    steps: [openWebsite, showTerminal],
  },
  {
    id: "shell-panel-many-tabs",
    group: GROUP,
    category: "normal",
    title: "Many tabs, the strip scrolling",
    description:
      "Twelve shells, more than the strip holds: the rounded rectangular tabs scroll on the second row. A scroll button and a fade overlay the strip's ends as in HeroUI, so the strip does not shift as a button appears or goes; near an end a button can cover the edge tab's close mark until the strip is scrolled. New terminal and the terminal actions menu stay fixed at the end, outside the scrolling strip. The Terminal title and panel controls stay on the first row, visible at desktop, 420px and 360px widths. Every tab has its close mark. The newest tab has a blue outline and tinted fill and is scrolled into view, so only the button toward the earlier tabs shows. Compare light and dark themes with the theme control. Press it or scroll the strip sideways (wheel, trackpad, touch or a scroll button) to reach them: the strip stays where it was scrolled, without snapping back to the newest tab, until another tab is shown.",
    state: stateOf(manyShells),
    preferences: TERMINAL_ONLY,
    steps: [openWebsite, showTerminal],
  },
  {
    id: "shell-panel-recovered",
    group: GROUP,
    category: "normal",
    title: "Shell whose display was recovered",
    description:
      "The shown ssh staging terminal was taken over by a restarted daemon, which rebuilt its screen and flags it: a note mark sits on the tab row after the tab strip, before New terminal and the actions menu, named after the terminal it is about. The six tabs scroll in the strip, so its scroll button shows while the mark stays fixed beside it. Hover the mark, focus it with the keyboard or tap it to read what it says. Press another tab: those terminals are not flagged, so the mark goes. Narrow the window or choose RTL to see the row at its tightest and mirrored.",
    state: stateOf(recoveredShells),
    preferences: TERMINAL_ONLY,
    steps: [openWebsite, showTerminal],
  },
  {
    id: "shell-panel-exited",
    group: GROUP,
    category: "normal",
    title: "A shell that has exited",
    description:
      "The selected tab reads \"zsh (exited)\", muted beside the running one, and the shell's last screen stays up with the notice over its bottom edge: the shell has exited, with Close terminal. The notice offers no restart. The pane is widened to 560px so both tabs show whole.",
    state: stateOf([shellTerminalOf("sh-1", web, "pnpm dev", 0, { busy: true }), shellTerminalOf("sh-2", web, "zsh", 1, { state: "exited" })]),
    preferences: WIDE_TERMINAL,
    steps: [openWebsite, showTerminal, (ui) => ui.wait(500)],
  },
  {
    id: "shell-panel-stacked",
    group: GROUP,
    category: "normal",
    title: "Two panels adapt to the pane width",
    description:
      "Terminal and Files each have their own card and header. The sidebar starts hidden with a remembered pane width of 1000px, rendered at the 720px docked limit so Terminal and Files stand side by side. Drag the pane width handle: at 530px of content width or more, Terminal fills the first column and Files the second; below 530px they stack, Terminal above Files. While side by side, drag the full-height grip between the columns to change their relative widths; double-click restores equal widths. Close either card and reopen it: the pair returns to two columns with the same column widths, while the remaining card keeps its width while alone. When the cards stack, that grip disappears, and widening the pane again brings back the chosen proportion. In the stacked layout, drag the height separator, or focus it and use the arrow keys, to share the height; double-click resets an even split. Only Terminal offers Maximize panel. The top bar lists Terminal before Files, both pressed. Choose Tablet landscape (1024px): with the sidebar hidden, both cards stay docked while the group narrows to preserve a 400px conversation view. Choose 700px to see the group float, reaching the rail rather than covering it. Drag the floating group’s outer width handle: it can expand to the rail’s content edge, with the card inset preserved. Choose Desktop to compare how the same 1000px preferred width is limited to 720px while docked. Choose Tablet portrait (768px) to see both cards fit within the available space, keeping their titles and controls; choose Phone (390px) to see a single floating card.",
    state: stateOf(severalShells),
    preferences: { sidebarVisible: false, asideWidth: 1000, panelStacks: { project: { open: ["terminal", "files"], shares: {} } } },
    steps: [...openWebsiteWithFiles, showTerminal],
  },
  {
    id: "shell-panel-maximized",
    group: GROUP,
    category: "normal",
    title: "Terminal panel maximized",
    // Maximize needs a docked one-column group beside the rail, sidebar and 400px terminal.
    minWidth: 984,
    description:
      "Files and Terminal are both open and the Terminal is maximized: its card leaves the right pane's column and covers only the conversation view's area, which is inert beneath it, while the sidebar stays as it was. Files stays docked in the column at its full height, with no separator above it, and both toggles in the top bar stay pressed. The Terminal header offers Restore panel size in place of Maximize; restoring returns the card ahead of Files, side by side when the pane is wide enough and stacked above Files otherwise.",
    state: stateOf(severalShells),
    preferences: { panelStacks: { project: { open: ["files", "terminal"], shares: {} } } },
    steps: [...openWebsiteWithFiles, (ui) => ui.pressInPanel("terminal", ui.t("panel.maximize"))],
  },
  {
    id: "shell-panel-maximized-alone",
    group: GROUP,
    category: "normal",
    title: "Terminal panel maximized with Files closed",
    // Maximize needs a docked one-column group beside the rail, sidebar and 400px terminal.
    minWidth: 984,
    description:
      "The Terminal panel is the only panel and is maximized: the right pane's column folds away, with its width handle, and the card spans over the conversation view's area to the window's end. Its header offers Restore panel size, and the Files toggle in the top bar is not pressed. Hovering Files leaves it closed; pressing its toggle opens it beside the maximized Terminal.",
    state: stateOf(severalShells),
    preferences: TERMINAL_ONLY,
    steps: [openWebsite, (ui) => ui.pressInPanel("terminal", ui.t("panel.maximize"))],
  },
  {
    id: "shell-panel-empty",
    group: GROUP,
    category: "normal",
    title: "Terminal panel with no terminals",
    description:
      "The panel open for a project with no shell: \"No terminals\", the line saying a terminal runs your own shell for this project, and New terminal, which starts one. The header keeps the Terminal title and panel controls. The second row remains below it with New terminal alone at the end; the terminal actions menu disappears when the last tab closes. Compare Desktop, Phone (390px) and 389px with the width controls. Opening the panel from the top bar's toggle starts a shell on its own, so this is the panel as it stands when the last tab was closed.",
    state: stateOf(oneShell),
    preferences: TERMINAL_ONLY,
    steps: [openWebsite, showTerminal, ...terminalClosed("close-last-shell", "Close the last terminal", "sh-1").steps],
  },
  {
    id: "shell-panel-starting",
    group: GROUP,
    category: "normal",
    title: "Terminal panel starting a shell",
    description:
      "New terminal pressed on the empty panel while the daemon has not yet answered: a grey spinner and \"Starting terminal…\" take the place of the empty state, which would offer a second start. The first row keeps the Terminal title and panel controls. The second row keeps New terminal fixed at the end while no tabs have appeared yet.",
    state: stateOf([]),
    preferences: TERMINAL_ONLY,
    shellTerminalStart: "pending",
    steps: [openWebsite, showTerminal, (ui) => ui.press(ui.t("shellTerminal.new"))],
  },
  {
    id: "shell-panel-closing",
    group: GROUP,
    category: "normal",
    title: "Terminal tab being closed",
    description:
      "Close terminal pressed on git log, an idle shell, while the daemon has not yet answered: the git log tab is still the selected one, with its tinted fill, and stays in the strip under a veil of the panel colour that also covers its 1px accent border. Its label and close mark must still read through the veil. The pnpm dev tab beside it stays unselected until the daemon answers.",
    state: stateOf(severalShells),
    preferences: WIDE_TERMINAL,
    shellTerminalClose: "pending",
    steps: [openWebsite, showTerminal, (ui) => terminalMenu(ui, "git log"), (ui) => ui.press(ui.t("shellTerminal.close"))],
  },
  {
    id: "shell-panel-floating",
    group: GROUP,
    category: "normal",
    title: "Floating Terminal card",
    // Hover reveals a pane above 768px; at that width and narrower only a press opens a single mobile card.
    minWidth: 769,
    description:
      "The stored open Terminal card is revealed by hovering its toggle in floating mode, with the pointer now resting on the card. It has the same rounded corners, hairline edge and shadow as the floating Files card; the conversation view shows in the gaps around it without resizing. The Terminal toggle is pressed while the group is visible. Hovering Files reveals only the existing Terminal card; pressing Files opens it in the same group. Closing the last card keeps the group hidden until a panel is explicitly opened.",
    state: stateOf(oneShell),
    preferences: { ...TERMINAL_ONLY, asideDocked: false },
    steps: [openWebsite, (ui) => ui.floatPane(ui.t("titleBar.terminal.show"))],
  },
  {
    id: "shell-panel-header-menu",
    group: GROUP,
    category: "normal",
    title: "Actions menu of the shown tab",
    description:
      "The actions button at the end of the tab row, beside New terminal, is open for the shown tab and named after it: Rename terminal and Close terminal. It is the keyboard's way to a tab's actions, as a tab has no close control the keyboard can reach.",
    state: stateOf(severalShells),
    preferences: TERMINAL_ONLY,
    steps: [openWebsite, showTerminal, (ui) => terminalMenu(ui, "git log")],
  },
  {
    id: "shell-panel-tab-menu",
    group: GROUP,
    category: "normal",
    title: "Context menu of a tab",
    description:
      "A right-click on a tab that is not the shown one opens the same two actions at the pointer, for that tab: its context menu is its own, the shown tab does not change. The pane is widened to 560px so all three tabs are whole and the right-clicked one is in plain view.",
    state: stateOf(severalShells),
    preferences: WIDE_TERMINAL,
    steps: [openWebsite, showTerminal, (ui) => ui.contextMenu("pnpm dev")],
  },
  {
    id: "shell-panel-tab-menu-focused",
    group: GROUP,
    category: "normal",
    title: "Context menu of the focused tab, the tab closed elsewhere",
    description:
      "The pnpm dev tab had the keyboard focus when its context menu opened at it, the shown tab unchanged; focus is now inside the open menu, and the menu returns it to the pnpm dev tab when it closes. \"Another window closes pnpm dev\" among the \"Live changes\" buttons removes the tab under the open menu, to show where focus goes when the tab it would return to is gone: the tab fades out, the menu goes with it and focus lands on the shown tab (git log), with its focus ring, rather than on the page. \"Another window reopens pnpm dev\" brings the tab back, not selected. With reduced motion the tab goes at once.",
    state: stateOf(severalShells),
    preferences: WIDE_TERMINAL,
    steps: [openWebsite, showTerminal, (ui) => ui.focusControl("pnpm dev"), (ui) => ui.contextMenu("pnpm dev")],
    liveChanges: [
      terminalClosed("close-pnpm-dev", "Another window closes pnpm dev", "sh-2"),
      terminalOpened("open-pnpm-dev", "Another window reopens pnpm dev", severalShells[1]),
    ],
  },
  {
    id: "shell-panel-workspace",
    group: GROUP,
    category: "normal",
    title: "Workspace's Terminal panel with no session selected",
    description:
      "No session or project is selected, yet the top bar shows the Terminal toggle, pressed, and the right pane holds the Terminal panel alone: the workspace's own terminals, user-level shells that start in the home folder, with zsh and brew upgrade (busy) here and not the git log shell of the Website project. Close both tabs to see the empty state, which says a terminal runs your own shell in your home folder; opening the panel from a closed toggle starts a shell on its own.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api], sessions, shellTerminals: [...workspaceShells, projectShell] }),
    preferences: { ...WIDE_TERMINAL, panelStacks: { workspace: { open: ["terminal"], shares: {} } } },
    steps: [showTerminal],
  },
  {
    id: "shell-panel-hub-session",
    group: GROUP,
    category: "normal",
    title: "Terminal beside a hub session's Report and Processes",
    description:
      "The hub session Hub is selected and its three panels are open: Report, Terminal and Processes, their toggles in that order in the top bar. The Terminal panel holds the workspace's terminals (zsh and brew upgrade), the same ones as with no session selected, not the Website project's git log shell.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web, api],
      sessions,
      pages: { [hubSession.id]: [pageOf("pc-hub", hubSession.id, { title: "Hub status", body: [{ type: "markdown", text: "Two sessions finished since the last report. Nothing needs your attention." }] }, 20)] },
      shellTerminals: [...workspaceShells, projectShell],
    }),
    preferences: { asideWidth: 720, panelStacks: { report: { open: ["report", "terminal", "processes"], shares: {} } } },
    processes: { trees: [processTreeOf("400:1", hubSession, "pnpm dev", 60, { ports: [5173], http_ports: [5173] })] },
    steps: [(ui) => ui.press(ui.session("Hub")), (ui) => ui.closeDrawer(), showTerminal],
  },
  {
    id: "shell-rename",
    group: GROUP,
    category: "normal",
    title: "Rename terminal dialog",
    description:
      "The Rename terminal dialog opened from the actions menu, its Name field holding the shell's current title. A name of blanks is refused with \"Name is required.\".",
    state: stateOf(severalShells),
    preferences: TERMINAL_ONLY,
    steps: [openWebsite, showTerminal, (ui) => terminalMenu(ui, "git log"), (ui) => ui.press(ui.t("shellTerminal.rename"))],
  },
  {
    id: "shell-close-busy",
    group: GROUP,
    category: "normal",
    title: "Closing a terminal that is busy",
    description:
      "Closing the shown tab, whose shell is running pnpm dev, asks first: a warning modal titled Close terminal whose first sentence names the terminal as a chip, then the warning that closing ends what runs there, and a destructive Close terminal button. An idle or exited tab closes without asking.",
    state: stateOf([shellTerminalOf("sh-1", web, "zsh", 0), shellTerminalOf("sh-2", web, "pnpm dev", 1, { busy: true })]),
    preferences: TERMINAL_ONLY,
    steps: [openWebsite, showTerminal, (ui) => terminalMenu(ui, "pnpm dev"), (ui) => ui.press(ui.t("shellTerminal.close"))],
  },
  {
    id: "shell-panel-reconnecting",
    group: GROUP,
    category: "exceptional",
    title: "Shell tab reconnecting",
    description:
      "The shell is running but its terminal socket never connects: after the first failed attempt the tab is covered by a grey spinner and \"Reconnecting the terminal…\", while the conversation view beside it is unaffected. The tab strip stays usable.",
    state: stateOf(oneShell),
    preferences: TERMINAL_ONLY,
    shellTerminal: "refuse",
    steps: [openWebsite, (ui) => ui.wait(1500)],
  },
  {
    id: "shell-panel-disconnected",
    group: GROUP,
    category: "exceptional",
    title: "Shell tab disconnected",
    description:
      "The automatic attempts are spent: the tab is covered by the unplugged icon, \"Terminal disconnected\" and a centred Reconnect button, reachable with F6. The conversation view beside it is unaffected.",
    state: stateOf(oneShell),
    preferences: TERMINAL_ONLY,
    shellTerminal: "refuse",
    terminalRetriesImmediate: true,
    steps: [openWebsite, (ui) => ui.wait(2000)],
  },
  {
    id: "shell-panel-holder-pending",
    group: GROUP,
    category: "exceptional",
    title: "Shell tab whose process cannot be reached",
    description:
      "The shown git log shell is still running but the daemon cannot reach it: the tab's view is covered by a grey spinner, \"Reconnecting to the terminal…\", and a line saying input is unavailable until the connection returns and that reconnection is automatic, with no button. The tab itself is unchanged, and so is the conversation view beside it. Press zsh or pnpm dev: those shells are reached as usual and show their terminals; press git log again for the cover. \"The daemon reaches the process again\" clears the cover and the shell connects; \"The daemon loses the process again\" covers it once more over the output drawn by then. The pane is widened to 560px so all three tabs show whole.",
    state: stateOf(outOfReachShells),
    preferences: WIDE_TERMINAL,
    steps: [openWebsite, showTerminal],
    liveChanges: holderLinkChanges("sh-3"),
  },
  {
    id: "shell-panel-holder-pending-recovered",
    group: GROUP,
    category: "exceptional",
    title: "Shell tab out of reach whose display was also recovered",
    description:
      "The shown git log shell carries both flags: its view has the one Reconnecting cover, and the recovered-display note mark still sits on the tab row after the tab strip, before New terminal and the actions menu, as in the recovered-shell scenario. The two stay side by side: the note says the screen was rebuilt, the cover that the process cannot be reached now. \"The daemon reaches the process again\" clears the cover while the note stays.",
    state: stateOf(outOfReachRecoveredShells),
    preferences: WIDE_TERMINAL,
    steps: [openWebsite, showTerminal],
    liveChanges: holderLinkChanges("sh-3"),
  },
];
