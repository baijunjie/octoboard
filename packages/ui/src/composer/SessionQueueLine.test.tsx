// @vitest-environment jsdom
// First, as `windowAttention` asks: it recognises the window's own focus events.
import { format, messageText } from "../i18n/catalog";
import "../input/focusGuard";
import { act, createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { heldMessage, queuedMessage, sessionOf, snapshotState } from "../fixtures/builders";
import type { ClientRequestBody, HeldMessage, QueuedMessage } from "../protocol";
import { applyDaemonEvent, dismissStandingNotice } from "../store";
import { waitingMessageKey } from "../store/standingNotices";
import { AFTER_FOCUS_MOVE_DELAY_MS, READ_TIME_MS } from "../components/announce/StatusAnnouncer";
import { windowAttention } from "../components/announce/windowTestSupport";
import { fakeTimers } from "../test/clock";
import { click, visibleText } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { composerDraft } from "./composerDrafts";
import { composerQueueButton, queueCount } from "./queueButtonTestSupport";
import { tellSendNowRefused } from "./queueRefusals";
import { SessionQueueButton } from "./SessionQueueButton";
import { SessionQueueLine } from "./SessionQueueLine";

const heldFocus = { onFocus: () => {}, onBlur: () => {} };

function setUp(
  queue: QueuedMessage[],
  { offered = true, composerOn = false, compact = false, held = [] as HeldMessage[] } = {},
) {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({
    state: snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle")], messageQueues: offered ? { s: queue } : null, heldMessages: { s: held } }),
    request: async (body) => {
      sent.push(body);
      return { type: "ack", id: null };
    },
  });
  const anchor = createRef<HTMLDivElement>();
  const container = mountHost(
    composerOn && offered
      ? <div ref={anchor}><SessionQueueButton session="s" messages={queue} anchor={anchor} inComposer compact={compact} /></div>
      : <SessionQueueLine session="s" held={heldFocus} />,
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

  it("does not count a message on no queue that waits on the input box, nor shows for it alone", () => {
    const waiting = heldMessage({ id: "l:1", text: "from elsewhere" });
    expect(setUp(two, { held: [waiting] }).container.textContent).toContain("2 messages queued");
    expect(setUp([], { held: [waiting] }).container.querySelector('[data-region="queue"]')).toBeNull();
  });

  const failure = { kind: "not_delivered" as const, code: "message_not_taken", params: {}, message: "Not taken." };
  const marked = [queuedMessage({ id: "m1", text: "first", failure }), queuedMessage({ id: "m2", text: "second" })];

  it("is a warning that counts the messages marked as not gone, in its badge and the button's name", () => {
    const { container } = setUp(marked);
    expect(container.querySelector("svg.text-warning-soft-foreground")).not.toBeNull();
    const badge = container.querySelector('[data-color="warning"]');
    expect(badge?.textContent).toBe("1 not delivered");
    expect(container.querySelector('button[aria-label="View 2 queued messages, 1 not delivered"]')).not.toBeNull();
  });

  it("counts a refused message as one not gone too, and every mark whatever its kind", () => {
    const refused = { kind: "refused" as const, code: "session_waiting_for_user", params: {}, message: "Waiting." };
    const { container } = setUp([
      queuedMessage({ id: "m1", text: "first", failure }),
      queuedMessage({ id: "m2", text: "second", failure: refused }),
      queuedMessage({ id: "m3", text: "third" }),
    ]);
    expect(container.querySelector('[data-color="warning"]')?.textContent).toBe("2 not delivered");
    expect(container.querySelector('button[aria-label="View 3 queued messages, 2 not delivered"]')).not.toBeNull();
  });

  it("is plain with no message marked", () => {
    const { container } = setUp(two);
    expect(container.querySelector("svg.text-warning-soft-foreground")).toBeNull();
    expect(container.querySelector('[data-color="warning"]')).toBeNull();
  });

  it.each([
    ["labelled", false, "Queued messages1 not delivered"],
    ["compact", true, "1 not delivered"],
  ] as const)("counts the marks in the composer's %s queue button", (_, compact, text) => {
    const { container } = setUp(marked, { composerOn: true, compact });
    const button = composerQueueButton(container, "2 messages queued, 1 not delivered", { compact });
    expect(visibleText(button!)).toBe(text);
    expect(queueCount(container)).toBe("2");
    expect(button?.querySelector("svg.lucide-message-circle")).not.toBeNull();
    expect(button?.querySelector('[data-color="warning"]')).not.toBeNull();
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
    await act(async () => (await menuItem("m2", "Withdraw"))!.click());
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
    const openComposerQueue = () => click(composerQueueButton(container));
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
  const open = async (container: HTMLElement) => click(composerQueueButton(container));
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
    const container = mountHost(<SessionQueueLine session="s" held={heldFocus} deferred={startDeferred} />, { daemon });
    const render = (session: string, deferred = startDeferred, composerOn = false) =>
      container.render(<SessionQueueLine session={session} held={heldFocus} deferred={deferred} composerOn={composerOn} />);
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

  it("says once for each message that starts to wait on the input box, and nothing as its place changes", () => {
    const { daemon } = announcing(two);
    wait();
    const held = heldMessage({ id: "l:1", text: "from elsewhere" });
    act(() => applyDaemonEvent(daemon.store, { type: "session_held_messages", session: "s", messages: [held] }));
    wait();
    expect(spoken()).toBe(messageText("en", "queue.wait.announced"));
    act(() => void vi.advanceTimersByTime(READ_TIME_MS));
    act(() => applyDaemonEvent(daemon.store, { type: "session_held_messages", session: "s", messages: [held, { ...held, id: "l:2", wait: { reason: "behind", place: 1 } }] }));
    wait();
    expect(spoken()).toBe(messageText("en", "queue.wait.announced"));
    act(() => void vi.advanceTimersByTime(READ_TIME_MS));
    act(() => applyDaemonEvent(daemon.store, { type: "session_held_messages", session: "s", messages: [{ ...held, id: "l:2" }] }));
    wait();
    expect(spoken()).toBe("");
  });

  it("does not say a wait again as it is told of anew, but says one of a message sent again", () => {
    const { daemon } = announcing([]);
    const held = heldMessage({ id: "l:1", text: "from elsewhere" });
    const waiting = { ...two[0]!, state: "sending" as const, wait: { reason: "text" as const, place: 1, within_ms: 30_000 } };
    const tell = (messages: QueuedMessage[], others: HeldMessage[]) => {
      act(() => {
        applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages });
        applyDaemonEvent(daemon.store, { type: "session_held_messages", session: "s", messages: others });
      });
      wait();
      const said = spoken();
      act(() => void vi.advanceTimersByTime(READ_TIME_MS));
      return said;
    };
    expect(tell([waiting], [held])).toBe(messageText("en", "queue.wait.announced"));
    expect(tell([{ ...two[0]!, state: "sending" }], [])).toBe("");
    expect(tell([waiting], [held])).toBe("");
    expect(tell([two[0]!], [held])).toBe("");
    expect(tell([waiting], [held])).toBe(messageText("en", "queue.wait.announced"));
  });

  it("does not say a wait the user dismissed", () => {
    const { daemon } = announcing([]);
    const held = heldMessage({ id: "l:1", text: "from elsewhere" });
    const tell = (messages: HeldMessage[]) => act(() => applyDaemonEvent(daemon.store, { type: "session_held_messages", session: "s", messages }));
    tell([held]);
    act(() => dismissStandingNotice(daemon.store, waitingMessageKey("s", "held", "l:1")));
    wait();
    expect(spoken()).toBe("");
    tell([]);
    tell([held]);
    wait();
    expect(spoken()).toBe("");
  });

  it("says nothing again as a wait ends with messages still queued", () => {
    const { daemon } = announcing([]);
    const queue = (messages: QueuedMessage[]) => act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages }));
    queue([two[0]!]);
    wait();
    expect(spoken()).toBe("1 message queued");
    act(() => void vi.advanceTimersByTime(READ_TIME_MS));
    queue([{ ...two[0]!, state: "sending", wait: { reason: "text", place: 0, within_ms: 30_000 } }, two[1]!]);
    wait();
    expect(spoken()).toBe(messageText("en", "queue.wait.announced"));
    act(() => void vi.advanceTimersByTime(READ_TIME_MS));
    queue([two[1]!]);
    expect(spoken()).toBe("");
    wait();
    expect(spoken()).toBe("");
  });

  it("does not repeat the wait as a mark goes, and says a wait that starts while one stands", () => {
    const failure = { kind: "not_delivered" as const, code: "message_not_taken", params: {}, message: "Not taken." };
    const { daemon } = announcing(two);
    const queue = (messages: QueuedMessage[]) => act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages }));
    const waiting = { ...two[0]!, state: "sending" as const, wait: { reason: "text" as const, place: 0, within_ms: 30_000 } };
    queue([two[0]!, { ...two[1]!, failure }]);
    wait();
    expect(spoken()).toBe("A queued message was not delivered");
    act(() => void vi.advanceTimersByTime(READ_TIME_MS));
    queue([waiting, { ...two[1]!, failure }]);
    wait();
    expect(spoken()).toBe(messageText("en", "queue.wait.announced"));
    act(() => void vi.advanceTimersByTime(READ_TIME_MS));
    queue([waiting, two[1]!]);
    wait();
    expect(spoken()).toBe("");
  });

  it("says once when the first queued message comes back marked, not again for the next", () => {
    const failure = { kind: "not_delivered" as const, code: "message_not_taken", params: {}, message: "Not taken." };
    const { daemon } = announcing(two);
    wait();
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...two[0]!, failure }, two[1]!] }));
    wait();
    expect(spoken()).toBe("A queued message was not delivered");
    act(() => vi.advanceTimersByTime(READ_TIME_MS));
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...two[0]!, failure }, { ...two[1]!, failure }] }));
    wait();
    expect(spoken()).toBe("");
  });

  // A Send now refused with its message back on its row raises no alert (`sendQueuedNow`): its reason is said instead,
  // even where a mark already stood, which the rise of the first mark would not say.
  it("says the reason of a refused Send now once, even with a mark already standing", () => {
    const failure = { kind: "refused" as const, code: "session_waiting_for_user", params: {}, message: "Waiting." };
    announcing([{ ...two[0]!, failure }, two[1]!]);
    wait();
    expect(spoken()).toBe("");
    act(() => tellSendNowRefused("s", { code: "command_not_found", params: { agent: "Claude Code", command: "/nope", queue: "back" }, message: "No such command." }));
    expect(spoken()).toBe("");
    wait();
    expect(spoken().replace(/[\u2068\u2069]/g, "")).toContain(format("en", "daemon.command_not_found.summary", { agent: "Claude Code", command: "/nope" }));
    expect(spoken()).toContain(messageText("en", "daemon.command_not_found.recovery"));
    act(() => vi.advanceTimersByTime(READ_TIME_MS));
    wait();
    expect(spoken()).toBe("");
    // Another session's refusal is not said here.
    act(() => tellSendNowRefused("t", { code: "command_not_found", params: { agent: "Claude Code", command: "/nope", queue: "back" }, message: "No such command." }));
    wait();
    expect(spoken()).toBe("");
  });

  // The mark a refused Send now puts on its row is said by the refusal's reason: the queue's own sentence of a first mark
  // does not follow it, whichever of the two arrives first, nor where the row lost its mark while it was being sent.
  describe("a refused Send now that brings a mark", () => {
    const refused = { code: "session_waiting_for_user", params: { queue: "back" }, message: "Waiting." };
    const failure = { kind: "refused" as const, ...refused };
    const reason = "This session is waiting for you.";
    const readOut = () => {
      wait();
      expect(spoken()).toContain(reason);
      act(() => vi.advanceTimersByTime(READ_TIME_MS));
      wait();
      act(() => vi.advanceTimersByTime(READ_TIME_MS));
      expect(spoken()).toBe("");
    };

    it("says only the reason when the mark is the first, the row's change arriving first", () => {
      const { daemon } = announcing(two);
      wait();
      act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...two[0]!, failure }, two[1]!] }));
      act(() => tellSendNowRefused("s", refused));
      readOut();
    });

    it("says only the reason when the mark is the first, the refusal arriving first", () => {
      const { daemon } = announcing(two);
      wait();
      act(() => tellSendNowRefused("s", refused));
      act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...two[0]!, failure }, two[1]!] }));
      readOut();
    });

    it("says only the reason when the row gets back the mark it lost while it was sent", () => {
      const { daemon } = announcing([{ ...two[0]!, failure }, two[1]!]);
      wait();
      act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...two[0]!, state: "sending" }, two[1]!] }));
      wait();
      act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...two[0]!, failure }, two[1]!] }));
      act(() => tellSendNowRefused("s", refused));
      readOut();
    });

    it("says nothing more of the mark once a deferral after the refusal ends", () => {
      const { daemon, render } = announcing(two);
      wait();
      act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...two[0]!, failure }, two[1]!] }));
      act(() => tellSendNowRefused("s", refused));
      readOut();
      render("s", true);
      wait();
      render("s", false);
      wait();
      expect(spoken()).toBe("");
    });

    it("still says a first mark that comes once the refusal has been said", () => {
      const { daemon } = announcing(two);
      wait();
      act(() => tellSendNowRefused("s", refused));
      readOut();
      act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...two[0]!, failure }, two[1]!] }));
      wait();
      expect(spoken()).toBe("A queued message was not delivered");
    });
  });

  it("says nothing of marks already there when the session opens", () => {
    const failure = { kind: "refused" as const, code: "session_waiting_for_user", params: {}, message: "Waiting." };
    announcing([{ ...two[0]!, failure }]);
    wait();
    expect(spoken()).toBe("");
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
