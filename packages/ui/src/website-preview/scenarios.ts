import { maxWidthQuery } from "../components/hooks/breakpoint";
import type { Language } from "../i18n/languages";
import { type Agent, type AgentAvailability, type PageContent, type Session } from "../protocol";
import type { State } from "../store";
import type { Fixture } from "../fixtures/fixture";
import type { Step } from "../fixtures/interact";
import type { Preferences } from "../fixtures/preferences";
import { quotaOf, quotaWindow } from "../fixtures/quotas";
import {
  workspaceOf,
  gitStatusOf,
  pageOf,
  questionSetContent,
  questionSetOf,
  projectOf,
  sessionOf,
  shellTerminalOf,
  snapshotState,
} from "../fixtures/builders";
import { previewRepositories } from "./repositories";
import { previewScheduledTasks } from "./scheduledTasks";
import { previewCopy as english } from "./locales/en";
import { previewCopy as chinese } from "./locales/zh-CN";
import { createIdleScript, createTerminalScript } from "./terminals";
import { terminalCopy } from "./terminalScripts";
import type { TerminalScript } from "../fixtures/fakeTerminal";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";

export type PreviewScene = "collaboration" | "overview" | "focus" | "changes" | "questions" | "reports" | "parallel";

/** The agents the preview shows: its own list, apart from the providers the app serves. */
const PREVIEW_AGENTS = ["claude", "codex", "grok"] as const;

/** Every agent installed, so each has a quota tab and the selected session its rail indicator. */
const agentAvailability = new Map<Agent, AgentAvailability>(
  PREVIEW_AGENTS.map((agent) => [
    agent,
    { agent, availability: "available", default_account_dir: `/demo/.${agent}` },
  ]),
);

/** Sample readings of each agent's default account. Their reset times count from when the page
 * loaded, never from a fixed date, so no visit finds them already past. */
function previewQuotas() {
  return [
    quotaOf("claude", null, "max", [
      quotaWindow("session", 38, 2 * 60 + 17),
      quotaWindow("weekly", 46, 3 * 24 * 60 + 5 * 60),
    ]),
    quotaOf("codex", null, "plus", [
      quotaWindow("session", 21, 3 * 60 + 40),
      quotaWindow("weekly", 29, 4 * 24 * 60 + 2 * 60),
    ]),
    quotaOf("grok", null, "SuperGrok", [
      quotaWindow("credit_period", 31, 5 * 24 * 60 + 9 * 60),
    ]),
  ];
}

export const copyFor = (language: Language) =>
  language === "zh-CN" ? chinese : english;

function pricingQuestions(copy: typeof english): PageContent {
  const content = questionSetContent([
    {
      name: "discount", label: copy.discountQuestion,
      options: [
        { value: "best", label: copy.bestPrice, description: copy.bestPriceDetail, recommended: true },
        { value: "both", label: copy.combine, description: copy.combineDetail },
      ],
    },
    {
      name: "channels", label: copy.channels, multiple: true,
      options: [
        { value: "mobile", label: copy.projectMobile, recommended: true },
        { value: "pos", label: copy.projectPos },
        { value: "web", label: copy.projectCustomer },
      ],
    },
  ]);
  for (const field of content.body) {
    if (field.type === "textarea" && field.name.endsWith("_note")) field.label = copy.noteLabel;
  }
  return content;
}

function report(copy: typeof english): PageContent {
  // This is sample agent-authored report content, rendered by the application's real report panel.
  const rows = [
    [copy.projectAdmin, copy.adminResult, copy.adminProgress],
    [copy.projectMerchant, copy.merchantResult, copy.merchantProgress],
    [copy.projectCustomer, copy.customerResult, copy.customerProgress],
    [copy.projectServer, copy.serverResult, copy.serverProgress],
    [copy.projectMobile, copy.mobileResult, copy.mobileProgress],
    [copy.projectTablet, copy.tabletResult, copy.tabletProgress],
    [copy.projectPos, copy.posResult, copy.posProgress],
    [copy.projectKitchen, copy.kitchenResult, copy.kitchenProgress],
  ];
  const checks = [5, 6, 8, 12, 4, 3, 7, 3];
  return {
    title: copy.promotionReportTitle,
    body: [
      {
        type: "markdown",
        text: `${copy.progressReportSubtitle}\n\n${copy.promotionProgressIntro}`,
      },
      {
        type: "columns",
        children: [
          { type: "stat", label: copy.projects, value: rows.length },
          { type: "stat", label: copy.checksPassedSoFar, value: checks.reduce((sum, count) => sum + count, 0) },
          { type: "stat", label: copy.decision, value: 1 },
        ],
      },
      {
        type: "chart",
        summary: [copy.checksPassedSoFar, ...rows.map(([name], i) => `${name} ${checks[i]}`)].join(" · "),
        height: 270,
        option: {
          tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
          grid: { left: 8, right: 32, top: 10, bottom: 8, containLabel: true },
          xAxis: { type: "value", show: false },
          yAxis: { type: "category", inverse: true, data: rows.map(([name]) => name), axisLabel: { width: 108, overflow: "truncate" } },
          series: [{ type: "bar", name: copy.checksPassedSoFar, data: checks, label: { show: true, position: "right" } }],
        },
      },
      {
        type: "table",
        columns: [{ label: copy.projectColumn }, { label: copy.changesColumn }, { label: copy.checksColumn }],
        rows,
      },
      { type: "section", heading: copy.decision, children: [{ type: "markdown", text: copy.stackingDecision }] },
      { type: "section", heading: copy.next, children: [{ type: "markdown", text: copy.promotionContinuation }] },
    ],
  };
}

/** What the preview mounts: the daemon's fixture, the preferences the app starts from and the steps that
 * walk it into its scene. */
export type PreviewScenario = Fixture & { preferences: Preferences; steps: Step[] };

/** Scenes select a view of one ongoing workspace, so its sessions and progress stay shared. */
export function createPreviewScenario(
  scene: PreviewScene,
  language: Language,
  /** Whether a working session's terminal moves; false for a visitor who asks for reduced motion. */
  animate = true,
): {
  scenario: PreviewScenario;
  /** A terminal's output, given what the preview's daemon holds now: the visitor can open sessions,
   * and add projects, that the scenario does not know. */
  output: (session: string, held?: Pick<State, "sessions" | "projects" | "workspaces">) => string | TerminalScript | undefined;
} {
  const copy = copyFor(language);
  const workspace = workspaceOf("preview-workspace", copy.workspace, {
    workdir: "/demo/bistro",
  });
  const projects = [
    ["admin", copy.projectAdmin],
    ["merchant", copy.projectMerchant],
    ["customer", copy.projectCustomer],
    ["server", copy.projectServer],
    ["mobile", copy.projectMobile],
    ["tablet", copy.projectTablet],
    ["pos", copy.projectPos],
    ["kitchen", copy.projectKitchen],
  ].map(([id, name]) =>
    projectOf(`preview-${id}`, workspace.id, name, {
      path: `/demo/bistro/${id}`,
      tags: ["meal-deal-promotion"],
    }),
  );
  const coordinator = sessionOf(
    "preview-coordinator",
    workspace.id,
    undefined,
    copy.coordinator,
    "working",
    { colour: "teal" },
  );
  const shell = shellTerminalOf("preview-server-shell", projects[3], "zsh", 0);
  const projectSessions = [
    sessionOf(
      "preview-admin-session",
      workspace.id,
      projects[0].id,
      copy.adminTask,
      "idle",
      { agent: "codex", bound_to: coordinator.id },
    ),
    sessionOf(
      "preview-merchant-session",
      workspace.id,
      projects[1].id,
      copy.merchantTask,
      "working",
      { agent: "claude", bound_to: coordinator.id },
    ),
    sessionOf(
      "preview-customer-session",
      workspace.id,
      projects[2].id,
      copy.customerTask,
      "working",
      { agent: "grok", bound_to: coordinator.id },
    ),
    sessionOf(
      "preview-server-session",
      workspace.id,
      projects[3].id,
      copy.serverTask,
      "working",
      { agent: "codex", bound_to: coordinator.id },
    ),
    sessionOf(
      "preview-review",
      workspace.id,
      projects[3].id,
      copy.review,
      "idle",
      {
        agent: "claude",
        bound_to: coordinator.id,
        background_tasks: [
          { id: "preview-order-watch", type: "shell", description: "pnpm test --watch" },
        ],
      },
    ),
    sessionOf(
      "preview-order-checks",
      workspace.id,
      projects[3].id,
      copy.orderChecks,
      "waiting_user",
      { agent: "claude", bound_to: coordinator.id },
    ),
    sessionOf(
      "preview-mobile-session",
      workspace.id,
      projects[4].id,
      copy.mobileTask,
      "working",
      { agent: "claude", bound_to: coordinator.id },
    ),
    sessionOf(
      "preview-tablet-session",
      workspace.id,
      projects[5].id,
      copy.tabletTask,
      "working",
      { agent: "grok", bound_to: coordinator.id },
    ),
    sessionOf(
      "preview-pos-session",
      workspace.id,
      projects[6].id,
      copy.posTask,
      "idle",
      { agent: "codex", bound_to: coordinator.id },
    ),
    sessionOf(
      "preview-kitchen-session",
      workspace.id,
      projects[7].id,
      copy.kitchenTask,
      "working",
      { agent: "claude", bound_to: coordinator.id },
    ),
  ];
  const scenario: PreviewScenario = {
    state: {
      ...snapshotState({
        workspaces: [workspace],
        projects,
        sessions: [coordinator, ...projectSessions],
        shellTerminals: [shell],
        pages: {
          [coordinator.id]: [
            pageOf("preview-report", coordinator.id, report(copy), 2),
          ],
        },
        gitStatuses: projects.map((project) =>
          gitStatusOf(project.id, {
            branch: previewRepositories.get(project.id)!.branch,
            ahead: 0,
          }),
        ),
        settings: { ...DEFAULT_SETTINGS, added_agents: [...PREVIEW_AGENTS], default_clone_dir: "/demo" },
        accountQuotas: previewQuotas(),
      }),
      agentAvailability,
    },
    preferences: {
      sidebarWorkspace: workspace.id,
      ...(scene === "collaboration" ? { sidebarFocus: `hubSession:${coordinator.id}` as const } : {}),
      sidebarWidth: scene === "changes" ? 310 : 360,
      asideWidth: scene === "reports" ? 630 : 430,
      panelStacks: {
        project: {
          open: scene === "focus" ? ["files", "terminal"] : scene === "changes" || scene === "parallel" ? ["files"] : [],
          shares: {},
        },
        report: { open: scene === "reports" ? ["report"] : [], shares: {} },
      },
      ...(scene === "focus"
        ? {
          sidebarFocus: `project:${shell.project_id}` as const,
          projectFocusIncludeHubSessions: true,
        }
        : {}),
      projectBrowsers: Object.fromEntries(projects.map((project) => [project.id, { mode: "files", layouts: { changes: "tree" } } as const])),
    },
    questionSets: scene === "questions" ? [
      questionSetOf("preview-pricing", coordinator.id, pricingQuestions(copy)),
    ] : [],
    configuration: { unavailable: true },
    scheduledTasks: previewScheduledTasks(copy, Date.now(), {
      workspace: workspace.id,
      coordinator: coordinator.id,
      server: projects[3].id,
      merchant: projects[1].id,
    }),
    steps: [
      async (ui) => {
        // Match the application's CSS breakpoint: the standalone demo also runs on phones, where
        // the sessions list is a drawer that has to be opened to select a session and closed to see
        // the scene's panel, which docks beside the agent terminal, or floats over it on a phone.
        const narrow = window.matchMedia(maxWidthQuery("tablet")).matches;
        if (narrow) await ui.press(ui.t("titleBar.sidebar.show"));
        await ui.press(
          ui.session(
            scene === "focus" || scene === "parallel" ? copy.serverTask : scene === "changes" ? copy.review : coordinator.title,
          ),
        );
        // Selecting a session normally closes the tablet drawer; close it here if it remains open.
        const hide = ui.t("titleBar.sidebar.hide");
        if (narrow && scene === "collaboration") {
          if (!document.querySelector(`[aria-label="${hide}"]`)) await ui.press(ui.t("titleBar.sidebar.show"));
          return;
        }
        if (narrow && document.querySelector(`[aria-label="${hide}"]`))
          await ui.press(hide);
        // On a phone the drawer takes a floating panel away with it, so the scene's panel is
        // opened again once the drawer has closed.
        const show =
          scene === "focus"
            ? ui.t("titleBar.terminal.show")
            : scene === "changes" || scene === "parallel"
              ? ui.t("titleBar.files.show")
              : scene === "reports" ? ui.t("titleBar.report.show") : undefined;
        if (show && document.querySelector(`[aria-label="${show}"]`))
          await ui.press(show);
      },
    ],
  };
  if (scene === "parallel") scenario.steps.push((ui) => ui.press(ui.t("git.view.changes")));
  if (scene === "changes")
    scenario.steps.push(
      (ui) => ui.press(ui.t("git.view.changes")),
      (ui) => ui.press(ui.changeRow("meal-deal-orders.ts", "modified")),
      (ui) => ui.wait(600),
    );
  const sessions = [coordinator, ...projectSessions];
  const startedAt = Date.now();
  const cyan = "\x1b[38;5;80m";
  const reset = "\x1b[0m";
  return {
    scenario,
    output: (session, held) => {
      if (session === shell.id) {
        const prompt = `${cyan}server${reset} % `;
        return [
          `${prompt}pwd`,
          shell.cwd,
          "",
          `${prompt}git branch --show-current`,
          previewRepositories.get(shell.project_id!)!.branch,
          "",
          prompt,
        ].join("\r\n");
      }
      const cwdOf = (target: Session) =>
        (target.project_id ? held?.projects.get(target.project_id)?.path : undefined)
        ?? projects.find((project) => project.id === target.project_id)?.path
        ?? held?.workspaces.get(target.workspace_id)?.workdir
        ?? workspace.workdir;
      const opened = held?.sessions.get(session);
      const found = sessions.find((candidate) => candidate.id === session);
      // A session the visitor opened starts at rest, never on the fake terminal's own sample, which is
      // the gallery's and names its paths and addresses. A shell the visitor opens is no session the
      // daemon holds, so it gets no script and the fake terminal draws it a fresh prompt.
      if (!found) return opened && createIdleScript(opened.agent, cwdOf(opened));
      const transcript = terminalCopy(found.id, copy.terminals[found.id]);
      if (scene === "parallel" && session === "preview-server-session") {
        // Show the active branches of the client projects integrating this API alongside its own changes.
        transcript.done.push({ say: [
          copy.parallelBranches,
          ...projects.map((project) => {
            const owner = projectSessions.find((candidate) => candidate.project_id === project.id)!;
            return `${owner.agent} · ${project.name} → ${previewRepositories.get(project.id)!.branch}`;
          }),
        ] });
      }
      return createTerminalScript(
        {
          id: found.id,
          agent: found.agent,
          status: found.status === "working" ? "working" : found.status === "waiting_user" ? "waiting_user" : "idle",
          cwd: cwdOf(found),
          background: found.background_tasks?.[0]?.description ?? undefined,
          copy: transcript,
        },
        { startedAt, animate },
      );
    },
  };
}
