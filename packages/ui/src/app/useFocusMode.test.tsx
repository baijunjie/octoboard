// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Focus } from "lucide-react";

import { ActionMenu } from "../components/menus/ActionMenu";
import { workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { isolate } from "../i18n/isolate";
import { menuOfTrigger, partSelector } from "../primitives";
import type { Session } from "../protocol";
import { ariaBinding, eventKey } from "../shortcuts/binding";
import { defaultBinding } from "../shortcuts/commands";
import { bindingFor, restoreAllBindings, setBinding } from "../shortcuts/store";
import { SessionRow } from "../sidebar/SessionRow";
import { FocusModeContext } from "../sidebar/focusModeContext";
import type { FocusTarget, SidebarHandlers } from "../sidebar/types";
import { BROWSER_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { useFocusMode } from "./useFocusMode";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => restoreAllBindings());

const workspace_ = workspaceOf("c", "Main");
const project = projectOf("p", workspace_.id, "Website");
const hub = sessionOf("hub", workspace_.id, undefined, "Hub", "idle");
const coordinator = sessionOf("coordinator", workspace_.id, project.id, "Coordinator", "idle", { bound_to: hub.id });
const independent = sessionOf("independent", workspace_.id, project.id, "Independent", "idle");
const direct = sessionOf("direct", workspace_.id, project.id, "Direct", "idle", { bound_to: hub.id });
const nested = sessionOf("nested", workspace_.id, project.id, "Nested", "idle", { bound_to: coordinator.id });

const otherHub = sessionOf("other-hub", workspace_.id, undefined, "Other hub", "idle");

function mount(selected: Session = nested, { desktopApp = false, suspended = false, inFocus }: { desktopApp?: boolean; suspended?: boolean; inFocus?: FocusTarget } = {}) {
  const daemon = testDaemon({ state: { workspaces: new Map([[workspace_.id, workspace_]]), projects: new Map([[project.id, project]]), sessions: new Map([hub, coordinator, independent, direct, nested, ...(inFocus ? [otherHub] : [])].map((session) => [session.id, session])) } });
  const focused = vi.fn();
  const selectSession = vi.fn();
  const selectWorkspace = vi.fn();
  const handlers = { onFocus: focused, onOpenDialog: vi.fn(), onSetLocked: vi.fn(), onSetPinned: vi.fn() } as unknown as SidebarHandlers;
  function View() {
    const [focus, setFocus] = useState<FocusTarget | undefined>(inFocus);
    const applyFocus = (next: FocusTarget | undefined) => { focused(next); setFocus(next); };
    useFocusMode({ focus, setFocus: applyFocus, selectWorkspace, currentWorkspaceId: workspace_.id, selectedSession: selected, sidebarShown: true, selectSession, focusTerminal: vi.fn(), suspended });
    return <FocusModeContext value={focus !== undefined}>
      <input aria-label="Terminal" />
      {[selected, ...(selected.id === independent.id ? [] : [independent])].map((session) => <SessionRow key={session.id} session={session} selected={session.id === selected.id} handlers={{ ...handlers, onFocus: applyFocus }} />)}
      <ActionMenu label="Other menu" items={[{ label: "Rename", icon: Focus, onClick: vi.fn() }]} />
    </FocusModeContext>;
  }
  const host = mountHost(<View />, { daemon, platform: { kind: desktopApp ? "tauri" : "browser", host: BROWSER_HOST } });
  const terminal = host.querySelector<HTMLInputElement>("input")!;
  const open = async (title = selected.title) => {
    const trigger = host.querySelector<HTMLButtonElement>(`button[aria-label="Actions for session ${isolate(title)}"]`)!;
    await act(async () => trigger.click());
    return menuOfTrigger(trigger) as HTMLElement;
  };
  const press = (target: EventTarget = terminal, init: KeyboardEventInit = {}, command: "enterFocusMode" | "exitFocusMode" = "enterFocusMode") => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...eventKey(bindingFor(command), BROWSER_HOST), ...init });
    act(() => { target.dispatchEvent(event); });
    return event;
  };
  return { host, daemon, focused, selectWorkspace, selectSession, open, press, terminal };
}

const focusItem = (menu: Element) => [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.querySelector(partSelector.itemLabel)?.textContent === "Focus mode");

it.each([[independent, { project }], [hub, { hubSession: hub }], [direct, { hubSession: hub }], [nested, { hubSession: hub }]] as const)("enters the selected session's context from the terminal: $0.title", (selected, target) => {
  const { focused, selectWorkspace, press, terminal } = mount(selected);
  const leaked = vi.fn();
  terminal.addEventListener("keydown", leaked);
  expect(press().defaultPrevented).toBe(true);
  expect(focused).toHaveBeenCalledExactlyOnceWith(target);
  expect(selectWorkspace).toHaveBeenCalledExactlyOnceWith(workspace_.id);
  expect(leaked).not.toHaveBeenCalled();
  // Held down, the key repeats what its first press did: taken, and nothing more.
  expect(press(terminal, { repeat: true }).defaultPrevented).toBe(true);
  expect(focused).toHaveBeenCalledOnce();
  expect(press(terminal, {}, "exitFocusMode").defaultPrevented).toBe(true);
  expect(focused).toHaveBeenLastCalledWith(undefined);
  expect(focused).toHaveBeenCalledTimes(2);
});

it("leaves the key to the browser, and keeps it from the terminal, when entering focus mode while in it changes nothing", () => {
  const { focused, press, terminal } = mount();
  press();
  expect(focused).toHaveBeenCalledOnce();
  const reached = vi.fn();
  terminal.addEventListener("keydown", reached);
  // Chrome takes ⌥⌘→ for the next tab: a press that changes nothing keeps its default, but the terminal, which would
  // send it to the agent, never hears it.
  expect(press().defaultPrevented).toBe(false);
  expect(reached).not.toHaveBeenCalled();
  expect(focused).toHaveBeenCalledOnce();
});

it("leaves the key to the browser, and keeps it from the terminal, when it is pressed to leave focus mode outside it", () => {
  const { focused, press, terminal } = mount();
  const reached = vi.fn();
  terminal.addEventListener("keydown", reached);
  expect(press(terminal, {}, "exitFocusMode").defaultPrevented).toBe(false);
  expect(reached).not.toHaveBeenCalled();
  expect(focused).not.toHaveBeenCalled();
});

it("takes a press that changes nothing in the desktop app, which has no tabs to leave it to", () => {
  const { focused, press, terminal } = mount(nested, { desktopApp: true });
  const reached = vi.fn();
  terminal.addEventListener("keydown", reached);
  expect(press(terminal, {}, "exitFocusMode").defaultPrevented).toBe(true);
  expect(focused).not.toHaveBeenCalled();
  expect(press().defaultPrevented).toBe(true);
  expect(focused).toHaveBeenCalledOnce();
  expect(press().defaultPrevented).toBe(true);
  expect(focused).toHaveBeenCalledOnce();
  expect(reached).not.toHaveBeenCalled();
});

it("reacts to owner-chain changes without a change to the selected session", () => {
  const { daemon, focused, press } = mount();
  const nextHub = { ...hub, id: "new-hub", title: "New hub" };
  act(() => daemon.store.setState((state) => ({ sessions: new Map(state.sessions).set(nextHub.id, nextHub).set(coordinator.id, { ...coordinator, bound_to: nextHub.id }) })));
  press();
  expect(focused).toHaveBeenCalledExactlyOnceWith({ hubSession: nextHub });
  press(undefined, {}, "exitFocusMode");
  act(() => daemon.store.setState((state) => ({ sessions: new Map(state.sessions).set(nextHub.id, { ...nextHub, status: "archived" }) })));
  press();
  expect(focused).toHaveBeenCalledTimes(2);
});

it.each([independent, direct, nested, hub])("offers Focus mode only on the selected $title menu and runs its advertised chord", async (selected) => {
  const { open, press, focused } = mount(selected);
  const menu = await open();
  const item = focusItem(menu)!;
  expect(item).toBeDefined();
  expect(item.getAttribute("aria-keyshortcuts")).toBe(ariaBinding(defaultBinding("enterFocusMode"), BROWSER_HOST));
  expect(item.querySelector("kbd")?.textContent?.endsWith("→")).toBe(true);
  expect(item.querySelector("kbd")?.textContent).not.toBe("→");
  act(() => menu.dispatchEvent(new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true })));
  expect(focused).not.toHaveBeenCalled();
  expect(press(menu).defaultPrevented).toBe(true);
  expect(focused).toHaveBeenCalledOnce();
  expect(document.querySelector("[role=menu]")).toBeNull();
  press(undefined, { repeat: true });
  expect(focused).toHaveBeenCalledTimes(1);
  const reopened = await open();
  expect(focusItem(reopened)).toBeUndefined();
});

it("updates an open selected menu when an intermediate owner's binding changes", async () => {
  const { daemon, focused, open, press } = mount();
  const menu = await open();
  const next = { ...hub, id: "new-hub", title: "Other hub" };
  act(() => daemon.store.setState((state) => ({ sessions: new Map(state.sessions).set(next.id, next).set(coordinator.id, { ...coordinator, bound_to: next.id }) })));
  press(menu);
  expect(focused).toHaveBeenCalledExactlyOnceWith({ hubSession: next });
});

it("leaves an unselected session unchanged when its menu is opened", async () => {
  const { open, press, focused } = mount();
  const menu = await open(independent.title);
  expect(focusItem(menu)).toBeUndefined();
  expect(press(menu).defaultPrevented).toBe(true);
  expect(focused).not.toHaveBeenCalled();
});

it("updates the open item's hint and activation when the global binding changes", async () => {
  const { open, press, focused } = mount();
  const menu = await open();
  const old = defaultBinding("enterFocusMode");
  const binding = { code: "KeyG", primary: true, alt: true };
  act(() => { expect(setBinding("enterFocusMode", binding, BROWSER_HOST)).toBeUndefined(); });
  expect(focusItem(menu)?.getAttribute("aria-keyshortcuts")).toBe(ariaBinding(binding, BROWSER_HOST));
  expect(focusItem(menu)?.querySelector("kbd")?.textContent?.endsWith("G")).toBe(true);
  press(menu, eventKey(old, BROWSER_HOST));
  expect(focused).not.toHaveBeenCalled();
  press(menu);
  expect(focused).toHaveBeenCalledExactlyOnceWith({ hubSession: hub });
});

it("suppresses the command in other menus, dialogs, composition and repeated presses", async () => {
  const { host, open, press, focused } = mount();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Other menu"]')!.click());
  press(document.activeElement!);
  expect(focused).not.toHaveBeenCalled();
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const menu = await open();
  press(menu, { repeat: true });
  press(menu, { isComposing: true });
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  press(menu);
  dialog.remove();
  expect(focused).not.toHaveBeenCalled();
});

// ⌃Tab moves along the switch strip of the hub session in focus mode, in the desktop app, and stays out of the way
// while a page shows in place of the sessions (`suspended`): focus mode has no context there, and with a question open
// over the page the switch would send focus behind its dialog.
describe("⌃Tab along the switch strip", () => {
  const ctrlTab = () => {
    const event = new KeyboardEvent("keydown", { key: "Tab", code: "Tab", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void document.dispatchEvent(event));
    return event;
  };

  it("switches to the next hub session while focus mode is on one", () => {
    const { selectSession } = mount(hub, { desktopApp: true, inFocus: { hubSession: hub } });
    expect(ctrlTab().defaultPrevented).toBe(true);
    expect(selectSession).toHaveBeenCalledOnce();
  });

  it("does nothing while a page shows in place of the sessions", () => {
    const { selectSession } = mount(hub, { desktopApp: true, suspended: true, inFocus: { hubSession: hub } });
    expect(ctrlTab().defaultPrevented).toBe(false);
    expect(selectSession).not.toHaveBeenCalled();
  });
});
