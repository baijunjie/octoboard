// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { t } from "../i18n/language";
import { MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { SEND_KEY_BINDINGS } from "./composerSetting";
import { newLineKeyName, sendKeyDescription, sendKeyName } from "./sendKeyNames";

describe("SEND_KEY_BINDINGS", () => {
  it("sends on Enter and starts a line on Shift Enter where Enter is the send key", () => {
    expect(SEND_KEY_BINDINGS.enter).toEqual({ send: { code: "Enter" }, newLine: { code: "Enter", shift: true } });
  });

  it("sends on the primary modifier with Enter and starts a line on Enter where that is the send key", () => {
    expect(SEND_KEY_BINDINGS.primary_enter).toEqual({ send: { code: "Enter", primary: true }, newLine: { code: "Enter" } });
  });
});

describe("the send key's names", () => {
  it("names Enter alone as the send key under Enter, on every host", () => {
    expect(sendKeyName("enter", t, MAC_HOST)).toBe("Enter");
    expect(sendKeyName("enter", t, WINDOWS_HOST)).toBe("Enter");
  });

  it("names the primary modifier by the host: the command sign on a Mac, Ctrl elsewhere", () => {
    expect(sendKeyName("primary_enter", t, MAC_HOST)).toBe("⌘ Enter");
    expect(sendKeyName("primary_enter", t, WINDOWS_HOST)).toBe("Ctrl Enter");
  });

  it("names Shift Enter as the new line under Enter, and Enter under the other, on every host", () => {
    for (const host of [MAC_HOST, WINDOWS_HOST]) {
      expect(newLineKeyName("enter", t, host)).toBe("Shift Enter");
      expect(newLineKeyName("primary_enter", t, host)).toBe("Enter");
    }
  });
});

describe("sendKeyDescription", () => {
  it("says which key sends and which starts a new line, each name isolated for a sentence", () => {
    expect(sendKeyDescription("enter", t, MAC_HOST)).toBe("⁨Enter⁩ sends the message and ⁨Shift Enter⁩ starts a new line. Applies to this device or browser only.");
    expect(sendKeyDescription("primary_enter", t, WINDOWS_HOST)).toBe("⁨Ctrl Enter⁩ sends the message and ⁨Enter⁩ starts a new line. Applies to this device or browser only.");
  });

  it("leaves the names bare where the text is to be matched", () => {
    expect(sendKeyDescription("primary_enter", t, MAC_HOST, false)).toBe("⌘ Enter sends the message and Enter starts a new line. Applies to this device or browser only.");
  });
});
