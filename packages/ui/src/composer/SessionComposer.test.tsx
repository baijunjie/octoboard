// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { queuedMessage, sessionOf, snapshotState } from "../fixtures/builders";
import type { ClientRequestBody, Event, QueuedMessage, Session } from "../protocol";
import { applyDaemonEvent, type Daemon } from "../store";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { click, pickerNamed, type } from "../test/dom";
import { MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { editQueuedMessage } from "./composerActions";
import { appendToComposer, composerDraft, setComposerDraft } from "./composerDrafts";
import { composerSendKey, sessionComposerEnabled } from "./composerSetting";
import { COMPOSER_DEFAULT_HEIGHT, COMPOSER_MIN_HEIGHT, resetComposerHeight } from "./composerHeight";
import { SessionComposer, useComposerShown } from "./SessionComposer";
import { daemonError } from "../test/daemonError";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { windowAttention } from "../components/announce/windowTestSupport";
import { fakeTimers } from "../test/clock";
import { format } from "../i18n/catalog";
import { setLanguage, t } from "../i18n/language";

const MAC = { kind: "browser" as const, host: MAC_HOST };
const modeButton = () => pickerNamed("When to send");
const modeButtonName = () => (modeButton().getAttribute("aria-labelledby") ?? "").split(/\s+/)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const modeItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
const pickMode = (name: string) => click(modeItems().find((item) => item.textContent === name));
const modeChoices = () => modeItems().map((item) => [item.textContent, item.getAttribute("aria-checked")]);

function sessionWith(extra: Partial<Session> = {}): Session {
  return sessionOf("s", "c", "p", "Work", "idle", extra);
}

function setUp({ session = sessionWith(), queue = [], reply }: { session?: Session; queue?: QueuedMessage[]; reply?: (body: ClientRequestBody) => Event | Promise<Event> } = {}) {
  const sent: ClientRequestBody[] = [];
  const daemon: Daemon = testDaemon({
    state: snapshotState({ sessions: [session], messageQueues: { s: queue } }),
    request: async (body) => {
      sent.push(body);
      if (reply) return reply(body);
      if (body.type === "create_queued_message") return { type: "queued_message_created", id: null, message: "new" };
      return { type: "ack", id: null };
    },
  });
  const render = (current: Session) => <SessionComposer session={current} />;
  const container = mountHost(render(session), { daemon, platform: MAC });
  const field = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
  const button = (name: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
  return { daemon, sent, container, field, button, rerender: (current: Session) => container.render(render(current)) };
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
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "first line\nsecond line", mode: "when_idle" }]);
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
    const field = container.querySelector<HTMLTextAreaElement>("textarea")!;
    type(field, "hello");
    await act(async () => {
      press(field, { key: "Enter", metaKey: true });
    });
    expect(sent).toEqual([]);
    await act(async () => {
      press(field, { key: "Enter", ctrlKey: true });
    });
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "hello", mode: "now" }]);
  });

  it("never sends on a plain Enter, or on a key an input method is composing with, where the send key is Command-Enter", async () => {
    composerSendKey.set("primary_enter");
    const { sent, field } = setUp();
    type(field(), "こんにちは");
    expect(press(field(), { key: "Enter" }).defaultPrevented).toBe(false);
    expect(press(field(), { key: "Enter", metaKey: true, isComposing: true }).defaultPrevented).toBe(false);
    expect(press(field(), { key: "Enter", metaKey: true, keyCode: 229 } as KeyboardEventInit).defaultPrevented).toBe(false);
    await act(async () => {});
    expect(sent).toEqual([]);
  });

  it("sends on Enter, the default send key, and on Command-Enter too; Shift-Enter and Alt-Enter start no send", async () => {
    const { sent, field, daemon } = setUp({ session: sessionWith({ send_mode: "when_idle" }) });
    type(field(), "hello");
    expect(press(field(), { key: "Enter", shiftKey: true }).defaultPrevented).toBe(false);
    expect(press(field(), { key: "Enter", altKey: true }).defaultPrevented).toBe(false);
    expect(press(field(), { key: "Enter", ctrlKey: true }).defaultPrevented).toBe(false);
    await act(async () => {});
    expect(sent).toEqual([]);
    expect(press(field(), { key: "Enter" }).defaultPrevented).toBe(true);
    await act(async () => {});
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "hello", mode: "when_idle" }]);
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
    expect(press(field(), { key: "Enter", isComposing: true }).defaultPrevented).toBe(false);
    expect(press(field(), { key: "Enter", keyCode: 229 } as KeyboardEventInit).defaultPrevented).toBe(false);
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
    expect(button("Add to queue")).toBeDefined();
  });

  it("sends a lone slash command as a command", async () => {
    const { sent, field, button } = setUp();
    type(field(), "  /compact keep the plan  ");
    await click(button("Send"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "/compact keep the plan", command: true, mode: "now" }]);
  });

  it("sends text with a slash on several lines as a message", async () => {
    const { sent, field, button } = setUp();
    type(field(), "/compact\nand more");
    await click(button("Send"));
    expect(sent[0]).toEqual({ type: "create_queued_message", session: "s", text: "/compact\nand more", mode: "now" });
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
    expect(errorAlerts.getSnapshot()[0]?.title).toBe("Could not send the message");
  });

  it("marks the current mode in the menu and sets the session's default from the picked mode", async () => {
    const { sent } = setUp();
    await click(modeButton());
    expect(modeChoices()).toEqual([["Send now", "true"], ["When idle", "false"], ["Manual", "false"]]);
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
    expect(container.querySelector("textarea")!.value).toBe("half written");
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
    expect(container.textContent).not.toContain("The session is not running.");
    expect(await sendTooltip(container)).toContain("The session is not running.");
  });

  it("explains on the Send button that the agent waits on the user, and queues what would be sent now", async () => {
    const { container, button, field, sent } = setUp({ session: sessionWith({ status: "waiting_user", send_mode: "now" }) });
    expect(container.textContent).not.toContain("The agent is waiting for your answer");
    expect(button("Add to queue")).toBeDefined();
    type(field(), "my answer");
    expect(await sendTooltip(container)).toContain("The message goes out after you answer.");
    await click(button("Add to queue"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "my answer", mode: "when_idle" }]);
  });

  it("keeps a queueing mode as it is while the agent waits on the user", async () => {
    const { button, field, sent } = setUp({ session: sessionWith({ status: "waiting_user", send_mode: "manual" }) });
    type(field(), "later");
    await click(button("Add to queue"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "later", mode: "manual" }]);
  });

  it("says a message goes out after the answer only where it is queued When idle", async () => {
    const idle = setUp({ session: sessionWith({ status: "waiting_user", send_mode: "when_idle" }) });
    type(idle.field(), "answer");
    expect(await sendTooltip(idle.container)).toContain("The message goes out after you answer.");
  });

  it("words the wait plainly on the Send button where the message is queued Manual", async () => {
    const { container, field } = setUp({ session: sessionWith({ status: "waiting_user", send_mode: "manual" }) });
    type(field(), "later");
    const tooltip = await sendTooltip(container);
    expect(tooltip).toContain("The agent is waiting for your answer in the conversation view.");
    expect(tooltip).not.toContain("goes out after you answer");
  });

  it("shows text appended from elsewhere in the editor on screen, and holds it while none is", () => {
    const { field, daemon, container } = setUp();
    type(field(), "see");
    act(() => appendToComposer(daemon.store, "s", "this"));
    expect(field().value).toBe("see\nthis");
    container.render(null);
    appendToComposer(daemon.store, "s", "src/app.ts");
    expect(composerDraft(daemon.store, "s").text).toBe("see\nthis\nsrc/app.ts");
  });

  it("names the text area by a label of its own, not by its placeholder", () => {
    const { field } = setUp();
    const labelledBy = field().getAttribute("aria-labelledby");
    const name = field().getAttribute("aria-label") ?? labelledBy?.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
    expect(name).toBe("Message");
    expect(field().placeholder).toBe("Write a message for the agent");
  });

  it("puts focus in the text area once the message it sent leaves the button with nothing to send", async () => {
    const { field, button } = setUp();
    type(field(), "hello");
    act(() => button("Send")!.focus());
    await click(button("Send"));
    expect(document.activeElement).toBe(field());
  });

  it("holds back a message with more images than one message takes, saying why on the button", () => {
    const images = Array.from({ length: 11 }, (_, i) => ({ id: `i${i}`, name: `${i}.png`, image: true, path: `/p/${i}.png` }));
    const { daemon } = setUp();
    act(() => setComposerDraft(daemon.store, "s", { text: "look", attachments: images }));
    // Its name is still Send; the reason is its description, inside it.
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.endsWith("Send"))!;
    expect(send.getAttribute("aria-disabled")).toBe("true");
    const description = (send.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(description).toContain("at most 10 images");
  });

  it("leaves the mode to the daemon where the session's is one this client does not know", async () => {
    const { sent, field, button } = setUp({ session: sessionWith({ send_mode: "at_noon" as never }) });
    const trigger = modeButton();
    expect(trigger.textContent).toBe("When to send");
    expect(modeButtonName()).toBe("When to send");
    await click(trigger);
    expect(modeChoices()).toEqual([["Send now", "false"], ["When idle", "false"], ["Manual", "false"]]);
    press(modeItems()[0]!, { key: "Escape" });
    type(field(), "hello");
    await click(button("Send"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "hello" }]);
  });

  it("sends a lone slash command as text to an agent that takes no slash commands", async () => {
    const { sent, field, button, daemon } = setUp();
    act(() => daemon.store.setState((state) => ({ providers: state.providers.map((provider) => ({ ...provider, capabilities: { ...provider.capabilities, slash_commands: false } })) })));
    type(field(), "/compact");
    await click(button("Send"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "/compact", mode: "now" }]);
  });
});

describe("SessionComposer queue", () => {
  const queued = queuedMessage({ id: "m1", text: "draft text", mode: "manual", files: ["/home/u/a.txt"] });

  it("shows a secondary queue count button without listing the queued messages", () => {
    const { button, container } = setUp({ queue: [queuedMessage({ id: "m1", text: "first" }), queuedMessage({ id: "m2", text: "second", mode: "manual" })] });
    expect(button("2 messages queued")?.classList.contains("button--secondary")).toBe(true);
    expect(container.querySelector("[data-queued]")).toBeNull();
    expect(container.textContent).not.toContain("first");
  });

  it("edits a queued message in the editor and saves only what changed, bringing the new message back", async () => {
    const { sent, container, field, button, daemon } = setUp({ queue: [queued] });
    type(field(), "my new message");
    startEdit(daemon, queued);
    expect(field().value).toBe("draft text");
    expect(container.textContent).toContain("a.txt");
    type(field(), "better text");
    await click(button("Save"));
    expect(sent).toEqual([{ type: "update_queued_message", session: "s", message: "m1", text: "better text", command: false }]);
    expect(composerDraft(daemon.store, "s").text).toBe("my new message");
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
});

describe("SessionComposer editor height", () => {
  const handle = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="separator"]')!;
  const key = press;

  it("shows a handle on its top edge, named, holding the editor's height and bounds", () => {
    const { container, field } = setUp();
    const separator = handle(container);
    expect(separator.getAttribute("aria-orientation")).toBe("horizontal");
    expect(separator.getAttribute("aria-label")).toBe("Resize message composer");
    expect(separator.getAttribute("aria-valuenow")).toBe(String(COMPOSER_DEFAULT_HEIGHT));
    expect(separator.getAttribute("aria-valuemin")).toBe(String(COMPOSER_MIN_HEIGHT));
    expect(Number(separator.getAttribute("aria-valuemax"))).toBe(Math.floor(window.innerHeight / 2));
    expect(field().style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT}px`);
  });

  it("grows the editor with Up, shrinks it with Down, and goes to the bounds with Home and End", () => {
    const { container, field } = setUp();
    const separator = handle(container);
    key(separator, { key: "ArrowUp" });
    expect(field().style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT + 16}px`);
    key(separator, { key: "ArrowUp", shiftKey: true });
    expect(field().style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT + 16 + 64}px`);
    key(separator, { key: "ArrowDown" });
    expect(field().style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT + 64}px`);
    key(separator, { key: "Home" });
    expect(field().style.height).toBe(`${COMPOSER_MIN_HEIGHT}px`);
    key(separator, { key: "End" });
    expect(field().style.height).toBe(`${Math.floor(window.innerHeight / 2)}px`);
  });

  it("returns to three lines on a double-click", () => {
    const { container, field } = setUp();
    key(handle(container), { key: "ArrowUp" });
    act(() => {
      handle(container).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(field().style.height).toBe(`${COMPOSER_DEFAULT_HEIGHT}px`);
  });
});

describe("SessionComposer sending by mode", () => {
  it.each(["now", "when_idle", "manual"] as const)("sends in the session's default mode, %s, with the message as it is", async (mode) => {
    const { sent, field, button } = setUp({ session: sessionWith({ send_mode: mode }) });
    type(field(), "do it");
    await click(button(mode === "now" ? "Send" : "Add to queue"));
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", text: "do it", mode }]);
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
    expect(sent).toEqual([{ type: "update_queued_message", session: "s", message: "m1", text: "/compact", command: true }]);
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
    expect(field().value).toBe("queued");
    act(() => button("Cancel")!.focus());
    await click(button("Cancel"));
    expect(field().value).toBe("my new message");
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
    ["when_idle", "When idle"],
    ["manual", "Manual"],
  ] as const)("shows the edited message's own mode, %s, rather than the session's default", (mode, name) => {
    const { daemon } = setUp({ session: sessionWith({ send_mode: "now" }), queue: [queuedMessage({ id: "m1", text: "q", mode })] });
    startEdit(daemon, queuedIn(daemon));
    expect(modeButtonName()).toBe(`${name} When to send`);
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
      { type: "update_queued_message", session: "s", message: "m1", text: "q changed", command: false },
      { type: "set_queued_message_mode", session: "s", message: "m1", mode: "when_idle" },
    ]);
  });

  it("applies the picked mode on Cancel as well", async () => {
    const { sent, daemon, button } = setUp({ queue: [queuedMessage({ id: "m1", text: "q", mode: "manual" })] });
    startEdit(daemon, queuedIn(daemon));
    sent.length = 0;
    await click(modeButton());
    await pickMode("When idle");
    await click(button("Cancel"));
    expect(modes(sent)).toEqual([{ type: "set_queued_message_mode", session: "s", message: "m1", mode: "when_idle" }]);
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
    const field = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
    type(field(), "for the first");
    container.render(render(second));
    expect(field().value).toBe("");
    type(field(), "for the second");
    container.render(render(first));
    expect(field().value).toBe("for the first");
    container.render(render(second));
    expect(field().value).toBe("for the second");
  });

  it("keeps the draft where the composer is turned off and on again", () => {
    const { daemon, field, container } = setUp();
    type(field(), "survives");
    act(() => sessionComposerEnabled.set(false));
    container.render(null);
    act(() => sessionComposerEnabled.set(true));
    container.render(<SessionComposer session={sessionWith()} />);
    expect(container.querySelector("textarea")!.value).toBe("survives");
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
    expect(spoken(container)).toBe("The agent is waiting for your answer in the conversation view.");
  });

  it("holds it while the composer is out of reach, and says it once it is exposed", () => {
    const { container, rerender } = announcing("working", false);
    rerender(sessionWith({ status: "waiting_user" }), false);
    wait();
    expect(spoken(container)).toBe("");
    rerender(sessionWith({ status: "waiting_user" }), true);
    wait();
    expect(spoken(container)).toBe("The agent is waiting for your answer in the conversation view.");
  });
});
