// Shared by the project browser's tests: the fixtures, and mounting `children` in the providers
// they render inside.
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

import type { RequestHandler } from "../requests";
import { forwardAlerts } from "../components/alerts/alertTestSupport";
import type { PlatformAdapter } from "../platform";
import { isolate } from "../i18n/isolate";
import type { ChangeEntry, LineStats } from "../protocol";
import type { State } from "../store";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import type { ChangeViewState } from "./git/changeView";
import { BROWSER_HOST } from "../test/hosts";

/** Presses Tab on `element`, with Option held for `altKey`, and returns where the key put focus for
 * the browser's own move to go on from, and whether that move was left to happen. jsdom makes no such
 * move, so the collection's later effects can pull focus back to its row; only the first move counts. */
export function pressTab(element: HTMLElement, { altKey = false, shiftKey = false } = {}): { movedTo: EventTarget | null; unprevented: boolean } {
  act(() => element.focus());
  let movedTo: EventTarget | null = null;
  const record = (event: FocusEvent) => (movedTo ??= event.target);
  document.addEventListener("focusin", record);
  let unprevented = true;
  act(() => {
    unprevented = element.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", altKey, shiftKey, bubbles: true, cancelable: true }));
    element.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", altKey, shiftKey, bubbles: true }));
  });
  document.removeEventListener("focusin", record);
  return { movedTo, unprevented };
}

/** A modified file, in the staged or the unstaged section, with the lines the daemon counted for it. */
export const change = (group: "staged" | "unstaged", path: string, stats?: LineStats): ChangeEntry => ({
  group,
  old: { state: "present", path, kind: "file", source: { kind: "index", worktree: "w", blob: "b" } },
  new: { state: "present", path, kind: "file", source: { kind: "live", root_id: "r", version: "v" } },
  ...(stats ? { stats } : {}),
});

/** The file row named `name`, found by its accessible name. */
export const rowOf = (container: HTMLElement, name: string): HTMLElement =>
  [...container.querySelectorAll<HTMLElement>("[role=row]")].find((row) => row.getAttribute("aria-label")?.startsWith(isolate(name)))!;

/** A file a commit changed, in the committed section. */
export const committedChange = (path: string): ChangeEntry => ({
  group: "committed",
  old: { state: "present", path, kind: "file", source: { kind: "commit", commit: "p", branch: null, blob: "b" } },
  new: { state: "present", path, kind: "file", source: { kind: "commit", commit: "c", branch: null, blob: "b2" } },
});

/** A `ChangeViewState` for a list that does nothing of its own, with `view` over it. The toggle the
 * filter field hands keyboard focus to as it goes lives outside the list, so a stand-in for it is
 * put in the document and taken out again when the test ends. */
export function changeViewFixture(view: Partial<ChangeViewState> = {}): ChangeViewState {
  const toggle = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => toggle.remove());
  return {
    layout: "flat",
    collapsed: new Set(),
    onCollapsedChange: () => {},
    filterOpen: false,
    onFilterOpenChange: () => {},
    filter: "",
    onFilterChange: () => {},
    includeIgnored: false,
    onIncludeIgnoredChange: () => {},
    filterToggleRef: { current: toggle },
    ...view,
  };
}

interface NotificationSpies {
  notice: (message: string) => void;
  error: (message: string) => void;
}

interface MountRowsOptions {
  request?: RequestHandler;
  /** The platform the rows render on: a browser at a non-loopback address unless `kind` and `isLocal` say otherwise (the
   * daemon host's actions are offered only for `"tauri"` and `isLocal: true`). */
  kind?: PlatformAdapter["kind"];
  isLocal?: boolean;
  clipboard?: PlatformAdapter["clipboard"];
  /** Where the daemon's notifications go. */
  notifications?: NotificationSpies;
  /** What the daemon's store holds; without it, the state before the first snapshot. */
  state?: Partial<State>;
}

/**
 * Renders `children` into a container of its own and returns that container, inside the platform
 * and daemon a change row needs.
 *
 * The root is unmounted when the test ends, not merely wiped from the document: the unmount takes a
 * row's menu popover (portalled to `<body>`) with it, and it runs the effect cleanups, which is
 * what clears the timers the tree still has running — the list's status region
 * (`StatusAnnouncer`) delays its first write by one. Left mounted, such a timer fires after the
 * test file is done, updates state outside `act`, and React schedules that work into a jsdom that
 * is being torn down: the scheduler then dies on the missing `window`, as an unhandled error the
 * whole run is blamed for.
 */
export function mountRows(children: React.ReactNode, { request, kind = "browser", isLocal, clipboard, notifications = { notice: () => {}, error: () => {} }, state }: MountRowsOptions = {}): HTMLElement {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  // The error alerts go where the daemon's notifications do.
  onTestFinished(forwardAlerts(notifications.error));
  const daemon = testDaemon({ isLocal, state, request, showNotice: notifications.notice });
  act(() => root.render(<TestHost daemon={daemon} platform={{ kind, host: BROWSER_HOST, clipboard }}>{children}</TestHost>));
  return container;
}

/** Gives every element the size `size` holds, as react-aria reads it, so the list virtualizes as it
 * does in a browser rather than rendering every row as it does under test by default. */
export function sizedElements(size: { width: number; height: number }) {
  for (const [name, read] of [["clientWidth", () => size.width], ["clientHeight", () => size.height]] as const) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: read });
  }
  onTestFinished(() => {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  });
}
