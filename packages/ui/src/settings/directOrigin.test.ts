// @vitest-environment jsdom
import { expect, it } from "vitest";

import origin from "../../../../contracts/direct/v1/default-origin.txt?raw";
import { OFFICIAL_ORIGIN } from "./directManager";

it("offers the official Direct service from the shared contract", () => {
  expect(OFFICIAL_ORIGIN).toBe(origin.trim());
});
