import { expect, it } from "vitest";

import { formatPercent } from "./percent";

it("words a fraction as a whole percentage in the language's own format", () => {
  expect(formatPercent("en", 1.5)).toBe("150%");
  expect(formatPercent("en", 0.25)).toBe("25%");
  expect(formatPercent("en", 0.126)).toBe("13%");
  expect(formatPercent("ar", 1.5)).toBe(new Intl.NumberFormat("ar", { style: "percent" }).format(1.5));
});
