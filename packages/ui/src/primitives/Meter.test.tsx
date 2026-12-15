// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { mountHost } from "../test/mountHost";
import { Meter } from "./Meter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const meter = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-slot="meter"]')!;
const overlay = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-testid="overlay"]');

describe("the meter's track overlay", () => {
  it("renders nothing over the track where none is given or it is not drawn", () => {
    for (const trackOverlay of [undefined, false, null] as const) {
      const container = mountHost(<Meter label="Session" value={40} trackOverlay={trackOverlay} />);
      expect(meter(container)).not.toBeNull();
      expect(meter(container).querySelector('[aria-hidden="true"]')).toBeNull();
    }
  });

  it("renders what it is given over the track, hidden from assistive technology and outside the clipped track", () => {
    const container = mountHost(<Meter label="Session" value={40} trackOverlay={<i data-testid="overlay" />} />);
    const drawn = overlay(container)!;
    expect(meter(container).contains(drawn)).toBe(true);
    expect(drawn.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="meter-track"]')).not.toBeNull();
    expect(drawn.closest('[data-slot="meter-track"]')).toBeNull();
  });

  it("leaves the meter's name and value as they are", () => {
    const plain = meter(mountHost(<Meter label="Session" value={40} valueLabel="40% remaining" />));
    const overlaid = meter(mountHost(<Meter label="Session" value={40} valueLabel="40% remaining" trackOverlay={<i />} />));
    for (const attribute of ["aria-label", "aria-valuenow", "aria-valuetext", "role"]) {
      expect(overlaid.getAttribute(attribute)).toBe(plain.getAttribute(attribute));
    }
    expect(overlaid.getAttribute("aria-label")).toBe("Session");
    expect(overlaid.getAttribute("aria-valuenow")).toBe("40");
  });
});
