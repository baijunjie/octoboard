// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { press, tap } from "../components/hint/tooltipTestSupport";
import { CodedError } from "../errors/codedError";
import { MACOS_MACHINE } from "../fixtures/builders";
import { translatorFor } from "../i18n/catalog";
import { currentLanguage, setLanguage } from "../i18n/language";
import { LanguageProvider } from "../i18n/react";
import { partSelector } from "../primitives";
import type { ReplyOf, RequestHandler } from "../requests";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { daemonError } from "../test/daemonError";
import { click, type, withoutIsolates } from "../test/dom";
import { MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { ExternalMcpPanel } from "./ExternalMcpPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translatorFor("en");
const defaultName = (number: number) => t("settings.externalMcp.defaultName", { number });
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
const ADDRESS = "http://127.0.0.1:32799/mcp";
const SECRET = "obmcp_test_credential";
const DASHBOARD = { id: "dashboard-token-id", name: "Dashboard", created_at: Date.UTC(2026, 11, 21), last_used_at: null };
const WORKER = { id: "worker-token-id", name: "Nightly worker", created_at: Date.UTC(2026, 11, 21), last_used_at: Date.UTC(2026, 11, 27) };

function status(parts: Partial<ReplyOf<"get_external_mcp">> = {}): ReplyOf<"get_external_mcp"> {
  return { type: "external_mcp_status", id: null, enabled: false, address: null, tokens: [], ...parts };
}

async function mount(answer: RequestHandler) {
  const request = vi.fn(answer);
  const writeText = vi.fn(async (_text: string) => {});
  const daemon = testDaemon({
    state: { connectionState: "open", snapshotEpoch: 1, host: { ...MACOS_MACHINE.host, external_mcp: true } },
    request,
  });
  let panel!: HTMLElement;
  await act(async () => {
    panel = mountHost(<LanguageProvider><ExternalMcpPanel /></LanguageProvider>, {
      daemon,
      platform: { kind: "tauri", host: MAC_HOST, clipboard: { writeText } },
    });
  });
  return { panel, request, writeText, daemon };
}

function buttonsNamed(root: ParentNode, name: string): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll("button")).filter((candidate) =>
    withoutIsolates(candidate.getAttribute("aria-label") ?? candidate.textContent?.trim() ?? "") === name,
  );
}
function findButton(root: ParentNode, name: string): HTMLButtonElement | undefined {
  return buttonsNamed(root, name)[0];
}

function button(root: ParentNode, name: string): HTMLButtonElement {
  const found = findButton(root, name);
  if (!found) throw new Error(`Expected a button named "${name}"`);
  return found;
}

function modal(role: "dialog" | "alertdialog"): HTMLElement {
  const dialog = document.querySelector<HTMLElement>(`[role="${role}"]`);
  if (!dialog) throw new Error(`Expected a ${role}`);
  return dialog;
}

async function closeIssuedToken() {
  const close = t("common.close");
  const controls = buttonsNamed(modal("dialog"), close);
  expect(controls).toHaveLength(1);
  expect(controls[0]!.getAttribute("aria-label")).toBe(close);
  expect(controls[0]!.closest(partSelector.dialogFooter)).toBeNull();
  await click(controls[0]!);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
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
  expect(modal("alertdialog").textContent).toContain(t("settings.externalMcp.access"));
  expect(modal("alertdialog").textContent).toContain(t("settings.externalMcp.warning"));
  expect(modal("alertdialog").textContent).toContain("Give tokens only to apps you trust.");
  expect(modal("alertdialog").textContent).not.toMatch(/shared computer|disconnect the connector|stopping the service/i);
  expect(modal("alertdialog").textContent).not.toContain(t("settings.externalMcp.restore"));
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("set_external_mcp");
  await click(button(modal("alertdialog"), t("common.cancel")));
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("set_external_mcp");

  await click(accessSwitch(panel));
  await click(button(modal("alertdialog"), t("settings.direct.enable")));
  expect(request).toHaveBeenCalledWith({ type: "set_external_mcp", enabled: true });
  expect(accessSwitch(panel).checked).toBe(true);
  expect(panel.textContent).toContain(ADDRESS);
  const copyAddress = button(panel, t("settings.remoteAccess.address.copy"));
  expect(copyAddress.classList.contains("button--secondary")).toBe(true);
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
  const confirmation = modal("alertdialog").textContent;
  expect(confirmation).toContain(t("settings.externalMcp.access"));
  expect(confirmation).toContain(t("settings.externalMcp.restore"));
  expect(confirmation).toMatch(/revoke .+ token/i);
  expect(confirmation).not.toContain(t("settings.externalMcp.warning"));
});

it("suggests the first free token name and copies the issued token and configuration only on request", async () => {
  const existing = [
    { ...DASHBOARD, id: "first", name: defaultName(1) },
    { ...WORKER, id: "third", name: defaultName(3) },
  ];
  let current = status({ enabled: true, address: ADDRESS, tokens: existing });
  const { panel, request, writeText } = await mount(async (body) => {
    if (body.type !== "issue_external_mcp_token") return current;
    current = { ...current, tokens: [...existing, DASHBOARD] };
    return { ...current, secret: SECRET };
  });
  const issue = t("settings.externalMcp.issue");
  await click(button(panel, issue));
  const name = modal("dialog").querySelector("input");
  expect(name).toHaveProperty("value", defaultName(2));
  type(name!, "   ");
  await click(button(modal("dialog"), issue));
  expect(modal("dialog").textContent).toContain(t("dialog.nameRequired"));
  expect(request.mock.calls.map(([body]) => body.type)).not.toContain("issue_external_mcp_token");

  type(name!, `  ${DASHBOARD.name}  `);
  await click(button(modal("dialog"), issue));
  expect(request).toHaveBeenCalledWith({ type: "issue_external_mcp_token", name: DASHBOARD.name });
  const token = modal("dialog").querySelector('input[type="password"]');
  expect(token).toHaveProperty("value", SECRET);
  expect(modal("dialog").textContent).toContain(t("settings.externalMcp.once"));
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
  let current = status({ enabled: true, address: ADDRESS, tokens: [DASHBOARD, WORKER] });
  const { panel, request } = await mount(async (body) => {
    if (body.type === "rename_external_mcp_token") {
      current = { ...current, tokens: current.tokens.map((token) => token.id === body.token_id ? { ...token, name: body.name } : token) };
    }
    return current;
  });
  const table = panel.querySelector("table");
  expect(table?.getAttribute("aria-label")).toBe(t("settings.externalMcp.tokens"));
  expect([...table!.querySelectorAll("thead th[scope=col]")].map((cell) => cell.textContent)).toEqual([
    t("common.name"), t("settings.externalMcp.createdColumn"), t("settings.direct.usedColumn"), t("settings.accounts.table.actions"),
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
  expect(panel.textContent).not.toContain(t("settings.externalMcp.address"));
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
  expect(panel.textContent).toContain(DASHBOARD.name);
  expect(panel.textContent).not.toContain(t("settings.externalMcp.unavailable"));
  await click(button(panel, t("settings.remoteAccess.address.copy")));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(nextAddress);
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
