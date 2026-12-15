// @vitest-environment jsdom
import { expect, it } from "vitest";

import { mountHost } from "../test/mountHost";
import { TIME_LEFT_TICK_SELECTOR, TimeLeftTick } from "./TimeLeftTick";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([0, 57.14, 100])("stands at %s%% of the track's length from the reading direction's start, kept within the track's ends", (percent) => {
  const container = mountHost(<TimeLeftTick percent={percent} />);
  const ticks = container.querySelectorAll<HTMLElement>(TIME_LEFT_TICK_SELECTOR);
  expect(ticks).toHaveLength(1);
  // jsdom's serializer drops the `calc()` wrappers inside `clamp()`, so the position is matched without them.
  const written = ticks[0]!.getAttribute("style")!.replace(/\s+/g, " ");
  expect(written).toContain("inset-inline-start");
  expect(written).toMatch(/clamp\(0px, /);
  expect(written).toContain(`${percent}% - 1px`);
  expect(written).toContain("100% - 2px");
});
