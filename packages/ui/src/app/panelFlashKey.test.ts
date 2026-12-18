// @vitest-environment jsdom
import { expect, it } from "vitest";

import { flashKey } from "./panelFlashKey";

const owner = "project:p";
const scope = "project:p";

it("names the owner for a kind that follows nothing else", () => {
  expect(flashKey("files", owner, scope, { reportSessionId: "s", questionSet: "q", followedProcessSession: "s" })).toBe("project:p|");
  expect(flashKey("files", "project:o", scope, {})).not.toBe(flashKey("files", owner, scope, {}));
});

it("adds the session the Report panel shows, the Questions panel's set and the Processes panel's followed session, each to its own kind", () => {
  expect(flashKey("report", owner, scope, { reportSessionId: "s1" })).not.toBe(flashKey("report", owner, scope, { reportSessionId: "s2" }));
  expect(flashKey("questions", owner, scope, { questionSet: "q1" })).not.toBe(flashKey("questions", owner, scope, { questionSet: "q2" }));
  expect(flashKey("processes", owner, scope, { followedProcessSession: "s1" })).not.toBe(flashKey("processes", owner, scope, { followedProcessSession: undefined }));
  expect(flashKey("processes", owner, scope, { reportSessionId: "s1", questionSet: "q" })).toBe(flashKey("processes", owner, scope, {}));
});

it("keeps the Terminal panel's key through a change of owner that keeps its terminals (the same scope)", () => {
  expect(flashKey("terminal", "project:p", scope, {})).toBe(flashKey("terminal", "console:c", scope, { reportSessionId: "s" }));
});
