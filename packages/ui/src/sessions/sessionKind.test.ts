import { describe, expect, it } from "vitest";

import { isSessionKind, listedAmongHubSessions } from "./sessionKind";

describe("isSessionKind", () => {
  it.each(["hub", "project"])("knows %s", (kind) => {
    expect(isSessionKind(kind)).toBe(true);
  });

  it.each(["from_a_newer_daemon", "", "Workspace", null, undefined])("does not know %j", (kind) => {
    expect(isSessionKind(kind)).toBe(false);
  });
});

describe("listedAmongHubSessions", () => {
  it("lists a hub session, with or without a project", () => {
    expect(listedAmongHubSessions({ kind: "hub", project_id: null })).toBe(true);
    expect(listedAmongHubSessions({ kind: "hub", project_id: "p" })).toBe(true);
  });

  it("does not list a project session", () => {
    expect(listedAmongHubSessions({ kind: "project", project_id: "p" })).toBe(false);
    expect(listedAmongHubSessions({ kind: "project", project_id: null })).toBe(false);
  });

  it("lists a session of a kind this build does not know that belongs to no project", () => {
    expect(listedAmongHubSessions({ kind: "from_a_newer_daemon", project_id: null })).toBe(true);
  });

  it("leaves a session of a kind this build does not know to its project", () => {
    expect(listedAmongHubSessions({ kind: "from_a_newer_daemon", project_id: "p" })).toBe(false);
  });
});
