import examples from "../../../../../contracts/direct/v1/management.json";
import { MACOS_MACHINE } from "../../fixtures/builders";
import type { Step, Ui } from "../../fixtures/interact";
import type { DirectFixture } from "../../fixtures/fixtureDirect";
import type { HostInfo } from "../../protocol";
import type { Scenario } from "../scenario";
import { activeExternalMcp } from "./externalMcp";
import { remoteAccessScenarios } from "./remoteAccess";

const phone = { device: "a", source: { channel: "local" }, connected: true, name: "iPhone 16 Pro", kind: "phone", paired_at: Date.parse("2026-12-26T12:30:00+09:00"), last_used_at: Date.parse("2026-12-27T08:46:00+09:00") } as const;
const tablet = { device: "b", connected: false, last_used_at: null, name: "iPad Air", kind: "tablet", paired_at: Date.parse("2026-12-23T09:17:00+09:00"), source: { channel: "shared_owner" } } as const;
const computer = { device: "c", source: { channel: "local" }, connected: true, name: "MacBook Air", kind: "computer", paired_at: Date.parse("2026-12-22T16:45:00+09:00"), last_used_at: Date.parse("2026-12-26T10:24:00+09:00") } as const;

const paired: DirectFixture = { enabled: true, devices: [phone, tablet, computer] };
const off = { enabled: false, devices: [] };
const toggle: Step = (ui) => ui.press(ui.t("settings.direct.allow"));
const openSsh: Step = (ui) => ui.pressTab(ui.t("settings.direct.ssh"));
const phoneActions = (ui: Ui) => ui.t("settings.externalMcp.actions", { name: phone.name });
const openPhoneActions: Step = (ui) => ui.press(phoneActions(ui));
const issuePairing: Step[] = [(ui) => ui.press(ui.t("settings.direct.pair")), (ui) => ui.waitForControl(ui.t("settings.direct.copy"))];

interface AccessExample {
  host?: "macos" | "macos-off" | "windows" | "remote-window" | "remote-window-server";
  direct?: Partial<DirectFixture>;
  steps?: Step[];
  notice?: boolean;
  placeholder?: boolean;
  accessVia?: HostInfo["access_via"];
  browserOnly?: boolean;
  appOnly?: boolean;
}

function access(id: string, title: string, description: string, options: AccessExample = {}): Scenario {
  const host = options.host ?? "macos-off";
  const base = remoteAccessScenarios.find((scenario) => scenario.id === `settings-remote-access-${host}`);
  if (!base?.state?.remoteAccess || !base.steps) throw new Error(`Missing Access scenario for ${host}`);
  const direct = { ...paired, ...options.direct };
  const accessVia = options.accessVia ?? (base.remoteWindow ? "ssh" : "local");
  const local = accessVia === "local";
  const browser = accessVia === "browser";
  const remoteAccess = {
    ...base.state.remoteAccess,
    ...(options.placeholder ? { server_addresses: [] } : {}),
    ...(accessVia === "direct" ? { address: null, forward_command: null } : {}),
    ...(options.browserOnly ? { allowed: false, state: "off" as const, connection: null } : {}),
    ...(options.appOnly ? { browser_allowed: false, browser_state: "off" as const, address: null, forward_command: null } : {}),
  };
  return {
    ...base,
    id: `settings-direct-${id}`,
    title,
    description,
    category: direct.unavailable || direct.state ? "exceptional" : "normal",
    clipboard: { text: "" },
    host: browser ? undefined : base.host,
    desktopApp: browser ? undefined : base.desktopApp,
    remoteLogin: browser ? undefined : base.remoteLogin,
    remoteWindow: browser ? undefined : base.remoteWindow,
    remoteDaemons: browser ? undefined : base.remoteDaemons,
    direct,
    ...(local && { externalMcp: activeExternalMcp }),
    state: {
      ...base.state,
      ...(options.placeholder ? { hosts: new Map([["local", { id: "local", kind: "local" as const, name: "This machine", ssh_config: null }]]) } : {}),
      remoteAccess,
      host: {
        ...(base.state.host ?? MACOS_MACHINE.host),
        access_via: accessVia,
        direct_access: true,
        direct_device_rename: true,
        ...(local && { external_mcp: true }),
      },
      directNotices: options.notice ? [tablet] : [],
    },
    steps: options.notice ? [] : [...base.steps, ...(options.steps ?? [])],
  };
}

export const directConnectionScenarios: Scenario[] = [
  access("loading", "Reading direct connection settings", "An initial read remains pending.", { direct: { state: "loading" } }),
  access("connecting", "Connection service starting", "Pairing is unavailable until registration completes.", { direct: { state: "connecting" } }),
  access("read-error", "Could not read direct connection settings", "The daemon denies the read. Show an inline error.", { direct: { state: "readError" } }),
  access("expired", "Pairing link expired", "The issuing dialog closes and explains the expiry.", { direct: { state: "expired" }, steps: [(ui) => ui.press(ui.t("settings.direct.pair")), (ui) => ui.waitForText(ui.t("daemon.direct_expired"))] }),
  access("full", "Pairing refused", "The daemon reports a full roster in the error dialog.", { direct: { state: "full" }, steps: [(ui) => ui.press(ui.t("settings.direct.pair")), (ui) => ui.waitForText(ui.t("settings.direct.pairFailed"))] }),
  access("off", "Direct connection off", "The first visit offers just the switch on the Direct connection tab.", { direct: off }),
  access("enable", "Turn on direct connection", "The confirmation names the computer, the permissions granted and the connection service’s role.", { direct: off, placeholder: true, steps: [toggle] }),
  access("pair", "Pair a device", "The first invitation offers one QR code and a copyable link. Neither example can be used.", {
    direct: off, steps: [toggle, (ui) => ui.press(ui.t("settings.direct.enable")), (ui) => ui.waitForControl(ui.t("settings.direct.copy"))],
  }),
  access("approve", "Check a pairing request", "Compare the code on the named device before allowing or rejecting the request.", { direct: { devices: [], client: { ...examples.pending.result.client, name: computer.name } }, steps: [(ui) => ui.press(ui.t("settings.direct.pair")), (ui) => ui.waitForControl(ui.t("settings.direct.approve"))] }),
  access("devices", "Paired devices", "The table marks two devices as connected and shows a tablet paired through a remote window or browser with no recorded use. At phone width, scroll horizontally to see the dates and pairing sources.", {
    steps: [(ui) => ui.waitForControl(phoneActions(ui))],
  }),
  access("rename", "Rename a paired device", "The dialog starts with the device’s current name. Renaming it keeps the pairing.", {
    steps: [openPhoneActions, (ui) => ui.pressMenuItem(ui.t("settings.accounts.renameDefault"))],
  }),
  access("revoke", "Revoke a pairing", "Removing an active device will also disconnect it.", {
    steps: [openPhoneActions, (ui) => ui.pressMenuItem(ui.t("settings.direct.revokeName", { device: phone.name }))],
  }),
  access("notice", "Device paired in another window", "The notice gives the pairing source and a route to review devices.", { notice: true }),
  access("offline", "Connection service unavailable", "Invitations are unavailable. Existing pairings can still be revoked.", { direct: { origin: "wss://meet.example.org", unavailable: true } }),
  access("disable", "Turn off direct connection", "Only the connected phone and computer are listed for disconnection.", { steps: [toggle] }),
  access("retained", "Pairings retained while off", "Pairings can still be revoked while direct connection is off.", { direct: { enabled: false, devices: paired.devices.map((device) => ({ ...device, connected: false })) } }),
  access("remote", "Manage direct connection over SSH", "The remote host's switch, pairing button and device actions are available.", { host: "remote-window" }),
  access("browser", "Pair a device from a Linux server's browser page", "The browser can issue a pairing QR code and link for the Linux server.", { host: "remote-window-server", accessVia: "browser", steps: issuePairing }),
  access("current-device", "Manage devices over direct connection", "Direct connection stays on. The current device can be renamed, and other devices can be renamed or revoked.", {
    host: "remote-window",
    accessVia: "direct",
    direct: { devices: [phone, tablet, { ...computer, current: true }] },
    steps: [(ui) => ui.press(ui.t("settings.externalMcp.actions", { name: computer.name }))],
  }),
  access("ssh", "Browser and SSH enabled", "SSH sign-in precedes the app and browser groups. The shared key is at the bottom.", { host: "macos", steps: [openSsh] }),
  access("ssh-off", "Browser and SSH disabled", "The browser port stays visible without address or forwarding instructions.", { steps: [openSsh] }),
  access("app-only", "Only app access enabled", "Connection details and password guidance remain available. Browser forwarding steps are hidden.", { host: "macos", appOnly: true, steps: [openSsh] }),
  access("browser-only", "Only browser access enabled", "Both local and forwarded browser access remain available with the app switch off.", { host: "macos", browserOnly: true, steps: [openSsh] }),
  access("rotate", "Rotate the browser and SSH key", "The confirmation covers browser pages and apps connected over SSH.", { host: "macos", steps: [openSsh, (ui) => ui.press(ui.t("settings.remoteAccess.rotate.label"))] }),
  access("windows", "Browser and SSH on Windows", "OpenSSH Server setup instructions share the SSH sign-in group with password guidance.", { host: "windows", steps: [openSsh] }),
  access("remote-ssh", "Manage browser access over SSH", "SSH stays on. The browser switch, port and forwarding instructions are available.", { host: "remote-window", steps: [openSsh] }),
  access("server", "Browser and SSH on a Linux server", "SSH always serves. The browser port can be turned off from SSH.", { host: "remote-window-server", steps: [openSsh] }),
];
