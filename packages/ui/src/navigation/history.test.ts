import { describe, expect, it } from "vitest";

import { workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { canGo, EMPTY_HISTORY, go, HISTORY_LIMIT, isLive, type Location, type NavigationHistory, push, replaceCurrent } from "./history";

const at = (session: string): Location => ({ workspace: "c-1", session });
const visit = (...sessions: string[]): NavigationHistory => sessions.reduce((history, s) => push(history, at(s)), EMPTY_HISTORY);
const everything = () => true;
const sessionsOf = (history: NavigationHistory) => history.entries.map((entry) => entry.session);

describe("push", () => {
  it("records locations in order and puts the newest on screen", () => {
    const history = visit("a", "b", "c");
    expect(sessionsOf(history)).toEqual(["a", "b", "c"]);
    expect(history.index).toBe(2);
  });

  it("does not record the location that is already on screen", () => {
    expect(visit("a", "a", "b", "b").entries).toHaveLength(2);
  });

  it("tells locations apart by every part of them", () => {
    const base: Location = { workspace: "c-1", session: "a" };
    let history = push(EMPTY_HISTORY, base);
    history = push(history, { ...base, focus: "project:p-1" });
    history = push(history, { ...base, focus: "project:p-1", archive: { workspace: "c-1", project: "p-1" } });
    history = push(history, { ...base, focus: "project:p-1", archive: { workspace: "c-1", hubSession: "a" } });
    expect(history.entries).toHaveLength(4);
  });

  it("tells the Remote devices page, and each device on it, from the page it is shown over", () => {
    const base: Location = { workspace: "c-1", session: "a" };
    let history = push(EMPTY_HISTORY, base);
    history = push(history, { ...base, devices: "d1" });
    history = push(history, { ...base, devices: "d2" });
    history = push(history, { ...base, devices: "" });
    history = push(history, { ...base, devices: "d2" });
    expect(history.entries.map((entry) => entry.devices)).toEqual([undefined, "d1", "d2", "", "d2"]);
    // The same device again is not a visit.
    expect(push(history, { ...base, devices: "d2" })).toBe(history);
  });

  it("tells the window's places while the local daemon cannot be used from the same ones with it", () => {
    let history = push(EMPTY_HISTORY, { offline: true });
    history = push(history, { offline: true, devices: "d1" });
    history = push(history, {});
    expect(history.entries).toHaveLength(3);
    expect(push(history, {})).toBe(history);
  });

  it("drops what was ahead when navigating after going back", () => {
    let history = visit("a", "b", "c");
    history = go(history, -1, everything)!.history;
    history = go(history, -1, everything)!.history;
    history = push(history, at("d"));
    expect(sessionsOf(history)).toEqual(["a", "d"]);
    expect(go(history, 1, everything)).toBeUndefined();
  });

  it("keeps only the newest entries once past the limit", () => {
    const history = visit(...Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => `s${i}`));
    expect(history.entries).toHaveLength(HISTORY_LIMIT);
    expect(history.entries[0].session).toBe("s5");
    expect(history.index).toBe(HISTORY_LIMIT - 1);
  });
});

describe("go", () => {
  it("moves back and forward without recording anything", () => {
    const history = visit("a", "b", "c");
    const back = go(history, -1, everything)!;
    expect(back.location.session).toBe("b");
    expect(back.history.entries).toBe(history.entries);
    expect(go(back.history, 1, everything)!.location.session).toBe("c");
  });

  it("goes nowhere past either end", () => {
    const history = visit("a");
    expect(go(history, -1, everything)).toBeUndefined();
    expect(go(history, 1, everything)).toBeUndefined();
    expect(go(EMPTY_HISTORY, -1, everything)).toBeUndefined();
  });

  it("passes over entries that are no longer live", () => {
    const history = visit("a", "gone", "gone-too", "d");
    const live = (location: Location) => !location.session?.startsWith("gone");
    const back = go(history, -1, live)!;
    expect(back.location.session).toBe("a");
    expect(go(back.history, 1, live)!.location.session).toBe("d");
  });

  it("passes over entries that show what is already on screen, so a move never does nothing", () => {
    // What is on screen has been replaced by what the entry before it shows.
    const history = replaceCurrent(visit("a", "b", "c"), at("b"));
    expect(go(history, -1, everything)!.location.session).toBe("a");
    expect(canGo(replaceCurrent(visit("a", "b"), at("a")), -1, everything)).toBe(false);
    expect(canGo(visit("a", "b"), 1, everything)).toBe(false);
  });

  it("has nowhere to go when every entry that way is gone", () => {
    const history = visit("gone", "b");
    expect(go(history, -1, (location) => location.session !== "gone")).toBeUndefined();
  });
});

describe("replaceCurrent", () => {
  it("swaps the entry on screen and nothing else", () => {
    const history = replaceCurrent(visit("a", "b"), at("x"));
    expect(sessionsOf(history)).toEqual(["a", "x"]);
    expect(replaceCurrent(EMPTY_HISTORY, at("x"))).toBe(EMPTY_HISTORY);
  });
});

describe("isLive", () => {
  const main = workspaceOf("c-1", "Main");
  const project = projectOf("p-1", main.id, "Search API");
  const hub = sessionOf("s-hub", main.id, undefined, "Hub", "idle");
  const bound = sessionOf("s-bound", main.id, project.id, "Bound", "idle", { bound_to: hub.id });
  const owner = sessionOf("s-owner", main.id, project.id, "Owner", "idle");
  const started = sessionOf("s-started", main.id, project.id, "Started", "idle", { bound_to: owner.id });
  const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]));
  const data = { workspaces: byId([main]), projects: byId([project]), sessions: byId([hub, bound, owner, started]) };

  it.each<[string, Location, boolean]>([
    ["nothing shown", {}, true],
    ["a workspace and its session", { workspace: "c-1", session: "s-hub" }, true],
    ["a deleted workspace", { workspace: "c-gone" }, false],
    ["a deleted session", { workspace: "c-1", session: "s-gone" }, false],
    ["a project's focus mode", { workspace: "c-1", focus: "project:p-1" }, true],
    ["a deleted project's focus mode", { workspace: "c-1", focus: "project:p-gone" }, false],
    ["a hub session's focus mode", { workspace: "c-1", focus: "hubSession:s-hub" }, true],
    ["a focus mode with a session it lists", { workspace: "c-1", session: "s-bound", focus: "hubSession:s-hub" }, true],
    ["a project focus mode with a bound session its summary represents", { workspace: "c-1", session: "s-bound", focus: "project:p-1" }, true],
    ["a project's focus mode with a session bound to a project session", { workspace: "c-1", session: "s-started", focus: "project:p-1" }, true],
    ["a project's archive", { workspace: "c-1", archive: { workspace: "c-1", project: "p-1" } }, true],
    ["a deleted project's archive", { workspace: "c-1", archive: { workspace: "c-1", project: "p-gone" } }, false],
    ["a deleted hub session's archive", { workspace: "c-1", archive: { workspace: "c-1", hubSession: "s-gone" } }, false],
  ])("%s", (_, location, expected) => {
    expect(isLive(location, data)).toBe(expected);
  });

  const withDevices = { ...data, devices: new Set(["d1"]) };
  it.each<[string, Location, boolean]>([
    ["a saved device on the Remote devices page", { workspace: "c-1", devices: "d1" }, true],
    ["a deleted device on the Remote devices page", { workspace: "c-1", devices: "d-gone" }, false],
    ["the page with no device saved", { workspace: "c-1", devices: "" }, true],
    ["the page over a deleted session", { workspace: "c-1", session: "s-gone", devices: "d1" }, false],
    ["the page over a deleted workspace", { workspace: "c-gone", devices: "d1" }, false],
  ])("%s", (_, location, expected) => {
    expect(isLive(location, withDevices)).toBe(expected);
  });

  const withTasks = { ...data, tasks: new Set(["t1"]) };
  it.each<[string, Location, boolean]>([
    ["a task on the Scheduled tasks page", { workspace: "c-1", tasks: "t1" }, true],
    ["a deleted task on the Scheduled tasks page", { workspace: "c-1", tasks: "t-gone" }, false],
    ["the page with no task", { workspace: "c-1", tasks: "" }, true],
  ])("%s", (_, location, expected) => {
    expect(isLive(location, withTasks)).toBe(expected);
  });

  it("tells the Scheduled tasks page, and each task on it, from the Remote devices page and the page it is shown over", () => {
    const base: Location = { workspace: "c-1", session: "a" };
    let history = push(EMPTY_HISTORY, base);
    history = push(history, { ...base, tasks: "t1" });
    history = push(history, { ...base, tasks: "t2" });
    history = push(history, { ...base, devices: "t2" });
    expect(history.entries).toHaveLength(4);
    expect(push(history, { ...base, devices: "t2" })).toBe(history);
  });

  it("takes a device for live where the saved devices are not known", () => {
    expect(isLive({ workspace: "c-1", devices: "d-anything" }, data)).toBe(true);
  });

  it.each<[string, Location, boolean, boolean]>([
    ["the status of an unusable daemon while it is unusable", { offline: true }, true, true],
    ["the status of an unusable daemon once the daemon can be used", { offline: true }, false, false],
    ["the page opened over it while unusable", { offline: true, devices: "d1" }, true, true],
    ["the page opened over it once the daemon can be used", { offline: true, devices: "d1" }, false, false],
  ])("%s", (_, location, offline, expected) => {
    expect(isLive(location, { ...withDevices, offline })).toBe(expected);
  });
});
