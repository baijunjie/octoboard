import type { Scenario } from "../scenario";
import { describing } from "../../fixtures/interact";
import { workspaceOf, minutesAgo, projectOf, sessionOf, snapshotState, switchingAccount } from "../../fixtures/builders";

const GROUP = "Sidebar sessions";

const workspace_ = workspaceOf("c-1", "Main");
const website = projectOf("p-web", workspace_.id, "Website");
const api = projectOf("p-api", workspace_.id, "Search API");
const billing = projectOf("p-billing", workspace_.id, "Billing");
const docs = projectOf("p-docs", workspace_.id, "Docs");
const archived = projectOf("p-archived", workspace_.id, "Archived only", { pinned: true });
const empty = projectOf("p-empty", workspace_.id, "No sessions yet", { pinned: true });
const mobile = projectOf("p-mobile", workspace_.id, "Mobile app");
const watching = { background_tasks: [{ id: "task-watch", type: "shell", description: "pnpm dev" }] };

// Main's projects, one per status a collapsed row can mark: Website has sessions in several states and shows
// the most pressing; Mobile app has one session, idle with a watcher still running, which counts as
// background work; Search API is working; interrupted-only Docs is marked with the grey pause. Each of the
// others is topped by its own status over a working session, or alone where it is itself the status.
// Pinned projects with no unarchived sessions still follow every unarchived project.
const sessions = [
  sessionOf("s-web-1", workspace_.id, website.id, "Fix the summary layout", "working"),
  sessionOf("s-web-2", workspace_.id, website.id, "Update the dependencies", "idle"),
  sessionOf("s-web-3", workspace_.id, website.id, "Asks which region to use", "waiting_user"),
  sessionOf("s-api-1", workspace_.id, api.id, "Add idempotency keys", "working"),
  sessionOf("s-api-2", workspace_.id, api.id, "Plan the reindex", "interrupted"),
  sessionOf("s-mobile-1", workspace_.id, mobile.id, "Serve the preview", "idle", watching),
  sessionOf("s-bill-1", workspace_.id, billing.id, "Reconcile March", "idle", { has_conversation: false }),
  sessionOf("s-docs-1", workspace_.id, docs.id, "Old draft", "interrupted"),
  sessionOf("s-archived-1", workspace_.id, archived.id, "Completed draft", "archived"),
];

const state = snapshotState({ workspaces: [workspace_], projects: [archived, empty, website, api, mobile, billing, docs], sessions });

// `state` with every collapsed-project status, and workspaces for each rail badge: Main shows the hand
// (it has waiting sessions), Build counts the sessions of its project, Review those of the workspace itself,
// and Shelved, with only an archived session, has no badge. Project rows retain their full status
// vocabulary, which is why Main's projects carry every status.
const analytics = projectOf("p-analytics", workspace_.id, "Analytics");
const infrastructure = projectOf("p-infrastructure", workspace_.id, "Infrastructure");
const designSystem = projectOf("p-design-system", workspace_.id, "Design system");
const pipeline = projectOf("p-pipeline", workspace_.id, "Data pipeline");
const onboarding = projectOf("p-onboarding", workspace_.id, "Onboarding");
const integrations = projectOf("p-integrations", workspace_.id, "Integrations");
const payments = projectOf("p-payments", workspace_.id, "Payments");
const build = workspaceOf("c-build", "Build");
const release = projectOf("p-release", build.id, "Release");
const review = workspaceOf("c-review", "Review");
const shelved = workspaceOf("c-shelved", "Shelved");
const markerSessions = [
  ...sessions,
  sessionOf("s-main-hub", workspace_.id, undefined, "Choose the next release", "waiting_user"),
  sessionOf("s-main-archived-hub", workspace_.id, undefined, "Previous release", "archived"),
  sessionOf("s-analytics-1", workspace_.id, analytics.id, "Watch the background agents", "dormant"),
  sessionOf("s-analytics-2", workspace_.id, analytics.id, "Compile the report", "working"),
  sessionOf("s-infra-1", workspace_.id, infrastructure.id, "Retry the failed build", "idle", { paused: true }),
  sessionOf("s-infra-2", workspace_.id, infrastructure.id, "Rotate the keys", "working"),
  sessionOf("s-design-1", workspace_.id, designSystem.id, "Summarize the release", "idle"),
  sessionOf("s-design-2", workspace_.id, designSystem.id, "Compile the notes", "working"),
  sessionOf("s-pipeline-1", workspace_.id, pipeline.id, "Coordinate the migration", "idle"),
  sessionOf("s-pipeline-2", workspace_.id, pipeline.id, "Port the schema", "working", { bound_to: "s-pipeline-1" }),
  sessionOf("s-onboarding-1", workspace_.id, onboarding.id, "Launch the agent", "starting", { prompt_on_launch: true }),
  sessionOf("s-payments-1", workspace_.id, payments.id, "Update the card form", "idle"),
  sessionOf("s-integrations-1", workspace_.id, integrations.id, "Check the webhook delivery", "working", { holder_link: "pending" }),
  sessionOf("s-release-1", build.id, release.id, "Prepare the release", "working"),
  sessionOf("s-release-2", build.id, release.id, "Launch the release check", "starting", { prompt_on_launch: true }),
  sessionOf("s-review-1", review.id, undefined, "Summarize the release", "idle"),
  sessionOf("s-review-2", review.id, undefined, "Compile the notes", "working"),
  sessionOf("s-shelved-1", shelved.id, undefined, "Previous release", "archived"),
];
const markerState = switchingAccount(
  snapshotState({
    workspaces: [workspace_, build, review, shelved],
    projects: [archived, empty, website, api, mobile, billing, docs, analytics, infrastructure, designSystem, pipeline, onboarding, payments, integrations, release],
    sessions: markerSessions,
  }),
  ["s-payments-1"],
);

// Starting entered the loading rank before Switching account did, to show the entry-time tie-break at their shared rank.
// The unknown session carries a status this client has no name for, as a newer daemon would send.
const glyphWorkspace = workspaceOf("c-glyphs", "Main");
const glyphProject = projectOf("p-glyphs", glyphWorkspace.id, "Status glyphs");
const glyphSessions = [
  sessionOf("s-glyph-waiting", glyphWorkspace.id, glyphProject.id, "Waiting for you", "waiting_user", { started_at: minutesAgo(10) }),
  sessionOf("s-glyph-dormant", glyphWorkspace.id, glyphProject.id, "Dormant", "dormant", { started_at: minutesAgo(15) }),
  sessionOf("s-glyph-paused", glyphWorkspace.id, glyphProject.id, "Paused", "idle", { started_at: minutesAgo(20), paused: true }),
  sessionOf("s-glyph-done", glyphWorkspace.id, glyphProject.id, "Done", "idle", { started_at: minutesAgo(25) }),
  sessionOf("s-glyph-standing", glyphWorkspace.id, glyphProject.id, "Done with a dev server running", "idle", { started_at: minutesAgo(30), background_tasks: [{ id: "task-standing", type: "shell", description: "pnpm dev", command: "pnpm dev --port 5173", standing: true }] }),
  sessionOf("s-glyph-idle", glyphWorkspace.id, glyphProject.id, "Awaiting instructions", "idle", { started_at: minutesAgo(40), has_conversation: false }),
  sessionOf("s-glyph-delegated", glyphWorkspace.id, glyphProject.id, "Child sessions working", "idle", { started_at: minutesAgo(50) }),
  sessionOf("s-glyph-child", glyphWorkspace.id, glyphProject.id, "Watch the first paint build", "idle", { started_at: minutesAgo(5), bound_to: "s-glyph-delegated", background_tasks: watching.background_tasks }),
  sessionOf("s-glyph-background", glyphWorkspace.id, glyphProject.id, "Working in background", "idle", { started_at: minutesAgo(60), background_tasks: watching.background_tasks }),
  sessionOf("s-glyph-working", glyphWorkspace.id, glyphProject.id, "Working", "working", { started_at: minutesAgo(70) }),
  sessionOf("s-glyph-starting", glyphWorkspace.id, glyphProject.id, "Starting", "starting", { started_at: minutesAgo(80), prompt_on_launch: true }),
  sessionOf("s-glyph-switching", glyphWorkspace.id, glyphProject.id, "Switching account", "idle", { started_at: minutesAgo(75) }),
  sessionOf("s-glyph-unknown", glyphWorkspace.id, glyphProject.id, "Status unknown", "paused_for_review", { started_at: minutesAgo(85) }),
  sessionOf("s-glyph-interrupted", glyphWorkspace.id, glyphProject.id, "Interrupted", "interrupted", { started_at: minutesAgo(90) }),
];
const glyphState = switchingAccount(
  snapshotState({ workspaces: [glyphWorkspace], projects: [glyphProject], sessions: glyphSessions }),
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
    description: "One session per status, titled by its status and in the order the sidebar ranks them: Waiting for you (orange waving hand), Dormant (orange zz, Zs growing as they rise from the bottom left to the top right, or a still pair with the small Z at the bottom left and the large Z at the top right under reduced motion, between the hand and the green glyphs), Paused (green circled pause sign, ranked above Done), Done (green circled check mark; Done with a dev server running right below it reads the same, as a server on a port is no work to wait for), Awaiting instructions (green speech bubble), Child sessions working (pinging green ring with a dot in its centre; its only child, nested below, is idle with a watcher still running and shows Working in background, which is enough to read as delegated rather than Done), Working in background (pinging hollow green ring), Working (solid blue dot), Starting and Switching account (grey spinners), Status unknown (muted dashed empty circle, a status from a newer daemon) and Interrupted (grey pause). Starting and Switching account share a rank, so Starting, which entered it earlier, comes first. Hover a glyph for its label.",
    state: glyphState,
  },
  {
    id: "collapsed-project-activity",
    group: GROUP,
    category: "normal",
    title: "Collapsed project statuses and rail session counts",
    description: "Collapsed project rows retain every status glyph, while the rail's avatar badges, at each avatar's top end corner, show a workspace's unarchived session count on a green disc, or the waving hand on an orange one while one of its sessions waits for you. Main's tooltip starts open: its name sits above a divider and a two-column list, with muted status labels at the start and numeric counts aligned at the end. The rows have no icons or coloured chips. Its two waiting sessions include one hub session and one project session; its two Done sessions and the remaining project sessions demonstrate grouping by displayed status, including Dormant, Child sessions working, Working in background, Starting, Switching account and Interrupted. The collapsed Integrations row shows the compact grey Reconnecting spinner. Onboarding (Starting) and Payments (Switching account) share a rank, so they appear by name after the Working projects and before interrupted Docs. Archived project and hub sessions are excluded. The avatar's accessible name carries the same counts once. Main, with waiting sessions, wears the hand. Build counts the two sessions of its Release project and Review its two hub sessions, so both read 2, whatever their statuses; Shelved, whose only session is archived, has no badge. Focus or hover another avatar to compare its tooltip's counts with its badge. The pinned Archived only and No sessions yet projects remain dimmed and folded after the active projects; expand from Projects to open only the twelve active projects.",
    state: markerState,
    steps: [
      (ui) => ui.press(ui.t("sidebar.collapseAll")),
      (ui) => ui.wait(500),
      (ui) => {
        const prefix = ui.t("session.status.named", { name: workspace_.name, status: "\0" }).split("\0")[0];
        return ui.focusControl(describing("Main workspace avatar", (label) => label === workspace_.name || label.startsWith(prefix)));
      },
      (ui) => ui.wait(500),
    ],
  },
];
