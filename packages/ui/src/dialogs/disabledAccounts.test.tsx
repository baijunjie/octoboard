// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { accountOf, sessionOf } from "../fixtures/builders";
import type { Account, AccountQuota, Session, Settings } from "../protocol";
import { createStateStore, DaemonProvider } from "../store";
import { availabilityOf } from "../fixtures/fixtureProviders";
import { testDaemon } from "../test/testDaemon";
import { TEST_PROVIDERS } from "../test/testProviders";
import { WorkspaceAccountsField } from "./WorkspaceAccountsField";
import { SwitchAccountDialog } from "./SwitchAccountDialog";

vi.mock("../preferences/theme", () => ({ useOctoboardTheme: () => ({ resolved: "dark" }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const work: Account = accountOf("claude-work", "claude", "Work", "/a/work");

const notLoggedIn: AccountQuota = { agent: "claude", account: "claude-work", fetched_at: 0, plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" }, email: null };

function render(settings: Partial<Settings>, ui: React.ReactElement, accountQuotas: AccountQuota[] = [], sessions: Session[] = []) {
  const store = createStateStore({ accountQuotas, sessions: new Map(sessions.map((session) => [session.id, session])), providers: TEST_PROVIDERS, agentAvailability: availabilityOf(TEST_PROVIDERS) });
  store.setState({ settings: { ...store.getState().settings, ...settings } });
  const daemon = testDaemon({ store, request: vi.fn(), showNotice: vi.fn() });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<DaemonProvider value={daemon}>{ui}</DaemonProvider>));
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { store, container };
}

const confirm = () => Array.from(document.body.querySelectorAll("button")).find((button) => button.textContent === "Switch")!;
const switching = sessionOf("s-1", "c-1", "p-1", "Fix search", "idle");
function renderSwitchDialog(settings: Partial<Settings>, account: string | null, onSwitchAccounts: () => void, accountQuotas: AccountQuota[] = []) {
  const session = account === null ? { ...switching, account_id: "claude-work" } : switching;
  return render(settings,
    <SwitchAccountDialog session={session} account={account} accountName="Work" onClose={() => {}} onSwitchAccounts={onSwitchAccounts} />,
    accountQuotas, [session]);
}

it("says in the error alert dialog that a switch's target was turned off, switching nothing, and switches once it is back on", async () => {
  const onSwitchAccounts = vi.fn();
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  const { store } = renderSwitchDialog({ accounts: [{ ...work, disabled: true }] }, "claude-work", onSwitchAccounts);
  await act(async () => confirm().click());
  expect(report).toHaveBeenCalledTimes(1);
  expect(report.mock.calls[0]![0].message).toContain("Work");
  // The alert's own remedy and Manage accounts button carry the advice, so its sentence does not repeat it.
  expect(report.mock.calls[0]![0]).toMatchObject({ recovery: "accountDisabled" });
  expect(report.mock.calls[0]![0].message).not.toContain("Choose another account");
  expect(onSwitchAccounts).not.toHaveBeenCalled();
  expect(confirm()).toBeDefined();
  act(() => store.setState({ settings: { ...store.getState().settings, accounts: [work] } }));
  await act(async () => confirm().click());
  expect(report).toHaveBeenCalledTimes(1);
  expect(onSwitchAccounts).toHaveBeenCalledTimes(1);
});

it("says in the error alert dialog that a switch's target is not logged in, with the Manage accounts remedy, switching nothing, and switches once it is", async () => {
  const onSwitchAccounts = vi.fn();
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  const { store } = renderSwitchDialog({ accounts: [work] }, "claude-work", onSwitchAccounts, [notLoggedIn]);
  await act(async () => confirm().click());
  expect(report).toHaveBeenCalledTimes(1);
  expect(report.mock.calls[0]![0]).toMatchObject({ recovery: "accountNotSignedIn" });
  expect(report.mock.calls[0]![0].message).toContain("Work");
  expect(report.mock.calls[0]![0].message).toContain("is not logged in, so a session cannot use it.");
  expect(report.mock.calls[0]![0].message).not.toContain("Choose another account");
  expect(onSwitchAccounts).not.toHaveBeenCalled();
  act(() => store.setState({ accountQuotas: [] }));
  await act(async () => confirm().click());
  expect(report).toHaveBeenCalledTimes(1);
  expect(onSwitchAccounts).toHaveBeenCalledTimes(1);
});

it("refuses a switch to a default account that is turned off in the error alert dialog", async () => {
  const onSwitchAccounts = vi.fn();
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  renderSwitchDialog({ accounts: [work], disabled_default_accounts: ["claude"] }, null, onSwitchAccounts);
  await act(async () => confirm().click());
  expect(report).toHaveBeenCalledTimes(1);
  expect(onSwitchAccounts).not.toHaveBeenCalled();
});

function openWorkspaceOptions(settings: Partial<Settings>, pinned: string | null) {
  const { container } = render(
    { added_agents: ["claude"], ...settings },
    <WorkspaceAccountsField label="Accounts" description="d" values={{ claude: pinned, codex: null, grok: null }} onChange={() => {}} onManageAccounts={() => {}} />,
  );
  const trigger = container.querySelector<HTMLElement>(partSelector.selectTrigger)!;
  act(() => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }));
    trigger.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }));
    trigger.click();
  });
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

it("hides a turned-off account from the workspace's account picker", () => {
  const options = openWorkspaceOptions({ accounts: [{ ...work, disabled: true }] }, null);
  expect(options.some((option) => option.textContent?.includes("Work"))).toBe(false);
  expect(options).toHaveLength(1);
});

it("keeps the turned-off account a workspace still pins as its marked current value", () => {
  const options = openWorkspaceOptions({ accounts: [{ ...work, disabled: true }, accountOf("claude-spare", "claude", "Spare", "/a/spare", { disabled: true })] }, "claude-work");
  const kept = options.find((option) => option.textContent?.includes("Work"))!;
  expect(kept.textContent).toContain("Disabled");
  expect(options.some((option) => option.textContent?.includes("Spare"))).toBe(false);
});
