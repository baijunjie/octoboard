import { expect, it } from "vitest";

import { isMessageKey } from "../i18n/catalog";
import { MACOS_MENU_KEYS, menuKey, menuKeyOf } from "./macosMenuKeys";

it("words a mapped line with its macOS variant on macOS and with the shared message elsewhere", () => {
  expect(menuKey(true, "statusItem.open")).toBe("statusItem.macos.open");
  expect(menuKey(true, "quota.resetsIn")).toBe("statusItem.macos.quota.resetsIn");
  expect(menuKey(true, "quota.window.sessionModel")).toBe("statusItem.macos.quota.window.sessionModel");
  expect(menuKey(false, "quota.window.sessionModel")).toBe("quota.window.sessionModel");
  expect(menuKey(false, "statusItem.open")).toBe("statusItem.open");
  expect(menuKey(false, "quota.resetsIn")).toBe("quota.resetsIn");
});

it("keeps a line the macOS menu words as the others the shared message on macOS too", () => {
  expect(menuKey(true, "menu.about")).toBe("menu.about");
  expect(menuKey(true, "quota.window.weekly")).toBe("quota.window.weekly");
});

it("has a catalog message for every line it maps and every variant", () => {
  for (const [shared, variant] of Object.entries(MACOS_MENU_KEYS)) {
    expect(isMessageKey(shared), shared).toBe(true);
    expect(isMessageKey(variant), variant).toBe(true);
  }
});

it("gives the shared formatters the surface's choice as a function", () => {
  expect(menuKeyOf(true)("statusItem.more")).toBe("statusItem.macos.more");
  expect(menuKeyOf(false)("statusItem.more")).toBe("statusItem.more");
  expect(menuKeyOf(true)("menu.about")).toBe("menu.about");
});
