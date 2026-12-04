// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { queuedMessage, sessionOf, snapshotState, SAMPLE } from "./builders";
import { createFixtureDaemon } from "./fixtureDaemon";
import { SAMPLE_SKILLS } from "./sampleSkills";
import { afterQueuedWork } from "../test/clock";
import type { QueuedMessage, SendMode, Session } from "../protocol";

const SESSION = "s-web-2";

/** A daemon whose Website idle session has `send_mode` as its default. */
const daemonWith = (sendMode: SendMode) =>
  createFixtureDaemon({
    state: snapshotState({
      consoles: [SAMPLE.console],
      projects: [SAMPLE.web],
      sessions: SAMPLE.sessions.map((session): Session => (session.id === SESSION ? { ...session, send_mode: sendMode } : session)),
    }),
  });
const queueOf = (daemon: ReturnType<typeof daemonWith>) => daemon.store.getState().messageQueues?.get(SESSION) ?? [];

describe("the fixture daemon's composer queue", () => {
  it("queues a message created without a mode in the session's default mode", async () => {
    for (const [sendMode, queued] of [["when_idle", "when_idle"], ["manual", "manual"]] as const) {
      const daemon = daemonWith(sendMode);
      await daemon.request({ type: "create_queued_message", session: SESSION, segments: [{ kind: "text", text: "Run the tests" }] });
      expect(queueOf(daemon).map((message) => message.mode)).toEqual([queued]);
    }
  });

  it("sends at once, queueing nothing, a message created in the mode now, set or defaulted", async () => {
    const asked = daemonWith("when_idle");
    await asked.request({ type: "create_queued_message", session: SESSION, segments: [{ kind: "text", text: "Run the tests" }], mode: "now" });
    expect(queueOf(asked)).toEqual([]);
    const defaulted = daemonWith("now");
    await defaulted.request({ type: "create_queued_message", session: SESSION, segments: [{ kind: "text", text: "Run the tests" }] });
    expect(queueOf(defaulted)).toEqual([]);
  });

  it("queues a message created in an explicit mode whatever the session's default", async () => {
    const daemon = daemonWith("now");
    await daemon.request({ type: "create_queued_message", session: SESSION, segments: [{ kind: "text", text: "Run the tests" }], mode: "manual" });
    expect(queueOf(daemon).map((message) => message.mode)).toEqual(["manual"]);
  });
});

describe("the fixture daemon's session skills", () => {
  const state = () => snapshotState({ consoles: [SAMPLE.console], projects: [SAMPLE.web], sessions: SAMPLE.sessions });

  it("lists the sample skills of a session unless the scenario gives others, sorted by name", async () => {
    const reply = await createFixtureDaemon({ state: state() }).request({ type: "list_session_skills", session: SESSION });
    expect(reply).toEqual({ type: "session_skills_listed", id: null, session: SESSION, skills: SAMPLE_SKILLS });
    expect(SAMPLE_SKILLS.map((skill) => skill.name)).toEqual(SAMPLE_SKILLS.map((skill) => skill.name).sort());
    const own = await createFixtureDaemon({ state: state(), sessionSkills: [{ name: "b" }, { name: "a:x" }, { name: "a" }] }).request({ type: "list_session_skills", session: SESSION });
    expect(own).toMatchObject({ skills: [{ name: "a" }, { name: "a:x" }, { name: "b" }] });
  });

  it("lists an archived session's skills and refuses only a session that is not there", async () => {
    const archived = snapshotState({ consoles: [SAMPLE.console], projects: [SAMPLE.web], sessions: SAMPLE.sessions.map((session): Session => (session.id === SESSION ? { ...session, status: "archived" } : session)) });
    expect(await createFixtureDaemon({ state: archived }).request({ type: "list_session_skills", session: SESSION })).toMatchObject({ type: "session_skills_listed", skills: SAMPLE_SKILLS });
    await expect(createFixtureDaemon({ state: state() }).request({ type: "list_session_skills", session: "missing" })).rejects.toMatchObject({ code: "unknown_session" });
  });

  it("refuses the listing with the scenario's error, and never answers a pending one", async () => {
    const failed = createFixtureDaemon({ state: state(), sessionSkills: { code: "internal_error", params: {}, message: "boom" } });
    await expect(failed.request({ type: "list_session_skills", session: SESSION })).rejects.toThrow("boom");
    const pending = createFixtureDaemon({ state: state(), sessionSkills: "pending" });
    const settled = vi.fn();
    void pending.request({ type: "list_session_skills", session: SESSION }).then(settled, settled);
    await afterQueuedWork();
    expect(settled).not.toHaveBeenCalled();
  });
});

describe("the fixture daemon's transfer of a queued message", () => {
  const failed: QueuedMessage["failure"] = { kind: "refused", code: "x", params: {}, message: "x" };
  const daemonOf = (queues: Record<string, QueuedMessage[]>) =>
    createFixtureDaemon({
      state: snapshotState({
        consoles: [SAMPLE.console],
        projects: [SAMPLE.web, SAMPLE.api],
        sessions: [
          sessionOf("from", SAMPLE.console.id, SAMPLE.web.id, "From", "idle"),
          sessionOf("to", SAMPLE.console.id, SAMPLE.web.id, "To", "working"),
          sessionOf("gone", SAMPLE.console.id, SAMPLE.web.id, "Gone", "archived"),
          sessionOf("other", SAMPLE.console.id, SAMPLE.api.id, "Other project", "idle"),
          sessionOf("hub", SAMPLE.console.id, undefined, "Console", "idle"),
          sessionOf("hub-2", SAMPLE.console.id, undefined, "Console too", "idle"),
        ],
        messageQueues: queues,
      }),
    });
  const queueOf = (daemon: ReturnType<typeof daemonOf>, session: string) => daemon.store.getState().messageQueues?.get(session) ?? [];

  it("moves the message to the end of the other queue as a new waiting one, in its mode and with no failure", async () => {
    const daemon = daemonOf({
      from: [queuedMessage({ id: "a", text: "a", mode: "manual", failure: failed }), queuedMessage({ id: "b", text: "b" })],
      to: [queuedMessage({ id: "there", text: "there" })],
    });
    const reply = await daemon.request({ type: "transfer_queued_message", session: "from", message: "a", to: "to" });
    expect(reply).toMatchObject({ type: "queued_message_created" });
    const id = (reply as { message: string }).message;
    expect(queueOf(daemon, "from").map((message) => message.id)).toEqual(["b"]);
    const target = queueOf(daemon, "to");
    expect(target.map((message) => message.id)).toEqual(["there", id]);
    expect(id).not.toBe("a");
    expect(target[1]).toMatchObject({ segments: [{ kind: "text", text: "a" }], mode: "manual", state: "waiting" });
    expect(target[1]!.failure).toBeUndefined();
  });

  it("refuses an unknown or archived session, a message not there, one being sent and a transfer to the session itself, changing nothing", async () => {
    const daemon = daemonOf({ from: [queuedMessage({ id: "a", text: "a" }), queuedMessage({ id: "busy", text: "busy", state: "sending" })] });
    const ask = (message: string, to: string, session = "from") => daemon.request({ type: "transfer_queued_message", session, message, to });
    await expect(ask("a", "nobody")).rejects.toMatchObject({ code: "unknown_session" });
    await expect(ask("a", "gone")).rejects.toMatchObject({ code: "session_archived" });
    await expect(ask("missing", "to")).rejects.toMatchObject({ code: "queued_message_not_found" });
    await expect(ask("busy", "to")).rejects.toMatchObject({ code: "queued_message_sending" });
    await expect(ask("a", "to", "nobody")).rejects.toMatchObject({ code: "unknown_session" });
    expect(queueOf(daemon, "from").map((message) => message.id)).toEqual(["a", "busy"]);
    expect(queueOf(daemon, "to")).toEqual([]);
  });

  it("refuses a target of another level or place with unreadable_request on to, before it looks the message up, changing nothing", async () => {
    const daemon = daemonOf({ from: [queuedMessage({ id: "a", text: "a" })], hub: [queuedMessage({ id: "c", text: "c" })] });
    const ask = (session: string, message: string, to: string) => daemon.request({ type: "transfer_queued_message", session, message, to });
    // A project session's message goes to no console session or session of another project, and a console session's to no project session.
    await expect(ask("from", "a", "hub")).rejects.toMatchObject({ code: "unreadable_request", params: { field: "to" } });
    await expect(ask("from", "a", "other")).rejects.toMatchObject({ code: "unreadable_request", params: { field: "to" } });
    await expect(ask("hub", "c", "to")).rejects.toMatchObject({ code: "unreadable_request", params: { field: "to" } });
    await expect(ask("hub", "c", "hub")).rejects.toMatchObject({ code: "unreadable_request", params: { field: "to" } });
    await expect(ask("from", "missing", "hub")).rejects.toMatchObject({ code: "unreadable_request" });
    expect(queueOf(daemon, "from").map((message) => message.id)).toEqual(["a"]);
    expect(queueOf(daemon, "hub").map((message) => message.id)).toEqual(["c"]);
    // Another console session goes through.
    await daemon.request({ type: "transfer_queued_message", session: "hub", message: "c", to: "hub-2" });
    expect(queueOf(daemon, "hub")).toEqual([]);
    expect(queueOf(daemon, "hub-2").map((message) => message.segments)).toEqual([[{ kind: "text", text: "c" }]]);
  });

  it("refuses a transfer to a session whose queue holds 100 messages with limit_exceeded, changing nothing", async () => {
    const full = Array.from({ length: 100 }, (_, index) => queuedMessage({ id: `f${index}`, text: `f${index}` }));
    const daemon = daemonOf({ from: [queuedMessage({ id: "a", text: "a" })], to: full });
    await expect(daemon.request({ type: "transfer_queued_message", session: "from", message: "a", to: "to" }))
      .rejects.toMatchObject({ code: "limit_exceeded", params: { limit: "queued_messages", max: "100" } });
    expect(queueOf(daemon, "from").map((message) => message.id)).toEqual(["a"]);
    expect(queueOf(daemon, "to")).toHaveLength(100);
  });
});
