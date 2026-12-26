import { sessionChoiceTitle } from "../../sessions/sessionLabel";
import type { Scenario } from "../scenario";
import { describing } from "../../fixtures/interact";
import { workspaceOf, minutesAgo, projectOf, sessionOf, snapshotState } from "../../fixtures/builders";

const GROUP = "Sidebar sessions";

const workspace_ = workspaceOf("c-1", "Main");
const web = projectOf("p-web", workspace_.id, "Website");
const api = projectOf("p-api", workspace_.id, "Search API");
// Done only, so it ranks below the two projects that wait for the user, though it comes first by name.
const billing = projectOf("p-billing", workspace_.id, "Billing");
// Nothing but an archived session, which dims it and leaves it last whatever its name or the ordering.
const admin = projectOf("p-admin", workspace_.id, "Admin workspace");

// Five hub sessions, each its own colour, including an older background session ahead of newer work.
const hub1 = sessionOf("s-hub-1", workspace_.id, undefined, "Hub", "idle", { colour: "yellow", terminal_title: "Review", default_title: "Main session" });
const hub2 = sessionOf("s-hub-2", workspace_.id, undefined, "Hub 2", "working", { colour: "lime", started_at: minutesAgo(5) });
const hub3 = sessionOf("s-hub-3", workspace_.id, undefined, "Hub 3", "waiting_user", { colour: "teal", started_at: minutesAgo(20) });
const hub5 = sessionOf("s-hub-5", workspace_.id, undefined, "Preview server", "idle", { colour: "pink", started_at: minutesAgo(180), background_tasks: [{ id: "task-workspace-preview", type: "shell", description: "pnpm dev" }] });
const hub4 = sessionOf("s-hub-4", workspace_.id, undefined, "Hub 4", "interrupted", { colour: "violet", started_at: minutesAgo(60) });

// A bound coordinator: an unbound project session later bound to a hub session, which kept the
// sessions it had started. Besides it, `s-api-free` in the other project is unbound and has a session
// of its own.
const coordinator = sessionOf("s-web-coordinator", workspace_.id, web.id, "Rework the gallery", "idle", { bound_to: hub1.id, terminal_title: "Compare the sidebar layouts" });

const sessions = [
  hub1,
  hub2,
  hub3,
  hub4,
  hub5,
  sessionOf("s-web-1", workspace_.id, web.id, "Fix the summary layout", "working", { bound_to: hub1.id, started_at: minutesAgo(5), terminal_title: "Explain the differences between the three galleries" }),
  // An older watcher sorts after idle sessions and before newer foreground work.
  sessionOf("s-web-2", workspace_.id, web.id, "Update the dependencies", "idle", { started_at: minutesAgo(180), background_tasks: [{ id: "task-watch", type: "shell", description: "pnpm test --watch" }] }),
  sessionOf("s-web-3", workspace_.id, web.id, "Asks which region to use", "waiting_user", { started_at: minutesAgo(40) }),
  // Pinned, so it stays on top whatever its status.
  sessionOf("s-web-4", workspace_.id, web.id, "Old layout draft", "interrupted", { pinned: true, started_at: minutesAgo(120) }),
  sessionOf("s-api-1", workspace_.id, api.id, "Add idempotency keys", "waiting_user", { bound_to: hub2.id }),
  sessionOf("s-api-2", workspace_.id, api.id, "Write the migration", "idle", { bound_to: hub3.id, started_at: minutesAgo(30) }),
  sessionOf("s-billing-1", workspace_.id, billing.id, "Reconcile the invoices", "idle"),
  sessionOf("s-admin-1", workspace_.id, admin.id, "Port the CSV reader", "archived"),
  coordinator,
  sessionOf("s-web-coordinator-1", workspace_.id, web.id, "Chase the flaky test", "working", { bound_to: coordinator.id, started_at: minutesAgo(5) }),
  sessionOf("s-web-coordinator-watch", workspace_.id, web.id, "Watch the gallery build", "idle", { bound_to: coordinator.id, started_at: minutesAgo(180), background_tasks: [{ id: "task-build", type: "shell", description: "pnpm build --watch" }] }),
  sessionOf("s-web-coordinator-2", workspace_.id, web.id, "Measure the first paint", "waiting_user", { bound_to: coordinator.id }),
  sessionOf("s-api-free", workspace_.id, api.id, "Plan the reindex", "idle", { started_at: minutesAgo(10) }),
  sessionOf("s-api-free-1", workspace_.id, api.id, "Check the index sizes", "interrupted", { bound_to: "s-api-free" }),
];

const state = snapshotState({ workspaces: [workspace_], projects: [web, api, billing, admin], sessions });

export const hubSessionsScenarios: Scenario[] = [
  {
    id: "hub-sessions-section",
    group: GROUP,
    category: "normal",
    title: "Hub sessions, and project sessions bound, unbound and nested",
    description: "The headings show Hub sessions (5) and Projects (4), each counting only its own rows. The Hub row shows its custom name, the agent task Review and the fixed default Main session in that order. Hub 3, Hub, Preview server, Hub 2 and Hub 4 show Waiting for you, Child sessions working, Working in background, Working and Interrupted in that order, Hub being the one whose sessions are working. The older Preview server stays ahead of the newer Hub 2. Website follows the same order: Update the dependencies, with a watcher still running, precedes the newer Explain the differences. Its pinging hollow green ring differs from the filled accent Working dot, and its hovered glyph says Working in background. Bound sessions carry their owner's colour; unbound ones carry none. Nested sessions stay under their coordinator without a badge, with Measure the first paint first, then the older Watch the gallery build ahead of the newer Chase the flaky test. The pinned, interrupted Old layout draft stays on top of Website. Projects are ranked by their most pressing session too: Search API and Website, both with a session waiting, come before Billing, whose only session is Done, though Billing comes first by name, and the dimmed Admin workspace, with only an archived session, ends the list. Collapse and reopen Website to watch its sessions fade and move toward or away from the project heading as one block, while the following projects slide into place.",
    state,
    steps: [(ui) => ui.hoverRowStatus(ui.session("Update the dependencies"))],
  },
  {
    id: "workspace-new-session-shortcut-tooltip",
    group: GROUP,
    category: "normal",
    title: "New hub session button tooltip with its shortcut",
    description: "The pointer rests on the sidebar header's plus: its tooltip says New hub session and shows the New session shortcut as key caps at its end, the same as the focus header's plus. Set Modifier to Held to see it read New hub session with defaults with the quick-create shortcut.",
    state,
    // Named plain or quick: the viewer's Held choice names the button for its quick form.
    steps: [(ui) => ui.hoverTooltip(describing("The sidebar header's new-session button, plain or quick", (name) => name === ui.t("sidebar.hubSessions.new") || name === ui.t("sidebar.hubSessions.newQuick")))],
  },
  {
    id: "hub-session-colour-submenu",
    group: GROUP,
    category: "normal",
    title: "Choose a hub session's colour",
    description:
      "The Colour submenu opens beside Hub 2's action menu, a grid of sixteen swatches in two rows, one per colour family. Hub 2's current colour carries the check mark and a ring in its own colour; " +
      "no colour name is written out. The parent menu shows single-letter shortcuts only beside actions that run directly; Colour has no shortcut and still opens with the submenu arrow key. The parent shortcuts stay inactive while the Colour submenu has focus. Copy session ID has its own group in the parent menu, with the ID on a second line beneath its label; clicking either line copies the ID.",
    state,
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Hub 2" })),
      (ui) => ui.press(ui.t("sidebar.session.colour")),
    ],
  },
  {
    id: "session-rename-with-terminal-title",
    group: GROUP,
    category: "normal",
    title: "Rename a session with an agent task title",
    description: "Name prefix contains only Hub. Clear it and save to keep Review and Main session in the sidebar without a prefix.",
    state,
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: sessionChoiceTitle(ui.t, hub1) })),
      (ui) => ui.press(ui.t("sidebar.session.rename")),
    ],
  },
];
