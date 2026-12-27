import examples from "../../../../../contracts/direct/v1/management.json";
import { MACOS_MACHINE } from "../../fixtures/builders";
import type { Step } from "../../fixtures/interact";
import { isolate } from "../../i18n/isolate";
import type { DirectFixture } from "../../fixtures/fixtureDirect";
import type { Scenario } from "../scenario";
import { remoteAccessScenarios } from "./remoteAccess";

const phone = { device: "a", source: { channel: "local" }, connected: true, name: "iPhone 16 Pro", kind: "phone", paired_at: Date.parse("2026-12-26T12:30:00+09:00"), last_used_at: Date.parse("2026-12-27T08:46:00+09:00") } as const;
const tablet = { device: "b", connected: false, last_used_at: null, name: "iPad Air", kind: "tablet", paired_at: Date.parse("2026-12-23T09:17:00+09:00"), source: { channel: "shared_owner" } } as const;
const computer = { device: "c", source: { channel: "local" }, connected: true, name: "MacBook Air", kind: "computer", paired_at: Date.parse("2026-12-22T16:45:00+09:00"), last_used_at: Date.parse("2026-12-26T10:24:00+09:00") } as const;

const paired: DirectFixture = { enabled: true, devices: [phone, tablet, computer] };
const off = { enabled: false, devices: [] };
const toggle: Step = (ui) => ui.press(ui.t("settings.direct.allow"));
const openSsh: Step = (ui) => ui.pressTab(ui.t("settings.direct.ssh"));

interface AccessExample {
  host?: "macos" | "macos-off" | "windows" | "remote-window" | "remote-window-server";
  direct?: Partial<DirectFixture>;
  steps?: Step[];
  notice?: boolean;
  placeholder?: boolean;
  browser?: boolean;
  browserOnly?: boolean;
  appOnly?: boolean;
}

function access(id: string, title: string, description: string, options: AccessExample = {}): Scenario {
  const host = options.host ?? "macos-off";
  const base = remoteAccessScenarios.find((scenario) => scenario.id === `settings-remote-access-${host}`);
  if (!base?.state?.remoteAccess || !base.steps) throw new Error(`Missing Access scenario for ${host}`);
  const direct = { ...paired, ...options.direct };
  const remoteAccess = {
    ...base.state.remoteAccess,
    ...(options.placeholder ? { server_addresses: [] } : {}),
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
    desktopApp: options.browser ? undefined : base.desktopApp,
    remoteLogin: options.browser ? undefined : base.remoteLogin,
    direct,
    state: { ...base.state, ...(options.placeholder ? { hosts: new Map([["local", { id: "local", kind: "local" as const, name: "This machine", ssh_config: null }]]) } : {}), remoteAccess, host: { ...(base.state.host ?? MACOS_MACHINE.host), direct_access: true }, directNotices: options.notice ? [tablet] : [] },
    steps: options.notice ? [] : [...base.steps, ...(options.steps ?? [])],
  };
}

export const directConnectionScenarios: Scenario[] = [
  access("loading", "Reading direct connection settings", "An initial read remains pending.", { direct: { state: "loading" } }),
  access("connecting", "Connection service starting", "Pairing is unavailable until registration completes.", { direct: { state: "connecting" } }),
  access("read-error", "Could not read direct connection settings", "The daemon denies the read. Show an inline error.", { direct: { state: "readError" } }),
  access("expired", "Pairing link expired", "The issuing dialog closes and explains the expiry.", { direct: { state: "expired" }, steps: [(ui) => ui.press(ui.t("settings.direct.pair")), (ui) => ui.waitForText(ui.t("daemon.direct_expired"))] }),
  access("full", "Pairing refused", "The daemon reports a full roster in the error dialog.", { direct: { state: "full" }, steps: [(ui) => ui.press(ui.t("settings.direct.pair")), (ui) => ui.waitForText(ui.t("settings.direct.pairFailed"))] }),
  access("default-name", "Browser without a target name", "With both SSH and browser addresses absent, the initial host label never appears.", { placeholder: true, browser: true }),
  access("off", "Direct connection off", "The first visit offers just the switch on the Direct connection tab.", { direct: off }),
  access("enable", "Turn on direct connection", "The confirmation names the computer, the permissions granted and the connection service’s role.", { direct: off, placeholder: true, steps: [toggle] }),
  access("pair", "Pair a device", "The first invitation offers one QR code and a copyable link. Neither example can be used.", {
    direct: off, steps: [toggle, (ui) => ui.press(ui.t("settings.direct.enable")), (ui) => ui.waitForControl(ui.t("settings.direct.copy"))],
  }),
  access("approve", "Check a pairing request", "Compare the code on the named device before allowing or rejecting the request.", { direct: { devices: [], client: { ...examples.pending.result.client, name: computer.name } }, steps: [(ui) => ui.press(ui.t("settings.direct.pair")), (ui) => ui.waitForControl(ui.t("settings.direct.approve"))] }),
  access("devices", "Paired devices", "Two devices are connected. The tablet was paired elsewhere and has no last use. Check name and badge alignment at phone width."),
  access("revoke", "Revoke a pairing", "Removing an active device will also disconnect it.", {
    steps: [(ui) => ui.press(ui.t("settings.direct.revokeName", { device: isolate(phone.name) }))],
  }),
  access("notice", "Device paired in another window", "The notice gives the pairing source and a route to review devices.", { notice: true }),
  access("offline", "Connection service unavailable", "Invitations are unavailable. Existing pairings can still be revoked.", { direct: { origin: "wss://meet.example.org", unavailable: true } }),
  access("disable", "Turn off direct connection", "Only the connected phone and computer are listed for disconnection.", { steps: [toggle] }),
  access("retained", "Pairings retained while off", "Pairings can still be revoked while direct connection is off.", { direct: { enabled: false, devices: paired.devices.map((device) => ({ ...device, connected: false })) } }),
  access("remote", "Direct connection in a remote window", "The named remote computer allows direct pairing. Browser and SSH is read-only.", { host: "remote-window", direct: { origin: "wss://meet.example.org" } }),
  access("browser", "Direct connection in a browser", "Only the direct connection controls appear, without a tab strip.", { browser: true }),
  access("ssh", "Browser and SSH enabled", "SSH sign-in precedes the app and browser groups. The shared key is at the bottom.", { host: "macos", steps: [openSsh] }),
  access("ssh-off", "Browser and SSH disabled", "The browser port stays visible without address or forwarding instructions.", { steps: [openSsh] }),
  access("app-only", "Only app access enabled", "Connection details and password guidance remain available. Browser forwarding steps are hidden.", { host: "macos", appOnly: true, steps: [openSsh] }),
  access("browser-only", "Only browser access enabled", "Both local and forwarded browser access remain available with the app switch off.", { host: "macos", browserOnly: true, steps: [openSsh] }),
  access("rotate", "Rotate the browser and SSH key", "The confirmation covers browser pages and apps connected over SSH.", { host: "macos", steps: [openSsh, (ui) => ui.press(ui.t("settings.remoteAccess.rotate.label"))] }),
  access("windows", "Browser and SSH on Windows", "OpenSSH Server setup instructions share the SSH sign-in group with password guidance.", { host: "windows", steps: [openSsh] }),
  access("remote-ssh", "Browser and SSH in a remote window", "Read-only states replace the switches, and step two gives the forwarded address.", { host: "remote-window", steps: [openSsh] }),
  access("server", "SSH on a Linux server", "The server always accepts app connections and has no browser port.", { host: "remote-window-server", steps: [openSsh] }),
];
