// @vitest-environment jsdom
// First, as `windowAttention` asks: it recognises the window's own focus events.
import "../input/focusGuard";
import { act, createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { queuedMessage, sessionOf, snapshotState } from "../fixtures/builders";
import type { ClientRequestBody, QueuedMessage } from "../protocol";
import { applyDaemonEvent } from "../store";
import { AFTER_FOCUS_MOVE_DELAY_MS, READ_TIME_MS } from "../components/announce/StatusAnnouncer";
import { windowAttention } from "../components/announce/windowTestSupport";
import { fakeTimers } from "../test/clock";
import { click } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { composerDraft } from "./composerDrafts";
import { SessionQueueButton } from "./SessionQueueButton";
import { SessionQueueLine } from "./SessionQueueLine";

const held = { onFocus: () => {}, onBlur: () => {} };

function setUp(queue: QueuedMessage[], { offered = true, composerOn = false } = {}) {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({
    state: snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle")], messageQueues: offered ? { s: queue } : null }),
    request: async (body) => {
      sent.push(body);
      return { type: "ack", id: null };
    },
  });
  const anchor = createRef<HTMLDivElement>();
  const container = mountHost(
    composerOn && offered
      ? <div ref={anchor}><SessionQueueButton session="s" messages={queue} anchor={anchor} inComposer /></div>
      : <SessionQueueLine session="s" held={held} />,
    { daemon },
  );
  return { sent, container, daemon };
}

describe("SessionQueueLine", () => {
  const two = [queuedMessage({ id: "m1", text: "first" }), queuedMessage({ id: "m2", text: "second" })];

  it("says how many messages are queued", () => {
    const { container } = setUp(two);
    expect(container.textContent).toContain("2 messages queued");
    expect(container.querySelector('[data-region="queue"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="View 2 queued messages"]')?.textContent).toBe("View");
  });

  it("shows nothing with nothing queued or for a daemon that keeps no queue", () => {
    expect(setUp([]).container.textContent).toBe("");
    expect(setUp(two, { offered: false }).container.textContent).toBe("");
  });

  it("follows the queue the daemon sends", () => {
    const { container, daemon } = setUp(two);
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [two[0]!] }));
    expect(container.textContent).toContain("1 message queued");
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [] }));
    expect(container.textContent).toBe("");
  });

  const open = async (container: HTMLElement) => click(container.querySelector('button[aria-label="View 2 queued messages"]'));
  const row = (id: string) => document.body.querySelector(`[data-queued="${id}"]`)!;
  const menuItem = async (id: string, name: string) => {
    await click(row(id).querySelector('button[aria-label="Message actions"]'));
    const found = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')].find((el) => el.textContent?.includes(name));
    return found;
  };

  it("lists the messages with their modes, and sends one now or withdraws one", async () => {
    const { container, sent } = setUp(two);
    await open(container);
    expect(row("m1").textContent).toContain("first");
    expect(row("m1").textContent).toContain("When idle");
    await click(row("m1").querySelector('button[aria-label="Send now"]'));
    await click(row("m2").querySelector('button[aria-label="Withdraw"]'));
    expect(sent).toEqual([
      { type: "send_queued_message", session: "s", message: "m1" },
      { type: "withdraw_queued_message", session: "s", message: "m2" },
    ]);
  });

  it("changes a message's mode and moves it from its menu", async () => {
    const { container, sent } = setUp(two);
    await open(container);
    await act(async () => (await menuItem("m1", "Manual"))!.click());
    await act(async () => (await menuItem("m2", "Move earlier"))!.click());
    expect(sent).toEqual([
      { type: "set_queued_message_mode", session: "s", message: "m1", mode: "manual" },
      { type: "move_queued_message", session: "s", message: "m2", position: 0 },
    ]);
  });

  it("moves a message dragged by its handle to its new place", async () => {
    const { container, sent } = setUp(two);
    await open(container);
    const rows = [...document.body.querySelectorAll<HTMLElement>("[data-queued]")];
    rows.forEach((el, i) => vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(0, i * 40, 300, 40)));
    const handle = rows[0]!.querySelector<HTMLElement>(".cursor-grab")!;
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientY: 20, pointerType: "mouse" }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientY: 50, pointerType: "mouse" }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientY: 70, pointerType: "mouse" }));
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientY: 70, pointerType: "mouse" }));
    });
    expect(sent).toEqual([{ type: "move_queued_message", session: "s", message: "m1", position: 1 }]);
  });

  it("offers no Edit while the composer is off", async () => {
    const { container } = setUp(two);
    await open(container);
    expect(await menuItem("m1", "Edit")).toBeUndefined();
  });

  it("loads a message into the composer's editor on Edit, closes the list, and marks the message while it is edited", async () => {
    const { container, daemon } = setUp(two, { composerOn: true });
    const openComposerQueue = () => click(container.querySelector('button[aria-label="2 messages queued"]'));
    await openComposerQueue();
    await act(async () => (await menuItem("m1", "Edit"))!.click());
    expect(composerDraft(daemon.store, "s").editing?.message).toBe("m1");
    expect(composerDraft(daemon.store, "s").text).toBe("first");
    expect(document.body.querySelector("[data-queued]")).toBeNull();
    await openComposerQueue();
    expect(row("m1").textContent).toContain("Editing");
    expect(row("m2").textContent).not.toContain("Editing");
  });
});

describe("the composer queue's mode menu for a message being edited", () => {
  const two = [queuedMessage({ id: "m1", text: "first", mode: "when_idle" }), queuedMessage({ id: "m2", text: "second" })];
  const open = async (container: HTMLElement) => click(container.querySelector('button[aria-label="2 messages queued"]'));
  const checked = async (name: string) => {
    await click(document.body.querySelector('[data-queued="m1"] button[aria-label="Message actions"]'));
    return [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes(name))!;
  };

  it("shows the mode the edit will leave the message in, and records a pick on the edit, sending nothing", async () => {
    const { container, daemon, sent } = setUp(two, { composerOn: true });
    await open(container);
    await click(document.body.querySelector('[data-queued="m1"] button[aria-label="Message actions"]'));
    await act(async () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("Edit"))!.click());
    sent.length = 0;
    await open(container);
    expect((await checked("When idle")).getAttribute("aria-checked")).toBe("true");
    await act(async () => (await checked("Manual")).click());
    expect(sent).toEqual([]);
    expect(composerDraft(daemon.store, "s").editing?.restoreMode).toBeUndefined();
    expect((await checked("Manual")).getAttribute("aria-checked")).toBe("true");
  });
});

describe("the queue line's announcement", () => {
  const two = [queuedMessage({ id: "m1", text: "first" }), queuedMessage({ id: "m2", text: "second" })];
  const spoken = () => document.body.querySelector('[role="status"]')?.textContent ?? "";
  const wait = () => act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS + 500));

  function announcing(queue: QueuedMessage[], startDeferred = false, attended = true) {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const setAttended = windowAttention();
    setAttended(attended);
    fakeTimers();
    const daemon = testDaemon({ state: snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle"), sessionOf("t", "c", "p", "Other", "idle")], messageQueues: { s: queue, t: two } }) });
    const container = mountHost(<SessionQueueLine session="s" held={held} deferred={startDeferred} />, { daemon });
    const render = (session: string, deferred = startDeferred, composerOn = false) =>
      container.render(<SessionQueueLine session={session} held={held} deferred={deferred} composerOn={composerOn} />);
    return { daemon, container, setAttended, render };
  }

  it("says nothing of a queue already there when the session opens", () => {
    announcing(two);
    wait();
    expect(spoken()).toBe("");
  });

  it("says the line coming up under the open session, once an attended wait has passed", () => {
    const { daemon } = announcing([]);
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: two }));
    expect(spoken()).toBe("");
    wait();
    expect(spoken()).toBe("2 messages queued");
  });

  it("announces new messages with the composer on and stays silent when the entry moves above the terminal", () => {
    const { daemon, render } = announcing([]);
    render("s", false, true);
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: two }));
    wait();
    expect(spoken()).toBe("2 messages queued");
    act(() => vi.advanceTimersByTime(READ_TIME_MS));
    expect(spoken()).toBe("");

    render("s", false, false);
    wait();
    expect(spoken()).toBe("");
  });

  it("holds it while the terminal's announcements are held, and says it once they are not", () => {
    const { daemon, render } = announcing([], true);
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: two }));
    wait();
    expect(spoken()).toBe("");
    render("s", false);
    wait();
    expect(spoken()).toBe("2 messages queued");
  });

  it("says nothing more when the count changes after the line came up", () => {
    const { daemon } = announcing([]);
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: two }));
    wait();
    expect(spoken()).toBe("2 messages queued");
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [...two, queuedMessage({ id: "m3", text: "third" })] }));
    expect(spoken()).not.toContain("3");
    wait();
    expect(spoken()).not.toContain("3");
  });

  it("says the count as it stands when the sentence comes due, not as the line came up, and nothing for a later change", () => {
    const { daemon, setAttended } = announcing([], false, false);
    const queue = (count: number) => act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: Array.from({ length: count }, (_, i) => queuedMessage({ id: `m${i}`, text: `${i}` })) }));
    queue(1);
    queue(2);
    wait();
    expect(spoken()).toBe("");
    setAttended(true);
    wait();
    expect(spoken()).toBe("2 messages queued");
    queue(3);
    wait();
    expect(spoken()).not.toContain("3");
  });

  it("sits in a live announcer, which a modal's hiding of the page leaves exposed", () => {
    const { container } = announcing([]);
    expect(container.querySelector('[role="status"]')!.closest("[data-live-announcer=true]")).not.toBeNull();
  });

  // The other session has messages queued too, so only the change of session drops the sentence.
  it("drops it unsaid when the session changes first", () => {
    const { daemon, render } = announcing([]);
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: two }));
    render("t");
    wait();
    expect(spoken()).toBe("");
  });
});
