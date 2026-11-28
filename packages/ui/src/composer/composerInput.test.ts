// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { sessionOf, snapshotState } from "../fixtures/builders";
import { testDaemon } from "../test/testDaemon";
import { composerOffered, composerTakesInput, sendsMessage } from "./composerInput";
import { sessionComposerEnabled } from "./composerSetting";

afterEach(() => sessionComposerEnabled.set(false));

describe("composerOffered", () => {
  const live = { status: "idle" } as const;

  it("is offered only with the switch on, a daemon that keeps a queue, and a session that is not archived", () => {
    expect(composerOffered(true, true, live)).toBe(true);
    expect(composerOffered(false, true, live)).toBe(false);
    expect(composerOffered(true, false, live)).toBe(false);
    expect(composerOffered(true, true, { status: "archived" })).toBe(false);
    expect(composerOffered(true, true, undefined)).toBe(false);
  });

  it("is offered for a session with no process, where messages queue and wait", () => {
    expect(composerOffered(true, true, { status: "interrupted" })).toBe(true);
    expect(composerOffered(true, true, { status: "waiting_user" })).toBe(true);
  });
});

describe("composerTakesInput", () => {
  function storeOf(session = sessionOf("s", "c", "p", "Work", "idle"), queues: Record<string, never[]> | null = {}) {
    return testDaemon({ state: snapshotState({ sessions: [session], messageQueues: queues }) }).store;
  }

  it("is off by default, since the composer is", () => {
    expect(composerTakesInput(storeOf(), "s")).toBe(false);
  });

  it("follows the switch, read when asked", () => {
    const store = storeOf();
    sessionComposerEnabled.set(true);
    expect(composerTakesInput(store, "s")).toBe(true);
    sessionComposerEnabled.set(false);
    expect(composerTakesInput(store, "s")).toBe(false);
  });

  it("is false for an archived session, an unknown one, and a daemon that keeps no queue", () => {
    sessionComposerEnabled.set(true);
    expect(composerTakesInput(storeOf(sessionOf("s", "c", "p", "Work", "archived")), "s")).toBe(false);
    expect(composerTakesInput(storeOf(), "other")).toBe(false);
    expect(composerTakesInput(storeOf(undefined, null), "s")).toBe(false);
  });
});

describe("sendsMessage", () => {
  const key = (init: Partial<Parameters<typeof sendsMessage>[0]> = {}) => ({ key: "Enter", isComposing: false, keyCode: 13, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...init });
  const MAC = { modifier: "meta" } as const;
  const WINDOWS = { modifier: "control" } as const;

  it("sends on a plain Enter where Enter is the send key, and Shift-Enter and Alt-Enter do not", () => {
    expect(sendsMessage(key(), "enter", MAC)).toBe(true);
    expect(sendsMessage(key({ shiftKey: true }), "enter", MAC)).toBe(false);
    expect(sendsMessage(key({ altKey: true }), "enter", MAC)).toBe(false);
    expect(sendsMessage(key({ key: "a" }), "enter", MAC)).toBe(false);
  });

  it("sends on the primary modifier with Enter in both modes, and on that modifier alone", () => {
    for (const sendKey of ["enter", "primary_enter"] as const) {
      expect(sendsMessage(key({ metaKey: true }), sendKey, MAC)).toBe(true);
      expect(sendsMessage(key({ ctrlKey: true }), sendKey, WINDOWS)).toBe(true);
      expect(sendsMessage(key({ ctrlKey: true }), sendKey, MAC)).toBe(false);
      expect(sendsMessage(key({ metaKey: true }), sendKey, WINDOWS)).toBe(false);
      expect(sendsMessage(key({ metaKey: true, shiftKey: true }), sendKey, MAC)).toBe(false);
    }
  });

  it("does not send on a plain Enter where the primary modifier with Enter is the send key", () => {
    expect(sendsMessage(key(), "primary_enter", MAC)).toBe(false);
    expect(sendsMessage(key(), "primary_enter", WINDOWS)).toBe(false);
  });

  it("leaves a key an input method is composing with to it, whichever the send key", () => {
    for (const sendKey of ["enter", "primary_enter"] as const) {
      expect(sendsMessage(key({ isComposing: true }), sendKey, MAC)).toBe(false);
      expect(sendsMessage(key({ keyCode: 229 }), sendKey, MAC)).toBe(false);
      expect(sendsMessage(key({ metaKey: true, isComposing: true }), sendKey, MAC)).toBe(false);
    }
  });
});
