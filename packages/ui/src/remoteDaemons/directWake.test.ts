// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

import { watchDirectWake } from "./directWake";

it("probes on visibility, resume and network changes without interpreting hidden timer delays as wake", () => {
  vi.useFakeTimers();
  const retryNow = vi.fn(async () => {});
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const network = new EventTarget();
  const original = Object.getOwnPropertyDescriptor(navigator, "connection");
  Object.defineProperty(navigator, "connection", { configurable: true, value: network });
  const stop = watchDirectWake({ retryNow });
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("resume"));
    window.dispatchEvent(new Event("online"));
    network.dispatchEvent(new Event("change"));
    vi.advanceTimersByTime(120000);
    expect(retryNow).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("resume"));
    window.dispatchEvent(new Event("online"));
    network.dispatchEvent(new Event("change"));
    expect(retryNow).toHaveBeenCalledTimes(4);
    stop();
    window.dispatchEvent(new Event("online"));
    network.dispatchEvent(new Event("change"));
    expect(retryNow).toHaveBeenCalledTimes(4);
  } finally {
    stop();
    if (original) Object.defineProperty(navigator, "connection", original);
    else Reflect.deleteProperty(navigator, "connection");
    visibility.mockRestore();
    vi.useRealTimers();
  }
});
