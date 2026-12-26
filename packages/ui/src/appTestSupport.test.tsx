// @vitest-environment jsdom
import { expect, it, onTestFinished } from "vitest";

import { resetAppPreferences } from "./appTestSupport";
import { visibility } from "./layout/panelVisibility";
import { defaultStack } from "./panels/stackState";
import { closedReportsPreference, stacksPreference } from "./panels/usePanelStacks";
import { collapsedQuestionSetsPreference } from "./questions/collapsedQuestionSets";
import { accentColor } from "./preferences/accentColor";
import { remoteDevicePreference } from "./remoteDaemons/remoteDevicePreference";
import { scheduledTaskPreference } from "./scheduledTasks/scheduledTaskPreference";
import { workspacePreference } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("resets every window preference held in memory after storage alone has been cleared", () => {
  onTestFinished(() => localStorage.clear());
  stacksPreference.set({ project: { open: [], shares: {} }, report: { open: [], shares: {} }, workspace: { open: [], shares: {} } });
  closedReportsPreference.set(["closed-session"]);
  collapsedQuestionSetsPreference.set(["collapsed-set"]);
  workspacePreference.set("other-workspace");
  remoteDevicePreference.set("other-device");
  scheduledTaskPreference.set("other-task");
  accentColor.set("orange");
  visibility.sidebar.set(false);
  visibility.aside.set(false);
  localStorage.clear();
  resetAppPreferences();
  expect(stacksPreference.get()).toEqual({ project: defaultStack("project"), report: defaultStack("report"), workspace: defaultStack("workspace") });
  expect(closedReportsPreference.get()).toEqual([]);
  expect(collapsedQuestionSetsPreference.get()).toEqual([]);
  expect(workspacePreference.get()).toBeUndefined();
  expect(remoteDevicePreference.get()).toBeUndefined();
  expect(scheduledTaskPreference.get()).toBeUndefined();
  expect(accentColor.get()).toBe("blue");
  expect(visibility.sidebar.get()).toBe(true);
  expect(visibility.aside.get()).toBe(true);
});
