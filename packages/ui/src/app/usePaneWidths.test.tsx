// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";

import type { PanelKind } from "../layout/panelKind";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { usePaneWidths } from "./usePaneWidths";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(overlay = true, share = 0.5, initialKinds = ["files", "processes"]) {
  document.documentElement.style.setProperty("--rail-width", "48px");
  const viewport = (width: number) => act(() => {
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
    window.dispatchEvent(new Event("resize"));
  });
  viewport(1800);
  let widths!: ReturnType<typeof usePaneWidths>;
  const peek = { active: false, reveal: () => {}, keep: () => {}, leave: () => {}, hide: () => {} };
  function Probe({ kinds, maximized, owner, mobile = false, floatingKind }: { kinds: string[]; maximized: boolean; owner: string; mobile?: boolean; floatingKind?: PanelKind }) {
    widths = usePaneWidths({
      noSidebar: false,
      isNarrow: overlay || mobile,
      sidebarDocked: !mobile,
      stackedPanelCount: kinds.length,
      stackedPanelKinds: kinds,
      columnShare: share,
      panelWidthKey: owner,
      maximized,
      asideOverlay: overlay,
      asideDocked: !overlay && !mobile,
      paneShown: true,
      columnShown: true,
      asideFloats: mobile,
      asidePeek: peek,
      floatingKind: mobile ? floatingKind : undefined,
    });
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
  });
  const render = (kinds: string[], maximized = false, owner = "a") => act(() => root.render(<Probe kinds={kinds} maximized={maximized} owner={owner} />));
  render(initialKinds);
  act(() => { widths.asideWidth.reset(); widths.sidebarWidth.reset(); });
  const floatPanel = (kind: PanelKind) => act(() => root.render(<Probe kinds={[kind]} maximized={false} owner="a" mobile floatingKind={kind} />));
  return { render, viewport, floatPanel, widths: () => widths };
}

it.each([
  { overlay: false, share: 0.5, single: 320, expanded: 634 },
  { overlay: true, share: 0.4, single: 400, expanded: 670 },
])("keeps the existing cards' width when adding and removing a column ($overlay, $share)", ({ overlay, share, single, expanded }) => {
  const test = mount(overlay, share);
  act(() => test.widths().asideWidth.setWidth(single));
  for (let cycle = 0; cycle < 2; cycle++) {
    test.render(["terminal", "files", "processes"]);
    expect(test.widths().asideWidth.width).toBeCloseTo(expanded);
    expect(test.widths().asideWidth.min).toBe(546);
    test.render(["files", "processes"]);
    expect(test.widths().asideWidth.width).toBeCloseTo(single);
  }
  expect(localStorage.getItem(PREFERENCE_KEYS.asideWidth)).toBe(String(single));
});

it.each([
  { overlay: false, share: 0.5, kind: "report", expanded: 720, retained: 363 },
  { overlay: true, share: 0.4, kind: "terminal", expanded: 1026, retained: 616 },
])("keeps the trailing pair together after closing $kind even when the pair was side by side", ({ overlay, share, kind, expanded, retained }) => {
  const test = mount(overlay, share);
  act(() => test.widths().asideWidth.setWidth(expanded));
  for (let cycle = 0; cycle < 2; cycle++) {
    test.render([kind, "files", "processes"]);
    expect(test.widths().asideLayout).toMatchObject({ width: expanded, keepStacked: false });
    test.render(["files", "processes"]);
    expect(test.widths().asideLayout).toMatchObject({ width: retained, keepStacked: true });
  }
  expect(localStorage.getItem(PREFERENCE_KEYS.asideWidth)).toBe(String(expanded));

  act(() => test.widths().asideWidth.setWidth(expanded));
  expect(test.widths().asideLayout).toMatchObject({ width: expanded, keepStacked: false });
});

it("preserves the surviving column after expansion reaches the docked maximum", () => {
  const test = mount(false);
  test.viewport(1448);
  test.render(["terminal", "files", "processes"]);
  expect(test.widths().asideWidth.width).toBe(720);
  test.render(["files", "processes"]);
  expect(test.widths().asideWidth.width).toBe(363);
});

it("restores the expanded allocation after a viewport clamp without rewriting the preference", () => {
  const test = mount();
  test.render(["terminal", "files", "processes"]);
  expect(test.widths().asideWidth.width).toBe(834);
  test.viewport(650);
  expect(test.widths().asideWidth.width).toBe(602);
  test.viewport(1800);
  expect(test.widths().asideWidth.width).toBe(834);
  expect(localStorage.getItem(PREFERENCE_KEYS.asideWidth)).toBeNull();
});

it.each(["report", "terminal"])("keeps the trailing column intact while %s is maximized and restores the expanded width", (kind) => {
  const test = mount(false);
  test.render([kind, "files", "processes"]);
  expect(test.widths().asideWidth.width).toBe(834);
  test.render(["files", "processes"], true);
  expect(test.widths().asideLayout).toMatchObject({ width: 420, keepStacked: true });
  expect(test.widths().asideWidth.width).toBe(420);
  test.render([kind, "files", "processes"]);
  expect(test.widths().asideWidth.width).toBe(834);
  test.render(["files", "processes"]);
  expect(test.widths().asideWidth.width).toBe(420);
});

it("holds even a wide trailing pair at its unequal split through maximizing and viewport changes", () => {
  const all = ["report", "files", "processes"];
  const test = mount(false, 0.4, all);
  act(() => test.widths().asideWidth.setWidth(1026));
  test.render(["files", "processes"], true);
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
  test.viewport(1228);
  expect(test.widths().asideWidth.width).toBe(500);
  test.viewport(1800);
  expect(test.widths().asideWidth.width).toBe(616);
  test.render(all);
  expect(test.widths().asideLayout.width).toBe(1026);
  expect(localStorage.getItem(PREFERENCE_KEYS.asideWidth)).toBe("1026");
});

it("keeps the trailing pair stacked when closing a maximized report", () => {
  const all = ["report", "files", "processes"];
  const trailing = ["files", "processes"];
  const test = mount(false, 0.4, all);
  act(() => test.widths().asideWidth.setWidth(1026));
  test.render(trailing, true);
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
  test.render(trailing);
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
  test.render(all);
  expect(test.widths().asideLayout).toMatchObject({ width: 1026, keepStacked: false });
});

it("reopens a card in its former stack even when the retained column is wide enough to split", () => {
  const trailing = ["files", "processes"];
  const test = mount(false, 0.4, ["report", ...trailing]);
  act(() => test.widths().asideWidth.setWidth(1026));
  test.render(trailing);
  test.render(["files"]);
  expect(test.widths().asideLayout.width).toBe(616);
  test.render(trailing);
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
});

it("keeps the retained pair together when opening Report maximized again", () => {
  const trailing = ["files", "processes"];
  const all = ["report", ...trailing];
  const test = mount(false, 0.4, all);
  act(() => test.widths().asideWidth.setWidth(1026));
  test.render(trailing);
  test.render(trailing, true);
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
  test.render(trailing);
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
  test.render(trailing, true);
  test.render(all);
  expect(test.widths().asideLayout).toMatchObject({ width: 1026, keepStacked: false });
});

it("keeps the retained column when returning from the mobile floating panel", () => {
  const trailing = ["files", "processes"];
  const test = mount(false, 0.4, ["report", ...trailing]);
  act(() => test.widths().asideWidth.setWidth(1026));
  test.render(trailing);
  act(() => {
    test.viewport(768);
    test.floatPanel("files");
  });
  expect(test.widths().asideLayout).toMatchObject({ overlay: true, floatingKind: "files", keepStacked: false });
  act(() => {
    test.viewport(1800);
    test.render(trailing);
  });
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
});

it("preserves the column when closing and reopening Processes beside a maximized report", () => {
  const test = mount(false, 0.4, ["report", "files", "processes"]);
  act(() => test.widths().asideWidth.setWidth(1026));
  test.render(["files", "processes"], true);
  test.render(["files"], true);
  expect(test.widths().asideLayout.width).toBe(616);
  test.render(["files", "processes"], true);
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
});

it("resumes the retained pair after jumping directly to the mobile floating panel and back", () => {
  const test = mount(false, 0.4, ["report", "files", "processes"]);
  act(() => test.widths().asideWidth.setWidth(1026));
  test.render(["files", "processes"], true);
  act(() => {
    test.viewport(768);
    test.floatPanel("report");
  });
  expect(test.widths().asideLayout).toMatchObject({ overlay: true, floatingKind: "report", keepStacked: false });
  act(() => {
    test.viewport(1800);
    test.render(["files", "processes"], true);
  });
  expect(test.widths().asideLayout).toMatchObject({ width: 616, keepStacked: true });
});

it("allows an explicit resize to split a retained column again", () => {
  const test = mount(false, 0.5, ["report", "files", "processes"]);
  act(() => test.widths().asideWidth.setWidth(720));
  test.render(["files", "processes"], true);
  expect(test.widths().asideWidth.width).toBe(363);
  act(() => test.widths().asideWidth.setWidth(720));
  expect(test.widths().asideLayout).toMatchObject({ width: 720, keepStacked: false });
});

it.each([
  { width: 546, retained: 276 },
  { width: 1026, retained: 616 },
])("keeps Files and Processes stacked when Report closes beside a maximized Terminal at $width px", ({ width, retained }) => {
  const test = mount(false, 0.4, ["report", "terminal", "files", "processes"]);
  act(() => test.widths().asideWidth.setWidth(width));
  test.render(["report", "files", "processes"], true);
  expect(test.widths().asideLayout).toMatchObject({ width, keepStacked: false });
  test.render(["files", "processes"], true);
  expect(test.widths().asideLayout).toMatchObject({ width: retained, keepStacked: true });
  expect(test.widths().asideWidth.width).toBe(retained);
  test.render(["report", "files", "processes"], true);
  expect(test.widths().asideLayout).toMatchObject({ width, keepStacked: false });
  expect(localStorage.getItem(PREFERENCE_KEYS.asideWidth)).toBe(String(width));
});

it("leaves both columns in place when the maximized panel shared its column", () => {
  const test = mount(false, 0.4, ["report", "terminal", "files", "processes"]);
  act(() => test.widths().asideWidth.setWidth(720));
  test.render(["terminal", "files", "processes"], true);
  expect(test.widths().asideLayout).toMatchObject({ width: 720, keepStacked: false });
});

it.each([
  { overlay: false, share: 0.5, remaining: ["terminal", "files"] },
  { overlay: true, share: 0.5, remaining: ["terminal", "files"] },
  { overlay: true, share: 0.4, remaining: ["report", "terminal"] },
])("keeps minimum-width cards unchanged when closing a column ($overlay, $share)", ({ overlay, share, remaining }) => {
  const test = mount(overlay, share, ["report", "terminal", "files"]);
  expect(test.widths().asideWidth.width).toBe(546);
  test.render(remaining);
  expect(test.widths().asideWidth.width).toBe(276);
  expect(test.widths().asideWidth.min).toBe(276);
  test.render(["report", "terminal", "files"]);
  expect(test.widths().asideWidth.width).toBe(546);
});

it.each([
  { overlay: false, share: 0.5, width: 720, remaining: "report", collapsed: 363 },
  { overlay: true, share: 0.4, width: 546, remaining: "report", collapsed: 276 },
  { overlay: true, share: 0.4, width: 720, remaining: "files", collapsed: 432.4 },
  { overlay: false, share: 0.4, width: 720, remaining: "report", collapsed: 293.6 },
  { overlay: true, share: 0.5, width: 320, remaining: "report", collapsed: 320 },
])("restores a pair's previous column layout when reopening its closed card ($overlay, $share, $width, $remaining)", ({ overlay, share, width, remaining, collapsed }) => {
  const test = mount(overlay, share, ["report", "files"]);
  act(() => test.widths().asideWidth.setWidth(width));
  for (let cycle = 0; cycle < 2; cycle++) {
    test.render([remaining]);
    expect(test.widths().asideWidth.width).toBeCloseTo(collapsed);
    test.render(["report", "files"]);
    expect(test.widths().asideWidth.width).toBeCloseTo(width);
  }
});

it("shares the aside width across owners without inheriting another owner's column history", () => {
  const test = mount(false, 0.5, ["report", "files"]);
  act(() => test.widths().asideWidth.setWidth(720));
  test.render(["report"]);
  expect(test.widths().asideWidth.width).toBe(363);
  test.render(["report"], false, "b");
  expect(test.widths().asideWidth.width).toBe(363);
  test.render(["report", "processes"], false, "b");
  expect(test.widths().asideWidth.width).toBe(363);
});

it("uses the resized surviving card instead of the previous pair width when reopening", () => {
  const test = mount(true, 0.4, ["report", "files"]);
  act(() => test.widths().asideWidth.setWidth(546));
  test.render(["report"]);
  act(() => test.widths().asideWidth.setWidth(546));
  test.render(["report", "files"]);
  expect(test.widths().asideWidth.width).toBe(1351);
});

it("keeps the surviving card's width when a different pair moves it into the other column", () => {
  const test = mount(true, 0.4, ["report", "files"]);
  act(() => test.widths().asideWidth.setWidth(720));
  test.render(["files"]);
  expect(test.widths().asideWidth.width).toBeCloseTo(432.4);
  test.render(["files", "processes"]);
  expect(test.widths().asideWidth.width).toBeCloseTo(1067);
});

it("forgets the previous pair's exact width when every card closes", () => {
  const test = mount(true, 0.4, ["report", "files"]);
  act(() => test.widths().asideWidth.setWidth(620));
  test.render(["report"]);
  test.render([]);
  test.render(["report"]);
  expect(test.widths().asideWidth.width).toBe(276);
  test.render(["report", "files"]);
  expect(test.widths().asideWidth.width).toBe(546);
});

it("keeps the surviving cards stacked when switching away from a project's report", () => {
  const test = mount(false, 0.5, ["report", "files", "processes"]);
  act(() => test.widths().asideWidth.setWidth(720));
  test.render(["files", "processes"], false, "b");
  expect(test.widths().asideWidth.width).toBe(363);
});

it("keeps the collapsed width after closing a report and changing projects", () => {
  const test = mount(false, 0.5, ["report", "files", "processes"]);
  act(() => test.widths().asideWidth.setWidth(720));
  test.render(["files", "processes"]);
  expect(test.widths().asideWidth.width).toBe(363);
  test.render(["files", "processes"], false, "b");
  expect(test.widths().asideWidth.width).toBe(363);
});
