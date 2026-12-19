import { expect, it } from "vitest";

import { isGitDelivery } from "./gitWorkflow";

it.each([
  ["ask", true],
  ["merge", true],
  ["merge_and_push", true],
  ["pull_request", true],
  ["merge-and-push", false],
  ["carrier_pigeon", false],
  [null, false],
])("tells whether %s is a delivery this build knows", (value, known) => {
  expect(isGitDelivery(value)).toBe(known);
});
