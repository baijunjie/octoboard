// @vitest-environment jsdom
// Loaded first, as `main.tsx` loads it, so a guard that swallows the window's focus events fails this test.
import { messageText } from "../i18n/catalog";
import "../input/focusGuard";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { TEST_AGENTS } from "../test/testProviders";
import type { NewSessionRequest } from "../dialogs/dialogRequest";
import { workspaceOf } from "../fixtures/builders";
import type { State } from "../store";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import { IS_MAC } from "../test/hosts";
import { NewSessionButton } from "./NewSessionButton";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const request: NewSessionRequest = { kind: "new-hub-session", workspace: workspaceOf("c-1", "Main") };

/** The platform's shortcut modifier, as a keyboard event's init. */
const MODIFIER = IS_MAC ? { metaKey: true } : { ctrlKey: true };

function mount(initial: Partial<State> = {}, shortcut = false) {
  const daemon = testDaemon({ state: initial });
  const onOpen = vi.fn();
  const onQuickCreate = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(
    <TestHost daemon={daemon}>
      <NewSessionButton shortcut={shortcut} label="New session" quickLabel="New session with defaults" target={() => request} onOpen={onOpen} onQuickCreate={onQuickCreate} />
    </TestHost>,
  ));
  onTestFinished(() => {
    // The held state outlives the button, so a test that leaves it down must not carry it on.
    act(() => void window.dispatchEvent(new Event("blur")));
    act(() => root.unmount());
    container.remove();
  });
  const button = () => container.querySelector("button")!;
  const key = (type: "keydown" | "keyup", held: boolean) =>
    act(() => void window.dispatchEvent(new KeyboardEvent(type, held ? MODIFIER : {})));
  const click = (init: MouseEventInit = {}) => act(() => void button().dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })));
  return { button, key, click, onOpen, onQuickCreate };
}

const noAgent = new Map(TEST_AGENTS.map((value) => [value, { agent: value, availability: "unavailable" as const, default_account_dir: null }]));

it("does not register creation shortcuts without the shortcut flag", () => {
  const { onOpen, onQuickCreate } = mount();
  const event = new KeyboardEvent("keydown", { code: "KeyN", key: "n", ...MODIFIER, cancelable: true });
  act(() => void window.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
  expect(onOpen).not.toHaveBeenCalled();
  expect(onQuickCreate).not.toHaveBeenCalled();
});

it("ignores the repeats of a held creation shortcut, which it still takes from the page, and answers the next press", () => {
  const { onOpen, onQuickCreate } = mount({}, true);
  const press = (shiftKey: boolean, repeat: boolean) => {
    const event = new KeyboardEvent("keydown", { code: "KeyN", key: "n", ...MODIFIER, shiftKey, repeat, cancelable: true });
    act(() => void window.dispatchEvent(event));
    return event;
  };
  for (const shiftKey of [false, true]) expect(press(shiftKey, true).defaultPrevented).toBe(true);
  expect(onOpen).not.toHaveBeenCalled();
  expect(onQuickCreate).not.toHaveBeenCalled();
  // The same keys without the repeat flag run, so the refusal above came from the repeat guard.
  press(false, false);
  press(true, false);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(request);
  expect(onQuickCreate).toHaveBeenCalledExactlyOnceWith(request);
});

it("does not run creation shortcuts without an available agent, though it still takes the keys from the page", () => {
  const { onOpen, onQuickCreate } = mount({ agentAvailability: noAgent }, true);
  for (const shiftKey of [false, true]) {
    const event = new KeyboardEvent("keydown", { code: "KeyN", key: "n", ...MODIFIER, shiftKey, cancelable: true });
    act(() => void window.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
  }
  expect(onOpen).not.toHaveBeenCalled();
  expect(onQuickCreate).not.toHaveBeenCalled();
});

it("turns into the quick-create button while the modifier is held and back when it is let go", () => {
  const { button, key } = mount();
  expect(button().getAttribute("aria-label")).toBe("New session");
  key("keydown", true);
  expect(button().getAttribute("aria-label")).toBe("New session with defaults");
  key("keyup", false);
  expect(button().getAttribute("aria-label")).toBe("New session");
});

it("opens the dialog on a plain press and quick-creates on a press while held", () => {
  const { click, key, onOpen, onQuickCreate } = mount();
  click();
  expect(onOpen).toHaveBeenCalledWith(request);
  expect(onQuickCreate).not.toHaveBeenCalled();
  key("keydown", true);
  click();
  expect(onQuickCreate).toHaveBeenCalledWith(request);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it("quick-creates on a press carrying the modifier even when the key state was missed", () => {
  const { click, onOpen, onQuickCreate } = mount();
  click(MODIFIER);
  expect(onQuickCreate).toHaveBeenCalledWith(request);
  expect(onOpen).not.toHaveBeenCalled();
});

it("is a disabled \"+\" that opens nothing, even on a modified press, with no agent added and installed", () => {
  const { button, key, click, onOpen, onQuickCreate } = mount({ agentAvailability: noAgent });
  key("keydown", true);
  expect(button().getAttribute("aria-label")).toBe("New session");
  expect(button().disabled).toBe(true);
  click(MODIFIER);
  expect(onOpen).not.toHaveBeenCalled();
  expect(onQuickCreate).not.toHaveBeenCalled();
});

const available = new Map(TEST_AGENTS.map((value) => [value, { agent: value, availability: "available" as const, default_account_dir: null }]));
const spent = TEST_AGENTS.map((value) => ({
  agent: value, account: null, fetched_at: 0, plan: null, unavailable: null,
  windows: [{ kind: "weekly" as const, label: null, used_percent: 100, resets_at: null, window_minutes: null }], email: null,
}));

const signedOut = TEST_AGENTS.map((value) => ({
  agent: value, account: null, fetched_at: 0, plan: null, windows: [],
  unavailable: { code: "quota_not_signed_in", params: {}, message: "signed out" }, email: null,
}));

it("keeps the quick form available when every account is used up, as a session may open on one", () => {
  const { button, key, click, onOpen, onQuickCreate } = mount({ agentAvailability: available, accountQuotas: spent });
  key("keydown", true);
  expect(button().getAttribute("aria-disabled")).toBeNull();
  expect(button().getAttribute("aria-describedby") || null).toBeNull();
  click();
  expect(onQuickCreate).toHaveBeenCalledWith(request);
  expect(onOpen).not.toHaveBeenCalled();
});

it("keeps the quick form focusable, named for the action and described by why it cannot create, when every account is logged out", () => {
  const { button, key, click, onOpen, onQuickCreate } = mount({ agentAvailability: available, accountQuotas: signedOut });
  button().focus();
  key("keydown", true);
  expect(document.activeElement).toBe(button());
  expect(button().disabled).toBe(false);
  expect(button().getAttribute("aria-disabled")).toBe("true");
  expect(button().getAttribute("aria-label")).toBe("New session with defaults");
  const reason = document.getElementById(button().getAttribute("aria-describedby")!);
  expect(reason?.textContent).toBe(messageText("en", "sidebar.project.openSessionQuickUnavailable"));
  // A press does nothing: it neither quick-creates nor opens a session.
  click();
  expect(onQuickCreate).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
  key("keyup", false);
  expect(button().getAttribute("aria-disabled")).toBeNull();
  expect(document.activeElement).toBe(button());
});

it("says in the quick form that the default agent is not installed, though another is", () => {
  const agentAvailability = new Map(TEST_AGENTS.map((value) => [value, { agent: value, availability: value === "claude" ? ("unavailable" as const) : ("available" as const), default_account_dir: null }]));
  const { button, key } = mount({ agentAvailability });
  key("keydown", true);
  const reason = document.getElementById(button().getAttribute("aria-describedby")!);
  expect(reason?.textContent?.replace(/[\u2066-\u2069]/g, "")).toBe("Claude Code is not installed");
});
