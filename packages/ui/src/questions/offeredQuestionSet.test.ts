import { describe, expect, it } from "vitest";

import { sessionOf } from "../fixtures/builders";
import type { Session, SessionStatus } from "../protocol";
import { offeredQuestionSet, questionsExpanded } from "./offeredQuestionSet";

const asking = (status: SessionStatus = "waiting_user", extra: Partial<Session> = {}) =>
  sessionOf("s", "c", "p", "T", status, { pending_question_set: { id: "q1", status_beneath: "idle" }, ...extra });

describe("offeredQuestionSet", () => {
  it("offers the card for the pending set of a session that is running", () => {
    expect(offeredQuestionSet(asking())).toBe("q1");
    for (const status of ["starting", "working", "idle", "dormant"] as const) expect(offeredQuestionSet(asking(status))).toBe("q1");
  });

  it("offers it for a console session too", () => {
    expect(offeredQuestionSet(asking("waiting_user", { kind: "console", project_id: undefined }))).toBe("q1");
  });

  it("offers nothing for no session, a session with no pending set, or a record from a daemon that does not send the field", () => {
    expect(offeredQuestionSet(undefined)).toBeUndefined();
    expect(offeredQuestionSet(sessionOf("s", "c", "p", "T", "idle"))).toBeUndefined();
  });

  it("offers nothing for a session with no running process, whose Resume must stay reachable", () => {
    expect(offeredQuestionSet(asking("interrupted", { pending_question_set: { id: "q1" } }))).toBeUndefined();
    expect(offeredQuestionSet(asking("archived"))).toBeUndefined();
  });

  it("offers nothing for a status this client does not know", () => {
    expect(offeredQuestionSet(asking("from_a_newer_daemon" as SessionStatus))).toBeUndefined();
  });
});

describe("questionsExpanded", () => {
  it("expands the card offered for a set that is not among the collapsed ones", () => {
    expect(questionsExpanded("q2", ["q1"])).toBe(true);
    expect(questionsExpanded("q1", [])).toBe(true);
  });

  it("does not expand a collapsed set's card, nor one that is not offered", () => {
    expect(questionsExpanded("q1", ["q0", "q1"])).toBe(false);
    expect(questionsExpanded(undefined, [])).toBe(false);
  });
});
