// @vitest-environment jsdom
import { act } from "react";
import { expect, it } from "vitest";

import { fakeTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { RequestScript } from "./RequestScript";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SCRIPT = "set -e\n  echo \"a <b>bold</b> **move**\"\n";

it("is folded to begin with, labelled as the session's own, and shows the script verbatim as plain text once opened", async () => {
  fakeTimers();
  const container = mountHost(<RequestScript text={SCRIPT} />);
  const trigger = container.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(trigger.textContent).toBe("Script written by the session");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const block = container.querySelector("pre")!;
  expect(block.textContent).toBe(SCRIPT);
  expect(block.querySelector("b, strong")).toBeNull();
  expect(block.closest("[dir=ltr]")).not.toBeNull();
});
