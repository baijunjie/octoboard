import { describe, expect, it } from "vitest";

import { heldMessage, queuedMessage, sessionOf } from "../fixtures/builders";
import type { Event, HeldMessage, QueuedMessage } from "../protocol";
import { applyDaemonEvent } from "./actions";
import { waitingMessageKey } from "./standingNotices";
import { createStateStore } from "./state";

const snapshot = (queues?: Array<{ session: string; messages: QueuedMessage[] }>, held?: Array<{ session: string; messages: HeldMessage[] }>) => ({
  type: "snapshot", hosts: [], workspaces: [], projects: [], sessions: [sessionOf("s", "c", "p", "Work", "idle")], trusted_directories: [], settings: {}, git_statuses: [],
  agent_availability: [], account_quotas: [], account_logins: [], account_sharing: [], agent_cli_statuses: [], home_dir: null,
  host: { os: "macos", path_style: "unix", file_links: true, trash: "trash", settings: "system_settings", keep_awake: false }, keep_awake_held: false, shell_terminals: [],
  ...(queues && { message_queues: queues }),
  ...(held && { held_messages: held }),
}) as unknown as Event;

describe("the composer queues in the store", () => {
  const first = queuedMessage({ id: "m1", text: "first" });

  it("holds no queues for a daemon whose snapshot carries none, and each session's from one that does", () => {
    const store = createStateStore();
    applyDaemonEvent(store, snapshot());
    expect(store.getState().messageQueues).toBeNull();
    applyDaemonEvent(store, snapshot([{ session: "s", messages: [first] }, { session: "t", messages: [] }]));
    expect(store.getState().messageQueues).toEqual(new Map([["s", [first]]]));
  });

  it("forgets that a message's wait was dismissed when a snapshot has the message out of delivery, and only then", () => {
    const key = waitingMessageKey("s", "queued", "m1");
    const store = createStateStore({ dismissedStandingNotices: new Set([key]) });
    const sending: QueuedMessage = { ...first, state: "sending" };
    applyDaemonEvent(store, snapshot([{ session: "s", messages: [sending] }]));
    expect([...store.getState().dismissedStandingNotices]).toEqual([key]);
    applyDaemonEvent(store, snapshot([{ session: "s", messages: [{ ...first, state: "waiting" }] }]));
    expect(store.getState().dismissedStandingNotices.size).toBe(0);
  });

  it("keeps the queues it holds when a snapshot repeats them", () => {
    const store = createStateStore();
    applyDaemonEvent(store, snapshot([{ session: "s", messages: [first] }]));
    const held = store.getState().messageQueues;
    applyDaemonEvent(store, snapshot([{ session: "s", messages: [{ ...first }] }]));
    expect(store.getState().messageQueues).toBe(held);
  });

  it("takes each queue broadcast whole, and drops a session's entry once nothing is queued", () => {
    const store = createStateStore({ messageQueues: new Map() });
    applyDaemonEvent(store, { type: "session_message_queue", session: "s", messages: [first] });
    expect(store.getState().messageQueues?.get("s")).toEqual([first]);
    const held = store.getState();
    applyDaemonEvent(store, { type: "session_message_queue", session: "s", messages: [{ ...first }] });
    expect(store.getState()).toBe(held);
    applyDaemonEvent(store, { type: "session_message_queue", session: "s", messages: [] });
    expect(store.getState().messageQueues).toEqual(new Map());
  });

  it("drops a deleted session's queue", () => {
    const store = createStateStore({ sessions: new Map([["s", sessionOf("s", "c", "p", "Work", "idle")]]), messageQueues: new Map([["s", [first]]]) });
    applyDaemonEvent(store, { type: "session_deleted", session: "s" });
    expect(store.getState().messageQueues).toEqual(new Map());
  });
});

describe("the held messages in the store", () => {
  const behind = heldMessage({ id: "l:1", text: "from elsewhere", wait: { reason: "behind", place: 0 } });

  it("are none known for a daemon that predates them, and a session's own from one that sends them", () => {
    const store = createStateStore();
    applyDaemonEvent(store, snapshot([]));
    expect(store.getState().heldMessages).toBeNull();
    applyDaemonEvent(store, snapshot([], []));
    expect(store.getState().heldMessages).toEqual(new Map());
    applyDaemonEvent(store, snapshot([], [{ session: "s", messages: [behind] }]));
    expect(store.getState().heldMessages).toEqual(new Map([["s", [behind]]]));
  });

  it("are taken whole from each event, and go with the last one and with the session", () => {
    const store = createStateStore({ sessions: new Map([["s", sessionOf("s", "c", "p", "Work", "idle")]]), heldMessages: new Map() });
    applyDaemonEvent(store, { type: "session_held_messages", session: "s", messages: [behind] });
    const held = store.getState();
    expect(held.heldMessages?.get("s")).toEqual([behind]);
    applyDaemonEvent(store, { type: "session_held_messages", session: "s", messages: [{ ...behind }] });
    expect(store.getState()).toBe(held);
    applyDaemonEvent(store, { type: "session_held_messages", session: "s", messages: [] });
    expect(store.getState().heldMessages).toEqual(new Map());
    applyDaemonEvent(store, { type: "session_held_messages", session: "s", messages: [behind] });
    applyDaemonEvent(store, { type: "session_deleted", session: "s" });
    expect(store.getState().heldMessages).toEqual(new Map());
  });
});
