import type { Scenario } from "../scenario";
import { describing } from "../../fixtures/interact";
import { consoleOf, minutesAgo, projectOf, sessionOf, snapshotState, switchingAccount } from "../../fixtures/builders";

const GROUP = "Sidebar sessions";

const console_ = consoleOf("c-1", "Main");
const website = projectOf("p-web", console_.id, "Website");
const api = projectOf("p-api", console_.id, "Search API");
const billing = projectOf("p-billing", console_.id, "Billing");
const docs = projectOf("p-docs", console_.id, "Docs");
const archived = projectOf("p-archived", console_.id, "Archived only", { pinned: true });
const empty = projectOf("p-empty", console_.id, "No sessions yet", { pinned: true });
const mobile = projectOf("p-mobile", console_.id, "Mobile app");
const watching = { background_tasks: [{ id: "task-watch", type: "shell", description: "pnpm dev" }] };

// Main's projects, one per status a collapsed row can mark: Website has sessions in several states and shows
// the most pressing; Mobile app has one session, idle with a watcher still running, which counts as
// background work; Search API is working; interrupted-only Docs is marked with the grey pause. Each of the
// others is topped by its own status over a working session, or alone where it is itself the status.
// Pinned projects with no unarchived sessions still follow every unarchived project.
const sessions = [
  sessionOf("s-web-1", console_.id, website.id, "Fix the summary layout", "working"),
  sessionOf("s-web-2", console_.id, website.id, "Update the dependencies", "idle"),
  sessionOf("s-web-3", console_.id, website.id, "Asks which region to use", "waiting_user"),
  sessionOf("s-api-1", console_.id, api.id, "Add idempotency keys", "working"),
  sessionOf("s-api-2", console_.id, api.id, "Plan the reindex", "interrupted"),
  sessionOf("s-mobile-1", console_.id, mobile.id, "Serve the preview", "idle", watching),
  sessionOf("s-bill-1", console_.id, billing.id, "Reconcile March", "idle", { has_conversation: false }),
  sessionOf("s-docs-1", console_.id, docs.id, "Old draft", "interrupted"),
  sessionOf("s-archived-1", console_.id, archived.id, "Completed draft", "archived"),
];

const state = snapshotState({ consoles: [console_], projects: [archived, empty, website, api, mobile, billing, docs], sessions });

// `state` with every collapsed-project status and a console for each possible rail summary input.
// Project rows retain their full status vocabulary; rail badges show only waiting, paused, done and idle.
// Consoles containing only other display statuses remain visible without a badge. Working sessions
// beside eligible ones demonstrate that the rail chooses its top status after filtering.
const analytics = projectOf("p-analytics", console_.id, "Analytics");
const infrastructure = projectOf("p-infrastructure", console_.id, "Infrastructure");
const designSystem = projectOf("p-design-system", console_.id, "Design system");
const pipeline = projectOf("p-pipeline", console_.id, "Data pipeline");
const onboarding = projectOf("p-onboarding", console_.id, "Onboarding");
const integrations = projectOf("p-integrations", console_.id, "Integrations");
const payments = projectOf("p-payments", console_.id, "Payments");
const staging = consoleOf("c-staging", "Staging");
const preview = projectOf("p-preview", staging.id, "Preview site");
const build = consoleOf("c-build", "Build");
const release = projectOf("p-release", build.id, "Release");
const ready = consoleOf("c-ready", "Ready");
const starting = consoleOf("c-starting", "Starting");
const switching = consoleOf("c-switching", "Switching");
const interrupted = consoleOf("c-interrupted", "Interrupted");
const finished = consoleOf("c-finished", "Finished");
const dormant = consoleOf("c-dormant", "Dormant");
const paused = consoleOf("c-paused", "Paused");
const delegating = consoleOf("c-delegating", "Delegating");
const markerSessions = [
  ...sessions,
  sessionOf("s-main-hub", console_.id, undefined, "Choose the next release", "waiting_user"),
  sessionOf("s-main-archived-hub", console_.id, undefined, "Previous release", "archived"),
  sessionOf("s-analytics-1", console_.id, analytics.id, "Watch the background agents", "dormant"),
  sessionOf("s-analytics-2", console_.id, analytics.id, "Compile the report", "working"),
  sessionOf("s-infra-1", console_.id, infrastructure.id, "Retry the failed build", "idle", { paused: true }),
  sessionOf("s-infra-2", console_.id, infrastructure.id, "Rotate the keys", "working"),
  sessionOf("s-design-1", console_.id, designSystem.id, "Summarize the release", "idle"),
  sessionOf("s-design-2", console_.id, designSystem.id, "Compile the notes", "working"),
  sessionOf("s-pipeline-1", console_.id, pipeline.id, "Coordinate the migration", "idle"),
  sessionOf("s-pipeline-2", console_.id, pipeline.id, "Port the schema", "working", { bound_to: "s-pipeline-1" }),
  sessionOf("s-onboarding-1", console_.id, onboarding.id, "Launch the agent", "starting", { prompt_on_launch: true }),
  sessionOf("s-payments-1", console_.id, payments.id, "Update the card form", "idle"),
  sessionOf("s-integrations-1", console_.id, integrations.id, "Check the webhook delivery", "working", { holder_link: "pending" }),
  sessionOf("s-preview-1", staging.id, preview.id, "Serve the preview", "idle", watching),
  sessionOf("s-preview-2", staging.id, preview.id, "Update the preview", "working"),
  sessionOf("s-release-1", build.id, release.id, "Prepare the release", "working"),
  sessionOf("s-release-2", build.id, release.id, "Launch the release check", "starting", { prompt_on_launch: true }),
  sessionOf("s-ready-1", ready.id, undefined, "Await the next instruction", "idle", { has_conversation: false }),
  sessionOf("s-ready-2", ready.id, undefined, "Compile the bundle", "working"),
  sessionOf("s-starting-1", starting.id, undefined, "Launch the agent", "starting"),
  sessionOf("s-switching-1", switching.id, undefined, "Move to the other account", "idle"),
  sessionOf("s-interrupted-1", interrupted.id, undefined, "Old draft", "interrupted"),
  sessionOf("s-finished-1", finished.id, undefined, "Summarize the release", "idle"),
  sessionOf("s-finished-2", finished.id, undefined, "Compile the notes", "working"),
  sessionOf("s-dormant-1", dormant.id, undefined, "Watch the background agents", "dormant"),
  sessionOf("s-dormant-2", dormant.id, undefined, "Compile the report", "working"),
  sessionOf("s-paused-1", paused.id, undefined, "Retry the failed build", "idle", { paused: true }),
  sessionOf("s-paused-2", paused.id, undefined, "Compile the report", "working"),
  sessionOf("s-delegating-1", delegating.id, undefined, "Coordinate the migration", "idle"),
  sessionOf("s-delegating-2", delegating.id, undefined, "Port the schema", "working", { bound_to: "s-delegating-1" }),
];
const markerState = switchingAccount(
  snapshotState({
    consoles: [console_, dormant, paused, finished, delegating, staging, build, starting, switching, interrupted, ready],
    projects: [archived, empty, website, api, mobile, billing, docs, analytics, infrastructure, designSystem, pipeline, onboarding, payments, integrations, preview, release],
    sessions: markerSessions,
  }),
  ["s-payments-1", "s-switching-1"],
);

// Starting is newer than Switching account to show the start-time tie-break at their shared status rank.
// The unknown session carries a status this client has no name for, as a newer daemon would send.
const glyphConsole = consoleOf("c-glyphs", "Main");
const glyphProject = projectOf("p-glyphs", glyphConsole.id, "Status glyphs");
const glyphSessions = [
  sessionOf("s-glyph-waiting", glyphConsole.id, glyphProject.id, "Waiting for you", "waiting_user", { started_at: minutesAgo(10) }),
  sessionOf("s-glyph-dormant", glyphConsole.id, glyphProject.id, "Dormant", "dormant", { started_at: minutesAgo(15) }),
  sessionOf("s-glyph-paused", glyphConsole.id, glyphProject.id, "Paused", "idle", { started_at: minutesAgo(20), paused: true }),
  sessionOf("s-glyph-done", glyphConsole.id, glyphProject.id, "Done", "idle", { started_at: minutesAgo(25) }),
  sessionOf("s-glyph-standing", glyphConsole.id, glyphProject.id, "Done with a dev server running", "idle", { started_at: minutesAgo(30), background_tasks: [{ id: "task-standing", type: "shell", description: "pnpm dev", command: "pnpm dev --port 5173", standing: true }] }),
  sessionOf("s-glyph-idle", glyphConsole.id, glyphProject.id, "Awaiting instructions", "idle", { started_at: minutesAgo(40), has_conversation: false }),
  sessionOf("s-glyph-delegated", glyphConsole.id, glyphProject.id, "Child sessions working", "idle", { started_at: minutesAgo(50) }),
  sessionOf("s-glyph-child", glyphConsole.id, glyphProject.id, "Watch the first paint build", "idle", { started_at: minutesAgo(5), bound_to: "s-glyph-delegated", background_tasks: watching.background_tasks }),
  sessionOf("s-glyph-background", glyphConsole.id, glyphProject.id, "Working in background", "idle", { started_at: minutesAgo(60), background_tasks: watching.background_tasks }),
  sessionOf("s-glyph-working", glyphConsole.id, glyphProject.id, "Working", "working", { started_at: minutesAgo(70) }),
  sessionOf("s-glyph-starting", glyphConsole.id, glyphProject.id, "Starting", "starting", { started_at: minutesAgo(75), prompt_on_launch: true }),
  sessionOf("s-glyph-switching", glyphConsole.id, glyphProject.id, "Switching account", "idle", { started_at: minutesAgo(80) }),
  sessionOf("s-glyph-unknown", glyphConsole.id, glyphProject.id, "Status unknown", "paused_for_review", { started_at: minutesAgo(85) }),
  sessionOf("s-glyph-interrupted", glyphConsole.id, glyphProject.id, "Interrupted", "interrupted", { started_at: minutesAgo(90) }),
];
const glyphState = switchingAccount(
  snapshotState({ consoles: [glyphConsole], projects: [glyphProject], sessions: glyphSessions }),
  ["s-glyph-switching"],
);

export const activityScenarios: Scenario[] = [
  {
    id: "project-default-folds",
    group: "Projects",
    category: "normal",
    title: "Projects open only when they have unarchived sessions",
    description: "Website, Billing, Mobile app and Search API open with their sessions visible, ranked by their most pressing session: Website has one waiting for you (above its Done and Working ones), Billing one awaiting instructions, Mobile app one working in background and Search API one working. Docs follows and also opens because its interrupted session is unarchived. The pinned Archived only and No sessions yet projects start folded and follow the expanded projects. Toggle a project to change its fold state.",
    state,
  },
  {
    id: "session-status-glyphs",
    group: GROUP,
    category: "normal",
    title: "Every session status glyph, side by side",
    description: "One session per status, titled by its status and in the order the sidebar ranks them: Waiting for you (orange waving hand), Dormant (orange zz, Zs growing as they rise from the bottom left to the top right, or a still pair with the small Z at the bottom left and the large Z at the top right under reduced motion, between the hand and the green glyphs), Paused (green circled pause sign, ranked above Done), Done (green circled check mark; Done with a dev server running right below it reads the same, as a server on a port is no work to wait for), Awaiting instructions (green speech bubble), Child sessions working (pinging green ring with a dot in its centre; its only child, nested below, is idle with a watcher still running and shows Working in background, which is enough to read as delegated rather than Done), Working in background (pinging hollow green ring), Working (solid blue dot), Starting and Switching account (grey spinners), Status unknown (muted dashed empty circle, a status from a newer daemon) and Interrupted (grey pause). Starting and Switching account share a rank, so the newer Starting session comes first. Hover a glyph for its label.",
    state: glyphState,
  },
  {
    id: "collapsed-project-activity",
    group: GROUP,
    category: "normal",
    title: "Collapsed project statuses and rail session counts",
    description: "Collapsed project rows retain every status glyph, while avatar badges show only Waiting for you, Paused, Done and Awaiting instructions by priority. Main's tooltip starts open: its name sits above a divider and a two-column list, with muted status labels at the start and numeric counts aligned at the end. The rows have no icons or coloured chips. Its two waiting sessions include one console session and one project session; its two Done sessions and the remaining project sessions demonstrate grouping by displayed status, including Dormant, Child sessions working, Working in background, Starting, Switching account and Interrupted. The collapsed Integrations row shows the compact grey Reconnecting spinner. Onboarding (Starting) and Payments (Switching account) share a rank, so they appear by name after the Working projects and before interrupted Docs. Archived project and console sessions are excluded. The avatar's accessible name carries the same counts once. Focus or hover another avatar to compare: consoles without an eligible avatar badge still show all their session counts in their tooltips. Ready is the last avatar, with a complete green speech-bubble badge outside its button; scroll to the bottom at a short window height to check that the badge stays clear of the scroller's edge. The pinned Archived only and No sessions yet projects remain dimmed and folded after the active projects; expand from Projects to open only the twelve active projects.",
    state: markerState,
    steps: [
      (ui) => ui.press(ui.t("sidebar.collapseAll")),
      (ui) => ui.wait(500),
      (ui) => {
        const prefix = ui.t("session.status.named", { name: console_.name, status: "\0" }).split("\0")[0];
        return ui.focusControl(describing("Main console avatar", (label) => label === console_.name || label.startsWith(prefix)));
      },
      (ui) => ui.wait(500),
    ],
  },
];
