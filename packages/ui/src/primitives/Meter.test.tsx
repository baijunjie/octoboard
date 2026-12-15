// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { mountHost } from "../test/mountHost";
import { Meter } from "./Meter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const meter = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-slot="meter"]')!;
const markers = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-slot="meter-marker"]'));

describe("the meter's marker", () => {
  it("draws no marker element where none is given", () => {
    const container = mountHost(<Meter label="Session" value={40} />);
    expect(meter(container)).not.toBeNull();
    expect(markers(container)).toHaveLength(0);
  });

  it.each([0, 57.14, 100])("draws a marker at %s%% of the track's length from the reading direction's start, kept within the track's ends", (marker) => {
    const container = mountHost(<Meter label="Session" value={40} marker={marker} />);
    const [tick, ...rest] = markers(container);
    expect(rest).toHaveLength(0);
    // jsdom's serializer drops the `calc()` wrappers inside `clamp()`, so the position is matched without them.
    const written = tick!.getAttribute("style")!.replace(/\s+/g, " ");
    expect(written).toContain("inset-inline-start");
    expect(written).toContain(`${marker}% - 1px`);
    expect(written).toMatch(/clamp\(0px, /);
    expect(written).toContain("100% - 2px");
  });

  it("hides the marker from assistive technology and keeps it out of the track, where it would be clipped", () => {
    const container = mountHost(<Meter label="Session" value={40} marker={25} />);
    const tick = markers(container)[0]!;
    expect(tick.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(meter(container).contains(tick)).toBe(true);
    expect(container.querySelector('[data-slot="meter-track"]')).not.toBeNull();
    expect(tick.closest('[data-slot="meter-track"]')).toBeNull();
  });

  it("leaves the meter's name and value as they are", () => {
    const plain = meter(mountHost(<Meter label="Session" value={40} valueLabel="40% remaining" />));
    const marked = meter(mountHost(<Meter label="Session" value={40} valueLabel="40% remaining" marker={25} />));
    for (const attribute of ["aria-label", "aria-valuenow", "aria-valuetext", "role"]) {
      expect(marked.getAttribute(attribute)).toBe(plain.getAttribute(attribute));
    }
    expect(marked.getAttribute("aria-label")).toBe("Session");
    expect(marked.getAttribute("aria-valuenow")).toBe("40");
  });
});
