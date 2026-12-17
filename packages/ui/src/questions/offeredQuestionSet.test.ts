import { describe, expect, it } from "vitest";

import { sessionOf } from "../fixtures/builders";
import type { AsideOwner } from "../layout/asideOwner";
import type { Session, SessionStatus } from "../protocol";
import { offeredQuestionSet, questionsOpen } from "./offeredQuestionSet";

const PROJECT: AsideOwner = { kind: "project", project: "p" };
const asking = (status: SessionStatus = "waiting_user", extra: Partial<Session> = {}) =>
  sessionOf("s", "c", "p", "T", status, { pending_question_set: { id: "q1", status_beneath: "idle" }, ...extra });

describe("offeredQuestionSet", () => {
  it("offers the panel for the pending set of a session that is running, while its project owns the pane", () => {
    expect(offeredQuestionSet(PROJECT, asking())).toBe("q1");
    for (const status of ["starting", "working", "idle", "dormant"] as const) expect(offeredQuestionSet(PROJECT, asking(status))).toBe("q1");
  });

  it("offers it for a console session while that session owns the pane", () => {
    const console = asking("waiting_user", { kind: "console", project_id: undefined });
    expect(offeredQuestionSet({ kind: "report", consoleSession: "s" }, console)).toBe("q1");
    expect(offeredQuestionSet({ kind: "report", consoleSession: "other" }, console)).toBeUndefined();
  });

  it("offers nothing while the pane shows another project's panels, or has no owner", () => {
    expect(offeredQuestionSet({ kind: "project", project: "other" }, asking())).toBeUndefined();
    expect(offeredQuestionSet({ kind: "report", consoleSession: "s" }, asking())).toBeUndefined();
    expect(offeredQuestionSet(undefined, asking())).toBeUndefined();
  });

  it("offers nothing for no session, a session with no pending set, or a record from a daemon that does not send the field", () => {
    expect(offeredQuestionSet(PROJECT, undefined)).toBeUndefined();
    expect(offeredQuestionSet(PROJECT, sessionOf("s", "c", "p", "T", "idle"))).toBeUndefined();
  });

  it("offers nothing for a session with no running process, whose Resume must stay reachable", () => {
    expect(offeredQuestionSet(PROJECT, asking("interrupted", { pending_question_set: { id: "q1" } }))).toBeUndefined();
    expect(offeredQuestionSet(PROJECT, asking("archived"))).toBeUndefined();
  });

  it("offers nothing for a status this client does not know", () => {
    expect(offeredQuestionSet(PROJECT, asking("from_a_newer_daemon" as SessionStatus))).toBeUndefined();
  });
});

describe("questionsOpen", () => {
  it("opens the panel offered for a set that is not among the closed ones", () => {
    expect(questionsOpen("q2", ["q1"])).toBe(true);
    expect(questionsOpen("q1", [])).toBe(true);
  });

  it("does not open a closed set's panel, nor one that is not offered", () => {
    expect(questionsOpen("q1", ["q0", "q1"])).toBe(false);
    expect(questionsOpen(undefined, [])).toBe(false);
  });
});
