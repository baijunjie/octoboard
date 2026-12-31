// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../i18n/catalog";
import { LanguageProvider } from "../i18n/react";
import { DEFAULT_SETTINGS } from "../store";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { AgentBehaviorSection } from "./AgentBehaviorSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const request = vi.fn(() => Promise.resolve({}) as Promise<never>);

const settings = { ...DEFAULT_SETTINGS, auto_approve_session_requests: true, auto_approve_resume_requests: false, auto_approve_branch_claims: false, auto_approve_extension_changes: true, auto_approve_account_switches: false, auto_approve_handoffs: true, auto_approve_scheduled_task_changes: true, ask_questions_as_choices: true, keep_sessions_in_own_project: false };

it("shows the session-request, resume-request, branch-claim, skill-and-plugin-change, account-switch, handoff, scheduled-task-change, question-asking and own-project switches in that order, each with its own value and setting", async () => {
  const container = mountHost(
    <LanguageProvider>
      <AgentBehaviorSection />
    </LanguageProvider>,
    { daemon: testDaemon({ state: { settings }, request }) },
  );
  expect(container.textContent).toContain(messageText("en", "settings.agentPermissions.lead"));
  const [sessions, resumes, claims, extensions, switches, handoffs, scheduledTasks, questions, ownProject] = [...container.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
  expect(container.textContent!.indexOf("Automatically approve session requests")).toBeLessThan(
    container.textContent!.indexOf("Automatically approve resume requests"),
  );
  expect(container.textContent!.indexOf("Automatically approve resume requests")).toBeLessThan(
    container.textContent!.indexOf("Automatically approve branch claims"),
  );
  expect(container.textContent!.indexOf("Automatically approve branch claims")).toBeLessThan(
    container.textContent!.indexOf("Automatically approve skill, plugin and connector changes"),
  );
  expect(container.textContent!.indexOf("Automatically approve skill, plugin and connector changes")).toBeLessThan(
    container.textContent!.indexOf("Automatically approve account switches"),
  );
  expect(container.textContent!.indexOf("Automatically approve account switches")).toBeLessThan(
    container.textContent!.indexOf("Automatically approve handoffs"),
  );
  expect(container.textContent!.indexOf("Automatically approve handoffs")).toBeLessThan(
    container.textContent!.indexOf("Automatically approve scheduled task changes"),
  );
  expect(container.textContent!.indexOf("Automatically approve scheduled task changes")).toBeLessThan(
    container.textContent!.indexOf("Ask in the Questions card"),
  );
  // The own-project row comes after every existing one.
  expect(container.textContent!.indexOf("Ask in the Questions card")).toBeLessThan(
    container.textContent!.indexOf("Keep sessions to their own project"),
  );
  expect([...container.querySelectorAll("input[type=checkbox]")]).toHaveLength(9);
  expect([sessions.checked, resumes.checked, claims.checked, extensions.checked, switches.checked, handoffs.checked, scheduledTasks.checked, questions.checked, ownProject.checked]).toEqual([true, false, false, true, false, true, true, true, false]);
  await act(async () => {
    resumes.click();
  });
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", auto_approve_resume_requests: true });
  await act(async () => {
    claims.click();
  });
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", auto_approve_branch_claims: true });
  await act(async () => {
    extensions.click();
  });
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", auto_approve_extension_changes: false });
  await act(async () => {
    switches.click();
  });
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", auto_approve_account_switches: true });
  await act(async () => {
    handoffs.click();
  });
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", auto_approve_handoffs: false });
  await act(async () => {
    scheduledTasks.click();
  });
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", auto_approve_scheduled_task_changes: false });
  await act(async () => {
    questions.click();
  });
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", ask_questions_as_choices: false });
  await act(async () => {
    ownProject.click();
  });
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", keep_sessions_in_own_project: true });
  expect(request).toHaveBeenCalledTimes(8);
});

it("leaves the scheduled task changes switch off until the user turns it on", () => {
  const container = mountHost(
    <LanguageProvider>
      <AgentBehaviorSection />
    </LanguageProvider>,
    { daemon: testDaemon({ state: { settings: DEFAULT_SETTINGS }, request }) },
  );
  expect(DEFAULT_SETTINGS.auto_approve_scheduled_task_changes).toBe(false);
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Automatically approve scheduled task changes"]')!.checked).toBe(false);
});

it("leaves the branch claims switch off until the user turns it on", () => {
  const container = mountHost(
    <LanguageProvider>
      <AgentBehaviorSection />
    </LanguageProvider>,
    { daemon: testDaemon({ state: { settings: DEFAULT_SETTINGS }, request }) },
  );
  expect(DEFAULT_SETTINGS.auto_approve_branch_claims).toBe(false);
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Automatically approve branch claims"]')!.checked).toBe(false);
});
