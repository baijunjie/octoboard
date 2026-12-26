import type { Ui } from "../../fixtures/interact";
import type { Scenario } from "../scenario";
import { workspaceOf, projectOf, sessionOf, snapshotState } from "../../fixtures/builders";

const GROUP = "Project filter";

const workspace_ = workspaceOf("c-1", "Normal tags");
const projects = [
  projectOf("p-1", workspace_.id, "Website", { tags: ["frontend", "customer-facing"] }),
  projectOf("p-2", workspace_.id, "Search API", { tags: ["backend", "customer-facing"] }),
  projectOf("p-3", workspace_.id, "Billing Service", { tags: ["backend", "payments"] }),
  projectOf("p-4", workspace_.id, "Docs Site", { tags: ["frontend", "customer-facing", "docs", "a-long-tag-for-checking-project-interface-layout"] }),
  projectOf("p-5", workspace_.id, "Build Scripts"),
];
const sessions = projects.map((p) => sessionOf(`s-${p.id}`, workspace_.id, p.id, `Work on ${p.name}`, "idle"));


// A vocabulary too long for the tag picker's list to show at once, spread over the same projects.
const MANY_TAGS = [
  "frontend", "backend", "customer-facing", "internal", "payments", "docs", "infrastructure", "mobile", "desktop", "security",
  "analytics", "search", "billing", "onboarding", "accessibility", "performance", "legacy", "experiments", "tooling", "data",
  "design-system", "release", "monitoring", "compliance", "localization", "notifications", "integrations", "reporting", "storage", "support",
];
const crowdedWorkspace = workspaceOf("c-crowded", "Crowded tags");
const plainWorkspace = workspaceOf("c-plain", "No tags");
const state = snapshotState({
  workspaces: [workspace_, crowdedWorkspace, plainWorkspace],
  projects: [
    ...projects,
    ...projects.map((p, projectIndex) => ({ ...p, id: `crowded-${p.id}`, workspace_id: crowdedWorkspace.id, tags: MANY_TAGS.filter((_, tagIndex) => tagIndex % projects.length === projectIndex) })),
    projectOf("p-plain-web", plainWorkspace.id, "Website"),
    projectOf("p-plain-api", plainWorkspace.id, "Search API"),
  ],
  sessions: [...sessions, ...sessions.map((session) => ({ ...session, id: `crowded-${session.id}`, workspace_id: crowdedWorkspace.id, project_id: `crowded-${session.project_id}` }))],
});

// The matching project stays long enough for its session list to scroll while the Projects
// heading, with the conditions in force beside it, remains pinned.
const scrollingMatchState = {
  ...state,
  sessions: new Map([
    ...state.sessions!,
    ...Array.from({ length: 24 }, (_, i) => {
      const session = sessionOf(`s-docs-scroll-${i}`, workspace_.id, projects[3].id, `Review documentation section ${i + 1}`, "idle");
      return [session.id, session] as const;
    }),
  ]),
};

// A tag longer than any line the filter's tooltip can give it, on the project the other long tag is on.
const VERY_LONG_TAG = "a-tag-far-longer-than-the-tooltip-so-its-label-has-to-break-inside-itself-to-stay-within-one-line";
const CJK_TAG = "\u6587\u6863\u7ffb\u8bd1\u4e0e\u591a\u8bed\u8a00\u754c\u9762\u5e03\u5c40\u68c0\u67e5".repeat(3);
const overflowingState = {
  ...state,
  projects: new Map([...state.projects!].map(([id, project]) => [id, id === "p-4" ? { ...project, tags: [...project.tags, VERY_LONG_TAG, CJK_TAG] } : project])),
};

const openFilter = (ui: Ui) => ui.press(ui.t("sidebar.filter.open"));

export const filterScenarios: Scenario[] = [
  {
    id: "filter-popover",
    group: GROUP,
    category: "normal",
    title: "Project filter",
    description: "The keyword's clear button fits inside the search field. Selected tags have checkmarks and the normal vocabulary fits without scrolling. The popover stays open as conditions are picked: the read-only tags on the heading fade in from the left and out to the right while the others slide, and matching projects enter and exit as the sidebar reorders. After closing it, the heading's Funnel X clears all conditions.",
    state,
    preferences: { sidebarWorkspace: workspace_.id },
    steps: [
      openFilter,
      (ui) => ui.type("site"),
      (ui) => ui.press("customer-facing"),
      (ui) => ui.press("frontend"),
    ],
  },
  {
    id: "filter-in-force",
    group: GROUP,
    category: "normal",
    title: "Matching projects",
    description: "Projects (1) counts the single matching project. The gray keyword and accent-colored category use the same tag shape as picked tags in project settings, without remove buttons or keyboard stops. They sit between the heading and the Funnel X, which clears them together. Scroll the project sessions: the heading and its conditions stay pinned.",
    state: scrollingMatchState,
    preferences: { sidebarWorkspace: workspace_.id },
    steps: [
      openFilter,
      (ui) => ui.type("site"),
      (ui) => ui.press("docs"),
      (ui) => ui.key("Escape"),
    ],
  },
  {
    id: "filter-overflowing-tags",
    group: GROUP,
    category: "normal",
    title: "Conditions wider than the heading",
    description: "The gray keyword and five accent-colored tags do not fit beside the Projects label: they stay on one line at full width, fade at the clipped end and run as one marquee when the strip is hovered with a real pointer. Its tooltip shows the same read-only tags, wrapping between tags and inside the long Latin and CJK labels to stay within its width.",
    state: overflowingState,
    preferences: { sidebarWorkspace: workspace_.id },
    steps: [
      openFilter,
      (ui) => ui.type("site"),
      (ui) => ui.press("customer-facing"),
      (ui) => ui.press("docs"),
      (ui) => ui.press("a-long-tag-for-checking-project-interface-layout"),
      (ui) => ui.press(VERY_LONG_TAG),
      (ui) => ui.press(CJK_TAG),
      (ui) => ui.key("Escape"),
      (ui) => ui.hoverFilterConditions(),
    ],
  },
  {
    id: "filter-no-match",
    group: GROUP,
    category: "normal",
    title: "No matching projects",
    description: "Projects (0) appears above the no-match row while the filter remains active. The heading's Funnel X clears the keyword and restores every project.",
    state: state,
    preferences: { sidebarWorkspace: workspace_.id },
    steps: [
      openFilter,
      (ui) => ui.type("no-such-project"),
      (ui) => ui.key("Escape"),
    ],
  },
  {
    id: "filter-many-tags",
    group: GROUP,
    category: "normal",
    title: "Scrollable tag picker",
    description: "The tag list scrolls at the popover edge while its tags keep the search field's inset.",
    state: state,
    preferences: { sidebarWorkspace: crowdedWorkspace.id },
    steps: [
      openFilter,
    ],
  },
  {
    id: "filter-no-tags",
    group: GROUP,
    category: "normal",
    title: "Empty tag picker",
    state: state,
    preferences: { sidebarWorkspace: plainWorkspace.id },
    steps: [
      openFilter,
    ],
  },
];
