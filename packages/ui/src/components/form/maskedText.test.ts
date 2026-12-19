import { describe, expect, it } from "vitest";

import { maskText, unmaskEdit } from "./maskedText";

describe("maskText", () => {
  it("draws every character but a line break as the mask character, keeping the length and the lines", () => {
    expect(maskText("a")).toBe("•");
    expect(maskText("abc\ndef")).toBe("•••\n•••");
    expect(maskText("-----BEGIN KEY-----\n\nx\n")).toBe("•••••••••••••••••••\n\n•\n");
    expect(maskText("")).toBe("");
    // A character outside the basic plane counts as the units it is made of, so the mask is as long as the string.
    expect(maskText("a😀")).toHaveLength("a😀".length);
    expect(maskText("a😀")).toMatch(/^•+$/);
  });
});

describe("unmaskEdit", () => {
  // Each row: the secret, the text the field held after the edit, the caret after it, and the secret that edit means.
  it.each([
    ["typing in the middle", "abc\ndef", "•x••\n•••", 2, "axbc\ndef"],
    ["typing at the start", "abc\ndef", "x•••\n•••", 1, "xabc\ndef"],
    ["typing at the end", "abc\ndef", "•••\n•••x", 8, "abc\ndefx"],
    ["typing the mask character itself", "abc\ndef", "•••\n••••", 8, "abc\ndef•"],
    ["typing a line break", "abc", "•\n••", 2, "a\nbc"],
    ["backspace in the middle", "abc\ndef", "••\n•••", 1, "ac\ndef"],
    ["backspace at the start of a line, removing the break", "abc\ndef", "••••••", 3, "abcdef"],
    ["delete forward at the start", "abc\ndef", "••\n•••", 0, "bc\ndef"],
    ["deleting the last character", "abc", "••", 2, "ab"],
    ["pasting in the middle", "abc\ndef", "•XY••\n•••", 3, "aXYbc\ndef"],
    ["pasting lines at the end", "ab", "••x\ny", 5, "abx\ny"],
    ["replacing a selection by typing", "abc\ndef", "•Z\n•••", 2, "aZ\ndef"],
    ["selecting all and pasting", "abc\ndef", "KEY", 3, "KEY"],
    ["selecting all and deleting", "abc\ndef", "", 0, ""],
    ["typing into an empty field", "", "k", 1, "k"],
    ["an edit that changed nothing", "abc\ndef", "•••\n•••", 7, "abc\ndef"],
  ])("%s", (_name, secret, edited, caret, expected) => {
    expect(unmaskEdit(secret, edited, caret)).toBe(expected);
  });

  it("removes the characters at the caret where a deletion is among identical dots", () => {
    // The mask looks the same wherever a character went, so only the caret tells which one.
    expect(unmaskEdit("abcd", "•••", 0)).toBe("bcd");
    expect(unmaskEdit("abcd", "•••", 1)).toBe("acd");
    expect(unmaskEdit("abcd", "•••", 2)).toBe("abd");
    expect(unmaskEdit("abcd", "•••", 3)).toBe("abc");
  });

  it("infers where the edit ended from the text after it when the caret is unknown", () => {
    expect(unmaskEdit("abc\ndef", "•••\n•••Z", null)).toBe("abc\ndefZ");
    expect(unmaskEdit("abc", "••x•", null)).toBe("abxc");
    expect(unmaskEdit("abc", "KEY", null)).toBe("KEY");
  });
});
