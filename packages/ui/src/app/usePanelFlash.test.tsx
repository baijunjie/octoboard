// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { PANEL_FLASH_MS } from "../components/panel/PanelFlash";
import { fakeTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { usePanelFlash } from "./usePanelFlash";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(kinds: string[], ready = true, epoch = "") {
  fakeTimers();
  let flashes!: ReturnType<typeof usePanelFlash>["flashes"];
  let request!: ReturnType<typeof usePanelFlash>["request"];
  function Probe({ kinds, ready, epoch }: { kinds: string[]; ready: boolean; epoch: string }) {
    ({ flashes, request } = usePanelFlash(kinds, ready, epoch));
    return null;
  }
  const host = mountHost(<Probe kinds={kinds} ready={ready} epoch={epoch} />);
  return {
    flashes: () => flashes,
    request: (kind: string) => act(() => request(kind)),
    render: (next: string[], nextReady = true, nextEpoch = epoch) => host.render(<Probe kinds={next} ready={nextReady} epoch={nextEpoch} />),
    /** A request and a change of what is open in one batch, as a click handler makes them. */
    requestWith: (kind: string, next: string[]) =>
      act(() => {
        request(kind);
        host.render(<Probe kinds={next} ready epoch={epoch} />);
      }),
  };
}

it("flashes a panel that goes from closed to open, including the first one", () => {
  const test = mount([]);
  test.render(["files"]);
  expect(Object.keys(test.flashes())).toEqual(["files"]);
});

it("flashes only the panels that open, not those already open", () => {
  const test = mount(["terminal"]);
  test.render(["terminal", "files"]);
  expect(Object.keys(test.flashes())).toEqual(["files"]);
});

it("does not flash what is open as the window starts", () => {
  const test = mount(["files", "terminal"]);
  expect(test.flashes()).toEqual({});
  test.render(["files", "terminal"]);
  expect(test.flashes()).toEqual({});
});

it("does not flash what the first snapshot of the daemon brings in", () => {
  const test = mount([], false);
  test.render(["files"], false);
  test.render(["files"], true);
  expect(test.flashes()).toEqual({});
  test.render(["files", "report"]);
  expect(Object.keys(test.flashes())).toEqual(["report"]);
});

it("does not flash a panel that stays on screen while what it shows changes", () => {
  const test = mount(["files", "terminal"]);
  test.render(["files", "terminal"]);
  expect(test.flashes()).toEqual({});
});

it("flashes only the requested panel when the request leaves the other panels on screen", () => {
  const test = mount(["files", "terminal"]);
  test.requestWith("processes", ["files", "terminal", "processes"]);
  expect(Object.keys(test.flashes())).toEqual(["processes"]);
});

it("flashes the requested panel and the panels that come on screen with it, not those that stay", () => {
  const test = mount(["terminal"]);
  test.requestWith("processes", ["terminal", "files", "processes"]);
  expect(Object.keys(test.flashes()).sort()).toEqual(["files", "processes"]);
});

it("hands a new token at each flash of the same panel, so its frame plays again", () => {
  const test = mount(["files"]);
  test.render([]);
  test.render(["files"]);
  const first = test.flashes().files;
  test.render([]);
  test.render(["files"]);
  expect(test.flashes().files).not.toBe(first);
});

it("does not flash for a re-render with the same panels", () => {
  const test = mount(["files"]);
  test.render(["files"]);
  expect(test.flashes()).toEqual({});
});

it("drops a flash once its time is up", () => {
  const test = mount([]);
  test.render(["files"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS - 1));
  expect(Object.keys(test.flashes())).toEqual(["files"]);
  act(() => void vi.advanceTimersByTime(1));
  expect(test.flashes()).toEqual({});
});

it("flashes a panel on request although it is already open, with a new token each time", () => {
  const test = mount(["files"]);
  test.request("files");
  const first = test.flashes().files;
  expect(first).toBeDefined();
  test.request("files");
  expect(test.flashes().files).not.toBe(first);
});

it("ignores a request before the first snapshot of the daemon", () => {
  const test = mount(["files"], false);
  test.request("files");
  expect(test.flashes()).toEqual({});
});

it("takes what a change of layout brings as the baseline, and flashes what opens after it", () => {
  const test = mount(["terminal"], true, "floating");
  test.render(["terminal", "files"], true, "docked");
  expect(test.flashes()).toEqual({});
  test.render(["terminal"], true, "floating");
  expect(test.flashes()).toEqual({});
  test.render(["terminal", "report"], true, "floating");
  expect(Object.keys(test.flashes())).toEqual(["report"]);
});

it("drops each flash a time after its own, not after the last one", () => {
  const test = mount([]);
  test.render(["files"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS - 100));
  test.render(["files", "report"]);
  expect(Object.keys(test.flashes()).sort()).toEqual(["files", "report"]);
  act(() => void vi.advanceTimersByTime(100));
  expect(Object.keys(test.flashes())).toEqual(["report"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS - 100));
  expect(test.flashes()).toEqual({});
});

it("flashes a panel opened right after a request, as any panel that opens", () => {
  const test = mount(["files"]);
  test.request("files");
  test.render(["files", "terminal"]);
  expect(Object.keys(test.flashes()).sort()).toEqual(["files", "terminal"]);
});

it("does not flash when the panels on screen only change their order", () => {
  const test = mount(["files", "terminal"]);
  test.render(["terminal", "files"]);
  expect(test.flashes()).toEqual({});
});

it("does not flash the panels that stay when another one closes", () => {
  const test = mount(["files", "terminal", "report"]);
  test.render(["files", "report"]);
  expect(test.flashes()).toEqual({});
});

it("does not flash the panels that stay when the pane passes to an owner that has others as well as them", () => {
  const test = mount(["files", "terminal"]);
  test.render(["files", "terminal", "report"]);
  expect(Object.keys(test.flashes())).toEqual(["report"]);
});

it("flashes a requested panel that is not on screen only once, when it comes on screen with the request", () => {
  const test = mount(["files"]);
  test.requestWith("terminal", ["files", "terminal"]);
  expect(Object.keys(test.flashes())).toEqual(["terminal"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS));
  expect(test.flashes()).toEqual({});
});

it("drops a requested flash a time after the request, and leaves an earlier flash its own time", () => {
  const test = mount([]);
  test.render(["files"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS - 100));
  test.request("terminal");
  expect(Object.keys(test.flashes()).sort()).toEqual(["files", "terminal"]);
  act(() => void vi.advanceTimersByTime(100));
  expect(Object.keys(test.flashes())).toEqual(["terminal"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS - 100));
  expect(test.flashes()).toEqual({});
});

it("flashes on request after a change of layout, as the layout change only takes a baseline", () => {
  const test = mount(["terminal"], true, "floating");
  test.render(["terminal"], true, "docked");
  test.request("terminal");
  expect(Object.keys(test.flashes())).toEqual(["terminal"]);
});

it("flashes on request once the daemon's first snapshot has arrived, not before", () => {
  const test = mount(["files"], false);
  test.request("files");
  test.render(["files"], true);
  expect(test.flashes()).toEqual({});
  test.request("files");
  expect(Object.keys(test.flashes())).toEqual(["files"]);
});

it("drops a requested flash of a panel that stays on screen while another comes on screen with it", () => {
  const test = mount(["terminal", "processes"]);
  test.requestWith("processes", ["terminal", "processes", "files"]);
  expect(Object.keys(test.flashes()).sort()).toEqual(["files", "processes"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS));
  expect(test.flashes()).toEqual({});
});
