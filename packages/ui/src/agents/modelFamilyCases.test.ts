import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { modelFamilyOf } from "./providers";

/** The cases of `apps/daemon/testdata/model_family_cases.json`, which the daemon's `model_family_of` runs too
 * (`apps/daemon/src/providers/mod.rs`). */
const { cases } = JSON.parse(
  readFileSync(new URL("../../../../apps/daemon/testdata/model_family_cases.json", pathToFileURL(`${import.meta.dirname}/`)), "utf8"),
) as { cases: { value: string; family: { provider: string; family: string } | null }[] };

describe("the model families shared with the daemon", () => {
  it.each(cases.map(({ value, family }) => [JSON.stringify(value), value, family] as const))("%s", (_, value, family) => {
    expect(modelFamilyOf(value) ?? null).toEqual(family);
  });
});
