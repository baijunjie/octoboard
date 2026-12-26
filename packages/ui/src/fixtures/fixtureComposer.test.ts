// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { heldMessage, queuedMessage, sessionOf, snapshotState, SAMPLE } from "./builders";
import { createFixtureDaemon } from "./fixtureDaemon";
import { SAMPLE_SKILLS } from "./sampleSkills";
import { afterQueuedWork } from "../test/clock";
import type { QueuedMessage, SendMode, Session } from "../protocol";

const SESSION = "s-web-2";

/** A daemon whose Website idle session has `send_mode` as its default. */
const daemonWith = (sendMode: SendMode) =>
  createFixtureDaemon({
    state: snapshotState({
      workspaces: [SAMPLE.workspace],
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

  it.each(["omitted", "equal"] as const)("accepts an update with an %s base, comparing segments regardless of object key order", async (kind) => {
    const daemon = daemonWith("manual");
    await daemon.request({ type: "create_queued_message", session: SESSION, segments: [{ kind: "text", text: "original" }] });
    const message = queueOf(daemon)[0]!.id;
    const base = { segments: [{ text: "original", kind: "text" as const }], command: false };
    const reply = await daemon.request({
      type: "update_queued_message", session: SESSION, message, ...(kind === "equal" && { base }),
      segments: [{ kind: "text", text: "/compact" }], command: true,
    });
    expect(reply).toEqual(kind === "omitted" ? { type: "ack", id: null } : {
      type: "queued_message_updated", id: null, content: { segments: [{ kind: "text", text: "/compact" }], command: true },
    });
    expect(queueOf(daemon)).toMatchObject([{ id: message, segments: [{ kind: "text", text: "/compact" }], command: true }]);
  });

  it.each([
    ["segments", "/old", true],
    ["command", "/compact", false],
    ["segments,command", "/old", false],
  ] as const)("refuses a stale update to %s without replacing the queued message", async (fields, text, command) => {
    const daemon = daemonWith("manual");
    await daemon.request({ type: "create_queued_message", session: SESSION, segments: [{ kind: "text", text: "/compact" }], command: true });
    const before = structuredClone(queueOf(daemon));
    await expect(daemon.request({
      type: "update_queued_message", session: SESSION, message: before[0]!.id,
      base: { segments: [{ kind: "text", text }], command },
      segments: [{ kind: "text", text: "my edit" }], command: false,
    })).rejects.toMatchObject({ code: "write_conflict", params: { fields, versions: "{}" } });
    expect(queueOf(daemon)).toEqual(before);
  });

  it("restores When idle only for the saved content and still accepts an unconditional mode change", async () => {
    const daemon = daemonWith("manual");
    await daemon.request({ type: "create_queued_message", session: SESSION, segments: [{ kind: "text", text: "/compact" }], command: true });
    const before = structuredClone(queueOf(daemon));
    const request = { type: "set_queued_message_mode", session: SESSION, message: before[0]!.id, mode: "when_idle" } as const;
    const base = { segments: [{ text: "/compact", kind: "text" as const }], command: true };
    await expect(daemon.request({ ...request, base: { ...base, command: false } })).rejects.toMatchObject({
      code: "write_conflict", params: { fields: "command", versions: "{}" },
    });
    await expect(daemon.request({ ...request, base: { ...base, segments: [{ kind: "text", text: "/old" }] } })).rejects.toMatchObject({
      code: "write_conflict", params: { fields: "segments", versions: "{}" },
    });
    expect(queueOf(daemon)).toEqual(before);
    expect(await daemon.request({ ...request, base })).toMatchObject({ type: "ack" });
    expect(queueOf(daemon)[0]?.mode).toBe("when_idle");
    await daemon.request({ ...request, mode: "manual" });
    expect(queueOf(daemon)).toEqual(before);
  });

  it("queues a message created in an explicit mode whatever the session's default", async () => {
    const daemon = daemonWith("now");
    await daemon.request({ type: "create_queued_message", session: SESSION, segments: [{ kind: "text", text: "Run the tests" }], mode: "manual" });
    expect(queueOf(daemon).map((message) => message.mode)).toEqual(["manual"]);
  });
});

describe("the fixture daemon's session skills", () => {
  const state = () => snapshotState({ workspaces: [SAMPLE.workspace], projects: [SAMPLE.web], sessions: SAMPLE.sessions });

  it("lists the sample skills of a session unless the scenario gives others, sorted by name", async () => {
    const reply = await createFixtureDaemon({ state: state() }).request({ type: "list_session_skills", session: SESSION });
    expect(reply).toEqual({ type: "session_skills_listed", id: null, session: SESSION, skills: SAMPLE_SKILLS });
    expect(SAMPLE_SKILLS.map((skill) => skill.name)).toEqual(SAMPLE_SKILLS.map((skill) => skill.name).sort());
    const own = await createFixtureDaemon({ state: state(), sessionSkills: [{ name: "b" }, { name: "a:x" }, { name: "a" }] }).request({ type: "list_session_skills", session: SESSION });
    expect(own).toMatchObject({ skills: [{ name: "a" }, { name: "a:x" }, { name: "b" }] });
  });

  it("lists an archived session's skills and refuses only a session that is not there", async () => {
    const archived = snapshotState({ workspaces: [SAMPLE.workspace], projects: [SAMPLE.web], sessions: SAMPLE.sessions.map((session): Session => (session.id === SESSION ? { ...session, status: "archived" } : session)) });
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
        workspaces: [SAMPLE.workspace],
        projects: [SAMPLE.web, SAMPLE.api],
        sessions: [
          sessionOf("from", SAMPLE.workspace.id, SAMPLE.web.id, "From", "idle"),
          sessionOf("to", SAMPLE.workspace.id, SAMPLE.web.id, "To", "working"),
          sessionOf("gone", SAMPLE.workspace.id, SAMPLE.web.id, "Gone", "archived"),
          sessionOf("other", SAMPLE.workspace.id, SAMPLE.api.id, "Other project", "idle"),
          sessionOf("hub", SAMPLE.workspace.id, undefined, "Workspace", "idle"),
          sessionOf("hub-2", SAMPLE.workspace.id, undefined, "Workspace too", "idle"),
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
    // A project session's message goes to no hub session or session of another project, and a hub session's to no project session.
    await expect(ask("from", "a", "hub")).rejects.toMatchObject({ code: "unreadable_request", params: { field: "to" } });
    await expect(ask("from", "a", "other")).rejects.toMatchObject({ code: "unreadable_request", params: { field: "to" } });
    await expect(ask("hub", "c", "to")).rejects.toMatchObject({ code: "unreadable_request", params: { field: "to" } });
    await expect(ask("hub", "c", "hub")).rejects.toMatchObject({ code: "unreadable_request", params: { field: "to" } });
    await expect(ask("from", "missing", "hub")).rejects.toMatchObject({ code: "unreadable_request" });
    expect(queueOf(daemon, "from").map((message) => message.id)).toEqual(["a"]);
    expect(queueOf(daemon, "hub").map((message) => message.id)).toEqual(["c"]);
    // Another hub session goes through.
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

describe("the fixture daemon's messages waiting on the input box", () => {
  it("writes them up to the one sent now, a held one and a queued one alike, and has the next wait by itself", async () => {
    const daemonWith = () => createFixtureDaemon({
      state: snapshotState({
        workspaces: [SAMPLE.workspace], projects: [SAMPLE.web], sessions: SAMPLE.sessions,
        messageQueues: { [SESSION]: [queuedMessage({ id: "q", text: "mine", state: "sending", wait: { reason: "behind", place: 1 } })] },
        heldMessages: { [SESSION]: [heldMessage({ id: "h", text: "theirs" })] },
      }),
    });
    const daemon = daemonWith();
    await daemon.request({ type: "send_waiting_message", session: SESSION, message: "h" });
    expect(daemon.store.getState().heldMessages?.get(SESSION)).toBeUndefined();
    expect(queueOf(daemon)[0]!.wait).toMatchObject({ reason: "text", place: 0 });
    const both = daemonWith();
    await both.request({ type: "send_queued_message", session: SESSION, message: "q" });
    expect(queueOf(both)).toEqual([]);
    expect(both.store.getState().heldMessages?.get(SESSION)).toBeUndefined();
  });
});
