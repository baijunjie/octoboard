// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { PANEL_FLASH_MS } from "../components/panel/PanelFlash";
import { fakeTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { usePanelFlash } from "./usePanelFlash";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(keys: Record<string, string>, ready = true, epoch = "") {
  fakeTimers();
  let flashes!: ReturnType<typeof usePanelFlash>["flashes"];
  let request!: ReturnType<typeof usePanelFlash>["request"];
  function Probe({ keys, ready, epoch }: { keys: Record<string, string>; ready: boolean; epoch: string }) {
    ({ flashes, request } = usePanelFlash(keys, ready, epoch));
    return null;
  }
  const host = mountHost(<Probe keys={keys} ready={ready} epoch={epoch} />);
  return { flashes: () => flashes, request: (kind: string) => act(() => request(kind)), render: (next: Record<string, string>, nextReady = true, nextEpoch = epoch) => host.render(<Probe keys={next} ready={nextReady} epoch={nextEpoch} />) };
}

it("flashes a panel that goes from closed to open, including the first one", () => {
  const test = mount({});
  test.render({ files: "project:p" });
  expect(Object.keys(test.flashes())).toEqual(["files"]);
});

it("does not flash what is open as the window starts", () => {
  const test = mount({ files: "project:p", terminal: "terminal:p" });
  expect(test.flashes()).toEqual({});
  test.render({ files: "project:p", terminal: "terminal:p" });
  expect(test.flashes()).toEqual({});
});

it("does not flash what the first snapshot of the daemon brings in", () => {
  const test = mount({}, false);
  test.render({ files: "project:p" }, false);
  test.render({ files: "project:p" }, true);
  expect(test.flashes()).toEqual({});
  test.render({ files: "project:p", report: "project:p|s" });
  expect(Object.keys(test.flashes())).toEqual(["report"]);
});

it("flashes the open panels whose content passes to another owner, and only those", () => {
  const test = mount({ files: "project:a", terminal: "terminal:x" });
  test.render({ files: "project:b", terminal: "terminal:x" });
  expect(Object.keys(test.flashes())).toEqual(["files"]);
});

it("flashes a Report panel whose session changes", () => {
  const test = mount({ report: "project:p|s1" });
  test.render({ report: "project:p|s2" });
  expect(Object.keys(test.flashes())).toEqual(["report"]);
});

it("hands a new token at each flash of the same panel, so its frame plays again", () => {
  const test = mount({ files: "project:a" });
  test.render({ files: "project:b" });
  const first = test.flashes().files;
  test.render({ files: "project:a" });
  expect(test.flashes().files).not.toBe(first);
});

it("flashes again when a panel is closed and opened", () => {
  const test = mount({ files: "project:a" });
  test.render({});
  test.render({ files: "project:a" });
  expect(Object.keys(test.flashes())).toEqual(["files"]);
});

it("does not flash for a re-render with the same panels", () => {
  const test = mount({ files: "project:a" });
  test.render({ files: "project:a" });
  expect(test.flashes()).toEqual({});
});

it("drops a flash once its time is up", () => {
  const test = mount({});
  test.render({ files: "project:p" });
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS - 1));
  expect(Object.keys(test.flashes())).toEqual(["files"]);
  act(() => void vi.advanceTimersByTime(1));
  expect(test.flashes()).toEqual({});
});

it("flashes a panel on request although it is open on the same content, with a new token each time", () => {
  const test = mount({ files: "project:p" });
  test.request("files");
  const first = test.flashes().files;
  expect(first).toBeDefined();
  test.request("files");
  expect(test.flashes().files).not.toBe(first);
});

it("ignores a request before the first snapshot of the daemon", () => {
  const test = mount({ files: "project:p" }, false);
  test.request("files");
  expect(test.flashes()).toEqual({});
});

it("takes what a change of epoch brings as the baseline, and flashes what changes after it", () => {
  const test = mount({ terminal: "terminal:x" }, true, "floating");
  test.render({ terminal: "terminal:x", files: "project:p" }, true, "docked");
  expect(test.flashes()).toEqual({});
  test.render({ terminal: "terminal:x" }, true, "floating");
  expect(test.flashes()).toEqual({});
  test.render({ terminal: "terminal:x", report: "project:p|s" }, true, "floating");
  expect(Object.keys(test.flashes())).toEqual(["report"]);
});

it("drops each flash a time after its own, not after the last one", () => {
  const test = mount({});
  test.render({ files: "project:p" });
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS - 100));
  test.render({ files: "project:p", report: "project:p|s" });
  expect(Object.keys(test.flashes()).sort()).toEqual(["files", "report"]);
  act(() => void vi.advanceTimersByTime(100));
  expect(Object.keys(test.flashes())).toEqual(["report"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS - 100));
  expect(test.flashes()).toEqual({});
});
