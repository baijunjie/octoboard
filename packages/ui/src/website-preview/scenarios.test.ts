// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createUi } from "../fixtures/interact";
import { questionDefaults, questionPages } from "../questions/questionPages";
import { createPreviewDaemon } from "./daemon";
import { copyFor, createPreviewScenario } from "./scenarios";

it.each(["en", "zh-CN"] as const)("offers two answerable decisions on the %s coordinator and clears them on submission", async (language) => {
  const { scenario } = createPreviewScenario("questions", language);
  const api = createPreviewDaemon(scenario);
  const session = "preview-coordinator";
  const response = await api.request({ type: "get_question_set", session });
  if (response.type !== "question_set" || !response.question_set) throw new Error("Missing coordinator questions");
  const set = response.question_set;
  expect(api.store.getState().sessions.get(session)).toMatchObject({ status: "waiting_user", pending_question_set: { id: set.id } });
  const copy = copyFor(language);
  expect(questionPages(set)).toMatchObject([
    { fields: [{ kind: "choice", choice: { type: "radio", label: copy.discountQuestion }, note: { type: "textarea", label: copy.noteLabel } }] },
    { fields: [{ kind: "choice", choice: { type: "checkboxes", label: copy.channels }, note: { type: "textarea", label: copy.noteLabel } }] },
  ]);
  expect(questionDefaults(set.content)).toMatchObject({ discount: "best", channels: ["mobile"] });
  await expect(api.request({
    type: "submit_question_set",
    question_set: set.id,
    data: { discount: "both", discount_note: "Test discounts together.", channels: ["mobile", "pos"] },
  })).resolves.toMatchObject({ type: "ack" });
  expect(api.store.getState().sessions.get(session)?.pending_question_set).toBeUndefined();
  await expect(api.request({ type: "get_question_set", session })).resolves.toMatchObject({ question_set: null });
});

it("focuses the collaboration sidebar on the coordinator with work delegated across projects", () => {
  const { scenario } = createPreviewScenario("collaboration", "en");
  const coordinator = "preview-coordinator";
  expect(scenario.preferences.sidebarFocus).toBe(`consoleSession:${coordinator}`);
  const children = [...scenario.state!.sessions!.values()].filter((session) => session.bound_to === coordinator);
  expect(new Set(children.map((session) => session.project_id))).toEqual(new Set(scenario.state!.projects!.keys()));
});

it("opens the coordinator's report with consistent metrics, chart and project rows", () => {
  const { scenario } = createPreviewScenario("reports", "en");
  expect(scenario.preferences.panelStacks?.report?.open).toContain("report");
  const body = scenario.state!.pages!.get("preview-coordinator")![0].content.body;
  const projects = [...scenario.state!.projects!.values()].map((project) => project.name);
  const stats = body.find((part) => part.type === "columns");
  expect(stats?.children).toMatchObject([
    { type: "stat", value: projects.length },
    { type: "stat", value: 48 },
    { type: "stat", value: 1 },
  ]);
  const chart = body.find((part) => part.type === "chart");
  expect(chart?.option.yAxis).toMatchObject({ data: projects });
  const series = chart?.option.series;
  if (!Array.isArray(series) || !Array.isArray(series[0]?.data)) throw new Error("Missing per-project checks");
  const counts: unknown[] = series[0].data;
  expect(counts).toHaveLength(projects.length);
  expect(counts.reduce<number>((total, count) => {
    if (typeof count !== "number") throw new Error("Missing check count");
    return total + count;
  }, 0)).toBe(48);
  const table = body.find((part) => part.type === "table");
  expect(table?.rows.map(([project]) => project)).toEqual(projects);
});

it("opens the server session's changed files in the parallel development scene", async ({ onTestFinished }) => {
  const { scenario } = createPreviewScenario("parallel", "en");
  expect(scenario.preferences.panelStacks?.project?.open).toContain("files");
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--breakpoint-tablet");
    vi.unstubAllGlobals();
  });
  const ui = createUi(document, "en");
  const selected: string[] = [];
  ui.session = (title) => title;
  ui.press = async (control) => {
    if (typeof control === "string") selected.push(control);
  };
  for (const step of scenario.steps) await step(ui);
  expect(selected).toContain(copyFor("en").serverTask);
  expect(selected).toContain(ui.t("git.view.changes"));
});
