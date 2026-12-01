// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { composerSendKey, sessionComposerEnabled } from "./composerSetting";

afterEach(() => {
  sessionComposerEnabled.set(false);
  composerSendKey.set("enter");
  localStorage.clear();
});

describe("the composer settings", () => {
  it("the composer's switch is kept under the bare key, and nothing is stored for its default", () => {
    sessionComposerEnabled.set(true);
    expect(localStorage.getItem(PREFERENCE_KEYS.sessionComposer)).toBe("true");
    sessionComposerEnabled.set(false);
    expect(localStorage.getItem(PREFERENCE_KEYS.sessionComposer)).toBeNull();
  });

  it("the send key is kept under the bare key, reads an unknown one as enter, and stores nothing for enter", () => {
    composerSendKey.set("primary_enter");
    expect(localStorage.getItem(PREFERENCE_KEYS.composerSendKey)).toBe("primary_enter");
    window.dispatchEvent(new StorageEvent("storage", { key: PREFERENCE_KEYS.composerSendKey, newValue: "tab", storageArea: localStorage }));
    expect(composerSendKey.get()).toBe("enter");
    composerSendKey.set("enter");
    expect(localStorage.getItem(PREFERENCE_KEYS.composerSendKey)).toBeNull();
  });
});
