// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { accessibleName, settleFrames, withModality } from "../components/dialog/dialogTestSupport";
import { press, tap } from "../components/hint/tooltipTestSupport";
import { CodedError } from "../errors/codedError";
import { MACOS_MACHINE } from "../fixtures/builders";
import { translatorFor } from "../i18n/catalog";
import { currentLanguage, setLanguage } from "../i18n/language";
import { LanguageProvider } from "../i18n/react";
import { partSelector } from "../primitives";
import type { ReplyOf, RequestHandler } from "../requests";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { fakeTimers } from "../test/clock";
import { daemonError } from "../test/daemonError";
import { click, type, withoutIsolates } from "../test/dom";
import { BROWSER_HOST, MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { MCP_STATUS_POLL_MS } from "./ExternalMcpPanel";
import { button, buttonsNamed, findButton, modal, mount, relayStatus, SECURE, status } from "./ExternalMcpTestSupport";
import { RemoteAccessSection } from "./RemoteAccessSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translatorFor("en");
const defaultName = (number: number) => t("settings.externalMcp.defaultName", { number });
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
const ADDRESS = "http://127.0.0.1:32799/mcp";
const SECRET = "obmcp_test_credential";
const DASHBOARD = { id: "dashboard-token-id", name: "Dashboard", created_at: Date.UTC(2026, 11, 21), last_used_at: null };
const WORKER = { id: "worker-token-id", name: "Nightly worker", created_at: Date.UTC(2026, 11, 21), last_used_at: Date.UTC(2026, 11, 27) };

async function closeIssuedToken() {
  const close = t("common.close");
  const issued = modal("dialog");
  const controls = buttonsNamed(issued, close);
  expect(controls).toHaveLength(1);
  expect(controls[0]!.getAttribute("aria-label")).toBe(close);
  expect(controls[0]!.closest(partSelector.dialogFooter)).toBeNull();
  await click(controls[0]!);
  expect(issued.isConnected).toBe(false);
}

function accessSwitch(panel: HTMLElement): HTMLInputElement {
  const toggle = panel.querySelector<HTMLInputElement>('input[role="switch"]');
  if (!toggle) throw new Error("Expected an MCP access switch");
  return toggle;
}

function tokenMenuItem(panel: HTMLElement, tokenName: string, action: string, translate = t): HTMLElement {
  press(button(panel, translate("settings.externalMcp.actions", { name: tokenName })), "mouse");
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const target = items.find((entry) => entry.textContent?.trim() === action);
  if (!target) throw new Error(`Expected a menu item named "${action}"`);
  return target;
}

function activateMenuItem(item: HTMLElement): void {
  act(() => item.focus());
  tap(item, "Enter");
}

function chooseTokenAction(panel: HTMLElement, tokenName: string, action: string, translate = t) {
  activateMenuItem(tokenMenuItem(panel, tokenName, action, translate));
}

it("starts access only on confirmation, and clears its address when turned off", async () => {
  let current = status();
  const { panel, request, writeText } = await mount(async (body) => {
    if (body.type === "set_external_mcp") current = status({ enabled: body.enabled, address: body.enabled ? ADDRESS : null });
    return current;
  });
  expect(accessSwitch(panel).checked).toBe(false);
  expect(panel.textContent).not.toContain(ADDRESS);

  await click(accessSwitch(panel));
  const confirmation = modal("alertdialog");
  expect([...confirmation.querySelectorAll(`:is(${partSelector.dialogBody}) p`)].map((paragraph) => paragraph.textContent)).toEqual([
    t("settings.externalMcp.access"),
    t("settings.externalMcp.tokenLifetime"),
    t("settings.externalMcp.warning"),
  ]);
  expect(confirmation.textContent).toContain("read all sessions, give instructions and change settings as you");
  expect(confirmation.textContent).toContain("valid until you revoke them");
  expect(confirmation.textContent).toContain("Give tokens only to apps you trust.");
  expect(confirmation.textContent).not.toMatch(/shared computer|disconnect the connector|stopping the service/i);
  expect(confirmation.textContent).not.toContain(t("settings.externalMcp.restore"));
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("set_external_mcp");
  await click(button(modal("alertdialog"), t("common.cancel")));
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("set_external_mcp");

  await click(accessSwitch(panel));
  await click(button(modal("alertdialog"), t("settings.remoteAccess.confirm.confirm")));
  expect(request).toHaveBeenCalledWith({ type: "set_external_mcp", enabled: true });
  expect(accessSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(ADDRESS);
  const copyAddress = button(panel, t("settings.remoteAccess.address.copy"));
  expect(copyAddress.parentElement?.parentElement?.querySelector("pre")?.textContent).toBe(ADDRESS);
  await click(copyAddress);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(ADDRESS);

  await click(accessSwitch(panel));
  expect(request).toHaveBeenCalledWith({ type: "set_external_mcp", enabled: false });
  expect(accessSwitch(panel).checked).toBe(false);
  expect(panel.textContent).not.toContain(ADDRESS);
});

it("keeps a new issue form and its input when an earlier off request answers", async () => {
  let finishTurningOff!: (reply: ReplyOf<"set_external_mcp">) => void;
  const turningOff = new Promise<ReplyOf<"set_external_mcp">>((resolve) => { finishTurningOff = resolve; });
  let current = status({ enabled: true, address: ADDRESS });
  const { panel, request } = await mount(async (body) => body.type === "set_external_mcp" ? turningOff : current);

  await click(accessSwitch(panel));
  expect(request).toHaveBeenCalledWith({ type: "set_external_mcp", enabled: false });
  await click(button(panel, t("settings.externalMcp.issue")));
  type(modal("dialog").querySelector("input")!, "My connector");
  await act(async () => {
    current = status();
    finishTurningOff(current);
  });

  expect(accessSwitch(panel).checked).toBe(false);
  expect(panel.textContent).not.toContain(ADDRESS);
  expect(modal("dialog").querySelector("input")).toHaveProperty("value", "My connector");
});

it("withdraws the unconfirmed enable action and waits for the reconnected daemon's snapshot", async () => {
  let current = status();
  const { panel, daemon, request } = await mount(async () => current);
  await click(accessSwitch(panel));
  expect(modal("alertdialog").textContent).toContain(t("settings.externalMcp.enableTitle"));

  act(() => daemon.store.setState({ connectionState: "reconnecting" }));
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  request.mockClear();
  current = status({ enabled: true, address: ADDRESS });
  await act(async () => { daemon.store.setState({ connectionState: "open" }); });
  expect(request).not.toHaveBeenCalled();
  expect(panel.querySelector('input[role="switch"]')).toBeNull();
  expect(findButton(panel, t("settings.externalMcp.issue"))).toBeUndefined();

  await act(async () => { daemon.store.setState({ snapshotEpoch: 2 }); });
  expect(request.mock.calls).toEqual([[{ type: "get_external_mcp" }]]);
  expect(accessSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(ADDRESS);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it("keeps an already issued secret available in its dialog during a disconnect", async () => {
  const { panel, daemon, writeText } = await mount(async (body) => body.type === "issue_external_mcp_token"
    ? status({ tokens: [DASHBOARD], secret: SECRET })
    : status());
  const issue = t("settings.externalMcp.issue");
  await click(button(panel, issue));
  await click(button(modal("dialog"), issue));
  expect(modal("dialog").querySelector('input[type="password"]')).toHaveProperty("value", SECRET);

  act(() => daemon.store.setState({ connectionState: "reconnecting" }));
  expect(modal("dialog").querySelector('input[type="password"]')).toHaveProperty("value", SECRET);
  await click(button(modal("dialog"), t("common.copy")));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(SECRET);
  await closeIssuedToken();
  expect(panel.textContent).not.toContain(SECRET);
});

it("tells the user how to keep an app from regaining access when its token already exists", async () => {
  const { panel } = await mount(async () => status({ tokens: [DASHBOARD] }));
  await click(accessSwitch(panel));
  const confirmation = modal("alertdialog");
  expect([...confirmation.querySelectorAll(`:is(${partSelector.dialogBody}) p`)].map((paragraph) => paragraph.textContent)).toEqual([
    t("settings.externalMcp.access"),
    t("settings.externalMcp.tokenLifetime"),
    t("settings.externalMcp.restore"),
  ]);
  expect(confirmation.textContent).toContain("Existing tokens can be used locally again.");
  expect(confirmation.textContent).toContain("Revoke any tokens you no longer use first.");
  expect(confirmation.textContent).not.toContain(DASHBOARD.name);
  expect(confirmation.textContent).not.toContain(t("settings.externalMcp.warning"));
});

it("suggests the first free token name and copies the issued token and configuration only on request", async () => {
  const existing = [
    { ...DASHBOARD, id: "first", name: defaultName(1) },
    { ...WORKER, id: "third", name: defaultName(3) },
  ];
  let current = status({ enabled: true, address: ADDRESS, tokens: existing, internet: relayStatus() });
  const { panel, request, writeText } = await mount(async (body) => {
    if (body.type !== "issue_external_mcp_token") return current;
    current = { ...current, tokens: [...existing, DASHBOARD] };
    return { ...current, secret: SECRET };
  });
  const issue = t("settings.externalMcp.issue");
  await click(button(panel, issue));
  const name = modal("dialog").querySelector("input");
  expect(name).toHaveProperty("value", defaultName(2));
  expect(internetGrantSwitch(modal("dialog"), ALLOW_INTERNET).checked).toBe(false);
  type(name!, "   ");
  await click(button(modal("dialog"), issue));
  expect(modal("dialog").textContent).toContain(t("dialog.nameRequired"));
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("issue_external_mcp_token");

  type(name!, `  ${DASHBOARD.name}  `);
  await click(button(modal("dialog"), issue));
  expect(request).toHaveBeenCalledWith({ type: "issue_external_mcp_token", name: DASHBOARD.name });
  expect(request.mock.calls.some(([body]) => body.type === "issue_external_mcp_internet_token")).toBe(false);
  const token = modal("dialog").querySelector('input[type="password"]');
  expect(token).toHaveProperty("value", SECRET);
  expectCopyResult(modal("dialog"), ADDRESS);
  expect(writeText).not.toHaveBeenCalled();
  const copyToken = button(modal("dialog"), t("common.copy"));
  const copyConfig = button(modal("dialog"), t("settings.externalMcp.copyConfig"));
  const footer = modal("dialog").querySelector(partSelector.dialogFooter);
  expect(footer).not.toBeNull();
  expect([...footer!.querySelectorAll("button")]).toEqual([copyConfig]);
  expect(copyToken.classList.contains("button--secondary")).toBe(true);
  expect(copyConfig.classList.contains("button--secondary")).toBe(true);
  await click(copyToken);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(SECRET);
  await click(copyConfig);
  expect(writeText).toHaveBeenCalledTimes(2);
  expect(JSON.parse(writeText.mock.calls[1]![0])).toEqual({
    mcpServers: {
      "octoboard-user": { type: "http", url: ADDRESS, headers: { Authorization: `Bearer ${SECRET}` } },
    },
  });

  await closeIssuedToken();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(panel.textContent).toContain(DASHBOARD.name);
  expect(panel.textContent).not.toContain(SECRET);
  expect(panel.querySelector('input[type="password"]')).toBeNull();
  expect(findButton(panel, t("settings.externalMcp.copyConfig"))).toBeUndefined();
});

it("suggests the token name in the current interface language", async () => {
  const previous = currentLanguage();
  onTestFinished(() => act(() => setLanguage(previous)));
  act(() => setLanguage("zh-CN"));
  const chinese = translatorFor("zh-CN");
  const { panel } = await mount(async () => status());

  await click(button(panel, chinese("settings.externalMcp.issue")));
  expect(modal("dialog").querySelector("input")).toHaveProperty("value", chinese("settings.externalMcp.defaultName", { number: 1 }));
});

it("renames one token in a table of named rows, without issuing a credential", async () => {
  const renamed = "Weekly worker";
  let current = status({ enabled: true, address: ADDRESS, tokens: [DASHBOARD, WORKER], internet: relayStatus() });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "rename_external_mcp_token") {
      current = { ...current, tokens: current.tokens.map((token) => token.id === body.token_id ? { ...token, name: body.name } : token) };
    }
    return current;
  });
  const table = panel.querySelector("table");
  expect(table?.getAttribute("aria-label")).toBe(t("settings.externalMcp.tokens"));
  expect([...table!.querySelectorAll("thead th[scope=col]")].map((cell) => cell.textContent)).toEqual([
    t("common.name"), t("settings.externalMcp.createdColumn"), t("settings.direct.usedColumn"), t("settings.externalMcp.internet"), t("settings.accounts.table.actions"),
  ]);
  const rows = () => [...table!.querySelectorAll("tbody tr")].map((row) =>
    [...row.querySelectorAll("th[scope=row], td")].slice(0, 3).map((cell) => cell.textContent));
  const dashboard = [DASHBOARD.name, date.format(DASHBOARD.created_at), t("settings.direct.never")];
  const workerDates = [date.format(WORKER.created_at), date.format(WORKER.last_used_at)];
  expect(rows()).toEqual([dashboard, [WORKER.name, ...workerDates]]);

  chooseTokenAction(panel, WORKER.name, t("settings.accounts.renameDefault"));
  const field = modal("dialog").querySelector("input");
  expect(field).toHaveProperty("value", WORKER.name);
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("rename_external_mcp_token");
  type(field!, renamed);
  await click(button(modal("dialog"), t("common.save")));

  expect(request).toHaveBeenCalledWith({ type: "rename_external_mcp_token", token_id: WORKER.id, name: renamed });
  expect(rows()).toEqual([dashboard, [renamed, ...workerDates]]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(findButton(panel, t("settings.externalMcp.copyConfig"))).toBeUndefined();
});

it("closes a rename and refreshes the roster if the daemon says the token was revoked", async () => {
  acknowledgeAllAlerts();
  onTestFinished(acknowledgeAllAlerts);
  const revoked = daemonError("external_mcp_token_revoked", {});
  let current = status({ enabled: true, address: ADDRESS, tokens: [DASHBOARD, WORKER] });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "rename_external_mcp_token") {
      current = { ...current, tokens: [DASHBOARD] };
      throw revoked;
    }
    return current;
  });
  chooseTokenAction(panel, WORKER.name, t("settings.accounts.renameDefault"));
  const field = modal("dialog").querySelector("input");
  expect(field).toHaveProperty("value", WORKER.name);
  type(field!, "New worker");
  request.mockClear();
  await click(button(modal("dialog"), t("common.save")));

  expect(request).toHaveBeenCalledWith({ type: "rename_external_mcp_token", token_id: WORKER.id, name: "New worker" });
  expect(request).toHaveBeenCalledWith({ type: "get_external_mcp" });
  expect(errorAlerts.getSnapshot()[0]).toMatchObject({
    title: t("settings.externalMcp.renameFailed"),
    error: expect.objectContaining({ message: revoked.message }),
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(panel.textContent).not.toContain(WORKER.name);
  expect(panel.textContent).not.toContain("New worker");
  expect(panel.textContent).toContain(DASHBOARD.name);
});

it("uses the token revocation wording in the menu and confirmation, then revokes only the selected ID", async () => {
  const previous = currentLanguage();
  onTestFinished(() => act(() => setLanguage(previous)));
  act(() => setLanguage("ja"));
  const japanese = translatorFor("ja");
  const label = japanese("settings.externalMcp.revoke");
  expect(label).not.toBe(japanese("settings.direct.revoke"));
  let current = status({ enabled: true, address: ADDRESS, tokens: [DASHBOARD, WORKER] });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "revoke_external_mcp_token") current = { ...current, tokens: current.tokens.filter(({ id }) => id !== body.token_id) };
    return current;
  });
  const revoke = () => chooseTokenAction(panel, WORKER.name, label, japanese);

  revoke();
  expect(modal("alertdialog").textContent).toContain(WORKER.name);
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("revoke_external_mcp_token");
  await click(button(modal("alertdialog"), japanese("common.cancel")));
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("revoke_external_mcp_token");

  revoke();
  await click(button(modal("alertdialog"), label));
  expect(request).toHaveBeenCalledWith({ type: "revoke_external_mcp_token", token_id: WORKER.id });
  expect(panel.textContent).not.toContain(WORKER.name);
  expect(panel.textContent).toContain(DASHBOARD.name);
});

it.each(["ar", "hi", "ko"] as const)("names the token revocation and cancellation controls distinctly in %s", async (language) => {
  const previous = currentLanguage();
  onTestFinished(() => act(() => setLanguage(previous)));
  act(() => setLanguage(language));
  const local = translatorFor(language);
  const revoke = local("settings.externalMcp.revoke");
  const cancel = local("common.cancel");
  const { panel } = await mount(async () => status({ tokens: [WORKER] }));

  const item = tokenMenuItem(panel, WORKER.name, revoke, local);
  const accessible = withoutIsolates(item.getAttribute("aria-label"));
  expect(accessible).toBe(local("settings.externalMcp.revokeName", { name: WORKER.name }));
  expect(accessible).toContain(item.textContent?.trim());
  activateMenuItem(item);

  const confirmation = modal("alertdialog");
  expect(revoke).not.toBe(cancel);
  expect(buttonsNamed(confirmation, revoke)).toHaveLength(1);
  expect(buttonsNamed(confirmation, cancel)).toHaveLength(1);
});

it("shows a failed status read and recovers when retried", async () => {
  const closed = t("connection.error.connectionIsClosed");
  const answer = vi.fn<RequestHandler>(async () => status({ enabled: true, address: ADDRESS }));
  answer.mockRejectedValueOnce(new CodedError(closed, "connection_closed", {}));
  const { panel, request } = await mount(answer);
  expect(panel.textContent).toContain(t("settings.externalMcp.loadFailed"));
  expect(panel.textContent).toContain(closed);

  await click(button(panel, t("error.tryAgain")));
  expect(request.mock.calls).toEqual([[{ type: "get_external_mcp" }], [{ type: "get_external_mcp" }]]);
  expect(accessSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(ADDRESS);
  expect(panel.textContent).not.toContain(t("settings.externalMcp.loadFailed"));
});

it("shows the unavailable port and leaves out the server address and its copy button", async () => {
  const port = 49237;
  const { panel } = await mount(async () => status({ enabled: true, unavailable_port: port }));
  expect(accessSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(t("settings.externalMcp.unavailable"));
  expect(panel.textContent).toContain(t("settings.remoteAccess.port.current", { port: String(port) }));
  expect(panel.textContent).toContain(t("settings.externalMcp.port"));
  expect(findButton(panel, t("settings.remoteAccess.port.change"))).toBeUndefined();
  expect(panel.textContent).not.toContain(t("settings.externalMcp.on"));
  expect(panel.textContent).not.toContain("http://127.0.0.1:");
  expect(findButton(panel, t("settings.remoteAccess.address.copy"))).toBeUndefined();
});

it("validates a replacement for an unavailable port and shows the recovered address", async () => {
  const unavailablePort = 49237;
  const nextPort = 53649;
  const nextAddress = `http://127.0.0.1:${nextPort}/mcp`;
  let current = status({ enabled: true, configured_port: unavailablePort, unavailable_port: unavailablePort, tokens: [DASHBOARD] });
  const { panel, request, writeText } = await mount(async (body) => {
    if (body.type === "set_external_mcp_port") {
      current = status({ enabled: true, configured_port: nextPort, address: nextAddress, tokens: [DASHBOARD] });
    }
    return current;
  });
  expect(panel.textContent).toContain(t("settings.externalMcp.unavailable"));
  expect(findButton(panel, t("settings.remoteAccess.address.copy"))).toBeUndefined();

  await click(button(panel, t("settings.remoteAccess.port.change")));
  const field = modal("dialog").querySelector("input");
  expect(field).toHaveProperty("value", String(unavailablePort));
  const save = () => click(button(modal("dialog"), t("common.save")));
  type(field!, "0");
  await save();
  expect(modal("dialog").textContent).toContain(t("settings.remoteAccess.port.invalid"));
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("set_external_mcp_port");

  type(field!, String(nextPort));
  await save();

  expect(request).toHaveBeenCalledWith({ type: "set_external_mcp_port", port: nextPort });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(accessSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(nextAddress);
  expect(panel.textContent).not.toContain(t("settings.externalMcp.unavailable"));
  await click(button(panel, t("settings.remoteAccess.address.copy")));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(nextAddress);
  expect(panel.textContent).toContain(DASHBOARD.name);
});

it("retains the active address and offers another attempt when the replacement port is unavailable", async () => {
  acknowledgeAllAlerts();
  onTestFinished(acknowledgeAllAlerts);
  const refused = daemonError("external_mcp_port_unavailable", {});
  const current = status({ enabled: true, configured_port: 32799, address: ADDRESS });
  const { panel } = await mount(async (body) => {
    if (body.type === "set_external_mcp_port") throw refused;
    return current;
  });

  await click(button(panel, t("settings.remoteAccess.port.change")));
  const field = modal("dialog").querySelector("input");
  type(field!, "53649");
  await click(button(modal("dialog"), t("common.save")));

  expect(errorAlerts.getSnapshot()[0]).toMatchObject({
    error: expect.objectContaining({ message: refused.message }),
  });
  expect(modal("dialog").querySelector("input")).toHaveProperty("value", "53649");
  expect(accessSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(ADDRESS);
});

it("keeps MCP off when its saved port is edited while disabled", async () => {
  const port = 53649;
  let current = status({ configured_port: 32799 });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "set_external_mcp_port") current = status({ configured_port: body.port });
    return current;
  });
  expect(accessSwitch(panel).checked).toBe(false);

  await click(button(panel, t("settings.remoteAccess.port.change")));
  type(modal("dialog").querySelector("input")!, String(port));
  await click(button(modal("dialog"), t("common.save")));

  expect(request).toHaveBeenCalledWith({ type: "set_external_mcp_port", port });
  expect(panel.textContent).toContain(String(port));
  expect(accessSwitch(panel).checked).toBe(false);
  expect(findButton(panel, t("settings.remoteAccess.address.copy"))).toBeUndefined();
});

it.each([
  ["off", status()],
  ["unavailable", status({ enabled: true, unavailable_port: 49237 })],
] as const)("can close the issued token from its only close control with no footer when the server is %s", async (_, current) => {
  const { panel } = await mount(async (body) => body.type === "issue_external_mcp_token"
    ? { ...current, tokens: [DASHBOARD], secret: SECRET }
    : current);

  const issue = t("settings.externalMcp.issue");
  await click(button(panel, issue));
  expect(modal("dialog").querySelector("input")).toHaveProperty("value", defaultName(1));
  await click(button(modal("dialog"), issue));
  expect(modal("dialog").querySelector('input[type="password"]')).toHaveProperty("value", SECRET);
  expect(findButton(modal("dialog"), t("settings.externalMcp.copyConfig"))).toBeUndefined();
  expect(modal("dialog").querySelector(partSelector.dialogFooter)).toBeNull();
  await closeIssuedToken();
  expect(panel.querySelector('input[type="password"]')).toBeNull();
});

it("keeps loopback access usable when an older daemon omits internet fields", async () => {
  const { panel, request } = await mount(async () => status({ enabled: true, address: ADDRESS }));
  expect(accessSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(ADDRESS);
  expect(panel.textContent).not.toContain(t("settings.externalMcp.internet"));
  expect(findButton(panel, t("settings.externalMcp.refresh"))).toBeUndefined();
  expect(request.mock.calls).toEqual([[{ type: "get_external_mcp" }]]);
});

it.each([
  { window: "browser", remote: false, platform: { kind: "browser", host: BROWSER_HOST } },
  { window: "remote", remote: true, platform: { kind: "tauri", host: MAC_HOST } },
] as const)("keeps private MCP status off the $window window's connection", async ({ remote, platform }) => {
  if (remote) {
    const url = window.location.href;
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    window.history.replaceState({}, "", "/?remote=server&daemon=me%40server");
    onTestFinished(() => {
      window.history.replaceState({}, "", url);
      vi.unstubAllGlobals();
    });
  }

  const ask = vi.fn<RequestHandler>(async () => status({ enabled: true, address: ADDRESS, internet: relayStatus() }));
  const daemon = testDaemon({
    state: { connectionState: "open", snapshotEpoch: 1, host: {
      ...MACOS_MACHINE.host, external_mcp: true, access_via: remote ? "ssh" : "browser",
    } },
    request: ask,
  });
  const panel = await act(async () => mountHost(<LanguageProvider>
    <RemoteAccessSection />
  </LanguageProvider>, { daemon, platform }));
  expect(panel.textContent).not.toContain(t("settings.externalMcp.allow"));
  expect(panel.textContent).not.toContain(t("settings.externalMcp.internet"));
  expect(ask).not.toHaveBeenCalledWith({ type: "get_external_mcp" });
});

const INTERNET_SECRET = "obmcp_test_internet_credential";
const SECURE_GRANT = { ...WORKER, audience: SECURE.audience };
const ISSUE = t("settings.externalMcp.issue");
const ALLOW_INTERNET = t("settings.externalMcp.allowInternet");
const SHARE_ON = t("settings.externalMcp.share");
const SHARE_OFF = t("settings.externalMcp.shareOff");

function grantName(name: string) {
  return [t("settings.externalMcp.internet"), name].join(" ");
}

function internetGrantSwitch(scope: HTMLElement, name: string): HTMLInputElement {
  const toggle = [...scope.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find((input) =>
    withoutIsolates(input.hasAttribute("aria-labelledby") ? accessibleName(input) : input.getAttribute("aria-label")) === name);
  if (!toggle) throw new Error("Expected Internet grant control named " + name);
  return toggle;
}

function descriptionOf(field: HTMLElement): string {
  return (field.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) =>
    document.getElementById(id)?.textContent ?? "").join(" ").trim();
}

function expectCopyResult(dialog: HTMLElement, address: string, server?: string) {
  expect(accessibleName(dialog)).toBe(t("settings.externalMcp.token"));
  expect(dialog.textContent).toContain(t("settings.externalMcp.once"));
  expect(dialog.textContent).toContain(t("settings.externalMcp.configHelp", { format: "mcpServers" }));
  expect(dialog.textContent).not.toContain(address);
  if (server) expect(dialog.textContent).not.toContain(server);
  expect(dialog.textContent).not.toContain(t("settings.externalMcp.secure"));
  expect(dialog.textContent).not.toContain(t("settings.externalMcp.internetRisk"));
}

async function startInternetIssue(panel: HTMLElement) {
  await click(button(panel, ISSUE));
  const dialog = modal("dialog");
  const permission = internetGrantSwitch(dialog, ALLOW_INTERNET);
  expect(permission.checked).toBe(false);
  expect(dialog.textContent).toContain(SHARE_OFF);
  expect(dialog.textContent).not.toContain(SHARE_ON);
  expect(descriptionOf(permission)).toContain(SHARE_OFF);
  expect(descriptionOf(permission)).not.toContain(SHARE_ON);
  await click(permission);
  expect(permission.checked).toBe(true);
  expect(dialog.textContent).toContain(SHARE_ON);
  expect(dialog.textContent).not.toContain(SHARE_OFF);
  expect(descriptionOf(permission)).toContain(SHARE_ON);
  expect(descriptionOf(permission)).not.toContain(SHARE_OFF);
  return dialog;
}

it("copies only the public address separately and binds a one-time configuration to its remote grant", async () => {
  const address = SECURE.address.replace(".mcp.example.test", "." + "long-label".repeat(5) + "." + "customer".repeat(6) + ".mcp.example.test");
  let snapshot = status({ enabled: true, address: ADDRESS, tokens: [DASHBOARD], internet: relayStatus({ address }) });
  const { panel, daemon, request, writeText } = await mount(async (body) => {
    if (body.type !== "issue_external_mcp_internet_token") return snapshot;
    snapshot = { ...snapshot, tokens: [DASHBOARD, SECURE_GRANT], internet: relayStatus({ address, tokens: [SECURE_GRANT] }) };
    return { ...snapshot, secret: INTERNET_SECRET, issued_token_id: SECURE_GRANT.id };
  });
  const copyPublic = button(panel, t("settings.externalMcp.copyInternet"));
  const shownAddress = copyPublic.parentElement?.parentElement?.querySelector("pre");
  expect(shownAddress?.textContent).toBe(address);
  expect(shownAddress?.getAttribute("dir")).toBe("ltr");
  expect(shownAddress?.querySelector("wbr")?.nextSibling?.textContent).toBe(new URL(address).pathname);
  await click(copyPublic);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(address);

  await startInternetIssue(panel);
  expect(modal("dialog").textContent).not.toContain(address);
  type(modal("dialog").querySelector("input")!, SECURE_GRANT.name);
  await click(button(modal("dialog"), t("settings.externalMcp.issue")));
  expect(request).toHaveBeenCalledWith({ type: "issue_external_mcp_internet_token", name: SECURE_GRANT.name, audience: SECURE.audience });
  const issued = modal("dialog");
  expect(issued.querySelector("input[type=password]")).toHaveProperty("value", INTERNET_SECRET);
  expectCopyResult(issued, address, SECURE.relay);
  expect(writeText).toHaveBeenCalledTimes(1);

  await click(button(modal("dialog"), t("settings.externalMcp.copyConfig")));
  expect(JSON.parse(writeText.mock.calls[1]![0])).toEqual({
    mcpServers: { "octoboard-user": { type: "http", url: address, headers: { Authorization: "Bearer " + INTERNET_SECRET } } },
  });
  act(() => daemon.store.setState({ connectionState: "reconnecting" }));
  expect(modal("dialog").querySelector("input[type=password]")).toHaveProperty("value", INTERNET_SECRET);
  expect(findButton(modal("dialog"), t("settings.externalMcp.copyConfig"))).toBeUndefined();
  await act(async () => daemon.store.setState({ connectionState: "open" }));
  await act(async () => daemon.store.setState({ snapshotEpoch: 2 }));
  expect(modal("dialog").querySelector("input[type=password]")).toHaveProperty("value", INTERNET_SECRET);
  expect(findButton(modal("dialog"), t("settings.externalMcp.copyConfig"))).toBeUndefined();
  await closeIssuedToken();
  expect(panel.textContent).toContain(SECURE_GRANT.name);
  expect(panel.textContent).not.toContain(INTERNET_SECRET);
  expect(panel.querySelector("input[type=password]")).toBeNull();
  expect(findButton(panel, t("settings.externalMcp.copyConfig"))).toBeUndefined();
});

it.each([
  { case: "the issued token was revoked", newStatus: relayStatus({ tokens: [{ ...SECURE_GRANT, id: "another-grant" }] }) },
  { case: "only its TLS permission was removed", newStatus: relayStatus(), localTokens: [WORKER] },
  { case: "the address changed", newStatus: relayStatus({ address: "https://reassigned.mcp.example.test/mcp", tokens: [SECURE_GRANT] }) },
  { case: "the trust profile changed at the same address", newStatus: relayStatus({ audience: "replacement-audience", tokens: [SECURE_GRANT] }) },
  { case: "the tunnel is reconnecting", newStatus: relayStatus({ state: "reconnecting", address: null, tokens: [SECURE_GRANT] }) },
  { case: "the signer refused a handshake", checkFocus: true, newStatus: relayStatus({ signing_failed: true, tokens: [SECURE_GRANT] }) },
  { case: "internet access was turned off", newStatus: relayStatus({ enabled: false, state: "disabled", address: null, tokens: [SECURE_GRANT] }) },
])("withdraws the configuration when $case, keeping the already shown token until closed", async ({ newStatus, localTokens, checkFocus = false }) => {
  withModality("keyboard");
  fakeTimers();
  let current = status({ enabled: true, address: ADDRESS, internet: relayStatus() });
  const { panel, writeText } = await mount(async (body) => {
    if (body.type !== "issue_external_mcp_internet_token") return current;
    current = { ...current, tokens: [SECURE_GRANT], internet: relayStatus({ tokens: [SECURE_GRANT] }) };
    return { ...current, secret: INTERNET_SECRET, issued_token_id: SECURE_GRANT.id };
  });
  await startInternetIssue(panel);
  await click(button(modal("dialog"), t("settings.externalMcp.issue")));
  const copyConfig = button(modal("dialog"), t("settings.externalMcp.copyConfig"));
  if (checkFocus) {
    await settleFrames();
    act(() => copyConfig.focus());
    expect(document.activeElement).toBe(copyConfig);
  }

  current = { ...current, tokens: localTokens ?? newStatus.tokens, internet: newStatus };
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  expect(modal("dialog").querySelector("input[type=password]")).toHaveProperty("value", INTERNET_SECRET);
  expect(findButton(modal("dialog"), t("settings.externalMcp.copyConfig"))).toBeUndefined();
  expect(writeText).not.toHaveBeenCalled();
  if (checkFocus) {
    await settleFrames();
    const active = document.activeElement;
    const activeDialog = active?.closest('[role="dialog"]');
    const label = activeDialog?.getAttribute("aria-labelledby");
    const target = label && document.getElementById(label)?.textContent;
    expect(modal("dialog").contains(active), "Focus after removing the configuration control was on " +
      (target || active?.getAttribute("aria-label") || active?.tagName || "no element")).toBe(true);
  }
  await closeIssuedToken();
});

it("drops a remote issuance that answers after the daemon connection is replaced", async () => {
  type IssueReply = ReplyOf<"issue_external_mcp_internet_token">;
  let resolveIssue!: (reply: IssueReply) => void;
  const issueReply = new Promise<IssueReply>((resolve) => { resolveIssue = resolve; });
  const initial = status({ enabled: true, address: ADDRESS, internet: relayStatus() });
  const next = status({ enabled: true, address: ADDRESS, internet: relayStatus({ address: "https://reassigned.mcp.example.test/mcp", relay: "wss://replacement.example.test" }) });
  let current = initial;
  const { panel, daemon, request } = await mount(async (body) =>
    body.type === "issue_external_mcp_internet_token" ? issueReply : current);
  await startInternetIssue(panel);
  await click(button(modal("dialog"), t("settings.externalMcp.issue")));
  expect(request).toHaveBeenCalledWith({ type: "issue_external_mcp_internet_token", name: defaultName(1), audience: SECURE.audience });

  act(() => daemon.store.setState({ connectionState: "reconnecting" }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  current = next;
  await act(async () => daemon.store.setState({ connectionState: "open" }));
  await act(async () => daemon.store.setState({ snapshotEpoch: 2 }));
  expect(document.querySelector("input[type=password]")).toBeNull();
  await act(async () => resolveIssue({ ...initial, secret: INTERNET_SECRET, issued_token_id: SECURE_GRANT.id }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector("input[type=password]")).toBeNull();
  expect(panel.textContent).toContain(next.internet!.address);
  expect(panel.textContent).not.toContain(SECURE.address);
});

it("ignores a status reply that comes back after a new daemon snapshot", async () => {
  let sendOldStatus!: (reply: ReplyOf<"get_external_mcp">) => void;
  const oldStatus = new Promise<ReplyOf<"get_external_mcp">>((resolve) => { sendOldStatus = resolve; });
  const next = relayStatus({
    address: "https://other.mcp.example.test/mcp", relay: "wss://other-relay.example.test", audience: "new-audience",
  });
  const fresh = status({ enabled: true, address: ADDRESS, internet: next });
  const read = vi.fn<RequestHandler>(async () => fresh).mockReturnValueOnce(oldStatus);
  const { panel, daemon } = await mount(read);
  expect(panel.textContent).toContain(t("common.loading"));

  act(() => daemon.store.setState({ connectionState: "reconnecting" }));
  await act(async () => daemon.store.setState({ connectionState: "open" }));
  await act(async () => daemon.store.setState({ snapshotEpoch: 2 }));
  expect(panel.textContent).toContain(next.address);
  await act(async () => sendOldStatus(status({ enabled: true, address: ADDRESS, internet: relayStatus() })));
  expect(panel.textContent).toContain(next.address);
  expect(panel.textContent).not.toContain(SECURE.address);
});

it("revokes an app with a previous TLS profile without touching the other apps", async () => {
  const old = { ...DASHBOARD, id: "old-relay-grant", name: "Retired dashboard", audience: "old-audience" };
  let current = status({ enabled: true, address: ADDRESS, internet: relayStatus({ tokens: [old, SECURE_GRANT] }), tokens: [DASHBOARD, old, SECURE_GRANT] });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "revoke_external_mcp_token") {
      current = { ...current, tokens: current.tokens.filter((token) => token.id !== body.token_id),
        internet: relayStatus({ tokens: [SECURE_GRANT] }) };
    }
    return current;
  });
  const revoke = t("settings.externalMcp.revoke");
  const roster = panel.querySelector('table[aria-label="' + t("settings.externalMcp.tokens") + '"]');
  expect(roster).toBeTruthy();
  const row = [...roster!.querySelectorAll("tbody tr")].find((candidate) => candidate.textContent?.includes(old.name));
  expect(row?.textContent).toContain(t("settings.externalMcp.previous"));

  chooseTokenAction(panel, old.name, t("settings.accounts.renameDefault"));
  expect(modal("dialog").textContent).toContain(t("settings.externalMcp.previous"));
  await click(button(modal("dialog"), t("common.cancel")));

  chooseTokenAction(panel, old.name, revoke);
  const confirmation = modal("alertdialog");
  expect(confirmation.textContent).toContain(old.name);
  expect(confirmation.textContent).toContain(t("settings.externalMcp.previous"));
  await click(button(confirmation, revoke));
  expect(request).toHaveBeenCalledWith({ type: "revoke_external_mcp_token", token_id: old.id });
  expect(panel.textContent).not.toContain(old.name);
  expect(panel.textContent).toContain(SECURE_GRANT.name);
  expect(panel.textContent).toContain(DASHBOARD.name);
  expect(panel.textContent).toContain(SECURE.address);
});

it.each([
  { case: "another profile at the same address", profile: relayStatus({ audience: "replacement-audience" }) },
  { case: "the same profile at a different address", profile: relayStatus({ address: "https://reassigned.mcp.example.test/mcp" }) },
  { case: "internet access switched off", profile: relayStatus({ enabled: false, state: "disabled", address: null }) },
  { case: "an inactive profile was removed", profile: relayStatus({ enabled: false, state: "setup_required", address: null, relay: null, audience: null }) },
  { case: "a reconnecting tunnel", profile: relayStatus({ state: "reconnecting", address: null }) },
  { case: "a TLS signing error", profile: relayStatus({ signing_failed: true }), checkAnnouncement: true },
  { case: "a failed status read", profile: undefined },
])("keeps the name but blocks issuance after $case until the same destination returns", async ({ profile, checkAnnouncement }) => {
  if (checkAnnouncement) withModality("keyboard");
  fakeTimers();
  const online = relayStatus();
  let current: typeof profile = online;
  const { panel, request } = await mount(async (body) => {
    if (!current) throw new CodedError(t("connection.error.connectionIsClosed"), "connection_closed", {});
    if (body.type === "issue_external_mcp_internet_token") {
      current = { ...online, tokens: [SECURE_GRANT] };
      return status({ enabled: true, address: ADDRESS, tokens: [SECURE_GRANT], internet: current, secret: INTERNET_SECRET, issued_token_id: SECURE_GRANT.id });
    }
    return status({ enabled: true, address: ADDRESS, internet: current });
  });
  const issue = t("settings.externalMcp.issue");
  const name = "My external connector";
  await startInternetIssue(panel);
  type(modal("dialog").querySelector("input")!, name);
  if (checkAnnouncement) {
    const submit = button(modal("dialog"), issue);
    await settleFrames();
    act(() => submit.focus());
    expect(document.activeElement).toBe(submit);
  }

  current = profile;
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  const held = modal("dialog");
  expect(held.querySelector("input")).toHaveProperty("value", name);
  expect(held.textContent).not.toContain(SECURE.address);
  expect(held.textContent).toContain(t("settings.externalMcp.hold"));
  const submit = button(held, issue);
  expect(submit.disabled || submit.getAttribute("aria-disabled") === "true").toBe(true);
  if (checkAnnouncement) {
    const cancel = button(held, t("common.cancel"));
    const announcing = () => held.querySelector('[role="alert"]');
    expect(document.activeElement).toBe(cancel);
    expect(announcing()).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS - 1)));
    expect(announcing()).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
    expect(announcing()?.textContent).toContain(t("settings.externalMcp.hold"));
    expect(document.activeElement).toBe(cancel);
  }
  await click(submit);
  const form = submit.form;
  expect(form).toBeTruthy();
  act(() => form!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true })));
  expect(request.mock.calls.some(([body]) => body.type === "issue_external_mcp_internet_token")).toBe(false);

  current = online;
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  expect(modal("dialog").querySelector("input")).toHaveProperty("value", name);
  await click(button(modal("dialog"), issue));
  expect(request).toHaveBeenCalledWith({ type: "issue_external_mcp_internet_token", name, audience: SECURE.audience });
  expect(modal("dialog").querySelector("input[type=password]")).toHaveProperty("value", INTERNET_SECRET);
  await closeIssuedToken();
});

it("puts local, internet and token controls directly on the page without duplicating addresses or credentials", async () => {
  const staged = { relay: "wss://staged.example.test", audience: "a".repeat(64) };
  const { panel, request } = await mount(async () => status({
    enabled: true, address: ADDRESS, configured_port: 32799, tokens: [DASHBOARD, SECURE_GRANT],
    internet: relayStatus({ tokens: [SECURE_GRANT], replacement: staged }),
  }));
  const text = panel.textContent!;
  expect(text).toContain(t("settings.externalMcp.local"));
  expect(text).toContain(t("settings.externalMcp.internet"));
  expect(text).toContain(t("settings.direct.ready"));
  expect(text.split(ADDRESS)).toHaveLength(2);
  expect(text.split(SECURE.address)).toHaveLength(2);
  expect(text).not.toContain(SECURE.relay);
  expect(text).not.toContain(staged.relay);
  expect(button(panel, t("settings.remoteAccess.port.change"))).toBeTruthy();
  expect(buttonsNamed(panel, ISSUE)).toHaveLength(1);
  expect(buttonsNamed(panel, t("settings.remoteAccess.address.copy"))).toHaveLength(1);
  expect(buttonsNamed(panel, t("settings.externalMcp.copyInternet"))).toHaveLength(1);
  expect(findButton(panel, t("settings.externalMcp.refresh"))).toBeUndefined();
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  expect(panel.querySelectorAll("table")).toHaveLength(1);
  const names = [...panel.querySelectorAll('tbody th[scope="row"]')].map((cell) => cell.querySelector("bdi")?.textContent);
  expect(names.sort()).toEqual([DASHBOARD.name, SECURE_GRANT.name].sort());
  const permission = internetGrantSwitch(panel, grantName(SECURE_GRANT.name));
  expect(permission.checked).toBe(true);
  expect(permission.hasAttribute("aria-label")).toBe(false);
  const nameSources = permission.getAttribute("aria-labelledby")!.split(/\s+/).map((id) => document.getElementById(id));
  expect(nameSources).toHaveLength(2);
  expect(nameSources[0]?.closest('th[scope="col"]')?.textContent).toBe(t("settings.externalMcp.internet"));
  expect(nameSources[1]?.closest('th[scope="row"]')?.textContent).toBe(SECURE_GRANT.name);
  expect(panel.querySelectorAll('tbody input[role="switch"]')).toHaveLength(2);
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);
});

it("moves focus to the main switch when another connection turns MCP off", async () => {
  withModality("keyboard");
  fakeTimers();
  const configuredPort = 32799;
  let current = status({ enabled: true, address: ADDRESS, configured_port: configuredPort });
  const { panel, request } = await mount(async () => current);
  const copyLabel = t("settings.remoteAccess.address.copy");
  const copyAddress = button(panel, copyLabel);
  await settleFrames();
  act(() => copyAddress.focus());
  expect(document.activeElement).toBe(copyAddress);

  current = status({ configured_port: configuredPort });
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(findButton(panel, copyLabel)).toBeUndefined();
  expect(panel.textContent).not.toContain(ADDRESS);
  await settleFrames();
  expect(document.activeElement).toBe(accessSwitch(panel));
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);
});

it("returns focus to the main switch after a failed status read recovers", async () => {
  withModality("keyboard");
  fakeTimers();
  const closed = t("connection.error.connectionIsClosed");
  let readsFail = false;
  const { panel, request } = await mount(async () => {
    if (readsFail) throw new CodedError(closed, "connection_closed", {});
    return status({ enabled: true, configured_port: 32799, address: ADDRESS });
  });

  readsFail = true;
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  expect(panel.textContent).toContain(closed);
  const retry = button(panel, t("error.tryAgain"));
  await settleFrames();
  act(() => retry.focus());
  expect(document.activeElement).toBe(retry);

  readsFail = false;
  const beforeRetry = request.mock.calls.length;
  await click(retry);
  expect(request.mock.calls.slice(beforeRetry)).toContainEqual([{ type: "get_external_mcp" }]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(findButton(panel, t("error.tryAgain"))).toBeUndefined();
  expect(panel.textContent).not.toContain(closed);
  expect(panel.textContent).toContain(ADDRESS);
  await settleFrames();
  expect(document.activeElement).toBe(accessSwitch(panel));
});

it("grants and removes TLS access on the same app token even when the original relay is offline", async () => {
  fakeTimers();
  let current = status({ enabled: true, address: ADDRESS, tokens: [DASHBOARD], internet: relayStatus() });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "set_external_mcp_token_internet") {
      const token = body.enabled ? { ...DASHBOARD, audience: body.audience } : DASHBOARD;
      current = { ...current, tokens: [token], internet: { ...current.internet!, tokens: body.enabled ? [token] : [] } };
    }
    return current;
  });
  const permission = () => internetGrantSwitch(panel, grantName(DASHBOARD.name));
  expect(descriptionOf(permission())).not.toContain(t("settings.externalMcp.previous"));
  expect(permission().checked).toBe(false);
  await click(permission());
  expect(permission().checked).toBe(true);
  expect(panel.querySelectorAll("tbody tr")).toHaveLength(1);

  current = { ...current, internet: relayStatus({
    state: "disabled", enabled: false, address: null, audience: "b".repeat(64), tokens: current.tokens,
  }) };
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  expect(permission().checked).toBe(true);
  expect(permission().getAttribute("aria-disabled")).not.toBe("true");
  expect(panel.textContent).toContain(t("settings.externalMcp.previous"));
  expect(descriptionOf(permission())).toContain(t("settings.externalMcp.previous"));
  await click(permission());
  expect(permission().checked).toBe(false);
  expect(permission().getAttribute("aria-disabled")).toBe("true");
  expect(descriptionOf(permission())).not.toContain(t("settings.externalMcp.previous"));
  expect(panel.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(panel.textContent).toContain(DASHBOARD.name);
  expect(request.mock.calls.filter(([body]) => body.type !== "get_external_mcp")).toEqual([
    [{ type: "set_external_mcp_token_internet", token_id: DASHBOARD.id, audience: SECURE.audience, enabled: true }],
    [{ type: "set_external_mcp_token_internet", token_id: DASHBOARD.id, audience: SECURE.audience, enabled: false }],
  ]);
});

it("keeps the draft name and issues a local token after clearing outdated TLS consent", async () => {
  fakeTimers();
  const initial = status({ enabled: true, address: ADDRESS, internet: relayStatus() });
  const changed = { ...initial, internet: relayStatus({ audience: "b".repeat(64) }) };
  let resolvePoll!: (reply: ReplyOf<"get_external_mcp">) => void;
  const pollReply = new Promise<ReplyOf<"get_external_mcp">>((resolve) => { resolvePoll = resolve; });
  const answer = vi.fn<RequestHandler>(async (body) => {
    if (body.type === "issue_external_mcp_token") return { ...changed, tokens: [DASHBOARD], secret: SECRET, issued_token_id: DASHBOARD.id };
    return pollReply;
  }).mockResolvedValueOnce(initial);
  const { panel, request } = await mount(answer);
  const naming = await startInternetIssue(panel);
  type(naming.querySelector("input")!, DASHBOARD.name);
  await act(async () => void (await vi.advanceTimersByTimeAsync(MCP_STATUS_POLL_MS)));
  expect(request).toHaveBeenCalledTimes(2);
  expect(naming.textContent).not.toContain(t("settings.externalMcp.hold"));
  await act(async () => resolvePoll(changed));
  const held = button(naming, ISSUE);
  expect(held.disabled).toBe(true);
  expect(naming.textContent).toContain(t("settings.externalMcp.hold"));
  await click(held);
  expect(request.mock.calls.every(([body]) => body.type === "get_external_mcp")).toBe(true);

  const optIn = internetGrantSwitch(naming, ALLOW_INTERNET);
  await click(optIn);
  expect(optIn.checked).toBe(false);
  expect(naming.textContent).toContain(SHARE_OFF);
  expect(naming.textContent).not.toContain(SHARE_ON);
  expect(descriptionOf(optIn)).toContain(SHARE_OFF);
  expect(descriptionOf(optIn)).not.toContain(SHARE_ON);
  expect(naming.querySelector("input")).toHaveProperty("value", DASHBOARD.name);
  await click(button(naming, ISSUE));
  expect(request.mock.calls.filter(([body]) => body.type !== "get_external_mcp")).toEqual([
    [{ type: "issue_external_mcp_token", name: DASHBOARD.name }],
  ]);
  expect(modal("dialog").querySelector("input[type=password]")).toHaveProperty("value", SECRET);
  await closeIssuedToken();
});
