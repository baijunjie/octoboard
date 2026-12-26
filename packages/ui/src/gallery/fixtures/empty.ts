import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { type Agent, type AgentAvailability } from "../../protocol";
import { FIXTURE_PROVIDERS } from "../../fixtures/fixtureProviders";
import type { Scenario } from "../scenario";
import { workspaceOf, projectOf, sessionOf, snapshotState } from "../../fixtures/builders";

const GROUP = "Welcome";

function agentsOnPath(installed: readonly Agent[]): Map<Agent, AgentAvailability> {
  return new Map(FIXTURE_PROVIDERS.map(({ id, default_config_dir }) => [
    id,
    { agent: id, availability: installed.includes(id) ? "available" : "unavailable", default_account_dir: `/Users/dev/${default_config_dir}` },
  ]));
}

const DETECTED_AGENTS = agentsOnPath(["claude", "grok"]);
const NO_AGENTS = agentsOnPath([]);
const ALL_INSTALLED = agentsOnPath(FIXTURE_PROVIDERS.map(({ id }) => id));
const UNDETECTED_TOOLS = FIXTURE_PROVIDERS.length - 2;

/** A workspace with a project and a leftover hub session, every agent installed and none added. */
export const noneAddedState = {
  ...snapshotState({
    workspaces: [workspaceOf("c-1", "Main")],
    projects: [projectOf("p-1", "c-1", "Landing page")],
    sessions: [sessionOf("s-hub", "c-1", undefined, "Hub", "interrupted")],
    settings: { ...DEFAULT_SETTINGS, added_agents: [], default_clone_dir: "/Users/dev/Projects", accounts: [] },
  }),
  agentAvailability: ALL_INSTALLED,
} satisfies Scenario["state"];

export const emptyScenarios: Scenario[] = [
  {
    id: "empty-no-workspaces",
    group: GROUP,
    category: "normal",
    title: "Fresh install, detected supported tools",
    description: "New workspace is the primary action beside the secondary Import configuration button, in a centred row that wraps on narrow windows. The Supported CLI tools card lists only the detected tools, Claude Code and Grok Build, each with its provider icon and a soft success Installed badge with a check. Between the card and the PATH hint, a small muted ghost button, centred, shows how many tools were not detected, with its chevron collapsed. Narrow or shorten the window to inspect wrapping and scrolling: with no workspace there is no sidebar drawer to bring the rail in, so at 768px and narrower it stays in the row beside the content as the way to New workspace and Settings, and the content panel keeps its rounded top corner at the rail.",
    state: { ...snapshotState({}), agentAvailability: DETECTED_AGENTS },
  },
  {
    id: "empty-no-workspaces-undetected-tools-open",
    group: GROUP,
    category: "normal",
    title: "Fresh install, tools not detected unfolded",
    description: "The count of undetected tools is expanded. A second card lists each of those tools with its provider icon and a neutral Not detected badge. The card above still lists only the installed tools.",
    state: { ...snapshotState({}), agentAvailability: DETECTED_AGENTS },
    steps: [(ui) => ui.press(ui.t("welcome.notDetectedTools", { count: UNDETECTED_TOOLS }))],
  },
  {
    id: "empty-no-workspaces-no-agent",
    group: GROUP,
    category: "normal",
    title: "No workspaces, no agent installed",
    description: "With nothing detected there is no fold: every supported tool is listed in the one card with its provider icon and a neutral Not detected badge, and no \"not detected\" button appears. The PATH hint explains how to make a tool available, while New workspace and Import configuration stay enabled.",
    state: {
      ...snapshotState({}),
      agentAvailability: NO_AGENTS,
    },
  },
  {
    id: "empty-no-workspaces-checking-agents",
    group: GROUP,
    category: "normal",
    title: "Fresh install, checking supported tools",
    description: "Before PATH detection completes, every supported tool is already visible in the one card with its provider icon and a neutral Checking badge, with no fold below it. New workspace and Import configuration remain available while detection is pending.",
    state: snapshotState({}),
  },
  {
    id: "empty-workspace-no-agent",
    group: "Sidebar sessions",
    category: "normal",
    title: "A workspace, no agent installed",
    description:
      "Under Hub sessions the row says no agent was found on PATH, beside a crossed-out bot glyph rather than a warning, and the workspace header's \"+\" (New hub session) is disabled; the hub session left over from before still shows beneath it. Landing page's empty row repeats the same message and crossed-out bot glyph with no action, and the project's \"+\", which a hover over its row reveals, is disabled too. The main area says the same as the row under a crossed-out bot glyph, with the PATH hint beneath and no button. Modifier: Held changes nothing here.",
    state: {
      ...snapshotState({
        workspaces: [workspaceOf("c-1", "Main")],
        projects: [projectOf("p-1", "c-1", "Landing page")],
        sessions: [sessionOf("s-hub", "c-1", undefined, "Hub", "interrupted")],
      }),
      agentAvailability: NO_AGENTS,
    },
    steps: [(ui) => ui.press("Landing page")],
  },
  {
    id: "empty-workspace-no-agent-added",
    group: "Sidebar sessions",
    category: "normal",
    title: "A workspace, agents installed but none added",
    description:
      "Under Hub sessions the row says \"No agent added\" with nothing about PATH, and the workspace header's \"+\" (New hub session) is disabled; the hub session left over from before still shows beneath it. Landing page's empty row repeats the same message and bot glyph with no action, and the project's \"+\", which a hover over its row reveals, is disabled too. The row carries a bot glyph. With Landing page selected, the main area has a bot glyph too, says the same and asks for an agent to be added, with an Add agent button beneath that opens Settings → Agent accounts.",
    state: noneAddedState,
    steps: [(ui) => ui.press("Landing page")],
  },
  {
    id: "empty-workspace-no-projects",
    group: "Projects",
    category: "normal",
    title: "A workspace with no projects",
    description:
      "The sidebar headings show Hub sessions (1) and Projects (0). The main area explains that you can create a project yourself or ask a hub session to create one, alongside Add project. F6 reaches that button; the sidebar's Projects section carries the same offer as a row.",
    state: snapshotState({
      workspaces: [workspaceOf("c-1", "Main")],
      sessions: [sessionOf("s-hub", "c-1", undefined, "Hub", "idle")],
    }),
  },
  {
    id: "empty-no-hub-session",
    group: "Sidebar sessions",
    category: "normal",
    title: "No hub session: create a hub session",
    description: "The headings show Hub sessions (0) and Projects (1). Hub sessions keeps its compact creation row, while Website starts folded. The main area offers New hub session.",
    state: snapshotState({
      workspaces: [workspaceOf("c-1", "Main")],
      projects: [projectOf("p-1", "c-1", "Website")],
    }),
  },
  {
    id: "empty-hub-session-one-project",
    group: "Sidebar sessions",
    category: "normal",
    title: "A hub session and one project: create a project session",
    description: "The hub session remains unselected and Website starts folded. The main area offers New session for Website, whose sidebar header offers the same action.",
    state: snapshotState({
      workspaces: [workspaceOf("c-1", "Main")],
      projects: [projectOf("p-1", "c-1", "Website")],
      sessions: [sessionOf("s-hub", "c-1", undefined, "Hub", "idle")],
    }),
  },
  {
    id: "empty-hub-session-several-projects",
    group: "Sidebar sessions",
    category: "normal",
    title: "A hub session and several projects: select a session",
    description: "The hub session remains unselected and both projects start folded. The main area asks for a session to be selected, with no creation button.",
    state: snapshotState({
      workspaces: [workspaceOf("c-1", "Main")],
      projects: [projectOf("p-1", "c-1", "Website"), projectOf("p-2", "c-1", "Search API")],
      sessions: [sessionOf("s-hub", "c-1", undefined, "Hub", "idle")],
    }),
  },
];
