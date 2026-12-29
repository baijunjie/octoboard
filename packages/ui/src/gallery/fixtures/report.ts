import type { HubSessionColour, PageContent } from "../../protocol";
import type { Scenario } from "../scenario";
import type { Ui } from "../../fixtures/interact";
import { workspaceOf, pageOf, projectOf, processTreeOf, sessionOf, shellTerminalOf, snapshotState } from "../../fixtures/builders";
import { allPagesDeleted, latestPageDeleted, pagePushed } from "./liveChanges";

const GROUP = "Report panel";

const workspace_ = workspaceOf("c-1", "Main");
const project = projectOf("p-1", workspace_.id, "Search API");
/** A report that is only text and a table: the page most scenarios here need and do not look at. */
const summary = (title: string): PageContent => ({
  title,
  body: [{
    type: "markdown",
    text: "Two sessions finished since the last report. Nothing needs your attention.\n\n"
      + "| Session | Result |\n|---|---|\n| Add idempotency keys | Merged |\n| Audit the retry path | Needs review |\n\n"
      + "- Tests: 214 passed\n- Coverage: 91%",
  }],
});

// Four hub sessions keep empty, old, historical and newest reports independently.
const hub1 = sessionOf("s-hub-1", workspace_.id, undefined, "Hub", "idle", { colour: "yellow" });
const hub2 = sessionOf("s-hub-2", workspace_.id, undefined, "Hub 2", "idle", { colour: "lime" });
const emptyHub = sessionOf("s-hub-empty", workspace_.id, undefined, "No reports", "idle", { colour: "cyan" });
const oldHub = sessionOf("s-hub-old", workspace_.id, undefined, "Old report", "idle", { colour: "violet" });
const twoSessions = snapshotState({
  workspaces: [workspace_],
  projects: [project],
  sessions: [hub1, hub2, emptyHub, oldHub],
  pages: {
    [emptyHub.id]: [],
    [oldHub.id]: [pageOf("old-1", oldHub.id, summary("A day old"), 60 * 30)],
    [hub1.id]: [pageOf("h1-1", hub1.id, summary("Hub, first"), 60 * 6), pageOf("h1-2", hub1.id, summary("Hub, second"), 30)],
    [hub2.id]: [
      pageOf("h2-1", hub2.id, summary("Hub 2, first"), 60 * 5),
      pageOf("h2-2", hub2.id, summary("Hub 2, second"), 60 * 2),
      pageOf("h2-3", hub2.id, summary("Hub 2, third"), 10),
    ],
  },
});

// Project sessions that face the user push pages too. The Report panel is the selected session's own, beside the
// project's shared Files and Terminal panels: one session with pages, another whose pages must not show in it,
// and one with none.
const withReport = sessionOf("s-proj-report", workspace_.id, project.id, "Add idempotency keys", "idle");
const otherWithReport = sessionOf("s-proj-other", workspace_.id, project.id, "Audit the retry path", "idle");
const withoutReport = sessionOf("s-proj-empty", workspace_.id, project.id, "Tidy the fixtures", "idle");
const projectSessions = snapshotState({
  workspaces: [workspace_],
  projects: [project],
  sessions: [withReport, otherWithReport, withoutReport],
  pages: {
    [withReport.id]: [pageOf("pr-1", withReport.id, summary("Idempotency keys, first pass"), 60 * 4), pageOf("pr-2", withReport.id, summary("Idempotency keys, ready for review"), 20)],
    [otherWithReport.id]: [pageOf("po-1", otherWithReport.id, summary("Retry path audit"), 45)],
  },
});

/** Selects the project session and gives the Files panel, open beside the Report, time to read its folder. */
const openProjectSession = (title: string) => async (ui: Ui) => {
  await ui.press(ui.session(title));
  await ui.wait(400);
};

// A project session whose report changes while it is on screen.
const liveSession = sessionOf("s-proj-live", workspace_.id, project.id, "Plan the rollout", "idle");
const livePages = [
  pageOf("pl-1", liveSession.id, summary("Rollout, draft"), 60 * 3),
  pageOf("pl-2", liveSession.id, summary("Rollout, revised"), 60),
  pageOf("pl-3", liveSession.id, summary("Rollout, final"), 10),
];
const liveProject = snapshotState({ workspaces: [workspace_], projects: [project], sessions: [liveSession], pages: { [liveSession.id]: livePages } });

// Sessions whose page list the daemon refuses: a hub session that already holds pages from the
// snapshot, and ones that have none yet, so nothing but the failure is known about them.
const listFailure = { code: "internal_error", params: { detail: "database is locked" }, message: "database is locked" };
const stale = sessionOf("s-hub-stale", workspace_.id, undefined, "Stale pages", "idle", { colour: "yellow" });
const unlisted = sessionOf("s-hub-unlisted", workspace_.id, undefined, "Pages never listed", "idle", { colour: "cyan" });
const failedLists = snapshotState({
  workspaces: [workspace_],
  projects: [project],
  sessions: [stale, unlisted],
  pages: { [stale.id]: [pageOf("stale-1", stale.id, summary("Earlier report"), 60 * 3)] },
});

// Pages that still hold a form, from before a report page became read-only. Each hub session below holds one page, so a
// scenario picks its page by selecting the session.
const platforms = [{ value: "macos", label: "macOS" }, { value: "windows", label: "Windows" }, { value: "linux", label: "Linux" }];

/** Every kind of component, as a page stored before reports became read-only holds them. The Beta channel is chosen, so the notes that depend on it are shown. */
const everyComponent: PageContent = {
  title: "Release readiness",
  body: [
    {
      type: "markdown",
      text: "The **1.4.0** candidate passed its checks. Open points are in the table; run `pnpm verify` again after changing any of them.\n\n"
        + "| Check | Result | Duration |\n|---|:---:|---:|\n| Unit tests | passed | 41 s |\n| Packaging | passed | 3 min |\n| Upgrade from 1.3 | ~~failed~~ passed | 2 min |\n\n"
        + "```rust\nfn main() {\n    println!(\"release {}\", env!(\"CARGO_PKG_VERSION\"));\n}\n```\n\n"
        + "- [x] Changelog written\n- [ ] Announcement drafted",
    },
    {
      type: "section",
      heading: "Release",
      children: [
        { type: "text", name: "version", label: "Version", description: "The version the tag is cut as.", default: "1.4.0", placeholder: "1.4.0", required: true },
        { type: "radio", name: "channel", label: "Channel", description: "Where the build is published first.", default: "beta", options: [{ value: "stable", label: "Stable" }, { value: "beta", label: "Beta" }] },
        { type: "textarea", name: "beta_notes", label: "What should beta testers try?", description: "Shown to the testers with the build.", default: "The new report forms.", rows: 3, visible_when: { field: "channel", equals: "beta" } },
        { type: "select", name: "region", label: "Region", placeholder: "Choose an option", options: [{ value: "eu", label: "Europe" }, { value: "us", label: "United States" }, { value: "ap", label: "Asia Pacific" }] },
        { type: "checkboxes", name: "platforms", label: "Platforms", description: "At least one.", default: ["macos", "windows"], options: platforms, min_selected: 1 },
      ],
    },
    {
      type: "section",
      heading: "Schedule",
      children: [
        { type: "date", name: "freeze", label: "Code freeze", default: "2026-11-20" },
        { type: "time", name: "window", label: "Daily window", default: "09:30" },
        { type: "datetime", name: "launch", label: "Launch", description: "Local time.", default: "2026-11-27T10:00" },
      ],
    },
    {
      type: "columns",
      children: [
        { type: "callout", tone: "info", title: "Beta build", text: "Testers get this build first.", visible_when: { field: "channel", equals: "beta" } },
        { type: "key_values", items: [{ key: "Open findings", value: 3 }, { key: "Blocking", value: 0 }] },
      ],
    },
    {
      type: "section",
      children: [
        { type: "number", name: "retries", label: "Retries", description: "Between 0 and 10.", default: 3, min: 0, max: 10 },
        { type: "slider", name: "rollout", label: "Rollout", description: "Share of users reached first.", min: 0, max: 100, step: 5, default: 25 },
        { type: "toggle", name: "notify", label: "Notify subscribers", default: true },
      ],
    },
    { type: "choices", name: "decision", label: "Decision", options: [{ value: "ship", label: "Ship it" }, { value: "hold", label: "Hold" }, { value: "cancel" }] },
    { type: "submit", label: "Send answers" },
  ],
};

/** A form that was submitted: the inputs of every kind, and the choice buttons last, the pressed one marked. */
const decided: PageContent = {
  title: "Ship the release?",
  body: [
    { type: "markdown", text: "The candidate is ready. Pick the channel and say what to do." },
    { type: "text", name: "version", label: "Version", default: "1.4.0" },
    { type: "radio", name: "channel", label: "Channel", default: "stable", options: [{ value: "stable", label: "Stable" }, { value: "beta", label: "Beta" }] },
    { type: "select", name: "region", label: "Region", placeholder: "Choose an option", options: [{ value: "eu", label: "Europe" }, { value: "us", label: "United States" }] },
    { type: "checkboxes", name: "platforms", label: "Platforms", default: ["macos", "windows"], options: platforms },
    { type: "textarea", name: "notes", label: "Notes", default: "Mention the new report forms.", rows: 3 },
    { type: "date", name: "freeze", label: "Code freeze" },
    { type: "time", name: "window", label: "Daily window" },
    { type: "datetime", name: "launch", label: "Launch" },
    { type: "toggle", name: "notify", label: "Notify subscribers", default: true },
    { type: "choices", name: "decision", label: "Decision", options: [{ value: "ship", label: "Ship it" }, { value: "hold", label: "Hold" }] },
  ],
};

const inlineSketch = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="450" viewBox="0 0 240 90"><rect width="240" height="90" rx="8" fill="#4f7cff"/><circle cx="45" cy="45" r="24" fill="#ffd166"/><rect x="90" y="30" width="120" height="12" rx="6" fill="#fff"/><rect x="90" y="54" width="80" height="12" rx="6" fill="#fff" fill-opacity=".7"/></svg>')}`;

/** Markdown that tries to reach beyond the page: none of it does. */
const untrustedMarkdown: PageContent = {
  title: "Notes from the agent",
  body: [{
    type: "markdown",
    text: "Raw HTML stays the text it was written as: <b>not bold</b> and <script>alert(1)</script>.\n\n"
      + '<img src="https://example.com/tracker.png" alt="tracker">\n\n'
      + `An image that carries its own bytes is drawn:\n\n![Inline sketch](${inlineSketch})\n\n`
      + `[![Linked sketch](${inlineSketch})](https://example.com/sketch)\n\n`
      + "One that would be fetched stays its description: ![Build badge](https://example.com/badge.png)\n\n"
      + "Relative links, [the guide](./docs/guide.md) and [a heading](#notes), are plain text; [a web link](https://example.com/report) opens in the browser.",
  }],
};

/** A picture that carries its own bytes, a flat colour with a circle: three of them tell apart in the image dialog. */
const sketchOf = (fill: string, accent: string) =>
  `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 240 135"><rect width="240" height="135" rx="8" fill="${fill}"/><circle cx="120" cy="67" r="34" fill="${accent}"/></svg>`)}`;
// The corner status sits under the floating controls at fit. Zooming out reveals it.
const dashboard = `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="900" viewBox="0 0 1440 900">
  <rect width="1440" height="900" fill="#edf2f7"/>
  <rect width="1440" height="64" fill="#183047"/>
  <g font-family="sans-serif" font-size="24" fill="white">
    <text x="28" y="41">Dashboard</text>
    <circle cx="1320" cy="24" r="7" fill="#61e2ad"/><text x="1338" y="32">Online</text>
  </g>
  <g font-family="sans-serif" fill="#183047">
    ${["Requests", "Latency", "Uptime"].map((label, index) => `<g transform="translate(${36 + index * 464},100)">
      <rect width="440" height="176" rx="16" fill="white"/>
      <text x="28" y="52" font-size="25">${label}</text>
      <text x="28" y="131" font-size="54">${["26,048", "124 ms", "99.98%"][index]}</text>
    </g>`).join("")}
    <rect x="36" y="312" width="1368" height="552" rx="16" fill="white"/>
    <text x="64" y="375" font-size="32">Requests by hour</text>
    ${[120, 230, 189, 142, 98, 244, 200, 172, 256, 330, 326, 222, 160, 137, 200, 180, 255, 374, 310, 285, 255, 162, 198, 124].map((height, index) =>
      `<rect x="${72 + index * 54}" y="${810 - height}" width="38" height="${height}" rx="5" fill="#2a9d8f"/>`).join("")}
  </g>
</svg>`)}`;
const gallery: PageContent = {
  title: "Dashboard before and after",
  body: [{
    type: "markdown",
    image_sources: { shot: { path: `${project.path}/screenshots/staging.svg`, launchable: false } },
    text: `[shot]: ${dashboard}\n\n`
      + "Three screenshots of the dashboard:\n\n"
      + `![Dashboard before](${sketchOf("#4f7cff", "#ffd166")})\n\n`
      + "![Dashboard in staging][shot]\n\n"
      + `![Dashboard after](${sketchOf("#8d5a97", "#f4a261")})`,
  }],
};

const formHub = (id: string, title: string, colour: HubSessionColour) => sessionOf(id, workspace_.id, undefined, title, "idle", { colour });
const everyHub = formHub("s-form-all", "Every component", "teal");
const decidedHub = formHub("s-form-decided", "Release decided", "cyan");
const untrustedHub = formHub("s-form-untrusted", "Untrusted Markdown", "orange");
const imagesHub = formHub("s-form-images", "Report with pictures", "pink");
const formPages = snapshotState({
  workspaces: [workspace_],
  projects: [project],
  sessions: [everyHub, decidedHub, untrustedHub],
  pages: {
    [everyHub.id]: [pageOf("pf-all", everyHub.id, everyComponent, 10)],
    [decidedHub.id]: [pageOf("pf-decided", decidedHub.id, decided, 60, {
      version: "1.4.0", channel: "beta", region: "eu", platforms: ["macos", "windows"], notes: "Mention the new report forms.", freeze: "2026-11-20", window: "09:30", launch: "2026-11-27T10:00", notify: true, decision: "ship",
    })],
    [untrustedHub.id]: [pageOf("pf-untrusted", untrustedHub.id, untrustedMarkdown, 10)],
  },
});

// Its own state: a session added to `formPages` would show in the sidebar of every scenario that shares it.
const imagesPages = snapshotState({
  workspaces: [workspace_],
  projects: [project],
  sessions: [imagesHub],
  pages: { [imagesHub.id]: [pageOf("pf-images", imagesHub.id, gallery, 10)] },
});

/** Selects the hub session and brings its Report into view. */
const openForm = (title: string) => async (ui: Ui) => {
  await ui.press(ui.session(title));
  await ui.showPanel("report");
};

const panelState = snapshotState({
  workspaces: [workspace_],
  projects: [project],
  sessions: [withReport],
  pages: { [withReport.id]: [pageOf("pc-1", withReport.id, summary("Idempotency keys, ready for review"), 20)] },
  shellTerminals: [shellTerminalOf("sh-report", project, "zsh", 0)],
});
const switchingProject = projectOf("p-panel-switch", workspace_.id, "Website");
const switchingSession = sessionOf("s-panel-switch", workspace_.id, switchingProject.id, "Adjust the page layout", "idle");
const threePanelState = snapshotState({
  workspaces: [workspace_],
  projects: [project, switchingProject],
  sessions: [withReport, withoutReport, switchingSession],
  pages: { [withReport.id]: [pageOf("pc-1", withReport.id, summary("Idempotency keys, ready for review"), 20)] },
  shellTerminals: [shellTerminalOf("sh-report", project, "zsh", 0)],
});
const panelProcesses = { trees: [processTreeOf("400:1", withReport, "pnpm dev", 60, { ports: [5173], http_ports: [5173] })] };

export const reportScenarios: Scenario[] = [
  {
    id: "report-three-panels",
    group: GROUP,
    category: "normal",
    title: "Three panels in two columns",
    description: "Report fills the first column, with Terminal above Files in the second. The saved pane width is 720px before any viewport clamp, split into two columns with their 10px gap and 16px outer spacing. Adding or removing a column preserves the remaining cards' widths by changing the group's total width, until the docked group's 720px limit or the floating group's available space requires narrower cards. Close Report in the initial layout: Terminal and Files stack in one column, keeping their displayed card widths. Select Tidy the fixtures in Search API or Adjust the page layout in Website, either with Report still open or after closing it: the remaining pair keeps the same narrow width. Opening or closing a card without changing the column count keeps the group width. Drag the full-height grip between columns or the height separator between Terminal and Files; both remain operable when the group floats. While the group is visible, an individual top-bar panel icon toggles only its card; the others stay visible until the last card is closed. With the sidebar visible the group docks from 1254px. At 1168px it floats; hide the sidebar with its top-bar toggle to dock both columns beside a terminal of at least 400px, then show the sidebar to float the group again. Choose Tablet portrait (768px) or Phone (390px): the sidebar becomes a drawer and only one right-hand card is shown; swipe towards the start to cycle through available panels, or towards the end to close it.",
    state: threePanelState,
    preferences: { asideWidth: 720, panelStacks: { project: { open: ["terminal", "files"], shares: {} } } },
    steps: [openProjectSession(withReport.title), (ui) => ui.closeDrawer(), (ui) => ui.showPanel("report")],
  },
  {
    id: "report-four-panels",
    group: GROUP,
    category: "normal",
    title: "Four panels in two columns",
    description: "Report and Terminal stack in the first column, Files and Processes in the second. Each column keeps at least 260px. A full-height grip changes their widths together: drag it, or focus it and press Left or Right; Shift makes a larger step, Home and End reach the limits, and double-click restores equal widths. The chosen proportion is remembered for this owner kind. Each column has its own height separator. While the group floats visibly, each panel’s top-bar icon toggles only its card, leaving the other open cards visible; closing the last card hides the group. When the two-column group fits beside the visible sidebar and a 400px terminal, both Report and Terminal offer Maximize panel. Otherwise the entire group floats over the conversation view, retaining its two columns and all four open cards; at 768px and narrower it becomes one card at a time. Close a card to see the remaining cards fill columns in Report, Terminal, Files, Processes order, with at most two in each column.",
    state: panelState,
    preferences: { asideWidth: 720, panelStacks: { project: { open: ["terminal", "files", "processes"], shares: {} } } },
    processes: panelProcesses,
    steps: [openProjectSession(withReport.title), (ui) => ui.closeDrawer(), (ui) => ui.showPanel("report")],
  },
  {
    id: "report-floating-stack",
    group: GROUP,
    category: "normal",
    title: "All open panels in a floating group",
    description: "The right pane is set to float even on a wide screen. Hovering its group icon in the top bar reveals Report, Terminal and Files together over a conversation view that keeps the full available width. Individual panel toggles also reveal the whole group. The window's right-edge trigger is 48px wide, matching the left rail: rest there for 200ms to reveal the group, or cross it briefly and leave to confirm it stays hidden. Moving from a top-bar trigger through the small gap directly below it into the revealed cards keeps the group visible, including when the pointer pauses in that gap. Moving away from this connecting strip still hides the group after the normal delay. On the left, a 200ms pause over blank rail space reveals the sidebar; workspace avatars keep their separate 130ms delay, while Usage, Settings and other action buttons are excluded. Move away to hide it after a short delay, then compare those three entry points. Move onto the width grip along its terminal-side edge and drag it: the grip remains reachable and resizing keeps the group visible, with a 546px minimum for its two columns. Clicking the group icon restores docking on a wide screen. At 800px the sidebar can remain docked while the right group floats automatically; clicking either side’s group icon reveals its floating group and keeps it visible on repeated clicks, preserving the saved docking preference. While the group is visible, an individual panel icon closes its open card or opens its closed card; other open cards remain visible, and closing the last card hides the group. When the group is hidden, pressing an individual icon first reveals the group without closing that icon’s already-open card. A card’s X also closes that card; leaving the group or pressing Escape dismisses it without closing its cards. Its height separators and outer width grip remain operable while it floats. Choose Phone (390px): at 768px and narrower the edge trigger and group icon are absent, and this same view opens Report as a single floating card. Swipe towards the start to cycle available cards and towards the end to close the shown card; individual panel toggles retain the mobile one-card interaction.",
    state: panelState,
    preferences: { asideDocked: false, asideWidth: 320, panelStacks: { project: { open: ["terminal", "files"], shares: {} } } },
    steps: [
      openProjectSession(withReport.title),
      (ui) => ui.closeDrawer(),
      (ui) => ui.floatPane((name) => [ui.t("titleBar.aside.dock"), ui.t("titleBar.aside.show")].includes(name), "report"),
    ],
  },
  {
    id: "report-maximized-stacked",
    group: GROUP,
    category: "normal",
    title: "Report maximized beside stacked panels",
    description: "Report fills its original column and the conversation area. Files stays above Processes at the same width and height. Restore the report, adjust the column widths, then maximize it again. The boundary beside Files and Processes should stay in place.",
    minWidth: 1254,
    state: panelState,
    preferences: { asideWidth: 834, panelStacks: { project: { open: ["files", "processes"], shares: {} } } },
    processes: panelProcesses,
    steps: [openProjectSession(withReport.title), (ui) => ui.closeDrawer(), (ui) => ui.pressInPanel("report", ui.t("panel.maximize"))],
  },
  {
    id: "report-maximized",
    group: GROUP,
    category: "normal",
    title: "Report panel maximized",
    description: "Report covers the conversation view's area, keeping its page and pager, while Terminal fills the first column and Files and Processes stack in the second. The full-height grip still adjusts the widths of the remaining two columns while Report is maximized. Restore panel size returns Report above Terminal and puts Files above Processes, preserving the chosen column proportion. Restoring or maximizing leaves the report page and shell in place.",
    // Floating cards have no maximize control.
    minWidth: 1254,
    state: panelState,
    preferences: { asideWidth: 720, panelStacks: { project: { open: ["terminal", "files", "processes"], shares: {} } } },
    processes: panelProcesses,
    steps: [openProjectSession(withReport.title), (ui) => ui.closeDrawer(), (ui) => ui.pressInPanel("report", ui.t("panel.maximize"))],
  },
  {
    id: "report-two-hub-sessions",
    group: GROUP,
    category: "normal",
    title: "Latest of several reports",
    state: twoSessions,
    description: "The latest of the hub session's three reports is shown; pagination belongs to the selected hub session. Under \"Live changes\", push a new page while the latest report is open. The third page stays in view, the pager reads 3 / 4, and the Report toggle shows a badge with 1. Choose Next page to see the new report and clear the badge. Deleting the newest page while it is in view moves to the newest remaining page. On a fresh run, delete all pages and then push a page to see it fill the empty panel immediately. Choose Phone (390px) to see the layout at 768px and narrower: the Report card floats over the hub session's conversation view instead of docking beside it, with a dimmed strip of the conversation view beside it, reaching the window's start edge since no rail stands there, that closes it when pressed. The card keeps its header, the page arrows and count and Close panel; opening it with a mouse or the keyboard moves focus into the card, onto the page arrows' first enabled button (Previous page, on the last page shown).",
    steps: [
      (ui) => ui.press(ui.session("Hub 2")),
      (ui) => ui.showPanel("report"),
    ],
    liveChanges: [
      latestPageDeleted("delete-latest", "Hub 2's newest page is deleted", hub2.id),
      allPagesDeleted("delete-all", "All of Hub 2's pages are deleted", hub2.id),
      pagePushed("push-page", "A new page is pushed to Hub 2", pageOf("h2-new", hub2.id, summary("Hub 2, pushed live"), 0)),
    ],
  },
  {
    id: "report-components",
    group: GROUP,
    category: "normal",
    title: "Stored page with every kind of component, its form never submitted",
    description: "A page title over a Markdown block with a table, code and a task list, then a section with a heading, one without, every kind of input with its label, description and default, shown read-only as values to read: a plain 1px border with no fill or shadow, text at full strength and selectable, nothing to edit or press, and no submit or choice buttons, though the page holds them. A row of two columns holds a note for beta builds beside key-values. The Beta channel is the default, so the beta testers' notes and that note show (the two columns sit side by side only in a wide panel: Maximize panel). The Region select has nothing chosen and shows an empty read-only field, with no \"Choose an option\" prompt and its label at full strength; a page that was never answered shows no input prompts at all. Pick Light or Dark with the page's Theme control: the page takes the application's appearance and direction. The card is on the sidebar's colour, as every panel card is.",
    state: formPages,
    steps: [openForm(everyHub.title)],
  },
  {
    id: "report-markdown-untrusted",
    group: GROUP,
    category: "normal",
    title: "Images and links in report Markdown",
    description: "The first sketch opens in the image viewer. The second links to a web page and has a separate preview button. Raw HTML and relative links are plain text, and the remote image shows its description.",
    state: formPages,
    steps: [openForm(untrustedHub.title)],
  },
  {
    id: "report-markdown-images",
    group: GROUP,
    category: "normal",
    title: "Stepping through a report page's pictures",
    description: "A page with three pictures in its Markdown, the second opened in the image dialog: Previous and Next buttons sit beside its name (both enabled, one picture on each side), and Left and Right step through the pictures in the page's order as the file viewer steps through files; the dialog's name follows the picture's description, and the first and the last picture disable their end. The second picture shows its source path, format, dimensions and size above the canvas, with actions to copy the path, reveal the file and open it. The other two keep the image details without a path or file actions. At 1492 × 1050 the bar covers the Online indicator. Zoom out to reveal it, down to half the fitted scale, then return with Zoom to fit.",
    hostActions: true,
    state: imagesPages,
    steps: [openForm(imagesHub.title), (ui) => ui.press("Dashboard in staging")],
  },
  {
    id: "report-submitted",
    group: GROUP,
    category: "normal",
    title: "Stored page submitted before reports became read-only",
    description: "The page was submitted earlier, so it shows the values it was submitted with, not its defaults, in the read-only look: text fields and text areas keep a plain 1px border with no fill or shadow and their text at full strength, still selectable; so do the date, time and date and time fields, with their segments readable but not editable and the calendar buttons of the date and the date and time ones unavailable, their glyph undimmed, like the Region select's chevron, whose label is at full strength like every other label and whose value, Europe, reads as plain text. A Submitted badge sits in the panel header after the page's time, with the pressed choice, Ship it, marked and the other unavailable (the page is taller than the panel at the default height: scroll to the Decision at its end).",
    state: formPages,
    steps: [openForm(decidedHub.title)],
  },
  {
    id: "report-no-pages",
    group: GROUP,
    category: "normal",
    title: "No reports",
    state: twoSessions,
    steps: [
      (ui) => ui.press(ui.session("No reports")),
    ],
  },
  {
    id: "report-one-old-page",
    group: GROUP,
    category: "normal",
    title: "One old report",
    description: "The page was pushed more than a day ago, so the time in the panel header, after the pager, carries its date; a page pushed today shows the time alone.",
    state: twoSessions,
    steps: [
      (ui) => ui.press(ui.session("Old report")),
    ],
  },
  {
    id: "report-project-session",
    group: GROUP,
    category: "normal",
    title: "Project session with a report",
    description: "A project session that has pages: the right pane stacks a Report card above the project's Files card, and the top bar offers the Report, Terminal and Files toggles in that order, the order the cards stack, Report and Files pressed. On a wide screen, close Report and reopen it from the top bar. It opens maximized over the conversation view. Choose Restore panel size to return it to the stack. The Report shows only the selected session's two pages, on the latest, not those of the project's other session. Selecting that other session swaps the Report for its own page; the Files card stays as it was. Choose Phone (390px) to see the layout at 768px and narrower: the Report floats over the terminal as the only card, as a hub session's does, and the top bar lists the Report, Terminal and Files toggles, Report pressed. The \"Live changes\" buttons delete the newest page (the pager moves back and the count drops), delete all of the session's pages (the card and its toggle go, the terminal uncovered) and push a page (at 768px and narrower only the toggle returns, not pressed: the card does not float again until the toggle is pressed; wider, the Report opens again, maximized over the conversation view's area, as the agent pushing a page does).",
    state: projectSessions,
    steps: [openProjectSession(withReport.title), (ui) => ui.showPanel("report")],
    liveChanges: [
      latestPageDeleted("delete-latest", "The newest page is deleted", withReport.id),
      allPagesDeleted("delete-all", "All pages are deleted", withReport.id),
      pagePushed("push-page", "A page is pushed", pageOf("pr-new", withReport.id, summary("Idempotency keys, pushed live"), 0)),
    ],
  },
  {
    id: "report-project-closed",
    group: GROUP,
    category: "normal",
    title: "New pages while the project report is closed",
    description: "The Report toggle shows a yellow badge for the two new pages. The two earlier pages do not count. Switch sessions and back to see that the count stays with this session. Open Report from the top bar. On a wide screen it opens maximized over the conversation view. Opening it marks the older of the two new pages as seen, leaving a badge with 1 and the label \"Hide report panel (1 unseen page)\". Choose Next page to see the other new page and clear the badge. Deleting the newest page under Live changes before opening Report also reduces the count.",
    state: projectSessions,
    preferences: { closedReportPanels: [withReport.id] },
    // The pages arrive while the session is not selected, as they do for a session out of sight: one pushed while its
    // Report is on screen would open and maximize the panel, so no closed panel would hold them.
    steps: [
      (ui) => ui.daemonEvents(
        { type: "page_created", page: pageOf("pr-3", withReport.id, summary("Idempotency keys, review notes"), 1) },
        { type: "page_created", page: pageOf("pr-4", withReport.id, summary("Idempotency keys, final checks"), 0) },
      ),
      openProjectSession(withReport.title),
    ],
    liveChanges: [latestPageDeleted("delete-latest", "The newest page is deleted", withReport.id)],
  },
  {
    id: "report-project-no-pages",
    group: GROUP,
    category: "normal",
    title: "Project session with no reports",
    description: "A project session that has pushed nothing: the top bar offers only the Terminal and Files toggles and the pane holds Files, with no Report toggle or card.",
    state: projectSessions,
    steps: [openProjectSession(withoutReport.title)],
  },
  {
    id: "report-maximized-by-update",
    group: GROUP,
    category: "normal",
    title: "Report maximizing itself as the agent updates a page",
    // Maximizing needs a docked group in one column beside the rail, sidebar and 400px terminal.
    minWidth: 984,
    description: "The Report and Files panels were open side by side when the agent updated its newest page: the Report panel is now maximized over the conversation view's area on the updated page, which reads its new title, and Files stays in the column. Restore the panel and push a page under Live changes. The updated page stays in view at the restored size and the badge shows 1. A push after closing the panel reopens it maximized.",
    state: liveProject,
    steps: [
      openProjectSession(liveSession.title),
      (ui) => ui.showPanel("report"),
      (ui) => ui.wait(400),
      (ui) => ui.daemonEvents({ type: "page_updated", page: { ...livePages[2]!, content: summary("Rollout, final (updated)"), content_revision: 1 } }),
    ],
    liveChanges: [
      pagePushed("push-page", "A page is pushed", pageOf("pl-new", liveSession.id, summary("Rollout, pushed live"), 0)),
    ],
  },
  {
    id: "report-list-failed",
    group: GROUP,
    category: "exceptional",
    title: "Reports that could not be listed, none known yet",
    description: "The hub session has no page the panel knows of, so the failure takes the panel's place in the empty-state shape, under the panel header: a danger glyph, the heading and the application's generic sentence. The daemon's raw message sits on a surface of its own under the sentence, with Try again as the only button below it.",
    state: failedLists,
    pageListErrors: { [unlisted.id]: listFailure },
    steps: [
      (ui) => ui.press(ui.session("Pages never listed")),
    ],
  },
  {
    id: "report-project-list-failed",
    group: GROUP,
    category: "exceptional",
    title: "Project session whose reports could not be listed",
    description: "A project session whose page listing failed, with nothing known of its pages: the Report toggle is still offered, ahead of Terminal and Files, and its card sits above Files with the failure in place of a page, under the panel header, with the daemon's raw message on a surface of its own under the sentence and Try again below it.",
    state: projectSessions,
    pageListErrors: { [withoutReport.id]: listFailure },
    steps: [openProjectSession(withoutReport.title)],
  },
  {
    id: "report-list-failed-with-pages",
    group: GROUP,
    category: "exceptional",
    title: "Reports that could not be listed again, earlier ones kept",
    description: "The page already in hand stays readable with no Alert above it. A small warning mark sits in the panel header right after the title Report, ahead of the pager, named \"Could not load the pages of this session\".",
    state: failedLists,
    pageListErrors: { [stale.id]: listFailure },
    steps: [
      (ui) => ui.press(ui.session("Stale pages")),
    ],
  },
  {
    id: "report-list-failed-with-pages-details",
    group: GROUP,
    category: "exceptional",
    title: "Reports that could not be listed again, mark opened",
    description: "The warning mark after Report is hovered, and its popover leads with \"Could not load the pages of this session.\", then the application's generic sentence about the failure, the daemon's raw message under it, and Try again, over the page that stays readable.",
    state: failedLists,
    pageListErrors: { [stale.id]: listFailure },
    steps: [
      (ui) => ui.press(ui.session("Stale pages")),
      (ui) => ui.showPanel("report"),
      (ui) => ui.hoverStatusMark(ui.t("report.listFailed")),
    ],
  },
];

// The visual components of a page: columns, tabs, callouts, key-values, stats, code, diffs, copyable text and tables.
// Each session holds one page, so a scenario picks its page by the session's title.
const retryDiff = [
  "--- a/src/retry.rs",
  "+++ b/src/retry.rs",
  "@@ -12,7 +12,10 @@ impl Retry {",
  "     pub fn delay(&self, attempt: u32) -> Duration {",
  "-        self.base * attempt",
  "+        let jitter = self.jitter(attempt);",
  "+        // The jitter is drawn from the configured range and capped at a quarter of the base delay, so a long wait never doubles",
  "+        self.base * 2u32.pow(attempt) + jitter",
  "     }",
  " ",
  "     pub fn exhausted(&self, attempt: u32) -> bool {",
  "-        attempt > 3",
  "+        attempt >= self.max_attempts",
  "     }",
].join("\n");

const retryCode = [
  "pub fn delay(&self, attempt: u32) -> Duration {",
  "    // The jitter is drawn from the configured range and capped at a quarter of the base delay, so a long wait never doubles",
  "    let jitter = self.jitter(attempt);",
  "    self.base * 2u32.pow(attempt) + jitter",
  "}",
].join("\n");

/** Every component whose texts are no full Markdown, with marks in each of them, and the blocks whose content stays as
 * written. */
const markedReport: PageContent = {
  title: "**发布检查** 报告",
  body: [
    { type: "columns", children: [
      { type: "stat", label: "**通过**的测试", value: "**214** 项", change: "比上周 *+12*", trend: "up", sentiment: "positive" },
      { type: "stat", label: "`main` 覆盖率", value: "91%", change: "~~93%~~ 下降", trend: "down", sentiment: "negative" },
    ] },
    { type: "callout", tone: "warning", title: "**注意：**上线前先备份", text: "正文是完整的 Markdown，**照旧显示**。" },
    { type: "section", heading: "**基本信息**", children: [
      { type: "key_values", items: [
        { key: "**版本**", value: "`1.4.0`" },
        { key: "变更", value: "- 新增 **导出** 功能\n- 修复登录超时，重试次数改为可配置，默认值保持不变\n- 移除旧接口" },
        { key: "负责人", value: "**林**，备份人见[值班表](https://example.com/oncall)\n\n夜间联系值班电话" },
        { key: "忽略规则", value: "src/**/*.snap、*.lock、snake_case_name" },
      ] },
      { type: "table", caption: "**模块**状态", columns: [{ label: "**模块**" }, { label: "状态" }], rows: [
        ["`api`", "**通过**"], ["`web`", "~~阻塞~~ 已修复"], ["worker", "见[记录](https://example.com/log)"],
      ] },
    ] },
    { type: "divider", label: "**原样**保留的内容" },
    { type: "code", label: "`retry.ts` 的**片段**", language: "ts", code: "const total = a ** b; // **not bold**" },
    { type: "copyable", label: "**发布命令**", text: "release --tag **1.4.0**" },
    { type: "tabs", tabs: [
      { label: "**图表**", children: [{ type: "chart", height: 360, option: { title: { text: "**每周**构建" }, legend: {}, xAxis: { type: "category", data: ["**周一**", "周二", "周三"] }, yAxis: { type: "value" }, series: [{ type: "bar", name: "`main`", data: [12, 18, 9] }, { type: "bar", name: "**发布**", data: [3, 5, 4] }] } }] },
      { label: "说明", children: [{ type: "markdown", text: "第二个标签页。" }] },
    ] },
  ],
};
const markedHub = sessionOf("s-hub-marked", workspace_.id, undefined, "发布检查", "idle", { colour: "blue" });

/** Stats in columns, then every tone of callout, key-values, code, a diff and both kinds of copyable block, with a rule
 * between blocks: plain and labelled in the page's body, in a section, in a column (a section, as the daemon asks for
 * a column of several components) and with a label long enough to wrap. */
const visualReport: PageContent = {
  title: "Retry audit",
  body: [
    {
      type: "columns",
      children: [
        { type: "stat", label: "Open findings", value: 12, change: "3 fewer than last week", trend: "down", sentiment: "positive" },
        { type: "stat", label: "p95 latency (ms)", value: 1480, change: "+60 ms", trend: "up", sentiment: "negative" },
        { type: "stat", label: "Flaky tests", value: 2, change: "No change", trend: "flat", sentiment: "neutral" },
      ],
    },
    { type: "divider" },
    {
      type: "columns",
      children: [
        {
          type: "key_values",
          items: [
            { key: "Branch", value: "fix/retry-backoff" },
            { key: "Commit", value: "3f9c2ab" },
            { key: "Tests passed", value: 214 },
            { key: "Coverage (%)", value: 91.2 },
            { key: "Docs updated", value: false },
          ],
        },
        {
          type: "section",
          children: [
            { type: "stat", label: "Median retries per request", value: "1.3" },
            { type: "divider", label: "Latency" },
            { type: "stat", label: "Median latency (ms)", value: 38 },
          ],
        },
      ],
    },
    { type: "divider", label: "Findings" },
    { type: "callout", tone: "info", title: "Heads up", text: "The audit covers `src/retry.rs` only; the **client** wrappers are out of scope." },
    { type: "callout", tone: "success", title: "Backoff fixed", text: "Delays now grow exponentially and carry the configured jitter." },
    {
      type: "section",
      heading: "Open risks",
      children: [
        { type: "callout", tone: "warning", title: "Needs review", text: "The attempt limit is read from the environment and has no upper bound." },
        { type: "divider" },
        { type: "callout", tone: "danger", text: "Requests that reach the limit are dropped without a log line." },
      ],
    },
    { type: "divider", label: "The code the audit changed, the diff against the previous release and the commands that reproduce each finding on a clean checkout" },
    { type: "code", label: "Delay calculation", language: "rust", code: retryCode },
    { type: "diff", label: "src/retry.rs", diff: retryDiff },
    { type: "copyable", label: "Reproduce with", text: "pnpm --filter @octoboard/daemon test retry -- --reporter verbose --coverage --test-timeout 30000 --no-file-parallelism" },
    { type: "copyable", label: "Suggested commit message", monospace: false, text: "Back off exponentially with jitter and stop at the configured attempt limit" },
  ],
};

/** Tabs holding other components, the last label long enough to test the tab strip. */
const tabbedReport: PageContent = {
  title: "Audit results",
  body: [
    {
      type: "tabs",
      tabs: [
        {
          label: "Summary",
          children: [
            { type: "key_values", items: [{ key: "Findings", value: 12 }, { key: "Blocking", value: 2 }, { key: "Reviewed", value: true }] },
            { type: "divider", label: "Blocking" },
            { type: "callout", tone: "warning", text: "Two findings block the release." },
          ],
        },
        { label: "Changes", children: [{ type: "diff", label: "src/retry.rs", diff: retryDiff }] },
        { label: "Code", children: [{ type: "code", language: "rust", label: "Delay calculation", code: retryCode }] },
        { label: "Cross-region replication check", children: [{ type: "copyable", label: "Command", text: "pnpm run replication:check --all-regions" }] },
      ],
    },
  ],
};

/** The table the sorting and filtering scenarios work on: numbers in one column, a yes/no column and empty cells. */
const findingsTable: Extract<PageContent["body"][number], { type: "table" }> = {
  type: "table",
  caption: "Findings by area",
  columns: [{ label: "Area" }, { label: "Owner" }, { label: "Severity" }, { label: "Unresolved" }, { label: "Fixed" }, { label: "Notes" }],
  rows: [
    ["Retry path", "Mara", "High", 7, false, "Backoff ignores the jitter setting"],
    ["Request signing", "Jonas", "Medium", 12, true, null],
    ["Rate limiting", "Mara", "Low", 3, false, "Limits are per process, not per key"],
    ["Pagination", "Ines", "Medium", 25, false, null],
    ["Webhooks", "Jonas", "High", 1, true, "Retries stop after the first failure"],
    ["Idempotency keys", "Ines", "Low", 9, true, null],
    ["Audit log", "Mara", "Medium", 4, false, "Entries are not ordered across shards"],
    ["Timeouts", "Jonas", "Low", null, false, "No data yet"],
  ],
};

/** Every level of the page's headings at once: a table with its controls, then a section holding one with them left off, a
 * chart and a section of its own, whose table has a long title and scrolls in its own frame. */
const tablesReport: PageContent = {
  title: "Open findings",
  body: [
    findingsTable,
    {
      type: "section",
      heading: "Release",
      children: [
        {
          type: "table",
          caption: "Release gates",
          sortable: false,
          filterable: false,
          columns: [{ label: "Gate" }, { label: "Status" }, { label: "Duration (s)", align: "end" }],
          rows: [["Unit tests", "passed", 41], ["Packaging", "passed", 180], ["Upgrade from 1.3", "failed", 120]],
        },
        {
          type: "chart",
          height: 240,
          option: {
            title: { text: "Gate duration (s)", left: 0 },
            grid: { left: 40, right: 8, top: 48, bottom: 28 },
            xAxis: { type: "category", data: ["Unit tests", "Packaging", "Upgrade"] },
            yAxis: { type: "value" },
            series: [{ type: "bar", data: [41, 180, 120] }],
          },
        },
        {
          type: "section",
          heading: "Load test",
          children: [
            {
              type: "table",
              caption: "Latency, error rate and cache hit ratio by region over the seven days before the release candidate was cut",
              columns: [
                { label: "Region" }, { label: "Requests per second" }, { label: "Median latency (ms)" }, { label: "p95 latency (ms)" },
                { label: "p99 latency (ms)" }, { label: "Error rate (%)" }, { label: "Retries per request" }, { label: "Cache hit ratio (%)" }, { label: "Healthy" },
              ],
              rows: [
                ["eu-central", 1840, 42, 180, 410, 0.4, 1.1, 93, true],
                ["us-east", 3120, 38, 150, 380, 0.2, 1.0, 95, true],
                ["ap-south", 960, 77, 340, 820, 1.6, 1.9, 81, false],
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** A page with a block to copy. */
const withCopy: PageContent = {
  title: "Run the migration",
  body: [{ type: "copyable", label: "Command", text: "pnpm --filter @octoboard/daemon migrate --dry-run" }],
};

const visualHub = formHub("s-visual-components", "Visual components", "teal");
const tabsHub = formHub("s-visual-tabs", "Tabs", "lime");
const tablesHub = formHub("s-visual-tables", "Tables", "yellow");
const sortedHub = formHub("s-visual-table-sorted", "Table sorted and filtered", "cyan");
const noMatchHub = formHub("s-visual-table-no-match", "Table with no match", "violet");
const copiedHub = formHub("s-visual-copy", "Copy a command", "orange");
const visualPages = snapshotState({
  workspaces: [workspace_],
  projects: [project],
  sessions: [visualHub, tabsHub, tablesHub, sortedHub, noMatchHub, copiedHub],
  pages: {
    [visualHub.id]: [pageOf("pv-components", visualHub.id, visualReport, 10)],
    [tabsHub.id]: [pageOf("pv-tabs", tabsHub.id, tabbedReport, 10)],
    [tablesHub.id]: [pageOf("pv-tables", tablesHub.id, tablesReport, 10)],
    [sortedHub.id]: [pageOf("pv-sorted", sortedHub.id, { title: "Open findings", body: [findingsTable] }, 10)],
    [noMatchHub.id]: [pageOf("pv-no-match", noMatchHub.id, { title: "Open findings", body: [findingsTable] }, 10)],
    [copiedHub.id]: [pageOf("pv-copy", copiedHub.id, withCopy, 30)],
  },
});

export const reportVisualScenarios: Scenario[] = [
  {
    id: "report-visual-components",
    group: GROUP,
    category: "normal",
    title: "Page with stats, callouts, key-values, code, diff and copyable blocks",
    description: "Three stats side by side, each with its figure and change: a down arrow in green, an up arrow in red and a right arrow in grey. A plain rule separates them from a second row of columns: key-values beside a column of two stats with a labelled rule between them. A rule labelled Findings, its label at the start in small muted text, leads into callouts of each tone (information, success, then warning and error in a section headed Open risks with a plain rule between them, the last callout without a title). A rule whose label is long wraps it over several lines. Then a code block, a diff whose added lines are tinted green and removed lines red, and two copyable blocks, one monospace and one in the page's own font, on the code block's surface with the copy button over the top end corner of each. A line too long for the code, the diff and the monospace block scrolls sideways inside it, the copy button staying in its corner; the page's own font wraps. Choose Phone (390px) with the page's width control: the columns stack one under the other.",
    state: visualPages,
    steps: [openForm(visualHub.title)],
  },
  {
    id: "report-text-markdown",
    group: GROUP,
    category: "normal",
    title: "Page whose titles, labels, values and cells hold Markdown marks",
    description: "Every text outside the Markdown blocks draws its bold, italic, strikethrough, inline code and links in place, at the size and line height around it: the page's title, two stats, a callout's title, a section's heading, key-values (one value a bulleted list whose wrapped line starts under its text, one two paragraphs with a small gap between them; the ignore patterns keep their asterisks), the table's caption, headers and cells, the rule's label, the captions of the code and copyable blocks, and the tabs' names. The code and the copyable text keep their asterisks, as they are copied. The chart draws plain text, so its title, legend and axis only lose the marks. Sort the table by 模块, and filter it by 阻塞.",
    state: snapshotState({ workspaces: [workspace_], projects: [project], sessions: [markedHub], pages: { [markedHub.id]: [pageOf("marked-1", markedHub.id, markedReport, 5)] } }),
    steps: [openForm(markedHub.title)],
  },
  {
    id: "report-tabs",
    group: GROUP,
    category: "normal",
    title: "Page with tabs",
    description: "A tab strip of four tabs, the first selected, over its panel with key-values, a rule labelled Blocking and a callout; the last tab's label is long. Select the other tabs to see a diff, a code block and a copyable block in their own panels, whose longest line scrolls sideways in its block (the code and the diff) or wraps (the copyable block).",
    state: visualPages,
    steps: [openForm(tabsHub.title)],
  },
  {
    id: "report-tables",
    group: GROUP,
    category: "normal",
    title: "Page with tables, a chart and nested sections",
    description: "The page's heading levels, scrolling down: the page's title; the section heading Release, smaller, with more space above it than between it and what follows; the heading Load test of the section inside it, a step smaller again; and the titles of the tables and of the chart, the smallest and all alike. Each table's title stands right above its search field or, without one, the table itself, and the long one wraps. The header row's fill sets it apart from the panel around the table and from the rows, with the card's top edge and corners visible; compare in light and dark. The first and last tables have a filter field (placeholder Search) and a sort button in every column header, with numbers aligned to the end of their column, a yes or no for each boolean and empty cells left blank. The table under Release has neither sorting nor filtering, and a column the page aligns to the end. The first and last are wider than the panel at its default width: each scrolls sideways inside its own frame while the rest of the page stays put, and is a tab stop only for as long as it overflows; the one between fits and is not.",
    state: visualPages,
    steps: [openForm(tablesHub.title)],
  },
  {
    id: "report-table-sorted-filtered",
    group: GROUP,
    category: "normal",
    title: "Table sorted and filtered",
    description: "The table is sorted by Unresolved from the largest, its header showing the down arrow while the other headers keep the neutral arrow, and filtered by an owner's name: only that owner's rows remain, with \"Rows shown: 3 of 8\" under the filter field. Press Unresolved again to reverse the order.",
    state: visualPages,
    steps: [
      openForm(sortedHub.title),
      (ui) => ui.press("Unresolved"),
      (ui) => ui.press("Unresolved"),
      (ui) => ui.focus(ui.t("report.table.filterLabel")),
      (ui) => ui.type("mara"),
    ],
  },
  {
    id: "report-table-no-match",
    group: GROUP,
    category: "normal",
    title: "Table whose filter matches no row",
    description: "A filter that matches nothing leaves the headers over the application's empty state, a search icon and \"No rows match\" in a row of its own, with \"Rows shown: 0 of 8\" under the filter field.",
    state: visualPages,
    steps: [
      openForm(noMatchHub.title),
      (ui) => ui.focus(ui.t("report.table.filterLabel")),
      (ui) => ui.type("zzz"),
    ],
  },
  {
    id: "report-copy-confirmed",
    group: GROUP,
    category: "normal",
    title: "Copy button confirming",
    description: "The copy button of the block was pressed, so its tooltip reads \"Copied\" and its icon is the check mark.",
    state: visualPages,
    clipboard: { text: "" },
    steps: [
      openForm(copiedHub.title),
      (ui) => ui.hoverTooltip(ui.t("report.copyNamed", { label: "Command" })),
      (ui) => ui.press(ui.t("report.copyNamed", { label: "Command" })),
    ],
  },
];
