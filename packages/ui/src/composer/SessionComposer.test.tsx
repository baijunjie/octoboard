// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { queuedMessage, sessionOf, snapshotState } from "../fixtures/builders";
import type { ClientRequestBody, Event, QueuedMessage, Session } from "../protocol";
import { applyDaemonEvent, type Daemon } from "../store";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { click, labelledName, pickerNamed, type, visibleText } from "../test/dom";
import { MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { editorField, editorValue } from "../test/composerEditor";
import { testDaemon } from "../test/testDaemon";
import { editQueuedMessage } from "./composerActions";
import { appendToComposer, composerDraft, setComposerDraft } from "./composerDrafts";
import { composerSendKey, sessionComposerEnabled } from "./composerSetting";
import { COMPOSER_DEFAULT_HEIGHT, COMPOSER_MIN_HEIGHT, resetComposerHeight } from "./composerHeight";
import { SessionComposer, useComposerShown } from "./SessionComposer";
import { daemonError } from "../test/daemonError";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { windowAttention } from "../components/announce/windowTestSupport";
import { fakeTimers, runOutTimers } from "../test/clock";
import { format } from "../i18n/catalog";
import { setLanguage, t } from "../i18n/language";
import { tokenMarker } from "./draftSegments";
import { layOutToolbar, NARROW, WIDE } from "./composerToolbarTestSupport";
import { closeOpenTooltip, openTooltip } from "../components/hint/tooltipTestSupport";
import { composerQueueButton, queueCount } from "./queueButtonTestSupport";

const MAC = { kind: "browser" as const, host: MAC_HOST };
const modeButton = () => pickerNamed("When to send");
const modeButtonName = () => labelledName(modeButton());
const modeItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
const pickMode = (name: string) => click(modeItems().find((item) => item.textContent === name));
const modeChoices = () => modeItems().map((item) => [item.textContent, item.getAttribute("aria-checked")]);

function sessionWith(extra: Partial<Session> = {}): Session {
  return sessionOf("s", "c", "p", "Work", "idle", extra);
}

function setUp({ session = sessionWith(), others = [], queue = [], reply }: { session?: Session; others?: Session[]; queue?: QueuedMessage[]; reply?: (body: ClientRequestBody) => Event | Promise<Event> } = {}) {
  const sent: ClientRequestBody[] = [];
  const notices: string[] = [];
  const daemon: Daemon = testDaemon({
    state: snapshotState({ sessions: [session, ...others], messageQueues: { s: queue } }),
    showNotice: (message) => void notices.push(message),
    request: async (body) => {
      sent.push(body);
      if (reply) return reply(body);
      if (body.type === "create_queued_message") return { type: "queued_message_created", id: null, message: "new" };
      return { type: "ack", id: null };
    },
  });
  const render = (current: Session) => <SessionComposer session={current} />;
  const container = mountHost(render(session), { daemon, platform: MAC });
  const field = () => editorField(container);
  const button = (name: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
  return { daemon, sent, notices, container, field, button, rerender: (current: Session) => container.render(render(current)), unmount: () => container.render(null) };
}

// The queue line's Edit does this: the message's text and files take the editor's place.
function startEdit(daemon: Daemon, message: QueuedMessage) {
  act(() => editQueuedMessage({ store: daemon.store, request: daemon.request, t }, "s", message, "unix"));
}

function press(element: HTMLElement, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => sessionComposerEnabled.set(true));
afterEach(() => {
  setLanguage("en");
  sessionComposerEnabled.set(false);
  composerSendKey.set("enter");
  resetComposerHeight();
  acknowledgeAllAlerts();
});

describe("SessionComposer sending", () => {
  it("sends the message in one piece with Command-Enter, by the session's default mode, and clears the editor", async () => {
    const { sent, field, daemon } = setUp({ session: sessionWith({ send_mode: "when_idle" }) });
    type(field(), "first line\nsecond line");
    await act(async () => {
      press(field(), { key: "Enter", metaKey: true });
    });
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "first line\nsecond line" }], mode: "when_idle" }]);
    expect(composerDraft(daemon.store, "s").text).toBe("");
  });

  it("sends with Ctrl-Enter outside a Mac", async () => {
    const sent: ClientRequestBody[] = [];
    const daemon = testDaemon({
      state: snapshotState({ sessions: [sessionWith()], messageQueues: {} }),
      request: async (body) => {
        sent.push(body);
        return { type: "queued_message_created", id: null, message: "new" };
      },
    });
    const container = mountHost(<SessionComposer session={sessionWith()} />, { daemon, platform: { kind: "browser", host: WINDOWS_HOST } });
    const field = editorField(container);
    type(field, "hello");
    await act(async () => {
      press(field, { key: "Enter", metaKey: true });
    });
    expect(sent).toEqual([]);
    await act(async () => {
      press(field, { key: "Enter", ctrlKey: true });
    });
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "hello" }], mode: "now" }]);
  });

  it("never sends on a plain Enter, or on a key an input method is composing with, where the send key is Command-Enter", async () => {
    composerSendKey.set("primary_enter");
    const { sent, field } = setUp();
    type(field(), "こんにちは");
    press(field(), { key: "Enter" });
    press(field(), { key: "Enter", metaKey: true, isComposing: true });
    press(field(), { key: "Enter", metaKey: true, keyCode: 229 } as KeyboardEventInit);
    await act(async () => {});
    expect(sent).toEqual([]);
  });

  it("sends on Enter, the default send key, and on Command-Enter too; Shift-Enter and Alt-Enter start no send", async () => {
    const { sent, field, daemon } = setUp({ session: sessionWith({ send_mode: "when_idle" }) });
    type(field(), "hello");
    press(field(), { key: "Enter", shiftKey: true });
    press(field(), { key: "Enter", altKey: true });
    press(field(), { key: "Enter", ctrlKey: true });
    await act(async () => {});
    expect(sent).toEqual([]);
    expect(press(field(), { key: "Enter" }).defaultPrevented).toBe(true);
    await act(async () => {});
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "hello" }], mode: "when_idle" }]);
    expect(composerDraft(daemon.store, "s").text).toBe("");
    type(field(), "again");
    await act(async () => {
      press(field(), { key: "Enter", metaKey: true });
    });
    expect(sent).toHaveLength(2);
  });

  it("does not send on an Enter that confirms an input method's composition, though Enter is the send key", async () => {
    const { sent, field } = setUp();
    type(field(), "こんにちは");
    press(field(), { key: "Enter", isComposing: true });
    press(field(), { key: "Enter", keyCode: 229 } as KeyboardEventInit);
    await act(async () => {});
    expect(sent).toEqual([]);
  });

  it("takes an Enter that cannot send, with nothing written, and inserts no new line", async () => {
    const { sent, field } = setUp();
    expect(press(field(), { key: "Enter" }).defaultPrevented).toBe(true);
    type(field(), "  \n ");
    expect(press(field(), { key: "Enter" }).defaultPrevented).toBe(true);
    await act(async () => {});
    expect(sent).toEqual([]);
  });

  it("names the action by the mode: Send for now, Add to queue otherwise, and offers nothing to send while empty", () => {
    const { button, rerender } = setUp();
    expect(button("Send")?.getAttribute("aria-disabled") ?? (button("Send")?.disabled ? "true" : null)).toBe("true");
    rerender(sessionWith({ send_mode: "manual" }));
    expect(button(format("en", "composer.queue"))).toBeDefined();
  });

  it("sends a lone slash command as a command", async () => {
    const { sent, field, button } = setUp();
    type(field(), "  /compact keep the plan  ");
    await click(button("Send"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "/compact keep the plan" }], command: true, mode: "now" }]);
  });

  it("sends text with a slash on several lines as a message", async () => {
    const { sent, field, button } = setUp();
    type(field(), "/compact\nand more");
    await click(button("Send"));
    expect(sent[0]).toEqual({ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "/compact\nand more" }], mode: "now" });
  });

  it("keeps the text and raises the refusal when the daemon refuses the message", async () => {
    const { field, button, daemon } = setUp({
      reply: (body) => {
        if (body.type === "create_queued_message") throw daemonError("limit_exceeded", { limit: "queued_messages", max: "100" });
        return { type: "ack", id: null };
      },
    });
    type(field(), "keep me");
    await click(button("Send"));
    expect(composerDraft(daemon.store, "s").text).toBe("keep me");
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(format("en", "composer.sendFailedTitle"));
  });

  it("marks the current mode in the menu and sets the session's default from the picked mode", async () => {
    const { sent } = setUp();
    await click(modeButton());
    expect(modeChoices()).toEqual([["Send now", "true"], ["When idle", "false"], ["Manual", "false"]]);
    expect(modeButton().querySelector("svg.lucide-zap")).not.toBeNull();
    expect(modeButton().querySelector("svg.lucide-chevron-down")).not.toBeNull();
    expect(visibleText(modeButton())).toBe("Send now");
    expect(modeItems()[0]!.querySelector("svg.lucide-zap")).not.toBeNull();
    expect(modeItems()[1]!.querySelector("svg.lucide-clock")).not.toBeNull();
    expect(modeItems()[2]!.querySelector("svg.lucide-mouse-pointer-click")).not.toBeNull();
    await pickMode("Manual");
    expect(sent).toEqual([{ type: "set_session_send_mode", session: "s", mode: "manual" }]);
  });
});

describe("SessionComposer state", () => {
  it("keeps each session's draft while the composer is away", () => {
    const { field, daemon, container } = setUp();
    type(field(), "half written");
    container.render(null);
    expect(composerDraft(daemon.store, "s").text).toBe("half written");
    container.render(<SessionComposer session={sessionWith()} />);
    expect(editorValue(editorField(container))).toBe("half written");
  });

  // The Send button's tooltip, shown on keyboard focus.
  const sendTooltip = async (container: HTMLElement) => {
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    });
    await act(async () => {});
    const send = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Send" || b.textContent === "Add to queue")!;
    act(() => send.focus());
    await act(async () => {});
    return document.querySelector('[role="tooltip"]')?.textContent ?? "";
  };

  it("explains on the Send button that sending resumes a session with no process", async () => {
    const { container, field } = setUp({ session: sessionWith({ status: "interrupted" }) });
    type(field(), "wake up");
    expect(container.textContent).not.toContain(format("en", "composer.noProcess"));
    expect(await sendTooltip(container)).toContain(format("en", "composer.noProcess"));
  });

  it("explains on the Send button that the agent waits on the user, and queues what would be sent now", async () => {
    const { container, button, field, sent } = setUp({ session: sessionWith({ status: "waiting_user", send_mode: "now" }) });
    expect(container.textContent).not.toContain("The agent is waiting for your answer");
    expect(button(format("en", "composer.queue"))).toBeDefined();
    type(field(), "my answer");
    expect(await sendTooltip(container)).toContain(format("en", "composer.waitingUser.send"));
    await click(button("Add to queue"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "my answer" }], mode: "when_idle" }]);
  });

  it("keeps a queueing mode as it is while the agent waits on the user", async () => {
    const { button, field, sent } = setUp({ session: sessionWith({ status: "waiting_user", send_mode: "manual" }) });
    type(field(), "later");
    await click(button("Add to queue"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "later" }], mode: "manual" }]);
  });

  it("says a message goes out after the answer only where it is queued When idle", async () => {
    const idle = setUp({ session: sessionWith({ status: "waiting_user", send_mode: "when_idle" }) });
    type(idle.field(), "answer");
    expect(await sendTooltip(idle.container)).toContain(format("en", "composer.waitingUser.send"));
  });

  it("words the wait plainly on the Send button where the message is queued Manual", async () => {
    const { container, field } = setUp({ session: sessionWith({ status: "waiting_user", send_mode: "manual" }) });
    type(field(), "later");
    const tooltip = await sendTooltip(container);
    expect(tooltip).toContain(format("en", "composer.waitingUser"));
    expect(tooltip).not.toContain(format("en", "composer.waitingUser.send"));
  });

  it("shows text appended from elsewhere in the editor on screen, and holds it while none is", () => {
    const { field, daemon, container } = setUp();
    type(field(), "see");
    act(() => appendToComposer(daemon.store, "s", "this"));
    expect(editorValue(field())).toBe("see\nthis");
    container.render(null);
    appendToComposer(daemon.store, "s", "src/app.ts");
    expect(composerDraft(daemon.store, "s").text).toBe("see\nthis\nsrc/app.ts");
  });

  it("names the text area by a label of its own, not by its placeholder", () => {
    const { field } = setUp();
    const labelledBy = field().getAttribute("aria-labelledby");
    const name = field().getAttribute("aria-label") ?? labelledBy?.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
    expect(name).toBe("Message");
    expect(field().querySelector(".cm-placeholder")?.textContent).toBe(format("en", "composer.placeholder"));
  });

  it("puts focus in the text area once the message it sent leaves the button with nothing to send", async () => {
    const { field, button } = setUp();
    type(field(), "hello");
    act(() => button("Send")!.focus());
    await click(button("Send"));
    expect(document.activeElement).toBe(field());
  });

  it("does not hold back a message of many images, nor give the button a reason to wait", () => {
    const images = Array.from({ length: 11 }, (_, i) => ({ id: `i${i}`, name: `${i}.png`, image: true, path: `/p/${i}.png` }));
    const { daemon } = setUp();
    act(() => setComposerDraft(daemon.store, "s", { text: `look ${images.map(({ id }) => tokenMarker({ kind: "attachment", id })).join("")}`, attachments: images }));
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.endsWith("Send"))!;
    expect(send.getAttribute("aria-disabled")).not.toBe("true");
    expect(send.disabled).toBe(false);
    const description = (send.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(description).not.toMatch(/image/i);
  });

  it("leaves the mode to the daemon where the session's is one this client does not know", async () => {
    const { sent, field, button } = setUp({ session: sessionWith({ send_mode: "at_noon" as never }) });
    const trigger = modeButton();
    expect(trigger.querySelector("svg.lucide-sliders-horizontal")).not.toBeNull();
    expect(visibleText(trigger)).toBe(format("en", "composer.mode.label"));
    expect(modeButtonName()).toBe(format("en", "composer.mode.label"));
    await click(trigger);
    expect(modeChoices()).toEqual([["Send now", "false"], ["When idle", "false"], ["Manual", "false"]]);
    press(modeItems()[0]!, { key: "Escape" });
    type(field(), "hello");
    await click(button("Send"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "hello" }] }]);
  });

  it("sends a lone slash command as text to an agent that takes no slash commands", async () => {
    const { sent, field, button, daemon } = setUp();
    act(() => daemon.store.setState((state) => ({ providers: state.providers.map((provider) => ({ ...provider, capabilities: { ...provider.capabilities, slash_commands: false } })) })));
    type(field(), "/compact");
    await click(button("Send"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "/compact" }], mode: "now" }]);
  });
});

describe("SessionComposer queue", () => {
  const queued = queuedMessage({ id: "m1", segments: [{ kind: "text", text: "draft text" }, { kind: "file", path: "/home/u/a.txt" }], mode: "manual" });

  it("shows a secondary queue count button without listing the queued messages", () => {
    const { container } = setUp({ queue: [queuedMessage({ id: "m1", text: "first" }), queuedMessage({ id: "m2", text: "second", mode: "manual" })] });
    expect(composerQueueButton(container)?.classList.contains("button--secondary")).toBe(true);
    expect(container.querySelector("[data-queued]")).toBeNull();
    expect(container.textContent).not.toContain("first");
  });

  it("updates the queue icon's count and name until the last message leaves", () => {
    layOutToolbar({ width: NARROW });
    const queue = Array.from({ length: 100 }, (_, i) => queuedMessage({ id: String(i), text: "queued" }));
    const { container, daemon } = setUp({ queue });
    const trigger = composerQueueButton(container, "100 messages queued", { compact: true })!;
    expect(trigger.querySelector("svg.lucide-message-circle")).not.toBeNull();
    expect(visibleText(trigger)).toBe("");
    const entry = () => container.querySelector("[data-composer-queue]");
    expect(queueCount(container)).toBe("100");
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: queue.slice(0, 1) }));
    expect(composerQueueButton(container, "1 message queued", { compact: true })).toBe(trigger);
    expect(queueCount(container)).toBe("1");
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [] }));
    expect(entry()).toBeNull();
  });

  it("edits a queued message in the editor, its file a chip where it stood, and saves it, bringing the new message back", async () => {
    const { sent, container, field, button, daemon } = setUp({ queue: [queued] });
    type(field(), "my new message");
    startEdit(daemon, queued);
    expect(editorValue(field())).toMatch(/^draft text￹\d+￻$/u);
    expect(container.textContent).toContain("a.txt");
    type(field(), "better text");
    await click(button("Save"));
    expect(sent).toEqual([{ type: "update_queued_message", session: "s", message: "m1", base: { segments: queued.segments, command: false }, segments: [{ kind: "text", text: "better text" }], command: false }]);
    expect(composerDraft(daemon.store, "s").text).toBe("my new message");
  });

  it("saves against the original command and keeps the edit when a conflict arrives before the queue broadcast", async () => {
    const original = queuedMessage({ id: "m1", mode: "manual", text: "/compact", command: true });
    const conflict = daemonError("write_conflict", { fields: "segments,command", versions: "{}" });
    const { sent, field, button, daemon } = setUp({
      queue: [original],
      reply: () => { throw conflict; },
    });
    startEdit(daemon, original);
    type(field(), "mine");
    await click(button("Save"));
    expect(sent).toEqual([{
      type: "update_queued_message", session: "s", message: "m1",
      base: { segments: original.segments, command: true },
      segments: [{ kind: "text", text: "mine" }], command: false,
    }]);
    expect(errorAlerts.getSnapshot()[0]).toMatchObject({ title: t("queue.changeFailedTitle"), message: conflict.message });
    expect(editorValue(field())).toBe("mine");
    expect(composerDraft(daemon.store, "s").editing?.message).toBe("m1");
    expect(daemon.store.getState().messageQueues?.get("s")).toEqual([original]);
  });

  it("leaves a reopened edit of the same message alone when the previous save succeeds", async () => {
    let answer!: (event: Event) => void;
    const { field, daemon, button, sent } = setUp({
      queue: [queued],
      reply: () => new Promise<Event>((resolve) => { answer = resolve; }),
    });
    startEdit(daemon, queued);
    type(field(), "first edit");
    await click(button("Save"));
    await click(button("Cancel"));
    expect(composerDraft(daemon.store, "s").editing).toBeUndefined();
    startEdit(daemon, queued);
    act(() => appendToComposer(daemon.store, "s", "second edit"));
    const reopened = editorValue(field());
    expect(reopened).toContain("second edit");
    await act(async () => answer({ type: "ack", id: null }));
    expect(sent).toHaveLength(1);
    expect(editorValue(field())).toBe(reopened);
    expect(composerDraft(daemon.store, "s").editing?.message).toBe("m1");
  });

  it("keeps an edit as a new message when its queued message leaves the queue", () => {
    const { field, daemon } = setUp({ queue: [queued] });
    startEdit(daemon, queued);
    type(field(), "queued, edited");
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [] }));
    const draft = composerDraft(daemon.store, "s");
    expect(draft.editing).toBeUndefined();
    expect(draft.text).toBe("queued, edited");
  });

  // The queued message as another client or a newer daemon writes it, holding a segment this client cannot read.
  const unreadable = (message: QueuedMessage) => ({ ...message, segments: [...message.segments, { kind: "video", path: "/a.mp4" }] }) as unknown as QueuedMessage;
  const turnUnreadable = (daemon: Daemon, message: QueuedMessage) =>
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [unreadable(message)] }));

  // The wait of a focus move in attended time, after which the kept-edit notice is shown.
  const attendedWait = (ms = AFTER_FOCUS_MOVE_DELAY_MS) => act(() => void vi.advanceTimersByTime(ms));

  it.each([
    ["segments", "/other", true],
    ["command", "/compact", false],
  ] as const)("keeps the edit as a new draft and tells the user when another client changes %s", (_, text, command) => {
    windowAttention()(true);
    fakeTimers();
    const original = queuedMessage({ id: "m1", mode: "when_idle", text: "/compact", command: true });
    const changed = queuedMessage({ id: "m1", mode: "manual", text, command });
    const { field, daemon, sent, notices } = setUp({ queue: [original] });
    type(field(), "set aside");
    startEdit(daemon, original);
    type(field(), "my edit");
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [changed] }));
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS * 2);
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
    expect(composerDraft(daemon.store, "s").editing).toBeUndefined();
    expect(editorValue(field())).toBe("set aside\nmy edit");
    expect(daemon.store.getState().messageQueues?.get("s")).toEqual([changed]);
    expect(sent).toEqual([{ type: "set_queued_message_mode", session: "s", message: "m1", mode: "manual" }]);
  });

  it("returns focus to the editor when a change from another client removes the focused Cancel button", () => {
    fakeTimers();
    const { field, daemon, button } = setUp({ queue: [queued] });
    startEdit(daemon, queued);
    const cancel = button("Cancel")!;
    act(() => cancel.focus());
    expect(document.activeElement).toBe(cancel);
    const changed = queuedMessage({ id: queued.id, text: "changed elsewhere", mode: "manual" });
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [changed] }));
    runOutTimers();
    expect(cancel.isConnected).toBe(false);
    expect(document.activeElement).toBe(field());
  });

  it.each(["before", "after"] as const)("keeps the reopened edit when its earlier save is broadcast %s the reply", async (order) => {
    windowAttention()(true);
    fakeTimers();
    const original = queuedMessage({ id: "m1", text: "original", mode: "when_idle" });
    let answer!: (event: Event) => void;
    const { field, daemon, sent, button, notices } = setUp({
      queue: [original],
      reply: (body) => body.type === "update_queued_message" ? new Promise<Event>((resolve) => { answer = resolve; }) : { type: "ack", id: null },
    });
    const broadcast = (message: QueuedMessage) => act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [message] }));
    const held = queuedMessage({ id: original.id, text: "original", mode: "manual" });
    const saved = queuedMessage({ id: original.id, text: "mine", mode: "manual" });
    startEdit(daemon, original);
    broadcast(held);
    type(field(), "mine");
    await click(button("Save"));
    await click(button("Cancel"));
    startEdit(daemon, held);
    act(() => appendToComposer(daemon.store, "s", "second edit"));
    if (order === "before") broadcast(saved);
    await act(async () => answer({ type: "ack", id: null }));
    if (order === "after") broadcast(saved);
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS * 2);
    expect(notices).toEqual([]);
    expect(composerDraft(daemon.store, "s").editing?.message).toBe(original.id);
    expect(editorValue(field())).toContain("second edit");
    expect(sent).toMatchObject([{ type: "set_queued_message_mode", mode: "manual" }, { type: "update_queued_message" }]);
    await click(button("Cancel"));
    expect(sent.filter((body) => body.type === "set_queued_message_mode").map((body) => body.mode)).toEqual(["manual", "when_idle"]);
    expect(editorValue(field())).toBe("");
  });

  it("uses the stored attachment as the next save's base when a reopened edit beats the first broadcast", async () => {
    const original = queuedMessage({ id: "m1", text: "original", mode: "manual" });
    const upload = { id: "1", name: "report.pdf", image: false, path: "/home/u/.octoboard/run/s/attachments/report.pdf" };
    const content = { segments: [{ kind: "file" as const, path: "/home/u/.octoboard/composer/s/attachments/report-2.pdf" }], command: false };
    let answer!: (event: Event) => void;
    const { field, daemon, sent, button } = setUp({
      queue: [original],
      reply: (body) => {
        if (body.type !== "update_queued_message") return { type: "ack", id: null };
        if (sent.length === 1) return new Promise<Event>((resolve) => { answer = resolve; });
        return { type: "queued_message_updated", id: null, content: { segments: [{ kind: "text", text: "second edit" }], command: false } };
      },
    });
    startEdit(daemon, original);
    act(() => setComposerDraft(daemon.store, "s", {
      ...composerDraft(daemon.store, "s"), text: tokenMarker({ kind: "attachment", id: upload.id }), attachments: [upload],
    }));
    await click(button("Save"));
    await click(button("Cancel"));
    startEdit(daemon, original);
    await act(async () => answer({ type: "queued_message_updated", id: null, content }));
    type(field(), "second edit");
    await click(button("Save"));
    expect(sent).toMatchObject([
      { type: "update_queued_message", base: { segments: original.segments, command: false }, segments: [{ kind: "file", path: upload.path }] },
      { type: "update_queued_message", base: content, segments: [{ kind: "text", text: "second edit" }] },
    ]);
  });

  it("ignores a mode change with equivalent segments and the broadcast of its own pending save", async () => {
    windowAttention()(true);
    fakeTimers();
    let answer!: (event: Event) => void;
    const { field, daemon, sent, button, notices } = setUp({
      queue: [queued],
      reply: () => new Promise<Event>((resolve) => { answer = resolve; }),
    });
    startEdit(daemon, queued);
    type(field(), "my edit");
    const equivalent: QueuedMessage = { ...queued, mode: "when_idle", segments: [{ text: "draft text", kind: "text" }, { path: "/home/u/a.txt", kind: "file" }] };
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [equivalent] }));
    expect(composerDraft(daemon.store, "s").editing?.message).toBe(queued.id);
    await click(button("Save"));
    expect(sent).toMatchObject([{ type: "update_queued_message", base: { segments: queued.segments, command: false } }]);
    const saved = queuedMessage({ id: queued.id, text: "my edit", mode: "when_idle" });
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [saved] }));
    expect(composerDraft(daemon.store, "s").editing?.message).toBe(queued.id);
    await act(async () => answer({ type: "ack", id: null }));
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS * 2);
    expect(notices).toEqual([]);
    expect(composerDraft(daemon.store, "s").editing).toBeUndefined();
    expect(editorValue(field())).toBe("");
  });

  it("keeps an edit as a new message when its queued message comes to hold a segment this client cannot read, and says so in a toast alone", () => {
    windowAttention()(true);
    fakeTimers();
    const { field, daemon, notices, container } = setUp({ queue: [queued] });
    startEdit(daemon, queued);
    type(field(), "queued, edited");
    turnUnreadable(daemon, queued);
    const draft = composerDraft(daemon.store, "s");
    expect(draft.editing).toBeUndefined();
    expect(draft.text).toBe("queued, edited");
    expect(notices).toEqual([]);
    attendedWait();
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
    act(() => runOutTimers());
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
    expect(container.textContent).not.toContain(t("composer.editKeptAsNew"));
  });

  it("holds that notice while the window is not attended, and shows it once after the wait of a focus move on coming back", () => {
    const attend = windowAttention();
    fakeTimers();
    const { daemon, notices } = setUp({ queue: [queued] });
    startEdit(daemon, queued);
    attend(false);
    turnUnreadable(daemon, queued);
    expect(composerDraft(daemon.store, "s").editing).toBeUndefined();
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS * 2);
    expect(notices).toEqual([]);
    attend(true);
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS - 100);
    expect(notices).toEqual([]);
    // Leaving again before the wait is out cancels it, and the next return starts it over.
    attend(false);
    attend(true);
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS - 100);
    expect(notices).toEqual([]);
    attendedWait(100);
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
    attend(false);
    attend(true);
    attendedWait();
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
  });

  it("tells it only from that session's composer, after a switch away and back", () => {
    const attend = windowAttention();
    fakeTimers();
    const other = sessionOf("t", "c", "p", "Other", "idle");
    const { daemon, notices, rerender } = setUp({ queue: [queued], others: [other] });
    startEdit(daemon, queued);
    attend(false);
    turnUnreadable(daemon, queued);
    rerender(other);
    attend(true);
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS * 2);
    expect(notices).toEqual([]);
    rerender(sessionWith());
    attendedWait();
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
  });

  it("keeps it for when the composer comes back, where it went before the notice was due", () => {
    const attend = windowAttention();
    fakeTimers();
    const { daemon, notices, rerender, unmount } = setUp({ queue: [queued] });
    startEdit(daemon, queued);
    attend(false);
    turnUnreadable(daemon, queued);
    unmount();
    attend(true);
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS * 2);
    expect(notices).toEqual([]);
    rerender(sessionWith());
    attendedWait();
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
  });

  it("still tells it once where another queued message is edited before the notice is due", () => {
    const attend = windowAttention();
    fakeTimers();
    const second = queuedMessage({ id: "m2", text: "second", mode: "manual" });
    const { daemon, notices } = setUp({ queue: [queued, second] });
    startEdit(daemon, queued);
    attend(false);
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [unreadable(queued), second] }));
    attend(true);
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS - 100);
    startEdit(daemon, second);
    expect(composerDraft(daemon.store, "s").editing?.message).toBe("m2");
    attendedWait(100);
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
    attendedWait(AFTER_FOCUS_MOVE_DELAY_MS * 2);
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
  });

  it("tells it where the kept edit's editor had been emptied, leaving no draft", () => {
    windowAttention()(true);
    fakeTimers();
    const plain = queuedMessage({ id: "m1", text: "q", mode: "manual" });
    const { field, daemon, notices } = setUp({ queue: [plain] });
    startEdit(daemon, plain);
    type(field(), "");
    turnUnreadable(daemon, plain);
    const draft = composerDraft(daemon.store, "s");
    expect(draft.editing).toBeUndefined();
    expect(draft.text).toBe("");
    attendedWait();
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
  });

  it("ends the edit, keeping its text, when a save is refused for a message that came to hold such a segment", async () => {
    windowAttention()(true);
    fakeTimers();
    let refuse: (error: unknown) => void = () => {};
    const { field, daemon, button, notices } = setUp({
      queue: [queued],
      reply: (body) => body.type === "update_queued_message" ? new Promise<Event>((_, reject) => { refuse = reject; }) : { type: "ack", id: null },
    });
    startEdit(daemon, queued);
    type(field(), "better text");
    await click(button("Save"));
    turnUnreadable(daemon, queued);
    await act(async () => refuse(daemonError("queued_message_not_found", { session: "s", message: "m1" })));
    const draft = composerDraft(daemon.store, "s");
    expect(draft.editing).toBeUndefined();
    expect(draft.text).toBe("better text");
    attendedWait();
    expect(notices).toEqual([t("composer.editKeptAsNew")]);
  });

  it("says nothing when the edited message only leaves the queue", () => {
    const { daemon, notices } = setUp({ queue: [queued] });
    startEdit(daemon, queued);
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [] }));
    expect(notices).toEqual([]);
  });

  it("puts back the When idle the edit held back when the message comes to hold a segment this client cannot read", () => {
    const idle = queuedMessage({ id: "m1", text: "q", mode: "when_idle" });
    const { daemon, sent } = setUp({ queue: [idle] });
    startEdit(daemon, idle);
    sent.length = 0;
    act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages: [{ ...unreadable(idle), mode: "manual" }] }));
    expect(sent).toMatchObject([{ type: "set_queued_message_mode", session: "s", message: "m1", mode: "when_idle" }]);
  });

  it("takes out what a save sent when the message comes to hold such a segment while the save is out, keeping nothing twice", async () => {
    let answer: (event: Event) => void = () => {};
    const { field, daemon, button, notices } = setUp({
      queue: [queued],
      reply: (body) => body.type === "update_queued_message" ? new Promise<Event>((resolve) => { answer = resolve; }) : { type: "ack", id: null },
    });
    type(field(), "my new message");
    startEdit(daemon, queued);
    type(field(), "better text");
    await click(button("Save"));
    turnUnreadable(daemon, queued);
    expect(composerDraft(daemon.store, "s").editing).toBeDefined();
    await act(async () => answer({ type: "ack", id: null }));
    const draft = composerDraft(daemon.store, "s");
    expect(draft.editing).toBeUndefined();
    expect(draft.text).toBe("my new message");
    expect(notices).toEqual([]);
  });
});

describe("SessionComposer toolbar labels", () => {
  const two = [queuedMessage({ id: "m1", text: "first" }), queuedMessage({ id: "m2", text: "second" })];
  type Mounted = ReturnType<typeof setUp>;
  const controls = ({ button, container }: Mounted, queued = "2 messages queued", compact = false) => ({
    attach: button("Attach files")!,
    queue: composerQueueButton(container, queued, { compact })!,
    mode: modeButton(),
    send: button("Send")!,
  });

  it("shows every button's text while the row has room, and turns the icon buttons into icons together where it has not", () => {
    const layout = layOutToolbar();
    const mounted = setUp({ queue: two });
    const before = controls(mounted);
    const { attach, queue, mode, send } = before;
    const shown = () => [attach, queue, mode, send].map(visibleText);
    expect(shown()).toEqual(["Attach files", "Queued messages", "Send now", "Send"]);
    expect(queueCount(mounted.container)).toBe("2");
    expect(modeButtonName()).toBe("Send now When to send");
    layout.resize(NARROW);
    expect(shown()).toEqual(["", "", "", "Send"]);
    expect(queueCount(mounted.container)).toBe("2");
    expect(modeButtonName()).toBe("Send now When to send");
    // The compact queue button does not hold its label at all.
    expect(queue.textContent).not.toContain("Queued messages");
    // The same buttons, the queue button under the state alone.
    const after = controls(mounted, "2 messages queued", true);
    expect(after.attach).toBe(attach);
    expect(after.queue).toBe(queue);
    expect(after.mode).toBe(mode);
    expect(after.send).toBe(send);
    expect(before.mode.querySelector("svg.lucide-zap")).not.toBeNull();
    expect(before.mode.querySelector("svg.lucide-chevron-down")).not.toBeNull();
  });

  // The tooltip shown on keyboard focus of `element`, or "" where it has none.
  const tooltipOf = async (element: HTMLElement) => {
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
    await act(async () => element.focus());
    const text = openTooltip()?.textContent ?? "";
    closeOpenTooltip();
    act(() => element.blur());
    return text;
  };

  it.each([
    ["labelled", WIDE, ["", "", "When to send"]],
    ["compact", NARROW, ["Attach files", "2 messages queued, 1 not delivered", "Send now"]],
  ] as const)("says on a tooltip only what a %s button does not show", async (_, width, expected) => {
    fakeTimers();
    layOutToolbar({ width });
    const failure = { kind: "not_delivered" as const, code: "message_not_taken", params: {}, message: "Not taken." };
    const mounted = setUp({ queue: [queuedMessage({ id: "m1", text: "first", failure }), two[1]!] });
    const { attach, queue, mode } = controls(mounted, "2 messages queued, 1 not delivered", width === NARROW);
    expect([await tooltipOf(attach), await tooltipOf(queue), await tooltipOf(mode)]).toEqual(expected);
  });

  it.each([
    ["labelled", WIDE, "When to send", ""],
    ["compact", NARROW, "", "When to send"],
  ] as const)("says what a mode this client does not know is for once, on a %s button", async (_, width, text, tooltip) => {
    fakeTimers();
    layOutToolbar({ width });
    setUp({ session: sessionWith({ send_mode: "at_noon" as never }) });
    expect(visibleText(modeButton())).toBe(text);
    expect(modeButtonName()).toBe(format("en", "composer.mode.label"));
    expect(await tooltipOf(modeButton())).toBe(tooltip);
  });

  it("brings the labels back at the same width once the queue leaves a row that then has room", () => {
    const layout = layOutToolbar();
    const { button, daemon } = setUp({ queue: two });
    const queue = (messages: QueuedMessage[]) => act(() => applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages }));
    queue([]);
    const without = layout.contentWidth();
    queue(two);
    layout.resize(without + 8);
    expect(visibleText(button("Attach files")!)).toBe("");
    queue([]);
    expect(visibleText(button("Attach files")!)).toBe("Attach files");
  });

  it("keeps the queue list open as the row turns compact and back", async () => {
    const layout = layOutToolbar();
    const { container } = setUp({ queue: two });
    const trigger = composerQueueButton(container)!;
    await click(trigger);
    const listed = () => document.body.querySelectorAll("[data-queued]").length;
    expect(listed()).toBe(2);
    for (const width of [NARROW, WIDE]) {
      layout.resize(width);
      expect(composerQueueButton(container, "2 messages queued", { compact: width === NARROW })).toBe(trigger);
      expect(listed()).toBe(2);
    }
  });
});

describe("SessionComposer editor height", () => {
  const handle = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="separator"]')!;
  const key = press;

  it("shows a handle on its top edge, named, holding the editor's height and bounds", () => {
    const { container, field } = setUp();
    const separator = handle(container);
    expect(separator.getAttribute("aria-orientation")).toBe("horizontal");
    expect(separator.getAttribute("aria-label")).toBe(format("en", "composer.resize"));
    expect(separator.getAttribute("aria-valuenow")).toBe(String(COMPOSER_DEFAULT_HEIGHT));
    expect(separator.getAttribute("aria-valuemin")).toBe(String(COMPOSER_MIN_HEIGHT));
    expect(Number(separator.getAttribute("aria-valuemax"))).toBe(Math.floor(window.innerHeight / 2));
    expect(field().closest<HTMLElement>(".composer-editor")!.style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT}px`);
  });

  it("keeps the height the user chose rather than growing with its text", () => {
    const { field } = setUp();
    const frame = field().closest<HTMLElement>(".composer-editor")!;
    expect(frame.style.minHeight).toBe("");
    expect(frame.style.maxHeight).toBe("");
    expect(frame.hasAttribute("data-grow")).toBe(false);
  });

  it("grows the editor with Up, shrinks it with Down, and goes to the bounds with Home and End", () => {
    const { container, field } = setUp();
    const separator = handle(container);
    key(separator, { key: "ArrowUp" });
    expect(field().closest<HTMLElement>(".composer-editor")!.style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT + 16}px`);
    key(separator, { key: "ArrowUp", shiftKey: true });
    expect(field().closest<HTMLElement>(".composer-editor")!.style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT + 16 + 64}px`);
    key(separator, { key: "ArrowDown" });
    expect(field().closest<HTMLElement>(".composer-editor")!.style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT + 64}px`);
    key(separator, { key: "Home" });
    expect(field().closest<HTMLElement>(".composer-editor")!.style.height).toBe(`${COMPOSER_MIN_HEIGHT}px`);
    key(separator, { key: "End" });
    expect(field().closest<HTMLElement>(".composer-editor")!.style.height).toBe(`${Math.floor(window.innerHeight / 2)}px`);
  });

  it("returns to three lines on a double-click", () => {
    const { container, field } = setUp();
    key(handle(container), { key: "ArrowUp" });
    act(() => {
      handle(container).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(field().closest<HTMLElement>(".composer-editor")!.style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT}px`);
  });
});

describe("SessionComposer sending by mode", () => {
  it.each(["now", "when_idle", "manual"] as const)("sends in the session's default mode, %s, with the message as it is", async (mode) => {
    const { sent, field, button } = setUp({ session: sessionWith({ send_mode: mode }) });
    type(field(), "do it");
    await click(button(mode === "now" ? "Send" : "Add to queue"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "do it" }], mode }]);
  });

  it("puts the mode menu button right before the send button, leaving Attach alone at the start", () => {
    const { button } = setUp();
    const mode = modeButton();
    const attach = button("Attach files")!;
    const send = button("Send")!;
    const after = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(attach, mode)).toBe(true);
    expect(after(mode, send)).toBe(true);
    // The trailing group holds the mode and send buttons, and not the Attach button.
    const group = send.parentElement!;
    expect(group.contains(mode)).toBe(true);
    expect(group.contains(attach)).toBe(false);
    expect(attach.classList.contains("button--tertiary")).toBe(true);
    expect(mode.classList.contains("button--tertiary")).toBe(true);
  });

  it("shows the session's default mode on its menu button", () => {
    const { rerender } = setUp({ session: sessionWith({ send_mode: "manual" }) });
    expect(modeButtonName()).toBe("Manual When to send");
    rerender(sessionWith({ send_mode: "when_idle" }));
    expect(modeButtonName()).toBe("When idle When to send");
  });

  it("sends once where the shortcut is pressed again while the message is still out", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { sent, field, daemon } = setUp({
      reply: async (body) => {
        if (body.type === "create_queued_message") {
          await gate;
          return { type: "queued_message_created", id: null, message: "new" };
        }
        return { type: "ack", id: null };
      },
    });
    type(field(), "once");
    await act(async () => {
      press(field(), { key: "Enter", metaKey: true });
    });
    await act(async () => {
      press(field(), { key: "Enter", metaKey: true });
    });
    await act(async () => release());
    expect(sent.filter((body) => body.type === "create_queued_message")).toHaveLength(1);
    expect(composerDraft(daemon.store, "s").text).toBe("");
  });

  it.each(["Send", "Save"] as const)("keeps %s pending across session switches without blocking the other session", async (action) => {
    const first = sessionWith();
    const second = sessionOf("t", "c", "p", "Other", "idle");
    const message = queuedMessage({ id: "m1", text: "original", mode: "manual" });
    let answer!: (event: Event) => void;
    const { sent, field, daemon, button, container } = setUp({
      session: first, others: [second], queue: [message],
      reply: (body) => body.type === "create_queued_message" && body.session === "t"
        ? { type: "queued_message_created", id: null, message: "other" }
        : new Promise<Event>((resolve) => { answer = resolve; }),
    });
    if (action === "Save") startEdit(daemon, message);
    type(field(), "once");
    await click(button(action));
    expect(sent).toHaveLength(1);
    container.render(<SessionComposer key={second.id} session={second} />);
    type(field(), "independent");
    await click(button("Send"));
    expect(editorValue(field())).toBe("");
    act(() => appendToComposer(daemon.store, "s", "added while away"));
    container.render(<SessionComposer key={first.id} session={first} />);
    expect(editorValue(field())).toBe("once\nadded while away");
    press(field(), { key: "Enter", metaKey: true });
    expect(button(action)).toBeDefined();
    await click(button(action));
    expect(sent).toMatchObject([
      { type: action === "Save" ? "update_queued_message" : "create_queued_message", session: "s", segments: [{ kind: "text", text: "once" }] },
      { type: "create_queued_message", session: "t", segments: [{ kind: "text", text: "independent" }] },
    ]);
    await act(async () => answer(action === "Save" ? { type: "ack", id: null } : { type: "queued_message_created", id: null, message: "new" }));
    expect(editorValue(field())).toBe("added while away");
    expect(composerDraft(daemon.store, "s").editing).toBeUndefined();
  });

  it("allows a retry after a send fails while its composer is away", async () => {
    let refuse!: (error: unknown) => void;
    const { field, sent, button, unmount, rerender } = setUp({
      reply: () => sent.length === 1
        ? new Promise<Event>((_, reject) => { refuse = reject; })
        : { type: "queued_message_created", id: null, message: "new" },
    });
    type(field(), "retry me");
    await click(button("Send"));
    unmount();
    await act(async () => refuse(daemonError("limit_exceeded", { limit: "queued_messages", max: "100" })));
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("composer.sendFailedTitle"));
    acknowledgeAllAlerts();
    rerender(sessionWith());
    expect(editorValue(field())).toBe("retry me");
    await click(button("Send"));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(editorValue(field())).toBe("");
  });

  it("sends nothing for blank text", async () => {
    const { sent, field } = setUp();
    type(field(), "  \n ");
    await act(async () => {
      press(field(), { key: "Enter", metaKey: true });
    });
    expect(sent).toEqual([]);
  });

  it("saves an edit that is now a lone slash command as a command, and ends the edit", async () => {
    const { sent, field, button, daemon } = setUp({ queue: [queuedMessage({ id: "m1", text: "plain", mode: "manual" })] });
    startEdit(daemon, daemon.store.getState().messageQueues!.get("s")![0]!);
    type(field(), "/compact");
    await click(button("Save"));
    expect(sent).toEqual([{ type: "update_queued_message", session: "s", message: "m1", base: { segments: [{ kind: "text", text: "plain" }], command: false }, segments: [{ kind: "text", text: "/compact" }], command: true }]);
    expect(composerDraft(daemon.store, "s").editing).toBeUndefined();
  });

  it("puts focus in the text area once a saved edit leaves the button with nothing to send", async () => {
    const { field, button, daemon } = setUp({ queue: [queuedMessage({ id: "m1", text: "queued", mode: "manual" })] });
    startEdit(daemon, daemon.store.getState().messageQueues!.get("s")![0]!);
    type(field(), "queued, changed");
    act(() => button("Save")!.focus());
    await click(button("Save"));
    expect(composerDraft(daemon.store, "s").editing).toBeUndefined();
    expect(document.activeElement).toBe(field());
  });

  it("words the refusal of a message sent with the shortcut in the language the window has now, not the one it had when it opened", async () => {
    setLanguage("de");
    const { field, rerender } = setUp({
      reply: (body) => {
        if (body.type === "create_queued_message") throw daemonError("limit_exceeded", { limit: "queued_messages", max: "100" });
        return { type: "ack", id: null };
      },
    });
    setLanguage("en");
    rerender(sessionWith());
    type(field(), "hello");
    await act(async () => {
      press(field(), { key: "Enter", metaKey: true });
    });
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(format("en", "composer.sendFailedTitle"));
  });

  it("cancels an edit with the new message that was being written brought back", async () => {
    const { field, button, daemon } = setUp({ queue: [queuedMessage({ id: "m1", text: "queued" })] });
    type(field(), "my new message");
    startEdit(daemon, daemon.store.getState().messageQueues!.get("s")![0]!);
    expect(editorValue(field())).toBe("queued");
    act(() => button("Cancel")!.focus());
    await click(button("Cancel"));
    expect(editorValue(field())).toBe("my new message");
    // The button went with the edit: focus is in the text area, not on the page.
    expect(document.activeElement).toBe(field());
    expect(composerDraft(daemon.store, "s").editing).toBeUndefined();
  });
});

describe("SessionComposer mode while editing a queued message", () => {
  const modes = (sent: ClientRequestBody[]) => sent.filter((body) => body.type === "set_queued_message_mode" || body.type === "set_session_send_mode");
  const queuedIn = (daemon: Daemon) => daemon.store.getState().messageQueues!.get("s")![0]!;

  it("offers only When idle and Manual while a message is edited, though the session's default is Send now", async () => {
    const { daemon } = setUp({ session: sessionWith({ send_mode: "now" }), queue: [queuedMessage({ id: "m1", text: "q", mode: "manual" })] });
    expect(modeButtonName()).toBe("Send now When to send");
    startEdit(daemon, queuedIn(daemon));
    await click(modeButton());
    expect(modeChoices()).toEqual([["When idle", "false"], ["Manual", "true"]]);
  });

  it.each([
    ["when_idle", "When idle", "clock"],
    ["manual", "Manual", "mouse-pointer-click"],
  ] as const)("shows the edited message's own mode, %s, rather than the session's default", (mode, name, icon) => {
    const { daemon } = setUp({ session: sessionWith({ send_mode: "now" }), queue: [queuedMessage({ id: "m1", text: "q", mode })] });
    startEdit(daemon, queuedIn(daemon));
    expect(modeButtonName()).toBe(`${name} When to send`);
    expect(modeButton().querySelector(`svg.lucide-${icon}`)).not.toBeNull();
  });

  it("goes back to the session's default mode once the edit ends", () => {
    const { daemon, button } = setUp({ session: sessionWith({ send_mode: "now" }), queue: [queuedMessage({ id: "m1", text: "q", mode: "manual" })] });
    startEdit(daemon, queuedIn(daemon));
    expect(modeButtonName()).toBe("Manual When to send");
    act(() => button("Cancel")!.click());
    expect(modeButtonName()).toBe("Send now When to send");
  });

  it("sends nothing and leaves the session's default alone when a mode is picked, applying it on Save", async () => {
    const { sent, daemon, button, field } = setUp({ queue: [queuedMessage({ id: "m1", text: "q", mode: "manual" })] });
    startEdit(daemon, queuedIn(daemon));
    sent.length = 0;
    await click(modeButton());
    await pickMode("When idle");
    expect(sent).toEqual([]);
    expect(modeButtonName()).toBe("When idle When to send");
    type(field(), "q changed");
    await click(button("Save"));
    expect(sent).toEqual([
      { type: "update_queued_message", session: "s", message: "m1", base: { segments: [{ kind: "text", text: "q" }], command: false }, segments: [{ kind: "text", text: "q changed" }], command: false },
      { type: "set_queued_message_mode", session: "s", message: "m1", mode: "when_idle", base: { segments: [{ kind: "text", text: "q changed" }], command: false } },
    ]);
  });

  it("applies the picked mode on Cancel as well", async () => {
    const { sent, daemon, button } = setUp({ queue: [queuedMessage({ id: "m1", text: "q", mode: "manual" })] });
    startEdit(daemon, queuedIn(daemon));
    sent.length = 0;
    await click(modeButton());
    await pickMode("When idle");
    await click(button("Cancel"));
    expect(modes(sent)).toEqual([{ type: "set_queued_message_mode", session: "s", message: "m1", mode: "when_idle", base: { segments: [{ kind: "text", text: "q" }], command: false } }]);
  });

  it("leaves a when-idle message as Manual once the edit ends where Manual was picked during it", async () => {
    const { sent, daemon, button } = setUp({ queue: [queuedMessage({ id: "m1", text: "q", mode: "when_idle" })] });
    startEdit(daemon, queuedIn(daemon));
    await click(modeButton());
    await pickMode("Manual");
    sent.length = 0;
    await click(button("Cancel"));
    expect(modes(sent)).toEqual([]);
  });
});

describe("SessionComposer drafts", () => {
  it("keeps each session's own draft while the window moves between sessions", () => {
    const first = sessionWith();
    const second = sessionOf("t", "c", "p", "Other", "idle");
    const daemon = testDaemon({ state: snapshotState({ sessions: [first, second], messageQueues: {} }) });
    const render = (session: Session) => <SessionComposer key={session.id} session={session} />;
    const container = mountHost(render(first), { daemon, platform: MAC });
    const field = () => editorField(container);
    type(field(), "for the first");
    container.render(render(second));
    expect(editorValue(field())).toBe("");
    type(field(), "for the second");
    container.render(render(first));
    expect(editorValue(field())).toBe("for the first");
    container.render(render(second));
    expect(editorValue(field())).toBe("for the second");
  });

  it("keeps the draft where the composer is turned off and on again", () => {
    const { daemon, field, container } = setUp();
    type(field(), "survives");
    act(() => sessionComposerEnabled.set(false));
    container.render(null);
    act(() => sessionComposerEnabled.set(true));
    container.render(<SessionComposer session={sessionWith()} />);
    expect(editorValue(editorField(container))).toBe("survives");
    expect(composerDraft(daemon.store, "s").text).toBe("survives");
  });
});

describe("whether the composer shows", () => {
  function Probe({ session }: { session: Session | undefined }) {
    return <span data-shown={String(useComposerShown(session))} />;
  }
  function shown(session: Session | undefined, { queue = true }: { queue?: boolean } = {}) {
    const daemon = testDaemon({ state: snapshotState({ sessions: session ? [session] : [], messageQueues: queue ? {} : null }) });
    return mountHost(<Probe session={session} />, { daemon }).querySelector("span")!.getAttribute("data-shown");
  }

  it("is off until the switch is turned on, for any session", () => {
    sessionComposerEnabled.set(false);
    expect(shown(sessionWith())).toBe("false");
  });

  it("is on for a live session and for one with no process", () => {
    expect(shown(sessionWith())).toBe("true");
    expect(shown(sessionWith({ status: "interrupted" }))).toBe("true");
  });

  it("is off for an archived session, with no session, and for a daemon that keeps no queue", () => {
    expect(shown(sessionWith({ status: "archived" }))).toBe("false");
    expect(shown(undefined)).toBe("false");
    expect(shown(sessionWith(), { queue: false })).toBe("false");
  });

  it("follows the switch while mounted", () => {
    const session = sessionWith();
    const daemon = testDaemon({ state: snapshotState({ sessions: [session], messageQueues: {} }) });
    const container = mountHost(<Probe session={session} />, { daemon });
    expect(container.querySelector("span")!.getAttribute("data-shown")).toBe("true");
    act(() => sessionComposerEnabled.set(false));
    expect(container.querySelector("span")!.getAttribute("data-shown")).toBe("false");
  });
});

describe("the waiting-for-you announcement", () => {
  const spoken = (container: HTMLElement) => [...container.querySelectorAll('[role="status"]')].map((region) => region.textContent).join("");
  const wait = () => act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS + 500));

  function announcing(status: Session["status"], exposed = true) {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    windowAttention()(true);
    fakeTimers();
    const daemon = testDaemon({ state: snapshotState({ sessions: [sessionWith({ status })], messageQueues: {} }) });
    const render = (current: Session, shown = exposed) => <SessionComposer session={current} exposed={shown} />;
    const container = mountHost(render(sessionWith({ status })), { daemon, platform: MAC });
    return { container, rerender: (current: Session, shown?: boolean) => container.render(render(current, shown)) };
  }

  it("sits in a live announcer, which a modal's hiding of the page leaves exposed", () => {
    const { container } = announcing("working");
    expect(container.querySelector('[role="status"]')!.closest("[data-live-announcer=true]")).not.toBeNull();
  });

  it("says nothing of a session opened already waiting", () => {
    const { container } = announcing("waiting_user");
    wait();
    expect(spoken(container)).toBe("");
  });

  it("says the agent turning to wait under the open composer, once an attended wait has passed", () => {
    const { container, rerender } = announcing("working");
    rerender(sessionWith({ status: "waiting_user" }));
    expect(spoken(container)).toBe("");
    wait();
    expect(spoken(container)).toBe(format("en", "composer.waitingUser"));
  });

  it("holds it while the composer is out of reach, and says it once it is exposed", () => {
    const { container, rerender } = announcing("working", false);
    rerender(sessionWith({ status: "waiting_user" }), false);
    wait();
    expect(spoken(container)).toBe("");
    rerender(sessionWith({ status: "waiting_user" }), true);
    wait();
    expect(spoken(container)).toBe(format("en", "composer.waitingUser"));
  });
});
