import { expect, it } from "vitest";

import { workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { DEFAULT_SESSION_ORDER, type SessionRanking, NO_RANK_ENTRIES } from "./order";
import { countWaiting, countWaitingInTree, waitingSessionsInTreeOrder } from "./waiting";

const NO_RANKING: SessionRanking = { delegating: new Set(), queuedSwitches: new Set(), entries: NO_RANK_ENTRIES };

it("counts the waiting sessions the tree lists, and leaves out those of a workspace or project that is not held", () => {
  const main = workspaceOf("c-1", "Main");
  const other = workspaceOf("c-2", "Other");
  const web = projectOf("p-web", main.id, "Website");
  const sessions = [
    sessionOf("hub", main.id, undefined, "Hub", "waiting_user"),
    sessionOf("web-1", main.id, web.id, "One", "waiting_user"),
    sessionOf("web-2", main.id, web.id, "Two", "idle"),
    sessionOf("orphan-project", main.id, "p-gone", "Orphan", "waiting_user"),
    sessionOf("orphan-workspace", "c-gone", undefined, "Orphan", "waiting_user"),
    // A project that is held, but under another workspace than the session's.
    sessionOf("crossed", other.id, web.id, "Crossed", "waiting_user"),
  ];
  const workspaces = new Map([main, other].map((c) => [c.id, c]));
  const projects = new Map([[web.id, web]]);
  const count = countWaitingInTree(workspaces, projects, new Map(sessions.map((s) => [s.id, s])));
  expect(count).toBe(waitingSessionsInTreeOrder([main, other], [web], sessions, NO_RANKING, DEFAULT_SESSION_ORDER).length);
  expect(count).toBe(2);
});

it("leaves out a waiting session whose process cannot be reached, which shows reconnecting instead", () => {
  const main = workspaceOf("c-1", "Main");
  const web = projectOf("p-web", main.id, "Website");
  const sessions = [
    sessionOf("waiting", main.id, web.id, "Waiting", "waiting_user"),
    sessionOf("pending", main.id, web.id, "Pending", "waiting_user", { holder_link: "pending" }),
  ];
  const workspaces = new Map([[main.id, main]]);
  const projects = new Map([[web.id, web]]);
  expect(countWaitingInTree(workspaces, projects, new Map(sessions.map((s) => [s.id, s])))).toBe(1);
  expect(waitingSessionsInTreeOrder([main], [web], sessions, NO_RANKING, DEFAULT_SESSION_ORDER).map((s) => s.id)).toEqual(["waiting"]);
});

it("counts every waiting session for the app icon, leaving out one whose process cannot be reached until the link is back", () => {
  const waiting = sessionOf("waiting", "c-1", undefined, "Waiting", "waiting_user");
  const pending = sessionOf("pending", "c-gone", "p-gone", "Pending", "waiting_user", { holder_link: "pending" });
  expect(countWaiting([waiting, pending])).toBe(1);
  const { holder_link: _link, ...reached } = pending;
  expect(countWaiting([waiting, reached])).toBe(2);
});

it("counts a session whose hand is raised by questions alone as waiting for the user", () => {
  const main = workspaceOf("c-1", "Main");
  const web = projectOf("p-web", main.id, "Website");
  const asking = sessionOf("asking", main.id, web.id, "Asking", "waiting_user", { pending_question_set: { id: "q", status_beneath: "idle" } });
  const workspaces = new Map([[main.id, main]]);
  const projects = new Map([[web.id, web]]);
  expect(countWaiting([asking])).toBe(1);
  expect(countWaitingInTree(workspaces, projects, new Map([[asking.id, asking]]))).toBe(1);
  expect(waitingSessionsInTreeOrder([main], [web], [asking], NO_RANKING, DEFAULT_SESSION_ORDER).map((s) => s.id)).toEqual(["asking"]);
});
