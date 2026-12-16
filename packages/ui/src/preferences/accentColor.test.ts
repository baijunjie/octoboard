// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";

import { loadInRemoteWindow } from "../test/remoteWindow";
import { accentColor, isAccentColor } from "./accentColor";
import { PREFERENCE_KEYS } from "./preferenceKeys";

afterEach(() => {
  accentColor.set("blue");
  localStorage.clear();
});

it("accepts all six presets and falls back to blue for an unknown or cleared stored choice", () => {
  const stored = (newValue: string | null) => window.dispatchEvent(new StorageEvent("storage", { key: PREFERENCE_KEYS.accentColor, newValue, storageArea: localStorage }));
  expect(accentColor.get()).toBe("blue");
  for (const color of ["red", "orange", "green", "blue", "purple", "black"]) {
    expect(isAccentColor(color)).toBe(true);
    stored(color);
    expect(accentColor.get()).toBe(color);
  }
  for (const raw of ["pink", "rose", "yellow", "teal", "toString", "Purple", "#123456", null]) {
    expect(isAccentColor(raw)).toBe(false);
    stored("green");
    stored(raw);
    expect(accentColor.get()).toBe("blue");
  }
});

it("starts a remote window from the local accent once and remembers its own choice of blue on reopening", async () => {
  accentColor.set("purple");
  const remote = await loadInRemoteWindow("me@host", () => import("./accentColor"));
  expect(remote.accentColor.get()).toBe("purple");
  accentColor.set("orange");
  const reopened = await loadInRemoteWindow("me@host", () => import("./accentColor"));
  expect(reopened.accentColor.get()).toBe("purple");
  reopened.accentColor.set("blue");
  expect(localStorage.getItem(PREFERENCE_KEYS.accentColor)).toBe("orange");
  const again = await loadInRemoteWindow("me@host", () => import("./accentColor"));
  expect(again.accentColor.get()).toBe("blue");
});
