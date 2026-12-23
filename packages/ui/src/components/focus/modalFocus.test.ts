// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { setInteractionModality } from "react-aria";
import { getInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { cancelFocusAfterModalCloses, focusAfterLoss, focusAfterModalCloses, handFocusToRegionLanding, MODAL_CLOSE_SETTLE_MS, setFocusAfterModalLoss } from "./modalFocus";
import { useFocusVisibleProps } from "../../primitives";
import { fakeTimers } from "../../test/clock";
import { withModality } from "../dialog/dialogTestSupport";

beforeEach(() => {
  const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const actEnvironment = globals.IS_REACT_ACT_ENVIRONMENT;
  const modality = getInteractionModality();
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  onTestFinished(() => {
    // The getter can return the initial null state, which the setter accepts at runtime.
    act(() => Reflect.apply(setInteractionModality, undefined, [modality]));
    if (actEnvironment === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT;
    else globals.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
  });
});

function addToBody(html: string): HTMLElement {
  const holder = document.body.appendChild(document.createElement("div"));
  holder.innerHTML = html;
  onTestFinished(() => {
    holder.remove();
    (document.activeElement as HTMLElement | null)?.blur();
  });
  return holder;
}

it("hands focus lost to the dialog still open first, never to a region behind it", () => {
  addToBody('<div data-region="sidebar"><button id="row">row</button></div><div role="dialog" id="dlg" tabindex="-1">dialog</div>');
  const terminal = vi.fn();
  focusAfterLoss(terminal);
  expect(document.activeElement?.id).toBe("dlg");
  expect(terminal).not.toHaveBeenCalled();
});

it("leaves focus where focusTerminal put it, inside the terminal, though a sidebar exists", () => {
  addToBody('<div data-region="sidebar"><button id="row">row</button></div><div data-region="terminal"><textarea id="term"></textarea></div>');
  focusAfterLoss(() => document.getElementById("term")!.focus());
  expect(document.activeElement?.id).toBe("term");
});

it("falls to the sidebar when the welcome screen or an empty terminal declines focus from the body, as they do", () => {
  addToBody('<div data-region="sidebar"><button id="row">row</button></div><div data-region="welcome"><button id="new">new</button></div>');
  // Their own method keeps the guard: nothing is pulled onto a control from `<body>`.
  focusAfterLoss(() => {
    if (document.activeElement !== document.body) document.getElementById("new")!.focus();
  });
  expect(document.activeElement?.id).toBe("row");
});

it("goes to the sidebar, then the rail, when the terminal takes no focus", () => {
  addToBody('<div data-region="rail"><button id="rail-button">rail</button></div><div data-region="sidebar"><button id="row" disabled>row</button><button id="second">second</button></div>');
  focusAfterLoss(() => {});
  expect(document.activeElement?.id).toBe("second");
  (document.activeElement as HTMLElement).blur();
  document.getElementById("second")!.setAttribute("disabled", "");
  focusAfterLoss(() => {});
  expect(document.activeElement?.id).toBe("rail-button");
});

it.each([
  ["marks a fallback control with its focus ring after a hardware key", "keyboard"],
  ["marks no focus ring on a fallback control after a mouse press", "pointer"],
] as const)("%s", (_name, modality) => {
  withModality(modality);
  const container = addToBody("<div></div>");
  const root = createRoot(container);
  onTestFinished(() => act(() => root.unmount()));
  function Sidebar() {
    const focus = useFocusVisibleProps();
    return createElement("div", { "data-region": "sidebar" }, createElement("button", { ...focus }, "Actions"));
  }
  act(() => root.render(createElement(Sidebar)));
  act(() => setInteractionModality("pointer"));
  act(() => focusAfterLoss(() => {}));
  const button = container.querySelector("button")!;
  expect(document.activeElement).toBe(button);
  expect(button.hasAttribute("data-focus-visible")).toBe(modality === "keyboard");
});

it("marks no focus ring on a fallback control after a tap", () => {
  document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
  onTestFinished(() => {
    document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse", bubbles: true }));
  });
  const container = addToBody("<div></div>");
  const root = createRoot(container);
  onTestFinished(() => act(() => root.unmount()));
  function Sidebar() {
    const focus = useFocusVisibleProps();
    return createElement("div", { "data-region": "sidebar" }, createElement("button", { ...focus }, "Actions"));
  }
  act(() => root.render(createElement(Sidebar)));
  act(() => setInteractionModality("pointer"));
  act(() => focusAfterLoss(() => {}));
  const button = container.querySelector("button")!;
  expect(document.activeElement).toBe(button);
  expect(button.hasAttribute("data-focus-visible")).toBe(false);
});

it.each([
  ["its F6 landing, not its first control", " data-region-landing", "tab"],
  ["its first control when it marks no landing", "", "close"],
] as const)("hands a region's lost focus to %s", async (_name, landing, expected) => {
  addToBody(`<div data-region="panel-files"><button id="close">close</button><button id="tab"${landing}>Files</button></div>`);
  handFocusToRegionLanding("panel-files");
  await Promise.resolve();
  expect(document.activeElement?.id).toBe(expected);
});

it("leaves focus that another handoff placed where it is", async () => {
  const holder = addToBody('<div data-region="panel-files"><button data-region-landing>Files</button></div><button id="elsewhere">elsewhere</button>');
  handFocusToRegionLanding("panel-files");
  holder.querySelector<HTMLElement>("#elsewhere")!.focus();
  await Promise.resolve();
  expect(document.activeElement?.id).toBe("elsewhere");
});

it("puts focus a closing modal left on the body on the target it was given, else on the registered fallback", () => {
  fakeTimers();
  const fallback = vi.fn();
  onTestFinished(setFocusAfterModalLoss(fallback));
  const holder = addToBody('<button id="target">Sign in</button>');
  const target = holder.querySelector<HTMLElement>("#target")!;
  focusAfterModalCloses(() => target);
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS);
  expect(document.activeElement).toBe(target);
  expect(fallback).not.toHaveBeenCalled();
  // A target gone from the document hands over to the fallback.
  target.blur();
  target.remove();
  focusAfterModalCloses(() => target);
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS);
  expect(fallback).toHaveBeenCalledTimes(1);
});

it("hands over to the registered fallback when it was given no target, or a target that names none", () => {
  fakeTimers();
  const fallback = vi.fn();
  onTestFinished(setFocusAfterModalLoss(fallback));
  focusAfterModalCloses();
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS);
  expect(fallback).toHaveBeenCalledTimes(1);
  focusAfterModalCloses(() => null);
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS);
  expect(fallback).toHaveBeenCalledTimes(2);
});

it("waits out the settle time before moving focus, and reads the target only then", () => {
  fakeTimers();
  const fallback = vi.fn();
  onTestFinished(setFocusAfterModalLoss(fallback));
  const holder = addToBody('<button id="later">Sign out</button>');
  const later = holder.querySelector<HTMLElement>("#later")!;
  let target: HTMLElement | null = null;
  focusAfterModalCloses(() => target);
  // The control the target names is only there by the time the timer fires.
  target = later;
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS - 1);
  expect(document.activeElement).toBe(document.body);
  expect(fallback).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(document.activeElement).toBe(later);
  expect(fallback).not.toHaveBeenCalled();
});

it("leaves focus that the close handed back where it is, target or not", () => {
  fakeTimers();
  const fallback = vi.fn();
  onTestFinished(setFocusAfterModalLoss(fallback));
  const holder = addToBody('<button id="opener">Open</button><button id="target">Sign in</button>');
  const opener = holder.querySelector<HTMLElement>("#opener")!;
  focusAfterModalCloses(() => holder.querySelector<HTMLElement>("#target"));
  opener.focus();
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS);
  expect(document.activeElement).toBe(opener);
  expect(fallback).not.toHaveBeenCalled();
  // Nor does the fallback move it when no target was given.
  focusAfterModalCloses();
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS);
  expect(document.activeElement).toBe(opener);
  expect(fallback).not.toHaveBeenCalled();
});

it("moves no focus once it was cancelled, and a later call starts it afresh", () => {
  fakeTimers();
  const fallback = vi.fn();
  onTestFinished(setFocusAfterModalLoss(fallback));
  const holder = addToBody('<button id="target">Sign in</button>');
  const target = holder.querySelector<HTMLElement>("#target")!;
  focusAfterModalCloses(() => target);
  cancelFocusAfterModalCloses();
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS * 2);
  expect(document.activeElement).toBe(document.body);
  expect(fallback).not.toHaveBeenCalled();
  focusAfterModalCloses(() => target);
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS);
  expect(document.activeElement).toBe(target);
});

it("moves focus once for a call that replaces an earlier one still waiting", () => {
  fakeTimers();
  const fallback = vi.fn();
  onTestFinished(setFocusAfterModalLoss(fallback));
  focusAfterModalCloses();
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS - 1);
  focusAfterModalCloses();
  vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS - 1);
  expect(fallback).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(fallback).toHaveBeenCalledTimes(1);
});
