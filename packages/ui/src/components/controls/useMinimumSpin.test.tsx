// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { fakeTimers } from "../../test/clock";
import { MIN_SPIN_MS, useMinimumSpin } from "./useMinimumSpin";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount() {
  fakeTimers();
  let held!: ReturnType<typeof useMinimumSpin>;
  function Probe() {
    held = useMinimumSpin();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  onTestFinished(() => act(() => root.unmount()));
  return { spinning: () => held.spinning, spin: (refresh: Promise<unknown>) => act(() => held.spin(refresh)) };
}

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

it("spins for the minimum time when the refresh settles at once", async () => {
  const probe = mount();
  expect(probe.spinning()).toBe(false);
  probe.spin(Promise.resolve());
  expect(probe.spinning()).toBe(true);
  await advance(MIN_SPIN_MS - 1);
  expect(probe.spinning()).toBe(true);
  await advance(1);
  expect(probe.spinning()).toBe(false);
});

it("keeps spinning while the refresh is out, past the minimum", async () => {
  const probe = mount();
  let settle!: () => void;
  probe.spin(new Promise<void>((resolve) => (settle = resolve)));
  await advance(MIN_SPIN_MS * 3);
  expect(probe.spinning()).toBe(true);
  settle();
  await advance(0);
  expect(probe.spinning()).toBe(false);
});

it("counts each press, spinning until the last one settles", async () => {
  const probe = mount();
  probe.spin(Promise.resolve());
  await advance(MIN_SPIN_MS / 2);
  probe.spin(Promise.resolve());
  await advance(MIN_SPIN_MS / 2);
  expect(probe.spinning()).toBe(true);
  await advance(MIN_SPIN_MS / 2);
  expect(probe.spinning()).toBe(false);
});
