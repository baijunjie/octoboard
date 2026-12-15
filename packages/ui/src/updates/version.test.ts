import { describe, expect, it } from "vitest";

import { isNewerByPrecedence } from "./version";

describe("isNewerByPrecedence", () => {
  it.each([
    ["0.2.3", "0.2.2"],
    ["0.3.0", "0.2.9"],
    ["1.0.0", "0.99.99"],
    // Numbers compare as numbers, not as text.
    ["0.10.0", "0.9.0"],
    ["0.0.10", "0.0.9"],
    // A release is newer than its own prereleases.
    ["1.0.0", "1.0.0-rc.1"],
    ["1.0.0", "1.0.0-beta"],
    // The numbers decide before the prerelease does.
    ["1.0.1-beta.1", "1.0.0"],
    ["1.1.0-alpha", "1.0.9"],
    // The identifiers of a prerelease one by one: numbers as numbers, words as text.
    ["1.0.0-beta.2", "1.0.0-beta.1"],
    ["1.0.0-beta.11", "1.0.0-beta.2"],
    ["1.0.0-beta", "1.0.0-alpha"],
    ["1.0.0-rc.1", "1.0.0-beta.9"],
    // A number is below a word.
    ["1.0.0-alpha", "1.0.0-1"],
    // A shorter list is below the longer it starts.
    ["1.0.0-alpha.1", "1.0.0-alpha"],
    ["1.0.0-alpha.beta", "1.0.0-alpha.1"],
    // Spec's own order.
    ["1.0.0-alpha.beta", "1.0.0-alpha.1"],
    ["1.0.0-beta", "1.0.0-alpha.beta"],
    ["1.0.0-beta.2", "1.0.0-beta"],
    ["1.0.0-rc.1", "1.0.0-beta.11"],
    ["1.0.0", "1.0.0-rc.1"],
  ])("%s is newer than %s", (candidate, held) => {
    expect(isNewerByPrecedence(candidate, held)).toBe(true);
    // And never the other way round: a going back is never newer.
    expect(isNewerByPrecedence(held, candidate)).toBe(false);
  });

  it.each([
    ["1.0.0", "1.0.0"],
    ["1.0.0-beta.1", "1.0.0-beta.1"],
    // Build metadata is ignored.
    ["1.0.0+build.2", "1.0.0+build.1"],
    ["1.0.0-beta.1+a", "1.0.0-beta.1+b"],
  ])("%s is not newer than %s, nor the reverse", (candidate, held) => {
    expect(isNewerByPrecedence(candidate, held)).toBe(false);
    expect(isNewerByPrecedence(held, candidate)).toBe(false);
  });

  it("reads a leading v and surrounding spaces as part of the version", () => {
    expect(isNewerByPrecedence("v0.3.0", "0.2.0")).toBe(true);
    expect(isNewerByPrecedence(" 0.3.0 ", "v0.2.0")).toBe(true);
  });

  it.each([
    ["", "1.0.0"],
    ["1.0.0", ""],
    ["latest", "1.0.0"],
    ["1.0.0", "unknown"],
    ["1.0", "0.9.0"],
    ["2.0.0", "1.0"],
    ["not", "a version"],
  ])("is false where either of %j and %j is not a version, so nothing unsure is offered", (candidate, held) => {
    expect(isNewerByPrecedence(candidate, held)).toBe(false);
  });
});
