// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { setInteractionModality } from "react-aria";
import { getInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { acknowledgeAllAlerts } from "../../test/alertQueue";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { ErrorAlertBody } from "../../components/dialog/ErrorAlertBody";
import { framesAsTimers, settleFrames, trackMountRefocus } from "../../components/dialog/dialogTestSupport";
import { REVEAL_QUIET_MS, REVEAL_START_MS } from "../../components/tabs/AgentTabList";
import { CodedError } from "../../errors/codedError";
import { partSelector } from "../../primitives";
import { isolate } from "../../i18n/isolate";
import { currentLanguage, setLanguage, t } from "../../i18n/language";
import type { Workspace, Project, Session } from "../../protocol";
import { TestHost } from "../../test/TestHost";
import { TEST_PROVIDERS } from "../../test/testProviders";
import { AccountsNavigationContext } from "./AccountsNavigationContext";
import { AgentAccountsSection } from "./AgentAccountsSection";
import { account, availability, workspaces, projects, request, sectionEntry, sessions, settings, startDaemon } from "./agentAccountsSectionTestState";
import { animate, buttonNamed, chooseItem, menuItem, mount, mountAgentSettings, openDetailsOf, openMcpOf, openSettingsOf, openTabMenu, rowOf, selectTab } from "./agentAccountsSectionTestSupport";
import { fakeTimers, runPendingTimers } from "../../test/clock";

vi.mock("../../components/icons/AgentIcon", async (importOriginal) => (await import("./agentAccountsSectionTestState")).agentIconStandIn(await importOriginal()));
vi.mock("../../components/text/FadeOverflow", async () => ({ FadeOverflow: (await import("./agentAccountsSectionTestState")).FadeOverflowStandIn }));
vi.mock("../../components/text/MarkedPath", async () => ({ MarkedPath: (await import("./agentAccountsSectionTestState")).MarkedPathStandIn }));
vi.mock("../useSectionRefocus", async (importOriginal) => (await import("./agentAccountsSectionTestState")).sectionRefocusStandIn(await importOriginal()));
vi.mock("../../components/form/OptionSelect", async () => ({ OptionSelect: (await import("./agentAccountsSectionTestState")).OptionSelectStandIn }));


/** The approval selector in the agent's settings dialog. */
function approvalOf(container: HTMLElement): HTMLSelectElement {
  return container.querySelector<HTMLSelectElement>("select")!;
}

it("offers the native Codex presets, using custom configuration by default", async () => {
  const { container } = await mountAgentSettings("Codex");
  const select = approvalOf(container);
  expect(select.value).toBe("inherit");
  expect(select.getAttribute("aria-label")).toBe("Permission approval for \u2068Codex\u2069");
  expect([...select.options].map((option) => option.value)).toEqual(["inherit", "user", "auto_review", "full_access"]);
  expect([...select.options].map((option) => option.textContent)).toEqual(["Custom (config.toml)", "Ask for approval", "Approve for me", "Full access"]);
  expect(container.querySelectorAll("tbody select")).toHaveLength(0);
});

it("separates permission timing from custom permissions that retain saved permissions on resume", async () => {
  const { container } = await mountAgentSettings("Codex");
  await act(async () => buttonNamed(container, "About permission approval")!.click());
  const help = document.querySelector('[role="dialog"][aria-label="About permission approval"]');
  expect(help).not.toBeNull();
  const paragraphs = help!.querySelectorAll("p");
  expect(paragraphs).toHaveLength(2);
  expect(paragraphs[0].textContent).toContain("the next time a session starts or resumes");
  expect(paragraphs[0].textContent).toContain("computer running the session");
  expect(paragraphs[1].textContent).toContain("new sessions use each account's configuration");
  expect(paragraphs[1].textContent).toContain("resumed sessions keep their saved permissions");
  expect(paragraphs[1].textContent).toContain("Select another mode to replace saved permissions");
});

it("says the permission approval once, as a row in the agent's settings dialog with its help, not in the tab, a column or the details or account settings dialogs", async () => {
  framesAsTimers("pointer");
  const { container: panel, section: container } = await mountAgentSettings("Codex");
  expect(panel.textContent?.match(/Permission approval/g)).toHaveLength(1);
  expect(panel.querySelectorAll('button[aria-label="About permission approval"]')).toHaveLength(1);
  expect(container.querySelector('[role="tabpanel"]')!.textContent).not.toContain("Permission approval");
  await act(async () => buttonNamed(panel, t("common.close"))!.click());
  await settleFrames();
  const dialog = await openDetailsOf(container, "codex-work");
  expect(dialog.querySelector("select")).toBeNull();
  expect(dialog.textContent).not.toContain("Permission approval");
  await act(async () => buttonNamed(dialog, t("common.close"))!.click());
  await settleFrames();
  const settingsDialog = await openSettingsOf(container, "codex-work");
  expect(settingsDialog.querySelector("select")).toBeNull();
  expect(settingsDialog.textContent).not.toContain("Permission approval");
});

it("offers Grok's native approval modes, following configuration by default", async () => {
  const { container } = await mountAgentSettings("Grok Build");
  const select = approvalOf(container);
  expect(select.value).toBe("inherit");
  expect([...select.options].map((option) => option.value)).toEqual(["inherit", "ask", "auto", "always_approve"]);
  expect([...select.options].slice(1).map((option) => option.textContent)).toEqual(["Ask", "Auto", "Always-approve"]);
  expect(container.querySelectorAll("tbody select")).toHaveLength(0);
});

it.each([
  ["ask", "ask"],
  ["auto", "auto"],
  ["inherit", null],
] as const)("saves the Grok selector as %s at once", async (value, saved) => {
  settings.provider_settings = { grok: { approval_mode: value === "inherit" ? "ask" : null } };
  const { container, change } = await mountAgentSettings("Grok Build");
  change(approvalOf(container), value);
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "set_provider_setting", agent: "grok", setting: "approval_mode", value: saved });
  await act(async () => {});
});

it("shows the stored Codex choice", async () => {
  settings.provider_settings = { codex: { approval_reviewer: "user" } };
  const { container } = await mountAgentSettings("Codex");
  expect(approvalOf(container).value).toBe("user");
});

it.each([
  ["auto_review", "auto_review"],
  ["user", "user"],
  ["inherit", null],
] as const)("saves the Codex selector as %s at once", async (value, saved) => {
  settings.provider_settings = { codex: { approval_reviewer: value === "inherit" ? "user" : null } };
  const { container, change } = await mountAgentSettings("Codex");
  change(approvalOf(container), value);
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "set_provider_setting", agent: "codex", setting: "approval_reviewer", value: saved });
  await act(async () => {});
});

it("keeps the stored value and reports a failed save", async () => {
  const { container, change } = await mountAgentSettings("Codex");
  const select = approvalOf(container);
  request.mockRejectedValueOnce(new Error("save refused"));
  change(select, "auto_review");
  await act(async () => {});
  expect(select.value).toBe("inherit");
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual(["Could not save the permission approval"]);
  acknowledgeAllAlerts();
  expect(select.disabled).toBe(false);
});

/** The text the first queued error alert shows in its body, remedy included. */
function queuedAlertText(): string {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() => root.render(<ErrorAlertBody alert={errorAlerts.getSnapshot()[0]} />));
  const text = host.textContent ?? "";
  act(() => root.unmount());
  host.remove();
  return text;
}
const deniedWrite = () => new CodedError("The app could not read or write its own data: attempt to write a readonly database: Error code 1544: SQLITE_READONLY_DIRECTORY", "store_write_failed", { cause: "access", detail: "attempt to write a readonly database: Error code 1544: SQLITE_READONLY_DIRECTORY" });

it("words a denied save of the permission approval for the application's data folder, not for another folder to choose", async () => {
  const { container, change } = await mountAgentSettings("Codex");
  request.mockRejectedValueOnce(deniedWrite());
  change(approvalOf(container), "auto_review");
  await act(async () => {});
  const text = queuedAlertText();
  expect(text).toContain("data folder is writable");
  expect(text).not.toContain("choose another accessible folder");
});

it("words a denied save of Bypass permissions, made from its confirmation, for the application's data folder too", async () => {
  const { container, change } = await mountAgentSettings("Claude Code");
  change(approvalOf(container), "bypass");
  request.mockRejectedValueOnce(deniedWrite());
  act(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Bypass permissions")!.click());
  await act(async () => {});
  const text = queuedAlertText();
  expect(text).toContain("data folder is writable");
  expect(text).not.toContain("choose another accessible folder");
});

it("keeps the trigger available while saving and prevents another option selection until answered", async () => {
  let finish!: (value: object) => void;
  const { container, change } = await mountAgentSettings("Codex");
  const select = approvalOf(container);
  request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  change(select, "auto_review");
  expect(select.disabled).toBe(false);
  expect([...select.options].every((option) => option.disabled)).toBe(true);
  await act(async () => finish({}));
  expect([...select.options].every((option) => !option.disabled)).toBe(true);
});

it("offers Claude Code's native modes, following configuration by default", async () => {
  const { container } = await mountAgentSettings("Claude Code");
  const select = approvalOf(container);
  expect(select.value).toBe("inherit");
  expect(select.getAttribute("aria-label")).toBe("Permission approval for \u2068Claude Code\u2069");
  expect([...select.options].map((option) => option.value)).toEqual(["inherit", "auto", "manual", "accept_edits", "plan", "bypass"]);
  expect([...select.options].slice(1).map((option) => option.textContent)).toEqual(["Auto", "Manual", "Accept edits", "Plan", "Bypass permissions"]);
});

it("shows the stored Claude Code choice", async () => {
  settings.provider_settings = { claude: { approval_mode: "manual" } };
  expect(approvalOf((await mountAgentSettings("Claude Code")).container).value).toBe("manual");
});

it.each([
  ["auto", "auto"],
  ["manual", "manual"],
  ["accept_edits", "accept_edits"],
  ["plan", "plan"],
  ["inherit", null],
] as const)("saves the Claude Code selector as %s at once", async (value, saved) => {
  settings.provider_settings = { claude: { approval_mode: value === "inherit" ? "auto" : null } };
  const { container, change } = await mountAgentSettings("Claude Code");
  change(approvalOf(container), value);
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "set_provider_setting", agent: "claude", setting: "approval_mode", value: saved });
  await act(async () => {});
});

it("keeps the confirmation open and the choice unchanged when saving Bypass permissions fails", async () => {
  const { container, change } = await mountAgentSettings("Claude Code");
  const select = approvalOf(container);
  change(select, "bypass");
  request.mockRejectedValueOnce(new Error("save refused"));
  act(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Bypass permissions")!.click());
  await act(async () => {});
  expect(document.body.textContent).toContain("in sessions of every Claude Code account");
  expect(select.value).toBe("inherit");
});

it.each([
  ["Claude Code", "claude", "approval_mode", "bypass", "Bypass permissions", "Bypass permissions?", "in sessions of every Claude Code account"],
  ["Codex", "codex", "approval_reviewer", "full_access", "Full access", "Allow full access?", "without sandbox restrictions or permission approval"],
  ["Grok Build", "grok", "approval_mode", "always_approve", "Always-approve", "Always approve tool calls?", "Deny rules and hooks still apply"],
] as const)("saves %s unrestricted mode only after confirmation", async (name, agent, setting, value, label, title, consequence) => {
  const { container, change } = await mountAgentSettings(name);
  const select = approvalOf(container);
  change(select, value);
  expect(request).not.toHaveBeenCalled();
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
  const press = (label: string) => act(() => buttons().find((b) => b.textContent === label)!.click());
  expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe(title);
  expect(document.body.textContent).toContain(consequence);
  press("Cancel");
  expect(request).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain(consequence);
  change(select, value);
  press(label);
  await act(async () => {});
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "set_provider_setting", agent, setting, value });
});

it("shows one agent at a time, opening on the first and switching by tab", () => {
  const { container } = mount();
  const tabs = [...container.querySelectorAll('[role="tab"]')];
  expect(tabs.map((tab) => tab.textContent)).toEqual(["Claude Code", "Codex", "Grok Build"]);
  expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  expect(container.textContent).toContain("claude-work");
  expect(container.textContent).not.toContain("codex-work");
  selectTab(container, "Grok Build");
  expect(container.textContent).toContain("grok-work");
  expect(container.textContent).not.toContain("claude-work");
});

it("marks an agent that is not installed in its tab, not in its panel", () => {
  availability.set("grok", { agent: "grok", availability: "unavailable", default_account_dir: null });
  const { container } = mount("Grok Build");
  const tabs = [...container.querySelectorAll('[role="tab"]')];
  expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([null, null, "\u2068Grok Build\u2069 (not installed)"]);
  expect(tabs.map((tab) => tab.querySelector("svg.lucide-triangle-alert") !== null)).toEqual([false, false, true]);
  expect(container.querySelector('[role="tabpanel"]')?.textContent).not.toContain("not installed");
});

it("marks no tab while an agent's availability is not determined", () => {
  availability.set("codex", { agent: "codex", availability: "not_determined", default_account_dir: null });
  const { container } = mount();
  expect(container.querySelector("svg.lucide-triangle-alert")).toBeNull();
  expect(container.querySelector('[role="tab"][aria-label]')).toBeNull();
});

it("replaces a panel on a tab switch without any list motion", async () => {
  const { container } = mount();
  await act(async () => {});
  selectTab(container, "Codex");
  await act(async () => {});
  expect(container.querySelector("[data-list-motion-ghost]")).toBeNull();
  expect(animate).not.toHaveBeenCalled();
  expect(container.textContent).toContain("codex-work");
});

it("drops the row of an account removed and adds the row of one added within the panel in view", async () => {
  const { container, setSettings, store } = mount();
  const rows = () => [...container.querySelectorAll("tbody > tr")].map((row) => row.getAttribute("data-account-row"));
  expect(rows()).toEqual(["default:claude", "claude-work"]);
  const removed = rowOf(container, "claude-work");
  setSettings({ accounts: store.getState().settings.accounts.filter((a) => a.id !== "claude-work") });
  await act(async () => {});
  expect(rows()).toEqual(["default:claude"]);
  expect(removed.isConnected).toBe(false);
  const visual = container.querySelector('[data-list-motion-ghost][data-account-row="claude-work"]')!;
  expect(visual.getAttribute("aria-hidden")).toBe("true");
  expect(visual.hasAttribute("inert")).toBe(true);
  setSettings({ accounts: [...store.getState().settings.accounts, account("claude-home", "claude")] });
  await act(async () => {});
  expect(rows()).toEqual(["default:claude", "claude-home"]);
});

function notInstalledTab(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.getAttribute("aria-label") === "\u2068Codex\u2069 (not installed)")!;
}

it("shows what the not-installed icon means in a tooltip when its tab takes keyboard focus", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  const tab = notInstalledTab(container);
  act(() => setInteractionModality("keyboard"));
  act(() => tab.focus());
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS));
  expect(document.querySelector("[role=tooltip]")?.textContent).toContain("Codex is not installed");
  act(() => tab.blur());
  expect(document.querySelector("[role=tooltip]")).toBeNull();
});

it("does not show the not-installed tooltip for a tab focused by a press", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  const tab = notInstalledTab(container);
  act(() => setInteractionModality("pointer"));
  act(() => tab.focus());
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS + REVEAL_QUIET_MS));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
  act(() => setInteractionModality("keyboard"));
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS + REVEAL_QUIET_MS));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
});

/** Moves a mouse pointer onto or off a tab; React derives its enter and leave from over and out. */
function pointTo(tab: HTMLElement, on: boolean) {
  const event = new MouseEvent(on ? "pointerover" : "pointerout", { bubbles: true, relatedTarget: on ? document.body : null });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  act(() => void tab.dispatchEvent(event));
}

it("opens the not-installed tooltip again as keyboard focus arrives after a key closed the one the pointer opened", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  const tab = notInstalledTab(container);
  pointTo(tab, true);
  act(() => void vi.runOnlyPendingTimers());
  expect(document.querySelector("[role=tooltip]")).not.toBeNull();
  act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
  act(() => setInteractionModality("keyboard"));
  act(() => tab.focus());
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS));
  expect(document.querySelector("[role=tooltip]")).not.toBeNull();
});

it("keeps the not-installed tooltip closed on a blur while the pointer stays on the tab after a key closed it", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  const tab = notInstalledTab(container);
  pointTo(tab, true);
  act(() => setInteractionModality("keyboard"));
  act(() => tab.focus());
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS));
  expect(document.querySelector("[role=tooltip]")).not.toBeNull();
  act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
  act(() => tab.blur());
  act(() => void vi.runOnlyPendingTimers());
  expect(document.querySelector("[role=tooltip]")).toBeNull();
});

it("holds the not-installed tooltip back while the scroll that reveals a focused tab goes on, and opens it once that stops", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  const tab = notInstalledTab(container);
  const scroll = () => act(() => void tab.parentElement!.dispatchEvent(new Event("scroll")));
  act(() => setInteractionModality("keyboard"));
  act(() => tab.focus());
  expect(document.querySelector("[role=tooltip]")).toBeNull();
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS - 1));
  scroll();
  act(() => void vi.advanceTimersByTime(REVEAL_QUIET_MS - 1));
  scroll();
  act(() => void vi.advanceTimersByTime(REVEAL_QUIET_MS - 1));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
  act(() => void vi.advanceTimersByTime(1));
  expect(document.querySelector("[role=tooltip]")).not.toBeNull();
});

it("opens the not-installed tooltip within a moment of keyboard focus when nothing scrolls", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  act(() => setInteractionModality("keyboard"));
  act(() => notInstalledTab(container).focus());
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS));
  expect(document.querySelector("[role=tooltip]")).not.toBeNull();
});

it("cancels the not-installed tooltip's pending open when a key or a press comes before the scroll has settled", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  const tab = notInstalledTab(container);
  act(() => setInteractionModality("keyboard"));
  act(() => tab.focus());
  act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS + REVEAL_QUIET_MS));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
  act(() => tab.blur());
  act(() => setInteractionModality("keyboard"));
  act(() => tab.focus());
  act(() => void document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS + REVEAL_QUIET_MS));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
});

it("keeps a cancelled not-installed tooltip away when the pointer crosses the tab while it keeps focus", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  const tab = notInstalledTab(container);
  act(() => setInteractionModality("keyboard"));
  act(() => tab.focus());
  act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
  pointTo(tab, true);
  pointTo(tab, false);
  act(() => void vi.advanceTimersByTime(REVEAL_START_MS + REVEAL_QUIET_MS));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
});

it("shows the not-installed tooltip on hover again once a cancelled one's tab has lost focus", () => {
  fakeTimers();
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  const tab = notInstalledTab(container);
  act(() => setInteractionModality("keyboard"));
  act(() => tab.focus());
  act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
  act(() => tab.blur());
  pointTo(tab, true);
  runPendingTimers();
  expect(document.querySelector("[role=tooltip]")).not.toBeNull();
});

const tabNames = (container: HTMLElement) => [...container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);

it("shows only the added agents, in the list's order", () => {
  settings.added_agents = ["grok", "claude"];
  const { container } = mount();
  expect(tabNames(container)).toEqual(["Grok Build", "Claude Code"]);
  expect(container.textContent).toContain("grok-work");
  expect(container.textContent).not.toContain("codex-work");
});

it("shows every agent while the list is undecided, with no menu to remove or reorder them", async () => {
  settings.added_agents = null;
  const { container } = mount();
  expect(tabNames(container)).toEqual(TEST_PROVIDERS.map((provider) => provider.label));
  await act(async () => {
    container.querySelector('[role="tab"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  expect(document.querySelector("[role=menu]")).toBeNull();
});

it("shows an empty state with Add agent, and no strip or Add account, when no agent is added", () => {
  settings.added_agents = [];
  const { container } = mount();
  expect(container.querySelector('[role="tablist"]')).toBeNull();
  expect(container.textContent).toContain("No agent added");
  expect(buttonNamed(container, "Add account")).toBeUndefined();
  expect(buttonNamed(container, "Add agent")!.disabled).toBe(false);
});

it("opens the Add agent dialog from its button", () => {
  const { container } = mount();
  act(() => buttonNamed(container, "Add agent")!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(messageText("en", "settings.addAgent.description"));
});

it("opens the Add agent dialog once when Settings asked for it, and takes the request up", () => {
  const consume = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const daemon = startDaemon();
  const render = (pending: boolean) => act(() => {
    root.render(<TestHost daemon={daemon}><AccountsNavigationContext.Provider value={{ pending, consume, consumeAccount: () => {}, dismissForms: 0 }}><AgentAccountsSection /></AccountsNavigationContext.Provider></TestHost>);
  });
  render(true);
  expect(consume).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(messageText("en", "settings.addAgent.description"));
  // Taken up, the request is gone: the section returning later (another section shown meanwhile) does not reopen it.
  act(() => root.unmount());
  const second = document.body.appendChild(document.createElement("div"));
  const secondRoot = createRoot(second);
  onTestFinished(() => {
    act(() => secondRoot.unmount());
    second.remove();
  });
  act(() => {
    secondRoot.render(<TestHost daemon={daemon}><AccountsNavigationContext.Provider value={{ pending: false, consume, consumeAccount: () => {}, dismissForms: 0 }}><AgentAccountsSection /></AccountsNavigationContext.Provider></TestHost>);
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(consume).toHaveBeenCalledOnce();
});

it("closes its Add agent dialog when Settings asks for anything else", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const daemon = startDaemon();
  const render = (value: { pending: boolean; dismissForms: number }) => act(() => {
    root.render(<TestHost daemon={daemon}><AccountsNavigationContext.Provider value={{ ...value, consume: () => {}, consumeAccount: () => {} }}><AgentAccountsSection /></AccountsNavigationContext.Provider></TestHost>);
  });
  render({ pending: true, dismissForms: 0 });
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  render({ pending: false, dismissForms: 1 });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("shows the agent tab of an account Settings was asked about and opens its settings, not its details, on the sharing switch", async () => {
  framesAsTimers("pointer");
  const { container, showSharingOf } = mount("Claude Code");
  const switchOf = () => document.body.querySelector('[data-sharing-account="codex-work"] input[role="switch"]');
  expect(switchOf()).toBeNull();
  showSharingOf("codex-work");
  await settleFrames();
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Codex");
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Account settings");
  expect(switchOf()).not.toBeNull();
  expect(document.activeElement).toBe(switchOf());
});

it.each(["keyboard", "pointer"] as const)("sets the modality to %s on the sharing switch after the input that opened Settings", async (input) => {
  framesAsTimers(input);
  const { showSharingOf } = mount("Claude Code");
  act(() => setInteractionModality("pointer"));
  showSharingOf("codex-work");
  await settleFrames();
  expect(document.activeElement).toBe(document.body.querySelector('[data-sharing-account="codex-work"] input[role="switch"]'));
  expect(getInteractionModality()).toBe(input);
});

it("opens no settings for an account whose agent is not in the list, focusing the section's tab", async () => {
  framesAsTimers("pointer");
  settings.added_agents = ["claude", "grok"];
  const { container, showSharingOf, setSettings } = mount("Claude Code");
  const entry = document.body.lastElementChild as HTMLElement;
  showSharingOf("codex-work");
  await settleFrames();
  expect(document.activeElement).toBe(entry);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  // The agent comes back into the list afterwards: nothing opens by itself.
  setSettings({ added_agents: ["claude", "codex", "grok"] });
  selectTab(container, "Codex");
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("gives focus back to the row's actions button after its details, settings or connectors and MCP close, in a language whose button name is not English", async () => {
  framesAsTimers("pointer");
  const before = currentLanguage();
  setLanguage("zh-CN");
  onTestFinished(() => { act(() => setLanguage(before)); });
  const { container } = mount("Codex");
  const trigger = rowOf(container, "codex-work").querySelector<HTMLElement>("[data-row-actions] button")!;
  expect(trigger.getAttribute("aria-label")).not.toContain("Actions for");
  for (const open of [() => openSettingsOf(container, "codex-work", t("settings.accounts.settingsItem")), () => openDetailsOf(container, "codex-work", t("settings.accounts.detailsItem")), () => openMcpOf(container, "codex-work", t("settings.accounts.mcp.title"))]) {
    const dialog = await open();
    await trackMountRefocus()();
    await act(async () => buttonNamed(dialog, t("common.close"))!.click());
    await settleFrames();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  }
});

it("opens the details of an account from the first entry of its actions menu, read-only, gives focus back to the menu's button on closing, and closes with the account", async () => {
  framesAsTimers("pointer");
  const { container, setSettings, store } = mount("Codex");
  const trigger = rowOf(container, "codex-work").querySelector<HTMLElement>('button[aria-label^="Actions for"]')!;
  const dialog = await openDetailsOf(container, "codex-work");
  await trackMountRefocus()();
  expect(dialog.textContent).toContain("codex-work");
  expect(dialog.querySelector("h2")?.textContent).toBe("Account details");
  // The body leads with the account's name.
  expect(dialog.querySelector(partSelector.dialogBody)?.textContent).toMatch(/^codex-work/);
  expect(dialog.textContent).not.toContain("Codex account");
  expect(dialog.textContent).toContain("/home/dev/.codex-work");
  // Nothing in it to change: no switch, and no button but the header's close.
  expect(dialog.querySelector('input[role="switch"]')).toBeNull();
  expect([...dialog.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent)).not.toContain("Log in");
  expect(dialog.textContent).not.toContain("Disable account");
  // No footer: the header's close button closes it.
  expect(buttonNamed(dialog, "Close")).toBe(dialog.querySelector('button[aria-label="Close"]'));
  await act(async () => buttonNamed(dialog, "Close")!.click());
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  await openDetailsOf(container, "codex-work");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  setSettings({ accounts: store.getState().settings.accounts.filter((held) => held.id !== "codex-work") });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("opens the settings of an account from the second entry of its actions menu, with its name first and only its switches after, and closes with the account", async () => {
  framesAsTimers("pointer");
  const { container, setSettings, store } = mount("Codex");
  const trigger = rowOf(container, "codex-work").querySelector<HTMLElement>('button[aria-label^="Actions for"]')!;
  const dialog = await openSettingsOf(container, "codex-work");
  await trackMountRefocus()();
  expect(dialog.querySelector("h2")?.textContent).toBe("Account settings");
  expect(dialog.querySelector(partSelector.dialogBody)?.textContent).toMatch(/^codex-work/);
  expect([...dialog.querySelectorAll('input[role="switch"]')].map((input) => input.getAttribute("aria-label")?.replace(/[\u2068\u2069]/g, ""))).toEqual([
    "Share default configuration for codex-work",
    "Disable account codex-work",
  ]);
  expect(dialog.textContent).not.toContain("/home/dev/.codex-work");
  expect(dialog.textContent).not.toContain("Usage");
  await act(async () => buttonNamed(dialog, "Close")!.click());
  await settleFrames();
  expect(document.activeElement).toBe(trigger);
  await openSettingsOf(container, "codex-work");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  setSettings({ accounts: store.getState().settings.accounts.filter((held) => held.id !== "codex-work") });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("opens an account's connectors and MCP from its actions menu, gives focus back to the menu's button on closing, and closes with the account", async () => {
  framesAsTimers("pointer");
  const { container, setSettings, store } = mount("Codex");
  const trigger = rowOf(container, "codex-work").querySelector<HTMLElement>('button[aria-label^="Actions for"]')!;
  const dialog = await openMcpOf(container, "codex-work");
  await trackMountRefocus()();
  expect(dialog.querySelector("h2")?.textContent).toBe("Connectors and MCP");
  expect(dialog.querySelector(partSelector.dialogBody)?.textContent).toMatch(/^codex-work/);
  await act(async () => buttonNamed(dialog, "Close")!.click());
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  await openMcpOf(container, "codex-work");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  setSettings({ accounts: store.getState().settings.accounts.filter((held) => held.id !== "codex-work") });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("focuses the section's tab when the account to show is unknown", async () => {
  framesAsTimers("pointer");
  const { showSharingOf } = mount("Claude Code");
  const entry = document.body.lastElementChild as HTMLElement;
  showSharingOf("nobody");
  await settleFrames();
  expect(document.activeElement).toBe(entry);
});

it("flags only an added agent that is not installed", () => {
  settings.added_agents = ["claude", "grok"];
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  availability.set("grok", { agent: "grok", availability: "unavailable", default_account_dir: null });
  const { container } = mount();
  expect(tabNames(container)).toEqual(["Claude Code", "Grok Build"]);
  expect([...container.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("aria-label"))).toEqual([null, "\u2068Grok Build\u2069 (not installed)"]);
});

it("opens an agent tab's menu with the Menu key and Shift+F10 as well as a right-click", async () => {
  const { container } = mount();
  const tab = container.querySelector<HTMLElement>('[role="tab"]')!;
  tab.focus();
  await act(async () => {
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  });
  expect([...document.querySelectorAll("[role=menuitem]")].map((entry) => entry.textContent)).toEqual(["Settings", "Version", "Move earlier", "Move later", "Remove agent"]);
});

it("opens the agent's settings from the Settings entry of its tab's actions menu, named for the agent", async () => {
  const { container } = mount();
  const trigger = container.querySelector<HTMLElement>(`[data-tab-actions] button[aria-label="Actions for ${isolate("Codex")}"]`)!;
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }));
    trigger.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }));
    trigger.click();
  });
  await chooseItem("Settings");
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.querySelector("h2")?.textContent).toBe("Agent settings");
  expect(dialog.textContent).toContain("Codex");
});

it("moves a tab a step with the menu, sending the whole new order, and disables the move past either end", async () => {
  settings.added_agents = ["claude", "codex", "grok"];
  const { container } = mount();
  await openTabMenu(container, "Claude Code");
  expect(menuItem("Move earlier").getAttribute("aria-disabled")).toBe("true");
  expect(menuItem("Move later").getAttribute("aria-disabled")).not.toBe("true");
  await chooseItem("Move later");
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "reorder_agents", agents: ["codex", "claude", "grok"] });
});

it("moves the last tab left, and disables moving it right", async () => {
  const { container } = mount();
  await openTabMenu(container, "Grok Build");
  expect(menuItem("Move later").getAttribute("aria-disabled")).toBe("true");
  await chooseItem("Move earlier");
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "reorder_agents", agents: ["claude", "grok", "codex"] });
});

it("reports a refused reorder", async () => {
  const { container } = mount();
  request.mockRejectedValueOnce(new Error("order refused"));
  await openTabMenu(container, "Codex");
  await chooseItem("Move earlier");
  await act(async () => {});
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
});

it("offers the same entries in an actions button of each tab, named for its agent", async () => {
  const { container } = mount();
  // The tab's own button, in the wrapper the strip places it with; the tab's context menu has a hidden trigger of the same name.
  const actions = (agent: string) => container.querySelector<HTMLElement>(`[data-tab-actions] button[aria-label="Actions for ${isolate(agent)}"]`) ?? undefined;
  for (const agent of ["Claude Code", "Codex", "Grok Build"]) expect(actions(agent)).toBeDefined();
  await act(async () => {
    const trigger = actions("Codex")!;
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }));
    trigger.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }));
    trigger.click();
  });
  expect([...document.querySelectorAll("[role=menuitem]")].map((entry) => entry.textContent)).toEqual(["Settings", "Version", "Move earlier", "Move later", "Remove agent"]);
  await chooseItem("Move later");
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "reorder_agents", agents: ["claude", "grok", "codex"] });
});

it("offers no per-tab actions while the list is undecided", () => {
  settings.added_agents = null;
  expect(mount().container.querySelectorAll("[data-tab-actions]")).toHaveLength(0);
});

it("puts Add agent and Add account at the end of the tab row as icon-only buttons, and Add account adds to the tab in view", () => {
  const { container } = mount("Codex");
  const strip = container.querySelector('[role="tablist"]')!.closest(partSelector.tabListContainer)!;
  const add = buttonNamed(strip, "Add account")!;
  const addAgent = buttonNamed(strip, "Add agent")!;
  expect(add.textContent).toBe("");
  expect(addAgent.textContent).toBe("");
  expect(container.querySelector('[role="tabpanel"]')!.textContent).not.toContain("Add account");
  act(() => add.click());
  expect(document.body.querySelector<HTMLSelectElement>('select[aria-label="Agent"]')!.value).toBe("codex");
});

it("rules the pinned tab strip with the flat hairline the rows below take, never the groove", () => {
  const { container } = mount("Codex");
  const strip = container.querySelector('[role="tablist"]')!.closest<HTMLElement>(".sticky")!;
  expect(strip.classList.contains("hairline-b")).toBe(true);
  expect(strip.className).not.toContain("groove");
});

it("keeps keyboard focus on the tab that was moved, not on the Settings section entry", async () => {
  const { container } = mount();
  const tabOf = (name: string) => [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent === name)!;
  act(() => tabOf("Claude Code").focus());
  await openTabMenu(container, "Claude Code");
  await chooseItem("Move later");
  // At once, before the menu hands focus back to where it took it from a moment later.
  expect(tabNames(container)).toEqual(["Codex", "Claude Code", "Grok Build"]);
  expect(document.activeElement).toBe(tabOf("Claude Code"));
});

it("shows the order asked for at once, and puts the old one back when it is refused", async () => {
  const { container } = mount();
  let refuse: (reason: Error) => void = () => {};
  request.mockReturnValueOnce(new Promise((_, reject) => void (refuse = reject)));
  await openTabMenu(container, "Claude Code");
  await chooseItem("Move later");
  expect(tabNames(container)).toEqual(["Codex", "Claude Code", "Grok Build"]);
  await act(async () => refuse(new Error("order refused")));
  expect(tabNames(container)).toEqual(["Claude Code", "Codex", "Grok Build"]);
});

it("asks before removing an agent, says its accounts are kept, and removes it once confirmed", async () => {
  const { container } = mount();
  await openTabMenu(container, "Codex");
  await chooseItem("Remove agent");
  const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!;
  expect(dialog.querySelector("h2")?.textContent).toBe("Remove agent");
  expect(dialog.textContent).toContain("Its accounts are kept");
  expect(dialog.textContent).not.toContain("still use");
  expect(request).not.toHaveBeenCalled();
  await act(async () => buttonNamed(dialog, "Cancel")!.click());
  expect(request).not.toHaveBeenCalled();
  await openTabMenu(container, "Codex");
  await chooseItem("Remove agent");
  await act(async () => buttonNamed(document.querySelector('[role="alertdialog"], [role="dialog"]')!, "Remove")!.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "remove_agent", agent: "codex" });
});

it("names what still uses the agent when removing it, and says it keeps its setting", async () => {
  workspaces.set("c", { id: "c", name: "Main", default_agent: "codex" } as Workspace);
  workspaces.set("d", { id: "d", name: "Other", default_agent: "claude" } as Workspace);
  projects.set("p", { id: "p", name: "Site", default_agent: "codex" } as Project);
  sessions.set("s", { id: "s", title: "Fix build", agent: "codex", status: "idle" } as Session);
  sessions.set("a", { id: "a", title: "Old", agent: "codex", status: "archived" } as Session);
  const { container } = mount();
  await openTabMenu(container, "Codex");
  await chooseItem("Remove agent");
  const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!;
  const text = dialog.textContent!.replace(/[\u2066-\u2069]/g, "");
  expect(text).toContain("1 workspace has it as its default agent: Main");
  expect(text).toContain("1 project has it as its default agent: Site");
  expect(text).toContain("1 session uses it: Fix build");
  expect(text).toContain("keep that setting");
  expect(text).not.toMatch(/[()]/);
  // The names stand as chips, with no brackets around them.
  expect([...dialog.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent?.replace(/[\u2066-\u2069]/g, ""))).toEqual(["Codex", "Codex", "Main", "Site", "Fix build"]);
});

it.each(["agent", "account"] as const)("puts focus on the section's entry once a removed %s's confirmation closes, not where it stood when the menu opened", async (removed) => {
  framesAsTimers("pointer");
  // Another section's entry holds focus, as an accessibility press that selected this section leaves it.
  const elsewhere = document.body.appendChild(document.createElement("button"));
  elsewhere.textContent = "General";
  onTestFinished(() => elsewhere.remove());
  const { container, setSettings, store } = mount();
  act(() => elsewhere.focus());
  // The confirmation keeps focus inside itself at once, as in a browser; jsdom's containment finds nothing in it to
  // focus and takes focus back only a frame later, too late for the menu to see its hand-back refused.
  elsewhere.addEventListener("focus", () => document.querySelector<HTMLElement>('[role="alertdialog"]')?.focus());
  if (removed === "agent") {
    await openTabMenu(container, "Grok Build");
    await chooseItem("Remove agent");
  } else {
    const trigger = rowOf(container, "claude-work").querySelector<HTMLButtonElement>('button[aria-label^="Actions"]')!;
    await act(async () => {
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }));
      trigger.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }));
      trigger.click();
    });
    await chooseItem("Remove");
  }
  // The menu has tried to give focus back to where it stood, which the confirmation refused.
  await settleFrames();
  const confirm = buttonNamed(document.querySelector('[role="alertdialog"]')!, "Remove")!;
  act(() => confirm.focus());
  await act(async () => confirm.click());
  expect(request).toHaveBeenCalledExactlyOnceWith(removed === "agent" ? { type: "remove_agent", agent: "grok" } : { type: "delete_account", account: "claude-work", trash_directory: false });
  if (removed === "agent") setSettings({ added_agents: ["claude", "codex"] });
  else setSettings({ accounts: store.getState().settings.accounts.filter((held) => held.id !== "claude-work") });
  await settleFrames();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(sectionEntry.current);
});

describe("dragging a tab", () => {
  /** Lays the tabs out 100px wide side by side, as jsdom has no layout of its own. */
  function layOut(container: HTMLElement) {
    [...container.querySelectorAll<HTMLElement>('[role="tab"]')].forEach((tab, index) => {
      tab.getBoundingClientRect = () => ({ left: index * 100, right: index * 100 + 100, width: 100, top: 0, bottom: 30, height: 30, x: index * 100, y: 0, toJSON: () => ({}) });
    });
  }
  const pointer = (target: EventTarget, type: string, clientX: number) => act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }));
  });

  it("sends the whole new order when a tab is dropped past another", () => {
    const { container } = mount();
    layOut(container);
    const first = container.querySelector<HTMLElement>('[role="tab"]')!;
    pointer(first, "pointerdown", 50);
    pointer(document, "pointermove", 70);
    pointer(document, "pointermove", 180);
    pointer(document, "pointerup", 180);
    expect(request).toHaveBeenCalledExactlyOnceWith({ type: "reorder_agents", agents: ["codex", "claude", "grok"] });
    expect(first.style.transform).toBe("");
  });

  it("does nothing for a press that does not move far, or a drag dropped where it started", () => {
    const { container } = mount();
    layOut(container);
    const second = container.querySelectorAll<HTMLElement>('[role="tab"]')[1]!;
    pointer(second, "pointerdown", 150);
    pointer(document, "pointermove", 152);
    pointer(document, "pointerup", 152);
    pointer(second, "pointerdown", 150);
    pointer(document, "pointermove", 170);
    pointer(document, "pointerup", 170);
    expect(request).not.toHaveBeenCalled();
  });

  it("is cancelled by Escape", () => {
    const { container } = mount();
    layOut(container);
    pointer(container.querySelector('[role="tab"]')!, "pointerdown", 50);
    pointer(document, "pointermove", 180);
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    pointer(document, "pointerup", 180);
    expect(request).not.toHaveBeenCalled();
  });

  it("is not offered while the list is undecided", () => {
    settings.added_agents = null;
    const { container } = mount();
    layOut(container);
    pointer(container.querySelector('[role="tab"]')!, "pointerdown", 50);
    pointer(document, "pointermove", 180);
    pointer(document, "pointerup", 180);
    expect(request).not.toHaveBeenCalled();
  });
});
