// @vitest-environment jsdom
import { messageText } from "../../i18n/catalog";
import { act } from "react";
import { setInteractionModality } from "react-aria";
import { expect, it, onTestFinished, vi } from "vitest";

import { componentRoot } from "../rootTestSupport";
import { partSelector } from "../../primitives";
import { DaemonProvider, type Daemon } from "../../store";
import { testDaemon } from "../../test/testDaemon";
import { errorAlerts } from "../alerts/errorAlerts";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../announce/StatusAnnouncer";
import { ErrorAlerts } from "../../shell/ErrorAlerts";
import { DirectoryPicker, pickerStart } from "./DirectoryPicker";
import { CodedError } from "../../errors/codedError";
import { fakeTimers } from "../../test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mountPicker(request: Daemon["request"], { initialPath, alerts = false }: { initialPath?: string; alerts?: boolean } = {}) {
  const daemon = testDaemon({ request });
  const onPick = vi.fn();
  const { root } = componentRoot();
  await act(async () =>
    root.render(
      <DaemonProvider value={daemon}>
        <DirectoryPicker title="Choose directory" initialPath={initialPath} onPick={onPick} onClose={() => {}} />
        {alerts && <ErrorAlerts daemon={daemon} />}
      </DaemonProvider>,
    ),
  );
  return onPick;
}

// Enter lists the path typed, which needs focus in the path field as the picker opens.
it("opens with focus in the path field", async () => {
  act(() => setInteractionModality("pointer"));
  await mountEmptyListing("/home");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Directory path");
  // So that focus lost later, with an alert acknowledged, comes back here (`focusAfterLoss`).
  expect(document.activeElement?.hasAttribute("data-opening-focus")).toBe(true);
});

it("shows a listing failure in an Alert with its reason and Try again, and opens no error alert dialog", async () => {
  fakeTimers();
  const request = vi.fn().mockRejectedValueOnce(new Error("Permission denied")).mockResolvedValue({ type: "dir_listing", id: null, path: "/home", entries: [] });
  await mountPicker(request, { alerts: true });
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  const alert = document.querySelector(partSelector.alert)!;
  expect(alert.querySelector(partSelector.alertTitle)?.textContent).toBe(messageText("en", "directoryPicker.failed"));
  expect(alert.textContent).toContain(messageText("en", "error.unexpected.summary"));
  expect(alert.textContent).not.toContain("Permission denied");
  // The first listing comes with the path field taking focus, so its announcement waits that out.
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(messageText("en", "error.unexpected.summary"));
  const retry = [...alert.querySelectorAll("button")].find((button) => button.textContent === "Try again")!;
  await act(async () => retry.click());
  expect(request).toHaveBeenCalledTimes(2);
  expect(document.querySelector(partSelector.alert)).toBeNull();
});

it("reports a failed Try again in the error alert dialog and leaves the first-listing Alert as it was, focus on Try again", async () => {
  fakeTimers();
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  const request = vi.fn().mockRejectedValue(new Error("Permission denied"));
  await mountPicker(request);
  await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(report).not.toHaveBeenCalled();
  const first = document.querySelector('[role="alert"]')!;
  const retry = [...document.querySelectorAll(`${partSelector.alert} button`)].find((button) => button.textContent === "Try again") as HTMLButtonElement;
  act(() => retry.focus());
  await act(async () => retry.click());
  expect(request).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]![0].title).toBe(messageText("en", "directoryPicker.navigationFailedTitle"));
  // The dialog alone speaks the repeat: the Alert is the one from opening, neither replaced nor announced again.
  expect(document.querySelector('[role="alert"]')).toBe(first);
  expect(document.activeElement).toBe(retry);
});

it("reports a failed Go before any listing in the error alert dialog, and the first-listing Alert stays", async () => {
  fakeTimers();
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  const request = vi.fn().mockRejectedValue(new Error("Permission denied"));
  await mountPicker(request);
  expect(report).not.toHaveBeenCalled();
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Go")!.click());
  expect(request).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]![0].title).toBe(messageText("en", "directoryPicker.navigationFailedTitle"));
  expect(document.querySelectorAll(partSelector.alert)).toHaveLength(1);
});

it("keeps Try again where it is, pending and focused, while its listing is out", async () => {
  fakeTimers();
  let finish!: (error: Error) => void;
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error("Permission denied"))
    .mockReturnValueOnce(new Promise((_, reject) => void (finish = reject)));
  await mountPicker(request);
  await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  const retry = [...document.querySelectorAll(`${partSelector.alert} button`)].find((button) => button.textContent === "Try again") as HTMLButtonElement;
  act(() => retry.focus());
  await act(async () => retry.click());
  expect(request).toHaveBeenCalledTimes(2);
  expect(document.querySelector(partSelector.alert)).not.toBeNull();
  expect(retry.isConnected).toBe(true);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(retry.hasAttribute("data-pending")).toBe(true);
  expect(document.activeElement).toBe(retry);
  await act(async () => retry.click());
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => finish(new Error("Permission denied")));
  expect(retry.isConnected).toBe(true);
  expect(retry.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(retry);
});

const option = (name: string) => [...document.querySelectorAll('[role="option"]')].find((item) => item.getAttribute("aria-label") === name) as HTMLElement | undefined;

it.each([
  ["an entry", () => option("code")!.click()],
  ["Go", () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Go")!.click()],
  ["the parent row", () => option("Parent directory")!.click()],
])("reports a failed navigation via %s in the error dialog and keeps the previous listing", async (_, navigate) => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  const entries = [{ name: "code", path: "/home/me/code", is_git_repo: false }];
  const request = vi.fn()
    .mockResolvedValueOnce({ type: "dir_listing", id: null, path: "/home/me", entries })
    .mockRejectedValueOnce(new Error("Permission denied"));
  await mountPicker(request);
  expect(option("code")).toBeDefined();
  await act(async () => navigate());
  expect(request).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]![0].title).toBe(messageText("en", "directoryPicker.navigationFailedTitle"));
  // The failure is the error alert dialog's to show, not the picker's: no Alert, no mark, no loose text.
  expect(document.querySelector(partSelector.alert)).toBeNull();
  expect(document.querySelector("[data-status-mark]")).toBeNull();
  expect(document.body.textContent).not.toContain(messageText("en", "directoryPicker.failed"));
  // The previous listing and its path stay.
  expect(option("code")).toBeDefined();
  expect((document.querySelector('input[aria-label="Directory path"]') as HTMLInputElement).value).toBe("/home/me");
});

async function mountEmptyListing(path: string): Promise<HTMLElement> {
  const request = vi.fn(async () => ({ type: "dir_listing", id: null, path, entries: [] }));
  await mountPicker(request as Daemon["request"]);
  return document.body;
}

it("shows an empty listing as the shared compact row in a disabled option, under the parent row", async () => {
  const body = await mountEmptyListing("/home/me");
  const options = [...body.querySelectorAll('[role="option"]')];
  expect(options.map((option) => option.getAttribute("aria-label") ?? option.textContent)).toEqual(["Parent directory", "No subdirectories"]);
  const empty = options[1]!;
  expect(empty.getAttribute("aria-disabled")).toBe("true");
  // The shared compact empty row: a glyph and a message in a plain row, with no heading and no button.
  expect(empty.querySelector(`${partSelector.emptyState} svg`)).not.toBeNull();
  expect(empty.querySelector("h2, h3, button")).toBeNull();
});

it("shows an empty listing at the root as the only option, with no parent row", async () => {
  const body = await mountEmptyListing("/");
  const options = [...body.querySelectorAll('[role="option"]')];
  expect(options).toHaveLength(1);
  expect(options[0]!.textContent).toBe(messageText("en", "directoryPicker.empty"));
  expect(options[0]!.getAttribute("aria-disabled")).toBe("true");
  expect(options[0]!.querySelector(`${partSelector.emptyState} svg`)).not.toBeNull();
});

// A listing held up (a volume's file-access prompt left unanswered) can answer after one the user asked for later.
it("keeps the latest listing when an earlier one answers after it", async () => {
  let answerFirst!: (event: unknown) => void;
  const request = vi.fn()
    .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
    .mockResolvedValue({ type: "dir_listing", id: null, path: "/later", entries: [] });
  const onPick = await mountPicker(request, { initialPath: "/slow" });
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Go")!.click());
  await act(async () => answerFirst({ type: "dir_listing", id: null, path: "/slow", entries: [] }));
  expect((document.querySelector('[aria-label="Directory path"]') as HTMLInputElement).value).toBe("/later");
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Select this directory")!.click());
  expect(onPick).toHaveBeenCalledWith("/later");
});

it("takes an earlier listing that answers after a later one failed, which changed nothing, keeping the path asked for", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  let answerFirst!: (event: unknown) => void;
  const request = vi.fn()
    .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
    .mockRejectedValue(new Error("Permission denied"));
  await mountPicker(request, { initialPath: "/slow" });
  const field = document.querySelector('[aria-label="Directory path"]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "/denied");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Go")!.click());
  expect(report).toHaveBeenCalledOnce();
  await act(async () => answerFirst({ type: "dir_listing", id: null, path: "/slow", entries: [{ name: "listed-late", path: "/slow/listed-late", is_git_repo: false }] }));
  expect(document.body.textContent).toContain("listed-late");
  expect(field.value).toBe("/denied");
  expect([...document.querySelectorAll("button")].find((button) => button.textContent === messageText("en", "directoryPicker.select"))?.hasAttribute("disabled")).toBe(true);
});

it("keeps the user's navigation when the opening listing's walk up to an ancestor answers first", async () => {
  let failFirst!: (error: unknown) => void;
  let answerGo!: (event: unknown) => void;
  const request = vi.fn()
    .mockReturnValueOnce(new Promise((_, reject) => (failFirst = reject)))
    .mockReturnValueOnce(new Promise((resolve) => (answerGo = resolve)))
    .mockResolvedValue({ type: "dir_listing", id: null, path: "/", entries: [] });
  await mountPicker(request, { initialPath: "/missing" });
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Go")!.click());
  await act(async () => failFirst(new CodedError("missing", "path_not_found", {})));
  expect(request).toHaveBeenCalledTimes(3);
  await act(async () => answerGo({ type: "dir_listing", id: null, path: "/later", entries: [] }));
  expect((document.querySelector('[aria-label="Directory path"]') as HTMLInputElement).value).toBe("/later");
});

it.each([
  { typed: "/srv/code", start: "/srv/code" },
  { typed: " /srv/code ", start: "/srv/code" },
  { typed: "~", start: "~" },
  { typed: "~/code", start: "~/code" },
  { typed: "", start: "~" },
  { typed: "code/a", start: "~" },
  { typed: "~other", start: "~" },
])("starts the picker at $start for the typed '$typed'", ({ typed, start }) => {
  expect(pickerStart(typed)).toBe(start);
});

it.each([
  { typed: "C:\\code", start: "C:\\code" },
  { typed: " \\\\server\\share ", start: "\\\\server\\share" },
  { typed: "~\\code", start: "~\\code" },
  { typed: "/srv/code", start: "~" },
  { typed: "code\\a", start: "~" },
])("starts the picker at $start for '$typed' on a Windows host", ({ typed, start }) => {
  expect(pickerStart(typed, "windows")).toBe(start);
});
