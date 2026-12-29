import { expect, it } from "vitest";

import {
  closePanel,
  defaultStack,
  maximizedKind,
  openPanel,
  OWNER_KINDS,
  parseStacks,
  resetBoundary,
  resizeBoundary,
  restoreStack,
  serializeStacks,
  shownKinds,
  shownPanelRegions,
  sharesOf,
  toggleKind,
  stackedKinds,
  toggleMaximized,
  unavailableKinds,
  SESSION_KINDS,
  type PanelStack,
} from "./stackState";

// A kind the app does not have yet stands in for a second real one.
const ORDER = ["files", "fake", "other"] as const;
const empty: PanelStack = { open: [], shares: {} };

const shares = (stack: PanelStack) => sharesOf(stack, shownKinds(stack, ORDER));
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

it("stacks kinds in the stack order whichever opens first, each at most once, sharing the height", () => {
  const stack = openPanel(openPanel(openPanel(empty, "other", ORDER), "files", ORDER), "files", ORDER);
  expect(stack.open).toEqual(["files", "other"]);
  expect(shares(stack)).toEqual([0.5, 0.5]);
  expect(sum(shares(openPanel(stack, "fake", ORDER)))).toBeCloseTo(1);
});

it("gives a new panel an even share and takes it from the others in proportion", () => {
  const two = resizeBoundary(openPanel(openPanel(empty, "files", ORDER), "fake", ORDER), 0, 300, 1000, 100, ORDER);
  expect(shares(two)).toEqual([0.3, 0.7]);
  const three = openPanel(two, "other", ORDER);
  expect(shares(three).map((share) => Math.round(share * 1000))).toEqual([200, 467, 333]);
});

it("resizes a boundary within the pair, keeping their combined height and each one's minimum", () => {
  const stack = openPanel(openPanel(openPanel(empty, "files", ORDER), "fake", ORDER), "other", ORDER);
  const before = shares(stack);
  const moved = resizeBoundary(stack, 0, 450, 900, 120, ORDER);
  expect(shares(moved)[0]).toBeCloseTo(0.5);
  expect(shares(moved)[2]).toBeCloseTo(before[2]);
  expect(shares(resizeBoundary(stack, 0, 0, 900, 120, ORDER))[0]).toBeCloseTo(120 / 900);
  const top = shares(resizeBoundary(stack, 0, 9999, 900, 120, ORDER));
  expect(top[1]).toBeCloseTo(120 / 900);
  expect(top[0] + top[1]).toBeCloseTo(before[0] + before[1]);
  expect(resizeBoundary(stack, 0, 450, 200, 120, ORDER)).toBe(stack);
  expect(resizeBoundary(stack, 2, 450, 900, 120, ORDER)).toBe(stack);
});

it("resets a boundary's pair to an even split", () => {
  const stack = resizeBoundary(openPanel(openPanel(empty, "files", ORDER), "fake", ORDER), 0, 100, 1000, 50, ORDER);
  expect(shares(resetBoundary(stack, 0, ORDER))).toEqual([0.5, 0.5]);
});

it("hands a closed panel's share to the others, and closing the last leaves the stack empty", () => {
  const stack = resizeBoundary(openPanel(openPanel(openPanel(empty, "files", ORDER), "fake", ORDER), "other", ORDER), 0, 100, 600, 50, ORDER);
  const closed = closePanel(stack, "fake", ORDER);
  expect(closed.open).toEqual(["files", "other"]);
  expect(sum(shares(closed))).toBeCloseTo(1);
  expect(closed.shares.fake).toBeUndefined();
  expect(closePanel(closePanel(closed, "files", ORDER), "other", ORDER).open).toEqual([]);
});

it("takes the maximized panel out of the column, leaving the others there, until it is restored or closed", () => {
  const stack = openPanel(openPanel(empty, "files", ORDER), "fake", ORDER);
  const maximized = toggleMaximized(stack, "fake");
  expect(maximizedKind(maximized, ORDER)).toBe("fake");
  expect(shownKinds(maximized, ORDER)).toEqual(["files", "fake"]);
  expect(stackedKinds(maximized, ORDER)).toEqual(["files"]);
  expect(shares(maximized)).toEqual(shares(stack));
  expect(stackedKinds(toggleMaximized(maximized, "fake"), ORDER)).toEqual(["files", "fake"]);
  const closed = closePanel(maximized, "fake", ORDER);
  expect(maximizedKind(closed, ORDER)).toBeUndefined();
  expect(stackedKinds(closed, ORDER)).toEqual(["files"]);
  // Opening or closing another panel leaves it maximized.
  expect(maximizedKind(openPanel(maximized, "other", ORDER), ORDER)).toBe("fake");
  expect(stackedKinds(openPanel(maximized, "other", ORDER), ORDER)).toEqual(["files", "other"]);
  expect(maximizedKind(closePanel(maximized, "files", ORDER), ORDER)).toBe("fake");
  expect(stackedKinds(closePanel(maximized, "files", ORDER), ORDER)).toEqual([]);
  expect(openPanel(maximized, "files", ORDER)).toBe(maximized);
});

it("maximizes a panel open alone too, and restoring gives back the stack exactly as it was", () => {
  const alone = openPanel(empty, "fake", ORDER);
  expect(maximizedKind(toggleMaximized(alone, "fake"), ORDER)).toBe("fake");
  const stack = resizeBoundary(openPanel(openPanel(empty, "files", ORDER), "fake", ORDER), 0, 300, 1000, 100, ORDER);
  const maximized = toggleMaximized(stack, "fake");
  expect(restoreStack(maximized)).toEqual(stack);
  expect(restoreStack(stack)).toBe(stack);
  // A maximized kind that is no longer open maximizes nothing.
  expect(maximizedKind({ ...stack, maximized: "other" }, ORDER)).toBeUndefined();
  expect(stackedKinds({ ...stack, maximized: "other" }, ORDER)).toEqual(["files", "fake"]);
});

it("makes a kind's toggle open the panel when it is not open, and close it when it is; the last one hides the pane", () => {
  const files = openPanel(empty, "files", ORDER);
  expect(toggleKind(files, "fake", ORDER).open).toEqual(["files", "fake"]);
  expect(shownKinds(toggleKind(files, "files", ORDER), ORDER)).toEqual([]);
  const both = openPanel(files, "fake", ORDER);
  expect(toggleKind(both, "files", ORDER).open).toEqual(["fake"]);
  // The pane was hidden by closing the last panel: showing it with a kind opens that one alone.
  expect(toggleKind(empty, "fake", ORDER).open).toEqual(["fake"]);
});

it.each(["project", "report"] as const)("maximizes Report when opened from the %s stack's toggle", (owner) => {
  const order = OWNER_KINDS[owner];
  const terminal = toggleMaximized(openPanel(empty, "terminal", order), "terminal");
  const opened = toggleKind(terminal, "report", order);

  expect(maximizedKind(opened, order)).toBe("report");
  expect(stackedKinds(opened, order)).toEqual(["terminal"]);

  const restored = restoreStack(opened);
  expect(maximizedKind(openPanel(restored, "report", order), order)).toBeUndefined();
  const closed = toggleKind(restored, "report", order);
  expect(shownKinds(closed, order)).toEqual(["terminal"]);
  expect(maximizedKind(toggleKind(closed, "report", order), order)).toBe("report");
});

it("makes the toggles close a panel beside a maximized one, and the maximized one itself", () => {
  const maximized = toggleMaximized(openPanel(openPanel(empty, "files", ORDER), "fake", ORDER), "fake");
  const files = toggleKind(maximized, "files", ORDER);
  expect(files.open).toEqual(["fake"]);
  expect(maximizedKind(files, ORDER)).toBe("fake");
  const fake = toggleKind(maximized, "fake", ORDER);
  expect(fake.open).toEqual(["files"]);
  expect(maximizedKind(fake, ORDER)).toBeUndefined();
});

it("lists a maximized panel's F6 region first, where it lies, and each open panel as shown", () => {
  const project = toggleMaximized(openPanel(openPanel(empty, "files"), "terminal"), "terminal");
  expect(Object.entries(shownPanelRegions(project, "project"))).toEqual([["panel-terminal", true], ["panel-report", false], ["panel-files", true], ["panel-processes", false]]);
  expect(Object.entries(shownPanelRegions(restoreStack(project), "project"))).toEqual([["panel-report", false], ["panel-terminal", true], ["panel-files", true], ["panel-processes", false]]);
});

it("keeps a project's Report panel among its session kinds, so it is never stored", () => {
  expect(SESSION_KINDS.project).toEqual(["report"]);
  expect(SESSION_KINDS.report).toEqual([]);
  const stacks = { project: { open: ["report", "files"], shares: { report: 0.5, files: 0.5 } }, report: { open: ["report"], shares: {} }, workspace: { open: [], shares: {} } };
  expect(parseStacks(serializeStacks(stacks))).toEqual({ project: { open: ["files"], shares: { files: 0.5 } }, report: { open: ["report"], shares: {} }, workspace: { open: [], shares: {} } });
});

it("finds the Report kind unavailable while its session has no pages", () => {
  expect(unavailableKinds("project", "s")).toEqual([]);
  expect(unavailableKinds("project", undefined)).toEqual(["report"]);
  expect(unavailableKinds("report", undefined)).toEqual([]);
  expect(unavailableKinds(undefined, undefined)).toEqual([]);
});

it("returns the same array for equal arguments, so a memo keyed on it holds, and none for a workspace or no owner", () => {
  for (const owner of ["project", "report"] as const) {
    for (const session of [undefined, "s"]) {
      expect(unavailableKinds(owner, session)).toBe(unavailableKinds(owner, session));
      expect(unavailableKinds(owner, session)).toBe(unavailableKinds(owner, session === undefined ? undefined : "other"));
    }
  }
  for (const session of [undefined, "s"]) {
    expect(unavailableKinds("workspace", session)).toEqual([]);
    expect(unavailableKinds("workspace", session)).toBe(unavailableKinds("workspace", session));
  }
  expect(unavailableKinds(undefined, "s")).toBe(unavailableKinds(undefined, undefined));
});

it("keeps the open kinds and shares of each owner across a reload but not the maximized panel", () => {
  const project = toggleMaximized(resizeBoundary(openPanel(openPanel(empty, "files", ORDER), "fake", ORDER), 0, 300, 1000, 100, ORDER), "fake");
  const stacks = { project, report: { open: [], shares: {} }, workspace: { open: ["terminal"], shares: {} } };
  expect(parseStacks(serializeStacks(stacks))).toEqual({ project: { open: ["files"], shares: { files: 0.3 } }, report: { open: [], shares: {} }, workspace: { open: ["terminal"], shares: {} } });
});

it("falls back to the owner's default kinds open, leaving the Terminal panel closed, for an owner whose text is missing or bad, and carries a hidden old pane over as none open", () => {
  for (const raw of [null, "{", "3", "{}"]) expect(parseStacks(raw)).toEqual({ project: { open: ["files"], shares: {} }, report: { open: ["report"], shares: {} }, workspace: { open: [], shares: {} } });
  expect(parseStacks(null, true)).toEqual({ project: { open: [], shares: {} }, report: { open: [], shares: {} }, workspace: { open: [], shares: {} } });
  expect(parseStacks(JSON.stringify({ project: { open: ["report", "files"] }, report: { open: ["files"] } }))).toEqual({
    project: { open: ["files"], shares: {} },
    report: { open: [], shares: {} },
    workspace: { open: [], shares: {} },
  });
  expect(parseStacks(JSON.stringify({ project: { open: ["terminal", "files"] }, report: { open: ["report"] } })).project.open).toEqual(["terminal", "files"]);
});

it("reads a stack stored before workspaces had terminals: a hub session's stack keeps its kinds and may now hold the Terminal panel, the workspace's is closed", () => {
  const old = JSON.stringify({ project: { open: ["files"] }, report: { open: ["processes", "report"], shares: { report: 2 } } });
  expect(parseStacks(old)).toEqual({ project: { open: ["files"], shares: {} }, report: { open: ["report", "processes"], shares: { report: 2 } }, workspace: { open: [], shares: {} } });
  expect(parseStacks(JSON.stringify({ report: { open: ["terminal", "files"] }, workspace: { open: ["terminal", "files", "report"] } }))).toMatchObject({ report: { open: ["terminal"] }, workspace: { open: ["terminal"] } });
});

it("stacks a hub session's Terminal panel between its Report and Processes panels, and a workspace's Terminal panel alone", () => {
  expect(OWNER_KINDS.report).toEqual(["report", "terminal", "processes"]);
  expect(OWNER_KINDS.workspace).toEqual(["terminal"]);
  expect(openPanel(openPanel(defaultStack("report"), "processes", OWNER_KINDS.report), "terminal", OWNER_KINDS.report).open).toEqual(["report", "terminal", "processes"]);
});

it("evens out shares that are missing or not positive", () => {
  expect(sharesOf({ open: ["files", "fake"], shares: { files: 3 } }, ["files", "fake"])).toEqual([0.5, 0.5]);
  expect(sharesOf({ open: ["files", "fake"], shares: { files: 1, fake: 3 } }, ["files", "fake"])).toEqual([0.25, 0.75]);
});

it("remembers each owner's column proportion through reloads and closing the last card", () => {
  const project = { ...openPanel(empty, "files"), columnShare: 0.65 };
  const report = { open: ["report"], shares: {}, columnShare: 0.4 };
  const workspaceStack = { open: ["terminal"], shares: {}, columnShare: 0.7 };
  expect(parseStacks(serializeStacks({ project, report, workspace: workspaceStack }))).toEqual({ project, report, workspace: workspaceStack });
  const closed = closePanel(project, "files");
  expect(openPanel(closed, "terminal").columnShare).toBe(0.65);
  for (const columnShare of [0, 1, -1, null, "0.5", NaN, Infinity]) {
    expect(parseStacks(JSON.stringify({ project: { open: ["files"], shares: {}, columnShare } })).project.columnShare).toBeUndefined();
  }
});
