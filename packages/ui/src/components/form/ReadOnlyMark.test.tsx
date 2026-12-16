// @vitest-environment jsdom
import { expect, it } from "vitest";

import { mountForTooltip, openPopover, press } from "../hint/tooltipTestSupport";
import { ReadOnlyMark } from "./ReadOnlyMark";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([
  [undefined, "Read-only"],
  ["Provided by the plugin.", "Provided by the plugin."],
])("explains the lock without adding a tab stop when its reason is %s", (reason, message) => {
  const root = mountForTooltip(<ReadOnlyMark reason={reason} descriptionId="lock-reason" />);
  const mark = root.querySelector<HTMLElement>('[role="presentation"]')!;
  expect(mark.tabIndex).toBe(-1);
  expect(mark.querySelector("svg")).not.toBeNull();
  expect(root.querySelector("#lock-reason")?.textContent).toBe(reason);
  press(mark, "pen");
  expect(openPopover()?.textContent).toBe(message);
});
