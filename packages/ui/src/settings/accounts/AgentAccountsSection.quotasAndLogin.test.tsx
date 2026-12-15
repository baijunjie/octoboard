// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { partSelector } from "../../primitives";
import type { Account, AccountQuota, AgentAvailability } from "../../protocol";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../../components/announce/StatusAnnouncer";
import { press } from "../../components/hint/tooltipTestSupport";
import { framesAsTimers, settleFrames, trackMountRefocus } from "../../components/dialog/dialogTestSupport";
import { accountQuotas, availability, request } from "./agentAccountsSectionTestState";
import { sessionOf } from "../../fixtures/builders";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { buttonNamed, mount, openDetailsOf, rowLogin, rowOf } from "./agentAccountsSectionTestSupport";
import { MAX_FRAMES_TO_WAIT_FOR_CLOSE } from "./AgentAccountsSection";
import { FAKE_FRAME_MS, fakeTimers } from "../../test/clock";

vi.mock("../../components/icons/AgentIcon", async (importOriginal) => (await import("./agentAccountsSectionTestState")).agentIconStandIn(await importOriginal()));
vi.mock("../../components/text/FadeOverflow", async () => ({ FadeOverflow: (await import("./agentAccountsSectionTestState")).FadeOverflowStandIn }));
vi.mock("../../components/text/MarkedPath", async () => ({ MarkedPath: (await import("./agentAccountsSectionTestState")).MarkedPathStandIn }));
vi.mock("../useSectionRefocus", async (importOriginal) => (await import("./agentAccountsSectionTestState")).sectionRefocusStandIn(await importOriginal()));
vi.mock("../../components/form/OptionSelect", async () => ({ OptionSelect: (await import("./agentAccountsSectionTestState")).OptionSelectStandIn }));

const quotaOf = (agent: Account["agent"], account: string | null, patch: Partial<AccountQuota> = {}): AccountQuota => ({
  agent,
  account,
  fetched_at: Date.now(),
  plan: "plus",
  windows: [{ kind: "session", label: null, used_percent: 18, resets_at: null, window_minutes: 300 }],
  unavailable: null,
  email: null, ...patch,
});

it("asks the daemon to refresh the quotas and to check the CLI versions when the section opens", () => {
  expect(mount().opening).toEqual([[{ type: "refresh_account_quotas" }], [{ type: "check_agent_clis" }]]);
});

it("still opens when the refresh request fails", async () => {
  request.mockRejectedValueOnce(new Error("not connected"));
  mount();
  await act(async () => {});
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("shows the plan and the usage of the default account and of an owned one, each in its own row", () => {
  accountQuotas.push(quotaOf("codex", null, { plan: "plus" }), quotaOf("codex", "codex-work", { plan: "pro_lite" }));
  const { container } = mount("Codex");
  expect(rowOf(container, "default:codex").textContent).toContain("Plus");
  expect(rowOf(container, "codex-work").textContent).toContain("Pro Lite");
  expect(rowOf(container, "codex-work").textContent).toContain("5h");
  expect(rowOf(container, "codex-work").textContent).toContain("82%");
});

it("explains the default account in a help tip after its path in the details header, once, and not in its row", async () => {
  availability.set("claude", { availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", null, { plan: "plus" }));
  const { container } = mount();
  expect(rowOf(container, "default:claude").querySelector('button[aria-label="About the default account"]')).toBeNull();
  const dialog = await openDetailsOf(container, "default:claude");
  const tip = dialog.querySelector<HTMLButtonElement>('button[aria-label="About the default account"]')!;
  expect(dialog.textContent).not.toContain("The agent's own default configuration directory");
  expect(dialog.textContent).toContain("/home/dev/.claude");
  // It follows the path, in the body below the account's name and its badges; the title is a plain name.
  expect(tip.previousElementSibling!.textContent).toContain("/home/dev/.claude");
  expect(dialog.textContent).not.toContain("Claude Code account");
  expect(dialog.querySelector("h2, [role=heading]")!.textContent).toBe("Account details");
  // The first line of the body is the name, then its badges, and the path comes after them.
  const text = dialog.textContent!;
  expect(text).toContain("Default");
  expect(text.indexOf("Default")).toBeLessThan(text.indexOf("Plus"));
  expect(text.indexOf("Plus")).toBeLessThan(text.indexOf("Logged in"));
  expect(text.indexOf("Logged in")).toBeLessThan(text.indexOf("/home/dev/.claude"));
  press(tip);
  expect(document.querySelector('[role="dialog"][aria-label="About the default account"]')?.textContent).toBe("The agent's own default configuration directory. New sessions use it when no account is chosen, and other accounts can share its configuration.");
});

it("shows the login state of each account: logged in once read, not logged in as the reading says, nothing while unknown", () => {
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", null));
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container } = mount();
  const badge = (id: string) => [...rowOf(container, id).querySelectorAll("span[data-variant]")].map((chip) => chip.textContent);
  expect(badge("default:claude")).toContain("Logged in");
  expect(badge("claude-work")).toContain("Not logged in");
  expect(badge("claude-work")).not.toContain("Logged in");
  expect(container.textContent).not.toContain("Not logged in yet");
  accountQuotas.length = 0;
  accountQuotas.push(quotaOf("claude", null, { windows: [], unavailable: { code: "quota_timed_out", params: {}, message: "x" } }));
  const failed = mount();
  expect([...rowOf(failed.container, "default:claude").querySelectorAll("span[data-variant]")].map((chip) => chip.textContent)).not.toContain("Logged in");
  expect([...rowOf(failed.container, "default:claude").querySelectorAll("span[data-variant]")].map((chip) => chip.textContent)).not.toContain("Not logged in");
});

it("keeps the Log in icon for a signed-out account only, in its Status cell and not in its details", async () => {
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", null));
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container } = mount();
  expect(rowLogin(rowOf(container, "default:claude"))).toBeUndefined();
  expect(rowLogin(await openDetailsOf(container, "default:claude"))).toBeUndefined();
  const dialog = await openDetailsOf(container, "claude-work");
  expect(dialog.textContent).toContain("Not logged in");
  expect(rowLogin(dialog)).toBeUndefined();
  await act(async () => rowLogin(rowOf(container, "claude-work"))!.click());
  expect(request).toHaveBeenLastCalledWith({ type: "start_account_login", agent: "claude", account: "claude-work", confirm_browser_open: true });
});

it("shows the full quota, the model windows and when it was read in the details, and the compact bars only in the row", async () => {
  accountQuotas.push(quotaOf("claude", "claude-work", { windows: [
    { kind: "session", label: null, used_percent: 18, resets_at: Date.now() + 60 * 60_000, window_minutes: 300 },
    { kind: "weekly", label: null, used_percent: 5, resets_at: Date.now() + 3 * 24 * 60 * 60_000, window_minutes: 10_080 },
    { kind: "weekly_model", label: "Fable", used_percent: 0, resets_at: null, window_minutes: 10_080 },
  ] }));
  const { container } = mount();
  expect(rowOf(container, "claude-work").querySelectorAll(".quota-bar-track")).toHaveLength(2);
  expect(rowOf(container, "claude-work").querySelector(partSelector.meter)).toBeNull();
  const dialog = await openDetailsOf(container, "claude-work");
  expect(dialog.querySelectorAll(partSelector.meter)).toHaveLength(3);
  expect(dialog.textContent).toContain("Updated just now");
  expect(dialog.textContent).toContain("resets in");
});

it("marks a failed reading on the account's name line instead of writing the failure into the row", () => {
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_timed_out", params: { agent: "Claude Code" }, message: "x" } }));
  const { container } = mount();
  const mark = container.querySelector<HTMLElement>('tr button[aria-label="Usage unavailable"]')!;
  expect(mark).not.toBeNull();
  expect(mark.parentElement?.textContent).not.toContain("took too long");
  expect(container.textContent).not.toContain("took too long");
});

it("logs in a signed-out account from the icon button after its badge in the Status cell, named for the account, and offers Log in in the menu whatever the state", async () => {
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container } = mount();
  const row = rowOf(container, "claude-work");
  expect([...row.querySelectorAll("span[data-variant]")].map((chip) => chip.textContent)).toContain("Not logged in");
  const login = rowLogin(row)!;
  expect(login.textContent).toBe("");
  expect(login.getAttribute("aria-label")?.replace(/[\u2068\u2069]/g, "")).toBe("Log in to claude-work");
  // It follows the badge, in the Status cell.
  expect(login.closest("td")).toBe(rowOf(container, "claude-work").querySelectorAll("td")[2]);
  expect(login.previousElementSibling?.textContent).toBe("Not logged in");
  await act(async () => login.click());
  expect(request).toHaveBeenLastCalledWith({ type: "start_account_login", agent: "claude", account: "claude-work", confirm_browser_open: true });
});

it.each([
  ["before", true], ["after", false],
] as const)("puts focus on the row's actions button once a login from its own button succeeds, the button going %s the dialog closes", async (_when, quotaFirst) => {
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container, set, unmount } = mount();
  const row = rowOf(container, "claude-work");
  const login = rowLogin(row)!;
  act(() => login.focus());
  await act(async () => login.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "waiting", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  const settled = trackMountRefocus();
  await settled();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  // The clock is the test's from the success on: the success is said `AFTER_FOCUS_MOVE_DELAY_MS` after it, which a
  // slow run would otherwise reach before the check that nothing has been said yet. The section is unmounted first
  // at the end, so that what is left to run out is what the unmount armed.
  fakeTimers({ beforeDrain: unmount });
  /** Runs the frames React Aria's restore and the focus handoff take, up to the most the handoff waits for, which is
   * short of that delay. */
  const passFrames = () => act(() => vi.advanceTimersByTimeAsync(MAX_FRAMES_TO_WAIT_FOR_CLOSE * FAKE_FRAME_MS));
  const signedIn = [quotaOf("claude", "claude-work")];
  set({ ...(quotaFirst ? { accountQuotas: signedIn } : {}), accountLogins: [{ agent: "claude", account: "claude-work", status: "succeeded", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  // While the button is still there, React Aria's restore may put focus back on it before the handoff runs.
  if (!quotaFirst) act(() => login.focus());
  await passFrames();
  if (!quotaFirst) {
    set({ accountQuotas: signedIn });
    await passFrames();
  }
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(rowLogin(row)).toBeUndefined();
  expect(document.activeElement?.getAttribute("aria-label")?.replace(/[\u2068\u2069]/g, "")).toBe("Actions for claude-work (Claude Code)");
  // The success is said after that focus move, not with it.
  const status = row.querySelector('[role="status"]')!;
  expect(status.textContent).toBe("");
  await act(() => vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(status.textContent?.replace(/[\u2068\u2069]/g, "")).toBe("claude-work: logged in.");
});

it("leaves focus where React Aria puts it back after a login its own button opened by a press that did not focus it", async () => {
  framesAsTimers();
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container, set } = mount();
  const before = buttonNamed(container, "Add account")!;
  act(() => before.focus());
  await act(async () => rowLogin(rowOf(container, "claude-work"))!.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "waiting", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  const settled = trackMountRefocus();
  await settled();
  set({ accountQuotas: [quotaOf("claude", "claude-work")], accountLogins: [{ agent: "claude", account: "claude-work", status: "succeeded", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(before);
});

it.each([
  ["its own Log in button", false], ["the row's Details button, the button having gone", true],
] as const)("puts focus on %s once a login the button opened has been cancelled", async (_where, buttonGoes) => {
  framesAsTimers();
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container, set } = mount();
  const row = rowOf(container, "claude-work");
  const login = rowLogin(row)!;
  act(() => login.focus());
  await act(async () => login.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "starting", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  const settled = trackMountRefocus();
  await settled();
  expect(document.querySelector(`[role="dialog"] ${partSelector.spinner}[aria-hidden="true"]`)).not.toBeNull();
  // The button stays disabled until the daemon reports the login cancelled, after the dialog has gone.
  await act(async () => buttonNamed(document.querySelector('[role="dialog"]')!, "Cancel login")!.click());
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(login.getAttribute("aria-disabled")).toBe("true");
  set({
    ...(buttonGoes ? { accountQuotas: [quotaOf("claude", "claude-work", { unavailable: { code: "quota_timed_out", params: {}, message: "x" } })] } : {}),
    accountLogins: [{ agent: "claude", account: "claude-work", status: "cancelled", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }],
  });
  await settleFrames();
  if (buttonGoes) expect(document.activeElement?.getAttribute("aria-label")?.replace(/[\u2068\u2069]/g, "")).toBe("Actions for claude-work (Claude Code)");
  else expect(document.activeElement).toBe(login);
});

it("closes the login dialog, claiming no success, once the login is in a status this build does not know", async () => {
  framesAsTimers();
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container, set } = mount();
  await act(async () => rowLogin(rowOf(container, "claude-work"))!.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "starting", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  const settled = trackMountRefocus();
  await settled();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "from_a_newer_daemon", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("gives focus back to the row's own Log in button once a login cancelled before the daemon had it has ended", async () => {
  framesAsTimers();
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  let registered!: () => void;
  request.mockImplementation(((message: { type: string }) => message.type === "start_account_login"
    ? new Promise((resolve) => { registered = () => resolve({}); })
    : Promise.resolve({})) as never);
  const { container, set } = mount();
  const login = rowLogin(rowOf(container, "claude-work"))!;
  act(() => login.focus());
  await act(async () => login.click());
  const settled = trackMountRefocus();
  await settled();
  await act(async () => buttonNamed(document.querySelector('[role="dialog"]')!, "Cancel login")!.click());
  await settleFrames();
  expect(document.activeElement).toBe(login);
  // The daemon registers the login after the dialog has gone, and only then is it cancelled. The button turns disabled
  // meanwhile, which in a browser takes focus off it; jsdom leaves it there, so the test takes it off first.
  act(() => login.blur());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "starting", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  expect(login.getAttribute("aria-disabled")).toBe("true");
  await act(async () => registered());
  expect(request).toHaveBeenLastCalledWith({ type: "cancel_account_login", agent: "claude", account: "claude-work" });
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "cancelled", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  await settleFrames();
  expect(document.activeElement).toBe(login);
});

it("puts focus on the row's actions button when a login its own button opened succeeds after all once cancelled", async () => {
  framesAsTimers();
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container, set } = mount();
  const login = rowLogin(rowOf(container, "claude-work"))!;
  act(() => login.focus());
  await act(async () => login.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "waiting", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  const settled = trackMountRefocus();
  await settled();
  await act(async () => buttonNamed(document.querySelector('[role="dialog"]')!, "Cancel login")!.click());
  // The login had already succeeded when the cancel reached the daemon; the button stays until the quota is read again.
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "succeeded", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  await settleFrames();
  expect(document.activeElement?.getAttribute("aria-label")?.replace(/[\u2068\u2069]/g, "")).toBe("Actions for claude-work (Claude Code)");
});

it("gives focus back to the row's own Log in button when the login it opened is closed without success", async () => {
  framesAsTimers();
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container, set } = mount();
  const login = rowLogin(rowOf(container, "claude-work"))!;
  act(() => login.focus());
  await act(async () => login.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "failed", authorization_url: null, device_code: null, opened_by_agent: false,
    failure: { code: "login_failed", params: { agent: "Claude Code", detail: "Login failed: 400" }, message: "x" } }] });
  const settled = trackMountRefocus();
  await settled();
  expect(document.activeElement).toBe(buttonNamed(document.querySelector('[role="alertdialog"]')!, "Log in again"));
  await act(async () => buttonNamed(document.querySelector('[role="alertdialog"]')!, "Close")!.click());
  await settleFrames();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(login);
});

it("puts focus on the row's actions button when the account is turned off while the login its own button opened is up", async () => {
  framesAsTimers();
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container, setAccount, set } = mount();
  const login = rowLogin(rowOf(container, "claude-work"))!;
  act(() => login.focus());
  await act(async () => login.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "waiting", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  const settled = trackMountRefocus();
  await settled();
  setAccount("claude-work", { disabled: true });
  expect(rowLogin(rowOf(container, "claude-work"))).toBeUndefined();
  await act(async () => buttonNamed(document.querySelector('[role="dialog"]')!, "Cancel login")!.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "cancelled", authorization_url: null, device_code: null, opened_by_agent: false, failure: null }] });
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement?.getAttribute("aria-label")?.replace(/[\u2068\u2069]/g, "")).toBe("Actions for claude-work (Claude Code)");
});

async function failedLoginDialog(failure: { code: string; params: Record<string, string>; message: string }): Promise<Element> {
  framesAsTimers();
  availability.set("claude", { agent: "claude", availability: "available", default_account_dir: "/home/dev/.claude" } as AgentAvailability);
  accountQuotas.push(quotaOf("claude", "claude-work", { plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" } }));
  const { container, set } = mount();
  await act(async () => rowLogin(rowOf(container, "claude-work"))!.click());
  set({ accountLogins: [{ agent: "claude", account: "claude-work", status: "failed", authorization_url: null, device_code: null, opened_by_agent: false, failure }] });
  await settleFrames();
  return document.querySelector('[role="alertdialog"]')!;
}

it("words a login failure the system's text names as its cause, with that cause's remedy", async () => {
  const dialog = await failedLoginDialog({ code: "future_code", params: {}, message: "No space left on device (os error 28)" });
  expect(dialog.textContent).toContain("failed. The disk is full.");
  expect(dialog.textContent).toContain("then retry the operation.");
  expect(dialog.textContent).not.toContain("Report issue");
  expect([...dialog.querySelectorAll("button")].map((button) => button.textContent)).toContain("Close");
});

it("asks for a login failure nothing can be said of to be reported", async () => {
  const dialog = await failedLoginDialog({ code: "future_code", params: {}, message: "a newer daemon's reason" });
  expect(dialog.textContent).toContain("failed. Something unexpected went wrong.");
  expect(dialog.textContent).toContain("file an Issue with the steps that led to it.");
  expect(dialog.textContent).toContain("Report issue");
  // Three buttons would not fit the footer: the close button stands for Close.
  expect([...dialog.querySelectorAll("button")].map((button) => button.textContent)).not.toContain("Close");
  expect(dialog.querySelector('[aria-label="Close"]')).not.toBeNull();
});

it("reports a login failure by its code, parameter names and the daemon's own text, never the values or the wording shown", async () => {
  const dialog = await failedLoginDialog({ code: "future_code", params: { detail: "private-value" }, message: "raw daemon text" });
  const prefilled = new URL(dialog.querySelector<HTMLAnchorElement>("a[href*='title=']")!.href).searchParams;
  expect(prefilled.get("title")).toBe("Unexpected error: future_code");
  const body = prefilled.get("body")!;
  expect(body).toContain("- Code: `future_code`");
  expect(body).toContain("- Parameters: `detail`");
  expect(body).toContain("```\nraw daemon text\n```");
  expect(body).not.toContain("private-value");
  expect(body).not.toContain("Something unexpected went wrong");
});

it("waits for the first reading of an account of an available agent that has no entry yet", () => {
  availability.set("codex", { agent: "codex", availability: "available", default_account_dir: null });
  const { container } = mount("Codex");
  expect(container.textContent?.match(/Reading usage/g)).toHaveLength(2);
});

it("waits for no reading of an account that is turned off unless a session with a process runs on it", () => {
  availability.set("codex", { agent: "codex", availability: "available", default_account_dir: null });
  const { container, setAccount, set } = mount("Codex");
  expect(container.textContent?.match(/Reading usage/g)).toHaveLength(2);
  setAccount("codex-work", { disabled: true });
  expect(rowOf(container, "codex-work").textContent).not.toContain("Reading usage");
  expect(rowOf(container, "default:codex").textContent).toContain("Reading usage");
  const onIt = (status: "working" | "interrupted") => new Map([["s", sessionOf("s", "c", "p", "On it", status, { agent: "codex", account_id: "codex-work" })]]);
  set({ sessions: onIt("working") });
  expect(rowOf(container, "codex-work").textContent).toContain("Reading usage");
  set({ sessions: onIt("interrupted") });
  expect(rowOf(container, "codex-work").textContent).not.toContain("Reading usage");
});

it("leaves an account whose agent is not available without a quota block", () => {
  availability.set("codex", { agent: "codex", availability: "unavailable", default_account_dir: null });
  const { container } = mount("Codex");
  expect(container.querySelector(partSelector.meter)).toBeNull();
  expect(container.textContent).not.toContain("Reading usage");
});

it("offers a Codex account's reset credit in its details, and asks for the confirmation over them", async () => {
  framesAsTimers();
  const day = 24 * 60 * 60_000;
  accountQuotas.push(quotaOf("codex", "codex-work", { reset_credits: { available_count: 1, credits: [{ id: "credit-1", title: "Full reset (Weekly + 5 hr)", description: null, granted_at: Date.now(), expires_at: Date.now() + 6 * day + 60_000 }] } }));
  const { container } = mount("Codex");
  expect(rowOf(container, "codex-work").textContent).not.toContain("usage limit reset available");
  const dialog = await openDetailsOf(container, "codex-work");
  await trackMountRefocus()();
  expect(dialog.textContent).toContain("1 usage limit reset available · expires in 6d");
  const use = dialog.querySelector<HTMLButtonElement>("button[aria-label^='Redeem reset for']");
  expect(use).not.toBeNull();
  await act(async () => use!.click());
  const confirmation = document.querySelector('[role="alertdialog"]')!;
  expect(confirmation.textContent).toContain("Full reset (Weekly + 5 hr)");
  request.mockClear();
  request.mockResolvedValueOnce({ type: "reset_credit_used", id: null, outcome: "reset" } as never);
  await act(async () => confirmation.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
  expect(request).toHaveBeenCalledWith({ type: "use_reset_credit", agent: "codex", account: "codex-work" });
  expect(confirmation.textContent).toContain("Usage of");
  await act(async () => [...confirmation.querySelectorAll("button")].find((button) => button.textContent === "Done")!.click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(dialog.isConnected).toBe(true);
  // Focus that fell to the page (a press that took none opened the confirmation) goes back to the button.
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await settleFrames();
  expect(document.activeElement).toBe(use);
});
