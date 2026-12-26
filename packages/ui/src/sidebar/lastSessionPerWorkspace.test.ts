import { expect, it } from "vitest";

import { sessionOf } from "../fixtures/builders";
import { sessionToRestore } from "./lastSessionPerWorkspace";

const s1 = sessionOf("s1", "c1", "p1", "One", "idle");
const sessions = new Map([[s1.id, s1]]);

it.each([
  ["the session last selected in the workspace", new Map([["c1", "s1"]]), "c1", s1],
  ["nothing when none was selected", new Map(), "c1", undefined],
  ["nothing when it is gone", new Map([["c1", "gone"]]), "c1", undefined],
  ["nothing when it belongs to another workspace", new Map([["c2", "s1"]]), "c2", undefined],
])("brings back %s", (_name, last, workspaceId, expected) => {
  expect(sessionToRestore(last, workspaceId, sessions)).toBe(expected);
});
