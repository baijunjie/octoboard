import { describe, expect, it } from "vitest";

import { workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { fallbackOwner, liveOwner, ownerAfterWorkspaceSwitch, ownerAfterMove, ownerForSession, ownerKey, type AsideOwner } from "./asideOwner";

const main = workspaceOf("c-1", "Main");
const other = workspaceOf("c-2", "Other");
const project = projectOf("p-1", main.id, "Search API");
const hub = sessionOf("s-hub", main.id, undefined, "Hub", "idle");
const worker = sessionOf("s-worker", main.id, project.id, "Worker", "idle");
const elsewhere = projectOf("p-2", other.id, "Elsewhere");
const projects = new Map([project, elsewhere].map((p) => [p.id, p]));
const sessions = new Map([hub, worker].map((s) => [s.id, s]));

const browser: AsideOwner = { kind: "project", project: project.id };
const report: AsideOwner = { kind: "report", hubSession: hub.id };

describe("ownerForSession", () => {
  it.each([
    ["a hub session to its report", hub, report],
    ["a project session to its project's browser", worker, browser],
    ["no session to nothing", undefined, undefined],
  ])("gives %s", (_, session, owner) => {
    expect(ownerForSession(session)).toEqual(owner);
  });
});

describe("liveOwner", () => {
  it("drops an owner whose project or hub session is gone, with nothing in its place", () => {
    expect(liveOwner(browser, projects, sessions)).toBe(browser);
    expect(liveOwner(browser, new Map(), sessions)).toBeUndefined();
    expect(liveOwner(report, projects, new Map([[worker.id, worker]]))).toBeUndefined();
  });
});

describe("fallbackOwner", () => {
  it("is the current workspace's, and nothing without a workspace", () => {
    expect(fallbackOwner(main.id)).toEqual({ kind: "workspace", workspace: main.id });
    expect(fallbackOwner(undefined)).toBeUndefined();
  });

  it("is never kept as an owner the user set", () => {
    expect(liveOwner({ kind: "workspace", workspace: main.id }, projects, sessions)).toBeUndefined();
  });

  it("is told from a project's and a hub session's owner by its key", () => {
    expect(ownerKey(fallbackOwner(main.id))).toBe(`workspace:${main.id}`);
    expect(ownerKey(fallbackOwner(main.id))).not.toBe(ownerKey(fallbackOwner(other.id)));
    expect(new Set([ownerKey(browser), ownerKey(report), ownerKey(fallbackOwner(main.id))]).size).toBe(3);
  });
});

describe("ownerAfterWorkspaceSwitch", () => {
  it("closes a browser of another workspace's project and keeps a report", () => {
    expect(ownerAfterWorkspaceSwitch(browser, main.id, projects)).toBe(browser);
    expect(ownerAfterWorkspaceSwitch(browser, other.id, projects)).toBeUndefined();
    expect(ownerAfterWorkspaceSwitch(report, other.id, projects)).toBe(report);
  });
});

describe("ownerAfterMove", () => {
  const otherBrowser: AsideOwner = { kind: "project", project: elsewhere.id };
  it.each([
    ["keeps a browser of the workspace shown", browser, worker, main.id, browser],
    ["closes a browser of another workspace, leaving nothing when the session is elsewhere too", browser, worker, other.id, undefined],
    ["gives the selected session's own back on returning to its workspace", undefined, worker, main.id, browser],
    ["replaces another workspace's browser by the selected session's own", otherBrowser, worker, main.id, browser],
    ["keeps a report", report, worker, other.id, report],
    ["gives a selected hub session's report back in another workspace", browser, hub, other.id, report],
  ])("%s", (_, owner, selected, workspaceId, expected) => {
    expect(ownerAfterMove(owner, selected, workspaceId, projects)).toEqual(expected);
  });
});
