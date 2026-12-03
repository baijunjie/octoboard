// @vitest-environment jsdom
// How the window hosts the message composer and queue entry, including which region F6 lands in and how the session
// keeps its draft when the composer closes.
import { act } from "react";
import { expect, it, vi } from "vitest";

import { byLabel, deliver, fakeDaemon, mountApp, pressElement, pressMenuItem, regionOfFocus, row, stubWindow } from "./appTestSupport";
import { sessionComposerEnabled } from "./composer/composerSetting";
import { composerDraft } from "./composer/composerDrafts";
import { framesAsTimers, settleFrames } from "./components/dialog/dialogTestSupport";
import { consoleOf, projectOf, queuedMessage, sessionOf, snapshotState } from "./fixtures/builders";
import { isolate } from "./i18n/isolate";
import type { ClientRequestBody, QueuedMessage } from "./protocol";
import { fakeTimersKeepingFrames } from "./test/clock";
import { pickerNamed } from "./test/dom";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Each test mounts the whole App, which a machine under load can take longer than the default 5s for.
vi.setConfig({ testTimeout: 20_000 });

vi.mock("./report/ReportPanel", () => ({ ReportPanel: () => null }));
vi.mock("./project-browser/LazyProjectBrowser", () => ({ LazyProjectBrowser: () => null }));
// The agent terminal's input stands in for xterm's.
vi.mock("./terminal/TerminalController", () => import("./terminalControllerTestSupport"));

const console_ = consoleOf("c-main", "Main");
const project = projectOf("p-site", console_.id, "Website");
const live = sessionOf("s-live", console_.id, project.id, "Fix header", "idle");
const archived = sessionOf("s-old", console_.id, project.id, "Old fix", "archived");
const QUEUE: QueuedMessage[] = [
  queuedMessage({ id: "m1", text: "first", mode: "when_idle" }),
  queuedMessage({ id: "m2", text: "second", mode: "manual" }),
];

const composer = () => document.querySelector<HTMLElement>("[data-region=composer]");
const queueLine = () => document.querySelector<HTMLElement>("[data-region=queue]");
const terminal = () => document.querySelector<HTMLElement>("[data-region=terminal]");

async function mount({ composerOn = false, queues = { [live.id]: QUEUE } as Record<string, QueuedMessage[]> | null } = {}) {
  stubWindow();
  sessionComposerEnabled.set(composerOn);
  const requests: ClientRequestBody[] = [];
  const daemon = fakeDaemon(snapshotState({ consoles: [console_], projects: [project], sessions: [archived, live], messageQueues: queues }), (body) => {
    requests.push(body);
    return body.type.endsWith("_queued_message_mode") ? { type: "ack", id: null } : undefined;
  });
  mountApp(daemon);
  await pressElement(row(live.title));
  return { daemon, requests };
}

const composerQueueButton = (label = "2 messages queued") => {
  const shown = composer();
  expect(shown).not.toBeNull();
  return byLabel(label, shown!);
};
const queueLineButton = () => byLabel("View 2 queued messages", queueLine()!);

it("shows no composer while it is off, and the queue line of the queued messages over the terminal instead", async () => {
  await mount();
  expect(composer()).toBeNull();
  expect(queueLine()?.textContent).toContain("2 messages queued");
  expect(terminal()?.contains(queueLine())).toBe(true);
});

it("puts the queue entry under the message field and before the send mode while the composer is open", async () => {
  await mount({ composerOn: true });
  const shown = composer()!;
  const trigger = composerQueueButton();
  const field = shown.querySelector("textarea");
  const mode = pickerNamed("When to send");
  expect(trigger?.textContent).toBe("2 messages queued");
  expect(field).not.toBeNull();
  expect(shown.contains(mode)).toBe(true);
  expect(field!.compareDocumentPosition(trigger!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(trigger!.compareDocumentPosition(mode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(terminal()!.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(queueLine()).toBeNull();
});

it.each([true, false])("lists queued messages in the entry's popover with the composer on = %s", async (composerOn) => {
  await mount({ composerOn });
  expect(document.querySelectorAll("[data-queued]")).toHaveLength(0);
  await pressElement(composerOn ? composerQueueButton() : queueLineButton());
  const list = document.querySelector('ul[aria-label="Queued messages"]');
  expect(list).not.toBeNull();
  expect([...list!.querySelectorAll("[data-queued]")].map((element) => element.getAttribute("data-queued"))).toEqual(["m1", "m2"]);
});

it("shows neither where the daemon keeps no composer queue, the switch being on", async () => {
  await mount({ composerOn: true, queues: null });
  expect(composer()).toBeNull();
  expect(queueLine()).toBeNull();
});

it("follows the switch while the window is open", async () => {
  await mount();
  expect(composer()).toBeNull();
  expect(queueLine()?.textContent).toContain("2 messages queued");
  act(() => sessionComposerEnabled.set(true));
  expect(composerQueueButton()).not.toBeNull();
  expect(queueLine()).toBeNull();
  act(() => sessionComposerEnabled.set(false));
  expect(composer()).toBeNull();
  expect(queueLine()?.textContent).toContain("2 messages queued");
});

it.each(["trigger", "popover"] as const)("returns focus to the terminal when the composer closes with focus on the queue %s", async (surface) => {
  framesAsTimers("keyboard");
  fakeTimersKeepingFrames();
  await mount({ composerOn: true });
  const trigger = composerQueueButton();
  expect(trigger).not.toBeNull();
  let focused = trigger!;
  if (surface === "popover") {
    await pressElement(trigger);
    await settleFrames();
    const withdraw = document.querySelector<HTMLElement>('[data-queued="m1"] button[aria-label="Withdraw"]');
    expect(withdraw).not.toBeNull();
    focused = withdraw!;
  }
  act(() => focused.focus());
  expect(document.activeElement).toBe(focused);

  act(() => sessionComposerEnabled.set(false));
  await settleFrames();

  expect(composer()).toBeNull();
  expect(queueLineButton()).not.toBeNull();
  expect(document.activeElement).toBe(terminal()!.querySelector("textarea"));
});

it("shows the entry when messages arrive and removes it when the queue empties", async () => {
  const { daemon } = await mount({ composerOn: true, queues: {} });
  expect(composerQueueButton()).toBeNull();
  expect(queueLine()).toBeNull();
  await deliver(daemon, { type: "session_message_queue", session: live.id, messages: [QUEUE[0]!] });
  const trigger = composerQueueButton("1 message queued");
  await pressElement(trigger);
  const withdraw = document.querySelector<HTMLElement>('[data-queued="m1"] button[aria-label="Withdraw"]');
  expect(withdraw).not.toBeNull();
  act(() => withdraw!.focus());
  expect(document.activeElement).toBe(withdraw);

  await deliver(daemon, { type: "session_message_queue", session: live.id, messages: [] });
  expect(trigger!.isConnected).toBe(false);
  expect(document.querySelector("[data-queued]")).toBeNull();
  expect(document.activeElement).toBe(composer()!.querySelector("textarea"));
  act(() => sessionComposerEnabled.set(false));
  expect(queueLine()).toBeNull();
});

it("returns focus from the queued message's actions menu to the input when the last message leaves", async () => {
  framesAsTimers("keyboard");
  fakeTimersKeepingFrames();
  const { daemon } = await mount({ composerOn: true, queues: { [live.id]: [QUEUE[0]!] } });
  await pressElement(composerQueueButton("1 message queued"));
  await settleFrames();
  await pressElement(document.querySelector<HTMLElement>('[data-queued="m1"] button[aria-label="Message actions"]'));
  await settleFrames();
  const edit = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Edit");
  expect(edit).toBeDefined();
  act(() => edit!.focus());
  expect(document.activeElement).toBe(edit);
  expect(composer()!.contains(edit!)).toBe(false);

  await deliver(daemon, { type: "session_message_queue", session: live.id, messages: [] });
  await settleFrames();

  expect(edit!.isConnected).toBe(false);
  expect(document.activeElement).toBe(composer()!.querySelector("textarea"));
});

it("keeps a draft per session, so the text written is still there once the composer is shown again", async () => {
  const { daemon } = await mount({ composerOn: true });
  const field = () => composer()!.querySelector<HTMLTextAreaElement>("textarea")!;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    set.call(field(), "half a message");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(composerDraft(daemon.store, live.id).text).toBe("half a message");
  act(() => sessionComposerEnabled.set(false));
  act(() => sessionComposerEnabled.set(true));
  expect(field().value).toBe("half a message");
});

it("takes F6 to the composer while open and Shift+F6 to the top queue line only while closed", async () => {
  await mount({ composerOn: true });
  const f6 = (shiftKey = false) => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", shiftKey, bubbles: true })));
  const input = terminal()!.querySelector<HTMLElement>("textarea")!;
  act(() => input.focus());
  f6();
  expect(document.activeElement).toBe(composer()!.querySelector("textarea"));
  f6(true);
  expect(terminal()!.contains(document.activeElement)).toBe(true);
  f6(true);
  expect(regionOfFocus()).toBe("sidebar");
  f6();
  expect(terminal()!.contains(document.activeElement)).toBe(true);
  act(() => sessionComposerEnabled.set(false));
  act(() => terminal()!.querySelector<HTMLElement>("textarea")!.focus());
  f6(true);
  expect(queueLine()!.contains(document.activeElement)).toBe(true);
  f6();
  expect(terminal()!.contains(document.activeElement)).toBe(true);
});

it("keeps the composer out of reach while the archive view covers the agent area, as it does the terminal", async () => {
  await mount({ composerOn: true });
  await pressElement(byLabel(`Actions for project ${isolate(project.name)}`));
  await pressMenuItem("View archive");
  await pressMenuItem("View all");
  expect(composer()!.closest("[inert]")).not.toBeNull();
});

async function editFirst() {
  const mounted = await mount({ composerOn: true });
  await pressElement(composerQueueButton());
  await pressElement(document.querySelector<HTMLElement>('[data-queued="m1"] button[aria-label="Message actions"]'));
  await pressMenuItem("Edit");
  return mounted;
}

it("loads a queued message into the composer from the composer toolbar, closing the popover and focusing the editor", async () => {
  const { daemon } = await editFirst();
  const draft = composerDraft(daemon.store, live.id);
  expect(draft.editing?.message).toBe("m1");
  expect(draft.text).toBe("first");
  expect(document.querySelector("[data-queued]")).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(composer()!.querySelector("textarea")));
  await pressElement(composerQueueButton());
  expect(document.querySelector('[data-queued="m1"]')!.textContent).toContain("Editing");
});

it("ends an edit of a queued message in this window when the switch goes off, giving the message its mode back", async () => {
  const { daemon, requests } = await editFirst();
  expect(composerDraft(daemon.store, live.id).editing?.message).toBe("m1");
  act(() => sessionComposerEnabled.set(false));
  expect(composerDraft(daemon.store, live.id).editing).toBeUndefined();
  expect(requests.filter((body) => body.type === "set_queued_message_mode").map((body) => (body as { mode: string }).mode)).toEqual(["manual", "when_idle"]);
});

it("offers no Edit in the queue line's popover while the composer is off", async () => {
  await mount();
  await pressElement(queueLineButton());
  await pressElement(document.querySelector<HTMLElement>('[data-queued="m1"] button[aria-label="Message actions"]'));
  expect([...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')].some((item) => item.textContent?.includes("Edit"))).toBe(false);
});
