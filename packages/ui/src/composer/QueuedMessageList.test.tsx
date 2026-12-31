// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ACCOUNT_NAME } from "../accounts/defaultAccount";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { queuedMessage, sessionOf } from "../fixtures/builders";
import { isolate } from "../i18n/isolate";
import { t } from "../i18n/language";
import type { ClientRequestBody, QueuedMessage, Session } from "../protocol";
import { withShownWaits } from "../store/boxWaits";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { daemonError } from "../test/daemonError";
import { flushPromises } from "../test/clock";
import { click } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { QueuedMessageList } from "./QueuedMessageList";

afterEach(() => acknowledgeAllAlerts());

const first = queuedMessage({ id: "m1", text: "first" });
const second = queuedMessage({ id: "m2", text: "second" });
const third = queuedMessage({ id: "m3", text: "third" });
/** When the rows are told of their waits, on this window's clock. */
const NOW = new Date(2026, 0, 2, 10, 20, 0).getTime();

const openMenuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')];

// A mouse press on a row's handle and the drag to `to`, then the release there: the pointer events of a drag by its handle.
const pressHandle = (handle: Element, from: number, to: number) => {
  handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientY: from, pointerType: "mouse" }));
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientY: to, pointerType: "mouse" }));
};
const releaseHandle = (to: number) => document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientY: to, pointerType: "mouse" }));
// Rows stand 40px apart, as jsdom has no layout for the drag to read.
const place = (container: HTMLElement) => container.querySelectorAll<HTMLElement>("[data-queued]").forEach((row, i) => vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, i * 40, 300, 40)));

function setUp(messages: QueuedMessage[], { editing, refuseMove = false, refuseTransfer = false, editable = true, sessions = [] }: { editing?: string; refuseMove?: boolean; refuseTransfer?: boolean; editable?: boolean; sessions?: Session[] } = {}) {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({
    request: async (body) => {
      sent.push(body);
      if (refuseMove && body.type === "move_queued_message") throw daemonError("queued_message_not_found", { session: "s", message: body.message });
      if (body.type === "transfer_queued_message") {
        if (refuseTransfer) throw daemonError("queued_message_not_found", { session: "s", message: body.message });
        return { type: "queued_message_created", id: null, message: "new" };
      }
      return { type: "ack", id: null };
    },
    state: { sessions: new Map(sessions.map((session) => [session.id, session])) },
  });
  const context = { store: daemon.store, request: daemon.request, t };
  const render = (shown: QueuedMessage[]) => (
    <QueuedMessageList session="s" messages={shown.map((message) => withShownWaits([message], undefined, NOW)[0]!)} context={context} editing={editing} onEdit={editable ? () => {} : undefined} label="Queued" />
  );
  const container = mountHost(render(messages), { daemon });
  const row = (id: string) => container.querySelector<HTMLElement>(`[data-queued="${id}"]`)!;
  const order = () => [...container.querySelectorAll("[data-queued]")].map((element) => element.getAttribute("data-queued"));
  // The items of the menu just opened, not of every menu in the page: one opened before may still be closing.
  const openMenu = async (id: string) => {
    const trigger = row(id).querySelector<HTMLElement>('button[aria-label="Message actions"]')!;
    await click(trigger);
    const menu = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
    if (!menu) throw new Error(`the menu of ${id} did not open`);
    return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')];
  };
  return { sent, container, row, order, openMenu, rerender: (shown: QueuedMessage[]) => container.render(render(shown)) };
}

// A control that is not there is neither enabled nor disabled, so a missing one fails the case instead of reading as enabled.
const isDisabled = (element: Element | null | undefined) => {
  if (!element) throw new Error("the control being checked is not in the page");
  return element.getAttribute("aria-disabled") === "true" || (element as HTMLButtonElement).disabled === true;
};
const itemNamed = (items: HTMLElement[], name: string) => items.find((item) => item.textContent?.includes(name));

describe("a queued message's row", () => {
  it("shows its text on one line, its mode, a command mark, and how many files it carries", () => {
    const { row } = setUp([
      queuedMessage({ id: "m1", segments: [{ kind: "image", path: "/a.png" }, { kind: "text", text: "first\nline" }, { kind: "file", path: "/b.txt" }, { kind: "file", path: "/c.txt" }], mode: "manual" }),
      queuedMessage({ id: "m2", text: "/compact", command: true }),
    ]);
    expect(row("m1").textContent).toContain("first line");
    expect(row("m1").querySelector("svg.lucide-mouse-pointer-click")?.parentElement?.textContent).toBe("Manual");
    expect(row("m1").textContent).toContain("3 files");
    expect(row("m2").querySelector("svg.lucide-clock")?.parentElement?.textContent).toBe("When idle");
    expect(row("m2").textContent).toContain("Command");
    expect(row("m2").textContent).not.toContain("files");
  });

  it("shows its mentions, images and files as chips where they stand, a session's by its title as it now reads", () => {
    const { row } = setUp(
      [
        queuedMessage({
          id: "m1",
          segments: [
            { kind: "text", text: "see " },
            { kind: "mention", mention: "file", label: "app.ts", content: "src/app.ts" },
            { kind: "text", text: " by " },
            { kind: "mention", mention: "session", label: "Old title", content: "s2" },
            { kind: "image", path: "/run/s/pasted/shot.png" },
            { kind: "file", path: "/run/s/attachments/notes.md" },
          ],
        }),
      ],
      { sessions: [sessionOf("s2", "c", "p", "Fix the build", "idle")] },
    );
    const chips = [...row("m1").querySelectorAll<HTMLElement>("[data-mention], [data-attachment-chip]")];
    expect(chips.map((chip) => chip.dataset.mention ?? `attachment:${chip.dataset.attachmentChip}`)).toEqual(["file", "session", "attachment:image", "attachment:file"]);
    expect(chips.map((chip) => chip.textContent)).toEqual(["app.ts", "Fix the build", "/run/s/pasted/shot.png", "/run/s/attachments/notes.md"]);
  });

  it("reads a mode this client does not know as manual", () => {
    const { row } = setUp([queuedMessage({ id: "m1", text: "x", mode: "at_noon" as never })]);
    expect(row("m1").textContent).toContain("Manual");
  });

  it("names a refusal and a failed delivery apart, and gives the daemon's reason", () => {
    const { row } = setUp([
      queuedMessage({ id: "m1", text: "a", failure: { kind: "refused", code: "unknown_session", params: { session: "s" }, message: "unknown session" } }),
      queuedMessage({ id: "m2", text: "b", failure: { kind: "not_delivered", code: "message_not_taken", params: { agent: "claude" }, message: "The agent did not take the message" } }),
    ]);
    expect(row("m1").textContent).toContain("Refused");
    expect(row("m1").textContent).not.toContain("Not delivered");
    expect(row("m2").textContent).toContain("Not delivered");
    expect(row("m2").querySelector('[aria-label="Why it was not sent"]')).not.toBeNull();
  });

  // A failure carrying the message's own text ends its English text on that message, which the row itself shows.
  it("gives the daemon's English text under the reason only where it does not carry the message", async () => {
    const { row } = setUp([
      queuedMessage({ id: "m1", text: "a", failure: { kind: "refused", code: "unknown_session", params: { session: "s" }, message: "No session s is running here." } }),
      queuedMessage({
        id: "m2",
        text: "Please review the diff",
        failure: {
          kind: "not_delivered",
          code: "message_not_taken",
          params: { agent: "Claude Code", detail: "Please review the diff", queue: "back" },
          message: "Claude Code did not take a message from the app. It read:\nPlease review the diff",
        },
      }),
    ]);
    const popover = async (id: string) => {
      await click(row(id).querySelector('[aria-label="Why it was not sent"]'));
      const dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog, id).not.toBeNull();
      const text = dialog!.textContent ?? "";
      act(() => void dialog!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      return { text, raw: dialog!.querySelector("pre")?.textContent };
    };
    const kept = await popover("m1");
    expect(kept.raw).toBe("No session s is running here.");
    const left = await popover("m2");
    expect(left.raw).toBeUndefined();
    expect(left.text).not.toContain("It read:");
    expect(left.text).not.toContain("Please review the diff");
    expect(left.text).toContain(messageText("en", "queue.failureRemedy.notTaken"));
  });

  it("is marked as the one being edited, and cannot be edited again meanwhile", async () => {
    const { row, openMenu } = setUp([first, second], { editing: "m1" });
    expect(row("m1").textContent).toContain("Editing");
    expect(row("m2").textContent).not.toContain("Editing");
    expect(isDisabled(itemNamed(await openMenu("m1"), "Edit"))).toBe(true);
  });

  it("shows and records the mode it is to wait in after its edit, sending nothing while it is edited", async () => {
    const sent: ClientRequestBody[] = [];
    const daemon = testDaemon({ request: async (body) => { sent.push(body); return { type: "ack", id: null }; } });
    const picked: string[] = [];
    const container = mountHost(
      <QueuedMessageList session="s" messages={[queuedMessage({ id: "m1", text: "x", mode: "manual" })]} context={{ store: daemon.store, request: daemon.request, t }} editing="m1" editedMode="when_idle" onEditedMode={(mode) => picked.push(mode)} onEdit={() => {}} label="Queued" />,
      { daemon },
    );
    await click(container.querySelector('button[aria-label="Message actions"]'));
    const items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')];
    expect(itemNamed(items, "When idle")?.getAttribute("aria-checked")).toBe("true");
    await act(async () => itemNamed(items, "Manual")!.click());
    expect(picked).toEqual(["manual"]);
    expect(sent).toEqual([]);
  });

  it("cannot be sent now while it is being edited, as what would go is not what the editor holds", () => {
    const { row } = setUp([first, second], { editing: "m1" });
    expect(isDisabled(row("m1").querySelector('button[aria-label="Send now"]'))).toBe(true);
    expect(isDisabled(row("m2").querySelector('button[aria-label="Send now"]'))).toBe(false);
  });

  it("offers Edit where an edit can start", async () => {
    const { openMenu } = setUp([first, second]);
    expect(itemNamed(await openMenu("m1"), "Edit")).toBeDefined();
  });

  it("cannot be edited while it holds a segment this client cannot read, which a save would drop, and says why", async () => {
    const newer = queuedMessage({ id: "m3", text: "x" });
    const unread = { ...newer, segments: [...newer.segments, { kind: "video", path: "/a.mp4" }] as unknown as typeof newer.segments };
    const { openMenu } = setUp([first, unread]);
    const edit = itemNamed(await openMenu("m3"), "Edit");
    expect(isDisabled(edit)).toBe(true);
    expect(edit?.textContent).toContain(t("queue.editUnreadable.reason"));
    const readable = itemNamed(await openMenu("m1"), "Edit");
    expect(isDisabled(readable)).toBe(false);
    expect(readable?.textContent).not.toContain(t("queue.editUnreadable.reason"));
  });

  it("offers no Edit where none can start", async () => {
    const { openMenu } = setUp([first, second], { editable: false });
    expect(itemNamed(await openMenu("m1"), "Edit")).toBeUndefined();
  });

  it("offers no drag handle for a single message, one being handed over included", () => {
    const { row } = setUp([first]);
    expect(row("m1").querySelector(".cursor-grab")).toBeNull();
    const sending = setUp([queuedMessage({ id: "m9", text: "going", state: "sending" })]);
    expect(sending.row("m9").querySelector(".cursor-grab")).toBeNull();
    expect(sending.row("m9").firstElementChild!.firstElementChild!.querySelector("svg")).toBeNull();
  });
});

describe("a message being handed over", () => {
  const sending = queuedMessage({ id: "m1", text: "going", state: "sending" });
  // The row's second line: the badges and marks under its text.
  const detailLine = (row: HTMLElement) => row.querySelector(".flex-wrap");
  // The row's handle: the first block of the row, drawn for every row when there is more than one message.
  const handle = (row: HTMLElement) => row.firstElementChild!.firstElementChild!;
  const sendNow = (row: HTMLElement) => row.querySelector<HTMLButtonElement>('button[aria-label="Send now"]');
  it("shows its mode on the second line as a waiting message does, and no state badge", () => {
    const { row } = setUp([queuedMessage({ id: "m1", text: "going", state: "sending", mode: "manual" }), second]);
    expect(detailLine(row("m1"))!.textContent).toContain("Manual");
    expect(detailLine(row("m2"))!.textContent).toContain("When idle");
    expect(detailLine(row("m1"))!.textContent).not.toContain("Sending");
    expect(row("m1").textContent).not.toContain("Sending");
  });

  it("shows what else the message carries beside its mode", () => {
    const { row } = setUp([queuedMessage({ id: "m1", segments: [{ kind: "text", text: "a" }, { kind: "file", path: "/b.txt" }, { kind: "file", path: "/c.txt" }], state: "sending", command: true }), second]);
    const line = detailLine(row("m1"))!;
    expect(line.textContent).toContain("When idle");
    expect(line.textContent).toContain("Command");
    expect(line.textContent).toContain("2 files");
  });

  it("shows Send now as busy, not disabled, and sends nothing when it is pressed", async () => {
    const { row, sent } = setUp([sending, second]);
    const button = sendNow(row("m1"));
    expect(button).not.toBeNull();
    expect(button!.getAttribute("aria-busy")).toBe("true");
    expect(button!.disabled).toBe(false);
    expect(button!.querySelector(".app-spinner")).not.toBeNull();
    await click(button);
    expect(sent).toEqual([]);
    // A waiting message's is neither busy nor spinning, and sends.
    expect(sendNow(row("m2"))!.getAttribute("aria-busy")).not.toBe("true");
    expect(row("m2").querySelector(".app-spinner")).toBeNull();
    await click(sendNow(row("m2")));
    expect(sent).toEqual([{ type: "send_queued_message", session: "s", message: "m2" }]);
  });

  it("keeps the focus Send now holds when its message turns to sending", async () => {
    const { row, rerender } = setUp([first, second]);
    act(() => sendNow(row("m1"))!.focus());
    expect(document.activeElement).toBe(sendNow(row("m1")));
    rerender([queuedMessage({ id: "m1", text: "first", state: "sending" }), second]);
    await act(async () => {});
    expect(sendNow(row("m1"))!.getAttribute("aria-busy")).toBe("true");
    // jsdom keeps focus on a control that turns disabled, so the button not being natively disabled is what stands for focus being kept in WebKit.
    expect(sendNow(row("m1"))!.disabled).toBe(false);
    expect(document.activeElement).toBe(sendNow(row("m1")));
  });

  it("keeps only Withdraw available in the menu during delivery", async () => {
    const { row, sent, openMenu } = setUp([sending, second]);
    expect(row("m1").querySelector('button[aria-label="Withdraw"]')).toBeNull();
    const items = await openMenu("m1");
    const withdraw = itemNamed(items, "Withdraw")!;
    expect(items.at(-1)).toBe(withdraw);
    expect(isDisabled(withdraw)).toBe(false);
    expect(isDisabled(itemNamed(items, "Transfer to"))).toBe(true);
    await click(withdraw);
    expect(sent).toEqual([{ type: "withdraw_queued_message", session: "s", message: "m1" }]);
  });

  describe("its drag handle", () => {
    it("is still drawn, but dimmed and not offered for grabbing", () => {
      const { row } = setUp([sending, second]);
      expect(handle(row("m1")).querySelector("svg")).not.toBeNull();
      expect(handle(row("m1")).className).toContain("opacity-(--disabled-opacity)");
      expect(handle(row("m1")).className).not.toContain("cursor-grab");
      expect(handle(row("m2")).className).toContain("cursor-grab");
      expect(handle(row("m2")).className).not.toContain("opacity-(--disabled-opacity)");
    });

    it("starts no drag and moves nothing when pressed and dragged", async () => {
      const { container, row, sent, order } = setUp([sending, second, third]);
      place(container);
      await act(async () => pressHandle(handle(row("m1")), 20, 110));
      expect(row("m1").hasAttribute("data-row-dragging")).toBe(false);
      await act(async () => releaseHandle(110));
      expect(sent).toEqual([]);
      expect(order()).toEqual(["m1", "m2", "m3"]);
    });

    it("does start a drag from a waiting message's handle in the same gesture", async () => {
      const { container, row } = setUp([sending, second, third]);
      place(container);
      await act(async () => pressHandle(handle(row("m2")), 60, 110));
      expect(row("m2").hasAttribute("data-row-dragging")).toBe(true);
      await act(async () => releaseHandle(110));
    });
  });

  it("disables every entry except Withdraw in a menu that is open when its message turns to sending", async () => {
    const { openMenu, rerender } = setUp([first, second, third]);
    const items = await openMenu("m2");
    for (const name of ["Edit", "When idle", "Manual", "Move earlier", "Move later"]) {
      expect(isDisabled(itemNamed(items, name))).toBe(false);
    }
    rerender([first, queuedMessage({ id: "m2", text: "second", state: "sending" }), third]);
    await act(async () => {});
    const now = openMenuItems();
    expect(isDisabled(itemNamed(now, "Withdraw"))).toBe(false);
    for (const name of ["Edit", "When idle", "Manual", "Move earlier", "Move later"]) {
      expect(isDisabled(itemNamed(now, name))).toBe(true);
    }
  });

  it("leaves a waiting message's row as it was, and lets it still be moved around the one being handed over", async () => {
    const { row, openMenu } = setUp([sending, queuedMessage({ id: "m2", text: "second", mode: "manual" })]);
    expect(detailLine(row("m2"))!.textContent).toContain("Manual");
    expect(isDisabled(sendNow(row("m2")))).toBe(false);
    const items = await openMenu("m2");
    expect(isDisabled(itemNamed(items, "Withdraw"))).toBe(false);
    expect(itemNamed(items, "Edit")).toBeDefined();
    expect(isDisabled(itemNamed(items, "Move earlier"))).toBe(false);
  });
});

describe("moving a message from its menu", () => {
  it("cannot move the first earlier or the last later", async () => {
    const { openMenu } = setUp([first, second, third]);
    const firstItems = await openMenu("m1");
    expect(isDisabled(itemNamed(firstItems, "Move earlier"))).toBe(true);
    expect(isDisabled(itemNamed(firstItems, "Move later"))).toBe(false);
    const lastItems = await openMenu("m3");
    expect(isDisabled(itemNamed(lastItems, "Move later"))).toBe(true);
    expect(isDisabled(itemNamed(lastItems, "Move earlier"))).toBe(false);
  });

  it("marks the mode the message waits in", async () => {
    const { openMenu } = setUp([queuedMessage({ id: "m1", text: "x", mode: "manual" })]);
    const items = await openMenu("m1");
    expect(itemNamed(items, "Manual")!.querySelector("svg.lucide-mouse-pointer-click")).not.toBeNull();
    expect(itemNamed(items, "When idle")!.querySelector("svg.lucide-clock")).not.toBeNull();
    expect(itemNamed(items, "Manual")?.getAttribute("aria-checked")).toBe("true");
    expect(itemNamed(items, "When idle")?.getAttribute("aria-checked")).toBe("false");
  });
});

describe("dragging a message", () => {
  function drag(row: HTMLElement, from: number, to: number) {
    const handle = row.querySelector<HTMLElement>(".cursor-grab")!;
    return act(async () => {
      pressHandle(handle, from, to);
      releaseHandle(to);
    });
  }

  it("shows the order dropped until the daemon's queue changes, then follows the daemon's", async () => {
    const { container, sent, order, row, rerender } = setUp([first, second, third]);
    place(container);
    await drag(row("m1"), 20, 110);
    expect(sent).toEqual([{ type: "move_queued_message", session: "s", message: "m1", position: 2 }]);
    expect(order()).toEqual(["m2", "m3", "m1"]);
    rerender([second, first, third]);
    expect(order()).toEqual(["m2", "m1", "m3"]);
  });

  it("marks the row being dragged, which its classes draw lifted, and unmarks it when it is dropped", async () => {
    const { container, row } = setUp([first, second, third]);
    place(container);
    const handle = row("m1").querySelector<HTMLElement>(".cursor-grab")!;
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientY: 20, pointerType: "mouse" }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientY: 60, pointerType: "mouse" }));
    });
    expect(row("m1").hasAttribute("data-row-dragging")).toBe(true);
    expect(row("m2").hasAttribute("data-row-dragging")).toBe(false);
    // The lifted look: an opaque overlay surface with the overlay shadow, rounded, and with no hairline.
    const classes = row("m1").className.split(" ");
    for (const lifted of ["data-row-dragging:bg-overlay", "data-row-dragging:shadow-overlay", "data-row-dragging:rounded-lg", "data-row-dragging:border-b-0"]) expect(classes).toContain(lifted);
    await act(async () => document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientY: 60, pointerType: "mouse" })));
    expect(row("m1").hasAttribute("data-row-dragging")).toBe(false);
  });

  it("goes back to the daemon's order when the move is refused, and says so (the shown order is always the daemon's)", async () => {
    const { container, order, row } = setUp([first, second, third], { refuseMove: true });
    place(container);
    await drag(row("m1"), 20, 110);
    await flushPromises();
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("queue.changeFailedTitle"));
    expect(order()).toEqual(["m1", "m2", "m3"]);
  });
});

describe("a message leaving the list", () => {
  const focused = () => ({ row: document.activeElement?.closest("[data-queued]")?.getAttribute("data-queued"), label: document.activeElement?.getAttribute("aria-label") });

  it("hands focus on from the message that held it to the next message's actions menu", async () => {
    const { row, rerender } = setUp([first, second, third]);
    act(() => row("m1").querySelector<HTMLElement>('button[aria-label="Message actions"]')!.focus());
    expect(focused().row).toBe("m1");
    rerender([second, third]);
    await act(async () => {});
    expect(focused()).toEqual({ row: "m2", label: "Message actions" });
  });

  it("lands on the message now in a middle message's place, not the first, and never on Send now", async () => {
    const { row, rerender } = setUp([first, second, third]);
    act(() => row("m2").querySelector<HTMLElement>('button[aria-label="Send now"]')!.focus());
    rerender([first, third]);
    await act(async () => {});
    expect(focused()).toEqual({ row: "m3", label: "Message actions" });
  });

  it("lands on a message being handed over's actions menu when it takes the place of the one that left", async () => {
    const { row, rerender } = setUp([first, second, queuedMessage({ id: "m3", text: "going", state: "sending" })]);
    act(() => row("m2").querySelector<HTMLElement>('button[aria-label="Message actions"]')!.focus());
    rerender([first, queuedMessage({ id: "m3", text: "going", state: "sending" })]);
    await act(async () => {});
    expect(focused()).toEqual({ row: "m3", label: "Message actions" });
  });

  it("lands on the message before the last one when the last goes, even one being handed over", async () => {
    const { row, rerender } = setUp([queuedMessage({ id: "m1", text: "going", state: "sending" }), second]);
    act(() => row("m2").querySelector<HTMLElement>('button[aria-label="Message actions"]')!.focus());
    rerender([queuedMessage({ id: "m1", text: "going", state: "sending" })]);
    await act(async () => {});
    expect(focused()).toEqual({ row: "m1", label: "Message actions" });
  });
});

describe("a message's Transfer to submenu", () => {
  const source = sessionOf("s", "c", "p", "Source", "idle");
  const sessions = [
    source,
    sessionOf("peer-new", "c", "p", "Newer peer", "working", { started_at: 5 }),
    sessionOf("hub-old", "c", undefined, "Old hub", "idle", { started_at: 1 }),
    sessionOf("hub-new", "c", undefined, "New hub", "working", { started_at: 5 }),
    sessionOf("hub-archived", "c", undefined, "Archived hub", "archived", { started_at: 9 }),
    sessionOf("hub-elsewhere", "other", undefined, "Elsewhere hub", "idle", { started_at: 9 }),
    sessionOf("peer", "c", "p", "Peer", "interrupted", { started_at: 3, agent: "codex" }),
    sessionOf("peer-archived", "c", "p", "Archived peer", "archived", { started_at: 4 }),
    sessionOf("peer-elsewhere", "c", "q", "Other project peer", "idle", { started_at: 4 }),
  ];
  // The submenu is entered with the arrow key; its entries are those of the last menu open.
  const openTransfer = async (setup: ReturnType<typeof setUp>, id = "m1") => {
    await setup.openMenu(id);
    const trigger = itemNamed(openMenuItems(), "Transfer to")!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    const menu = [...document.body.querySelectorAll('[role="menu"]')].at(-1)!;
    return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="separator"], [role="presentation"]')];
  };
  const shown = (entries: HTMLElement[]) => entries.map((entry) => entry.getAttribute("role") === "separator" ? "-" : entry.textContent);

  it("lists the unarchived sessions of the source's project, newest first, and no hub session", async () => {
    const entries = await openTransfer(setUp([first], { sessions }));
    expect(shown(entries)).toEqual(["Newer peer", "Peer"]);
  });

  it("names each item, for assistive technology, by its title then its agent and the account it runs under", async () => {
    const items = await openTransfer(setUp([first], { sessions }));
    const agent = t("session.agentAccount", { agent: isolate(t("provider.codex.label")), account: isolate(DEFAULT_ACCOUNT_NAME) });
    expect(items.find((item) => item.textContent === "Peer")!.getAttribute("aria-label")).toBe(t("sidebar.session.bindOwnerName", { title: isolate("Peer"), agent: isolate(agent) }));
  });

  it("lists a hub session's message only the other hub sessions of its workspace, newest first", async () => {
    const setup = setUp([first], { sessions: [sessionOf("s", "c", undefined, "Source", "idle"), ...sessions.slice(1)] });
    expect(shown(await openTransfer(setup))).toEqual(["New hub", "Old hub"]);
  });

  it("says there is nobody to transfer to, in a disabled item", async () => {
    const setup = setUp([first], { sessions: [source] });
    const items = await openTransfer(setup);
    expect(shown(items)).toEqual([messageText("en", "queue.transferNone")]);
    expect(isDisabled(items[0])).toBe(true);
    expect(items[0]!.querySelector("svg")?.classList.contains("lucide-inbox")).toBe(true);
  });

  it("is disabled while the message is edited in this window", async () => {
    const setup = setUp([first], { sessions, editing: "m1" });
    expect(isDisabled(itemNamed(await setup.openMenu("m1"), "Transfer to"))).toBe(true);
    const other = setUp([second], { sessions, editing: "m1" });
    expect(isDisabled(itemNamed(await other.openMenu("m2"), "Transfer to"))).toBe(false);
  });

  it("transfers the message to the chosen session at once", async () => {
    const setup = setUp([first, second], { sessions });
    const items = await openTransfer(setup, "m2");
    await click(items.find((item) => item.textContent === "Peer"));
    expect(setup.sent).toEqual([{ type: "transfer_queued_message", session: "s", message: "m2", to: "peer" }]);
  });

  it("raises an error alert titled for the transfer when it is refused", async () => {
    const setup = setUp([first], { sessions, refuseTransfer: true });
    const items = await openTransfer(setup);
    await click(items.find((item) => item.textContent === "Newer peer"));
    await flushPromises();
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("queue.transferFailedTitle"));
  });
});

describe("messages waiting on the input box", () => {
  const waitingFirst = queuedMessage({ id: "m2", text: "second", state: "sending", wait: { reason: "text", place: 0, within_ms: 30_000 } });
  const last = queuedMessage({ id: "m4", text: "fourth", state: "sending", wait: { reason: "behind", place: 2 } });
  const sendNow = (row: HTMLElement) => row.querySelector<HTMLElement>('button[aria-label="Send now"]');

  it("are listed first, in the order they are written in, whatever the queue's own order", () => {
    expect(setUp([first, last, third, waitingFirst]).order()).toEqual(["m2", "m4", "m1", "m3"]);
  });

  it("carry a badge alone: no reason, no time and no Send now, which the banner over the terminal has", () => {
    const { row } = setUp([waitingFirst, last]);
    for (const [id, text] of [["m2", "second"], ["m4", "fourth"]] as const) {
      expect(row(id).textContent, id).toBe(`${text}, Waiting for the input box`);
      expect(sendNow(row(id)), id).toBeNull();
      expect(row(id).querySelector('button[aria-label="Message actions"]'), id).not.toBeNull();
    }
  });

  it("are busy on their way in, as any message being handed over", () => {
    const { row } = setUp([{ ...waitingFirst, wait: { reason: "sending", place: 0 } }]);
    expect(sendNow(row("m2"))!.getAttribute("aria-busy")).toBe("true");
    expect(row("m2").textContent).not.toContain(messageText("en", "queue.wait"));
  });

  it("hand focus on from the Send now that goes as the wait is told, to the row's own menu, wherever it now stands", async () => {
    const { row, rerender } = setUp([first, second, { ...third, state: "sending" }]);
    sendNow(row("m3"))!.focus();
    rerender([first, second, { ...third, state: "sending", wait: { reason: "behind", place: 1 } }]);
    await flushPromises();
    expect(sendNow(row("m3"))).toBeNull();
    expect(document.activeElement).toBe(row("m3").querySelector('button[aria-label="Message actions"]'));
  });

  it("leave a handle only where two messages can change places", () => {
    expect(setUp([first, waitingFirst]).row("m1").querySelector(".cursor-grab")).toBeNull();
    expect(setUp([first, second, waitingFirst]).row("m1").querySelector(".cursor-grab")).not.toBeNull();
  });

  it("are passed by a move, which names the place among the queue's own messages", async () => {
    const { sent, openMenu } = setUp([first, waitingFirst, third]);
    expect(isDisabled(itemNamed(await openMenu("m1"), "Move earlier"))).toBe(true);
    await act(async () => itemNamed(await openMenu("m3"), "Move earlier")!.click());
    expect(sent).toEqual([{ type: "move_queued_message", session: "s", message: "m3", position: 0 }]);
  });
});
