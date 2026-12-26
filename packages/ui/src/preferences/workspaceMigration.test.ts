// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { readMigratedPreference } from "./workspaceMigration";

afterEach(() => localStorage.clear());

it("moves only the selected daemon's sidebar and keeps an existing choice", () => {
  localStorage.setItem("octoboard.sidebarConsole", "local");
  localStorage.setItem("octoboard.sidebarConsole@a", "old");
  localStorage.setItem("octoboard.sidebarWorkspace@a", "current");
  expect(readMigratedPreference("octoboard.sidebarWorkspace@a")).toBe("current");
  expect(localStorage.getItem("octoboard.sidebarConsole@a")).toBeNull();
  expect(readMigratedPreference("octoboard.sidebarWorkspace")).toBe("local");
  expect(localStorage.getItem("octoboard.sidebarWorkspace")).toBe("local");
});

it.each([
  ["sidebarFocus", "consoleSession:id", "hubSession:id"],
  ["panelStacks", '{"console":{"open":["terminal"]}}', '{"workspace":{"open":["terminal"]}}'],
  ["activeShellTerminals", '{"console:c":"console:1"}', '{"workspace:c":"console:1"}'],
  ["keyboardShortcuts", '{"nextConsoleSession":{"code":"KeyX"},"previousConsoleSession":{},"previousHubSession":{"code":"KeyY"}}', '{"nextHubSession":{"code":"KeyX"},"previousHubSession":{"code":"KeyY"}}'],
])("preserves %s across repeated loads", (key, before, after) => {
  const scoped = `octoboard.${key}@remote`;
  localStorage.setItem(scoped, before);
  expect(readMigratedPreference(scoped)).toBe(after);
  expect(localStorage.getItem(scoped)).toBe(after);
  expect(readMigratedPreference(scoped)).toBe(after);
});
