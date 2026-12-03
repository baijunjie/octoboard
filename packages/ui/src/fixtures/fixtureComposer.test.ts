// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { SAMPLE, snapshotState } from "./builders";
import { createFixtureDaemon } from "./fixtureDaemon";
import { SAMPLE_SKILLS } from "./sampleSkills";
import { afterQueuedWork } from "../test/clock";
import type { SendMode, Session } from "../protocol";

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
      await daemon.request({ type: "create_queued_message", session: SESSION, text: "Run the tests" });
      expect(queueOf(daemon).map((message) => message.mode)).toEqual([queued]);
    }
  });

  it("sends at once, queueing nothing, a message created in the mode now, set or defaulted", async () => {
    const asked = daemonWith("when_idle");
    await asked.request({ type: "create_queued_message", session: SESSION, text: "Run the tests", mode: "now" });
    expect(queueOf(asked)).toEqual([]);
    const defaulted = daemonWith("now");
    await defaulted.request({ type: "create_queued_message", session: SESSION, text: "Run the tests" });
    expect(queueOf(defaulted)).toEqual([]);
  });

  it("queues a message created in an explicit mode whatever the session's default", async () => {
    const daemon = daemonWith("now");
    await daemon.request({ type: "create_queued_message", session: SESSION, text: "Run the tests", mode: "manual" });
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
