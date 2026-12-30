// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { AFTER_FOCUS_MOVE_DELAY_MS, FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { settleFrames, withModality } from "../components/dialog/dialogTestSupport";
import { translatorFor } from "../i18n/catalog";
import { partSelector } from "../primitives";
import type { McpInternetStatus } from "../protocol";
import { fakeTimers } from "../test/clock";
import { click } from "../test/dom";
import { MCP_STATUS_POLL_MS } from "./ExternalMcpPanel";
import { button, findButton, modal, mount, relayStatus, SECURE, status } from "./ExternalMcpTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translatorFor("en");
const LOCAL = "http://127.0.0.1:32799/mcp";
const SECURE_NAME = t("settings.externalMcp.secure");
const RELOAD = t("settings.externalMcp.refresh");
const INTERNET_NAME = t("settings.externalMcp.internet");
const ALLOW = t("settings.remoteAccess.confirm.confirm");
const ISSUE = t("settings.externalMcp.issue");
const INTERNET_COPY = t("settings.externalMcp.copyInternet");
const SECURE_GRANT = { id: "secure-grant", name: "Dashboard", created_at: 0, last_used_at: 1_000, audience: SECURE.audience };

function internetSwitch(panel: HTMLElement): HTMLInputElement {
  const toggles = [...panel.querySelectorAll<HTMLInputElement>('input[role="switch"]')].filter((toggle) =>
    toggle.getAttribute("aria-label") === INTERNET_NAME);
  expect(toggles).toHaveLength(1);
  return toggles[0]!;
}

function expectRelayAlert(panel: HTMLElement, title: string, message: string) {
  const alert = panel.querySelector(partSelector.alert);
  expect(alert?.querySelector(partSelector.alertTitle)?.textContent).toBe(title);
  expect(alert?.textContent).toContain(message);
}

it("asks for admin setup, loads a managed profile on request, and keeps it off until approved", async () => {
  let current = status({ internet: relayStatus({ state: "setup_required", address: null, relay: null, audience: null, enabled: false }) });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "refresh_external_mcp_profiles") {
      current = status({ internet: relayStatus({ state: "disabled", enabled: false, address: null }) });
    }
    return current;
  });
  expect(panel.textContent).toContain(t("settings.externalMcp.setup"));
  expect(panel.textContent).not.toContain(SECURE.address);

  await click(button(panel, RELOAD));
  expect(request).toHaveBeenCalledWith({ type: "refresh_external_mcp_profiles" });
  expect(panel.textContent).toContain(SECURE.relay);
  expect(panel.textContent).toContain(t("settings.externalMcp.first"));
  expect(internetSwitch(panel).checked).toBe(false);
  expect(internetSwitch(panel).getAttribute("aria-disabled")).toBe("true");
  await click(internetSwitch(panel));
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp" || body.type === "refresh_external_mcp_profiles")).toBe(true);
});

const OTHER_GRANT = { ...SECURE_GRANT, id: "other-grant", name: "Other app", audience: "other-profile" };
const MATCHING_GRANT = { ...SECURE_GRANT, id: "matching-grant", name: "Journal viewer" };

it.each([
  { scenario: "there are no internet grants", grants: [], resumes: false },
  { scenario: "the only internet grant is for another profile", grants: [OTHER_GRANT], resumes: false },
  { scenario: "a grant matches the current profile", grants: [SECURE_GRANT], resumes: true },
  {
    scenario: "matching grants and grants for other profiles coexist",
    grants: [SECURE_GRANT, OTHER_GRANT, MATCHING_GRANT],
    resumes: true,
  },
])("explains the consequences of turning on internet access when $scenario", async ({ grants, resumes }) => {
  const local = { id: "local-grant", name: "Local app", created_at: 0, last_used_at: null };
  const offline = relayStatus({ state: "disabled", enabled: false, address: null, tokens: grants });
  let internet = offline;
  const { panel, request } = await mount(async (body) => {
    if (body.type === "enable_managed_external_mcp" && body.audience === SECURE.audience) {
      internet = relayStatus({ tokens: grants });
    }
    if (body.type === "disable_external_mcp_internet") internet = offline;
    return status({ enabled: true, address: LOCAL, internet, tokens: [local, ...grants] });
  });
  expect(internetSwitch(panel).checked).toBe(false);
  expect(panel.textContent).not.toContain(SECURE.address);

  await click(internetSwitch(panel));
  const confirmation = modal("alertdialog");
  expect(confirmation.textContent).toContain(t("settings.externalMcp.confirmInternet"));
  const body = confirmation.textContent ?? "";
  const consequence = t(resumes ? "settings.externalMcp.resumeInternet" : "settings.externalMcp.firstGrant");
  expect([...confirmation.querySelectorAll(`:is(${partSelector.dialogBody}) p`)].map((paragraph) => paragraph.textContent)).toEqual([
    t("settings.externalMcp.internetRisk"),
    t("settings.externalMcp.tokenLifetime"),
    consequence,
  ]);
  expect(body).not.toContain(t(resumes ? "settings.externalMcp.firstGrant" : "settings.externalMcp.resumeInternet"));
  expect(body).not.toContain(t("settings.externalMcp.access"));
  expect(body).not.toContain(t("settings.externalMcp.restore"));
  expect(body).not.toContain(local.name);
  for (const grant of grants) expect(body).not.toContain(grant.name);
  expect(body).not.toContain(SECURE.relay);
  expect(body).not.toContain(SECURE.audience);
  expect(confirmation.querySelector("button[aria-expanded], ul, ol")).toBeNull();
  expect(internetSwitch(panel).checked).toBe(false);
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);

  await click(button(confirmation, t("common.cancel")));
  expect(panel.textContent).not.toContain(SECURE.address);
  expect(internetSwitch(panel).checked).toBe(false);
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);

  await click(internetSwitch(panel));
  await click(button(modal("alertdialog"), ALLOW));
  expect(internetSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(SECURE.address);
  expect(panel.textContent).toContain(LOCAL);
  expect(panel.textContent).toContain(local.name);

  await click(internetSwitch(panel));
  expect(request.mock.calls.filter(([body]) => body.type !== "get_external_mcp")).toEqual([
    [{ type: "enable_managed_external_mcp", audience: SECURE.audience }],
    [{ type: "disable_external_mcp_internet" }],
  ]);
  expect(internetSwitch(panel).checked).toBe(false);
  expect(panel.textContent).not.toContain(SECURE.address);
  expect(panel.textContent).toContain(LOCAL);
  expect(panel.textContent).toContain(local.name);
  for (const grant of grants) expect(panel.textContent).toContain(grant.name);
});

it.each([
  { case: "a new origin", relay: "wss://my-relay.example.test" },
  { case: "the same origin", relay: SECURE.relay },
])("keeps the active route when the administrator stages a profile at $case", async ({ relay }) => {
  const replacement = { relay, audience: "a".repeat(64) };
  const internet = relayStatus({ replacement, tokens: [SECURE_GRANT] });
  const { panel, request } = await mount(async () => status({ enabled: true, address: LOCAL, tokens: [SECURE_GRANT], internet }));
  expect(internetSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(SECURE.address);
  expect(panel.textContent).not.toContain(replacement.audience);
  expect(findButton(panel, RELOAD)).toBeUndefined();
  expect(panel.textContent).toContain(SECURE_GRANT.name);
  await click(button(panel, ISSUE));
  expect(modal("dialog").querySelector('input[role="switch"]')).toBeTruthy();
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);
});

it.each([
  { state: "disabled", enabled: false, title: undefined, message: "settings.remoteAccess.readOnly.state.off" },
  { state: "connecting", enabled: true, title: undefined, message: "remoteDaemons.state.connecting" },
  { state: "reconnecting", enabled: true, title: undefined, message: "remoteDaemons.state.reconnecting" },
  { state: "invalid_configuration", enabled: false, title: "settings.externalMcp.invalidTitle", message: "settings.externalMcp.invalid", relay: null, audience: null },
  { state: "refused", enabled: true, title: "settings.externalMcp.refusedTitle", message: "settings.externalMcp.refused" },
  { state: "replaced", enabled: true, title: "settings.externalMcp.replacedTitle", message: "settings.externalMcp.replaced" },
] as const)("describes a $state route without offering its address or a new grant", async ({ message, title, ...parts }) => {
  const { panel } = await mount(async () => status({ enabled: true, address: LOCAL, internet: relayStatus({ address: null, ...parts }) }));
  if (title) expectRelayAlert(panel, t(title), t(message));
  else expect(panel.textContent).toContain(t(message));
  expect(internetSwitch(panel).checked).toBe(parts.enabled);
  expect(panel.textContent).not.toContain(SECURE.address);
  expect(findButton(panel, INTERNET_COPY)).toBeUndefined();
  await click(button(panel, ISSUE));
  expect(modal("dialog").querySelector('input[role="switch"]')).toBeNull();
});

it("keeps an active route usable when reloading finds its profile missing on disk", async () => {
  const { panel } = await mount(async () => status({
    enabled: true, address: LOCAL, internet: relayStatus({ profile_unavailable: true }),
  }));
  expectRelayAlert(panel, t("settings.externalMcp.changedTitle"), t("settings.externalMcp.changed"));
  expect(panel.textContent).toContain(SECURE.address);
  expect(internetSwitch(panel).checked).toBe(true);
  expect(findButton(panel, RELOAD)).toBeUndefined();
});

it("preserves local access when signing fails and retries only the approved tunnel during reconnect", async () => {
  fakeTimers();
  let internet = relayStatus({ signing_failed: true });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "retry_external_mcp_internet") internet = relayStatus();
    return status({ enabled: true, address: LOCAL, internet });
  });
  expectRelayAlert(panel, t("settings.externalMcp.signingTitle"), t("settings.externalMcp.signing"));
  expect(internetSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(LOCAL);
  await click(button(panel, ISSUE));
  const naming = modal("dialog");
  expect(naming.querySelector('input[role="switch"]')).toBeNull();
  await click(button(naming, t("common.cancel")));

  expect(findButton(panel, RELOAD)).toBeUndefined();
  internet = relayStatus({ state: "reconnecting", address: null });
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  expect(panel.textContent).toContain(t("remoteDaemons.state.reconnecting"));
  await click(button(panel, t("connection.retry")));
  expect(request).toHaveBeenCalledWith({ type: "retry_external_mcp_internet", audience: SECURE.audience });
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ type: "enable_managed_external_mcp" }));
  expect(panel.textContent).toContain(SECURE.address);
  await click(button(panel, ISSUE));
  expect(modal("dialog").querySelector('input[role="switch"]')).toBeTruthy();
});

it("leaves an unrecognised state unavailable for enablement", async () => {
  const internet: McpInternetStatus = relayStatus({ state: "unrecognised_future_state", enabled: false });
  const { panel, request } = await mount(async () => status({ enabled: true, address: LOCAL, internet }));
  await click(internetSwitch(panel));
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(findButton(panel, INTERNET_COPY)).toBeUndefined();
  expect(request.mock.calls).toEqual([[{ type: "get_external_mcp" }]]);
});

it("announces TLS readiness after attending the window and keeps focus on its switch", async () => {
  fakeTimers();
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  onTestFinished(() => hasFocus.mockRestore());
  const { panel } = await mount(async () => status({ enabled: true, address: LOCAL, internet: relayStatus() }));
  const toggle = internetSwitch(panel);
  const ready = t("settings.externalMcp.status", { mode: SECURE_NAME, status: t("settings.direct.ready") });
  const announcements = () => [...panel.querySelectorAll('[role="status"]')].map((node) => node.textContent);
  await act(async () => void (await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS)));
  expect(announcements()).not.toContain(ready);

  act(() => {
    toggle.focus();
    hasFocus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
  });
  await act(async () => void (await vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS)));
  expect(announcements()).not.toContain(ready);
  await act(async () => void (await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS - FIRST_WRITE_DELAY_MS)));
  expect(announcements().filter((message) => message === ready)).toHaveLength(1);
  expect(announcements().join(" ")).not.toContain(SECURE.audience);
  expect(document.activeElement).toBe(toggle);
});

it("closes consent for the old destination when the daemon connection is replaced", async () => {
  let internet = relayStatus({ enabled: false, state: "disabled", address: null });
  const { panel, daemon, request } = await mount(async () => status({ enabled: true, address: LOCAL, internet }));
  await click(internetSwitch(panel));
  expect(modal("alertdialog").textContent).toContain(t("settings.externalMcp.internetRisk"));

  act(() => daemon.store.setState({ connectionState: "reconnecting" }));
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  const nextRelay = "wss://other-relay.example.test";
  internet = relayStatus({ relay: nextRelay, enabled: false, state: "disabled", address: null, audience: "new-audience" });
  await act(async () => daemon.store.setState({ connectionState: "open" }));
  await act(async () => daemon.store.setState({ snapshotEpoch: 2 }));
  expect(panel.textContent).toContain(nextRelay);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);
});

const REPLACEMENT = { relay: SECURE.relay, audience: "b".repeat(64) };
const OFFLINE = relayStatus({ enabled: false, state: "disabled", address: null });
const APPROVING = status({ enabled: true, address: LOCAL, internet: OFFLINE });
const PROFILE_CHANGED = "daemon.external_mcp_profile_changed";

it.each([
  { case: "MCP is turned off", next: status({ internet: OFFLINE }), reason: "daemon.external_mcp_disabled" as const },
  {
    case: "the configured profile changes at the same relay",
    next: { ...APPROVING, internet: { ...OFFLINE, ...REPLACEMENT } },
    reason: PROFILE_CHANGED,
  },
  {
    case: "the configured profile is removed",
    next: { ...APPROVING, internet: relayStatus({ enabled: false, state: "setup_required", address: null, relay: null, audience: null }) },
    reason: PROFILE_CHANGED,
  },
  {
    case: "another connection enables a different destination",
    next: { ...APPROVING, internet: relayStatus({ ...REPLACEMENT, tokens: [SECURE_GRANT] }) },
    reason: PROFILE_CHANGED,
    checkAnnouncement: true,
  },
] as const)("blocks the open approval when $case", async (testCase) => {
  const { next, reason } = testCase;
  const checkAnnouncement = "checkAnnouncement" in testCase;
  if (checkAnnouncement) withModality("keyboard");
  fakeTimers();
  let current = APPROVING;
  const { panel, request } = await mount(async () => current);

  await click(internetSwitch(panel));
  const opened = modal("alertdialog");
  expect(opened.textContent).toContain(t("settings.externalMcp.confirmInternet"));
  const approve = button(opened, ALLOW);
  expect(approve.disabled).toBe(false);
  if (checkAnnouncement) {
    await settleFrames();
    act(() => approve.focus());
    expect(document.activeElement).toBe(approve);
  }

  current = next;
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  const blocked = modal("alertdialog");
  expect(blocked.textContent).not.toContain(SECURE.audience);
  expect(blocked.textContent).not.toContain(REPLACEMENT.audience);
  expect(blocked.textContent).toContain(t(reason));
  const confirm = button(blocked, ALLOW);
  expect(confirm.disabled).toBe(true);
  const cancel = button(blocked, t("common.cancel"));
  if (checkAnnouncement) {
    const announcing = () => blocked.querySelector('[role="alert"]');
    expect(document.activeElement).toBe(cancel);
    expect(announcing()).toBeNull();
    // A WebKit alert dialog is itself a live region. Keep its note out of the
    // accessibility tree until Cancel has focus and the delay ends.
    expect([...blocked.querySelectorAll('[aria-hidden="true"]')].some((element) => element.textContent?.includes(t(reason)))).toBe(true);
    await act(async () => void (await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS - 1)));
    expect(announcing()).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
    expect(announcing()?.textContent).toContain(t(reason));
    expect(announcing()?.closest('[aria-hidden="true"]')).toBeNull();
    expect(document.activeElement).toBe(cancel);
  }
  await click(confirm);
  const form = confirm.form;
  expect(form).toBeTruthy();
  act(() => form!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true })));
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);
  await click(cancel);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each([
  {
    control: INTERNET_COPY,
    before: relayStatus(),
    after: relayStatus({ enabled: false, state: "disabled", address: null }),
  },
  {
    control: RELOAD,
    before: relayStatus({ enabled: false, state: "disabled", address: null }),
    after: relayStatus(),
  },
  {
    control: t("connection.retry"),
    before: relayStatus({ state: "reconnecting", address: null }),
    after: relayStatus(),
  },
  {
    control: t("error.tryAgain"),
    before: relayStatus({ state: "refused", address: null }),
    after: relayStatus(),
  },
])("returns focus to the Internet access switch when $control disappears", async ({ control, before, after }) => {
  withModality("keyboard");
  fakeTimers();
  let current = before;
  const { panel, request } = await mount(async () => status({ enabled: true, address: LOCAL, internet: current }));
  const previous = button(panel, control);
  await settleFrames();
  act(() => previous.focus());
  expect(document.activeElement).toBe(previous);

  current = after;
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  expect(findButton(panel, control)).toBeUndefined();
  expect(internetSwitch(panel).checked).toBe(after.enabled);
  await settleFrames();
  expect(document.activeElement).toBe(internetSwitch(panel));
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);
});
