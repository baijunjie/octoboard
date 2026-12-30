import { MACOS_MACHINE, SAMPLE, remoteAccessOf, snapshotState } from "../../fixtures/builders";
import type { ExternalMcpFixture } from "../../fixtures/fixtureExternalMcp";
import type { Step } from "../../fixtures/interact";
import type { ExternalMcpToken } from "../../protocol";
import { MAC_HOST } from "../../test/hosts";
import type { Scenario } from "../scenario";
import { OPEN_REMOTE_ACCESS } from "./remoteAccess";

const { workspace, web, api, sessions } = SAMPLE;
const state = snapshotState({
  ...MACOS_MACHINE,
  host: { ...MACOS_MACHINE.host, direct_access: true, direct_device_rename: true, external_mcp: true },
  remoteAccess: remoteAccessOf({ browser_port: 3369 }),
  workspaces: [workspace],
  projects: [web, api],
  sessions,
});

const recent: ExternalMcpToken = {
  id: "gallery-mcp-builds",
  name: "Build monitor",
  created_at: Date.parse("2026-12-27T16:00:00+09:00"),
  last_used_at: Date.parse("2026-12-28T09:25:00+09:00"),
};
const unused: ExternalMcpToken = {
  id: "gallery-mcp-notes",
  name: "Desktop notes",
  created_at: Date.parse("2026-12-24T10:20:00+09:00"),
  last_used_at: null,
};
export const activeExternalMcp: ExternalMcpFixture = { enabled: true, configuredPort: 49237, tokens: [recent, unused] };
const secure = {
  relay: "wss://relay.secure.example.test",
  audience: "d3c7".repeat(16),
  address: "https://940ac37ff11040ecb7fe6a2246c33d91.devices.secure.team-network.example.test/mcp",
};
const previousSecure = {
  relay: "wss://relay.previous.example.test",
  audience: "aac4".repeat(16),
  address: "https://f2decf19fb766f2ca0bc83be735cafe9.devices.previous.example.test/mcp",
};
const retired: ExternalMcpToken = { ...unused, id: "gallery-mcp-old-grant", name: "Previous build monitor", audience: previousSecure.audience };
const reporter: ExternalMcpToken = { ...recent, id: "gallery-mcp-current-grant", name: "Release reports", audience: secure.audience };
const relayFixture = (state: "online" | "connecting" | "reconnecting" | "refused" | "replaced"): ExternalMcpFixture => ({
  ...activeExternalMcp,
  tokens: [recent, reporter],
  relay: { profile: secure, running: { profile: secure, state } },
});
const connected = relayFixture("online");
const showDetails: Step = (ui) => ui.scrollPanel(ui.t("settings.section.access"), 100_000);
const issue: Step = (ui) => ui.press(ui.t("settings.externalMcp.issue"));

const openActions: Step = (ui) => ui.press(ui.t("settings.externalMcp.actions", { name: recent.name }));

function preview(
  id: string,
  title: string,
  description: string,
  externalMcp = activeExternalMcp,
  steps: Step[] = [],
  category: Scenario["category"] = externalMcp.portUnavailable || externalMcp.readError ? "exceptional" : "normal",
): Scenario {
  return {
    id: `settings-mcp-${id}`,
    group: "Settings",
    category,
    title,
    description,
    state,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "off",
    direct: { enabled: false, devices: [] },
    clipboard: { text: "" },
    externalMcp,
    steps: [...OPEN_REMOTE_ACCESS, (ui) => ui.pressTab(ui.t("settings.externalMcp.label")), ...steps],
  };
}

export const externalMcpScenarios: Scenario[] = [
  preview("tokens", "MCP access with no internet profile", "Local access is ready while internet access waits for a managed profile. Reload profiles to see the profile the administrator installed.", {
    ...activeExternalMcp,
    relay: { installed: secure },
  }, [(ui) => ui.waitForText("http://127.0.0.1:49237/mcp")]),
  preview("relay-connected", "MCP access and app tokens", "Find the local and internet addresses on the same page. Build monitor uses local access. Release reports can also use the internet address. At phone width, scroll the token table horizontally to see its dates and internet approvals.", connected, [
    (ui) => ui.waitForText(reporter.name),
    showDetails,
  ]),
  preview("enable", "Allow MCP access", "Anyone with a token can read all sessions, give instructions and change settings as you. Issued tokens keep their permissions. Revoke any token you no longer want to authorize.", { ...activeExternalMcp, enabled: false }, [
    (ui) => ui.press(ui.t("settings.externalMcp.allow")),
  ]),
  preview("issue", "Issue an MCP token", "The token starts with local access. Turn on its internet option to see how to use the same token at both addresses.", connected, [
    issue,
    (ui) => ui.waitForText(ui.t("settings.externalMcp.shareOff")),
  ]),
  preview("issued", "Copy a new MCP token", "Copy the token on its own or copy the MCP config with the address and token. The example token cannot be used to connect.", activeExternalMcp, [
    issue,
    (ui) => ui.confirm(),
    (ui) => ui.waitForControl(ui.t("settings.externalMcp.copyConfig")),
  ]),
  preview("actions", "MCP token actions", "The token menu groups Rename and Revoke.", activeExternalMcp, [
    openActions,
    (ui) => ui.waitForControl(ui.t("settings.accounts.renameDefault")),
  ]),
  preview("rename", "Rename an MCP token", "The dialog starts with the token’s current name.", activeExternalMcp, [
    openActions,
    (ui) => ui.pressMenuItem(ui.t("settings.accounts.renameDefault")),
  ]),
  preview("revoke", "Revoke an MCP token", "The confirmation names the token and says when apps lose access.", activeExternalMcp, [
    openActions,
    (ui) => ui.pressMenuItem(ui.t("settings.externalMcp.revokeName", { name: recent.name })),
  ]),
  preview("relay-confirm", "Resume MCP internet access", "Anyone with an approved token can read all sessions, give instructions and change settings as you. Turning this on restores internet access for tokens already approved for this profile.", {
    ...connected,
    relay: { profile: secure },
  }, [
    (ui) => ui.press(ui.t("settings.externalMcp.internet")),
    (ui) => ui.waitForText(ui.t("settings.externalMcp.resumeInternet")),
  ]),
  preview("relay-first-confirm", "Enable MCP internet access for the first time", "Anyone with an approved token can read all sessions, give instructions and change settings as you. After turning on internet access, choose which tokens can be used over the internet.", {
    ...activeExternalMcp,
    relay: { profile: secure },
  }, [
    (ui) => ui.press(ui.t("settings.externalMcp.internet")),
    (ui) => ui.waitForText(ui.t("settings.externalMcp.firstGrant")),
  ]),
  preview("relay-issued", "Copy a token with MCP internet access", "Check the one-time token and the two copy actions. Copy MCP config includes the internet address and token. The example token cannot be used to connect.", connected, [
    issue,
    (ui) => ui.press(ui.t("settings.externalMcp.allowInternet")),
    (ui) => ui.confirm(),
    (ui) => ui.waitForControl(ui.t("settings.externalMcp.copyConfig")),
  ]),
  preview("relay-connecting", "MCP relay connecting", "The relay is connecting. Its address and new internet approvals become available when the connection is ready.", relayFixture("connecting"), [
    (ui) => ui.waitForText(ui.t("remoteDaemons.state.connecting")),
    showDetails,
  ]),
  preview("unavailable", "MCP port unavailable", "Change port remains available while the local listener cannot start. Enter an available port to restore the address.", { ...activeExternalMcp, portUnavailable: true }, [
    (ui) => ui.waitForControl(ui.t("settings.remoteAccess.port.change")),
  ]),
  preview("read-error", "Could not load MCP settings", "The controls are replaced by an alert with Try again.", {
    ...activeExternalMcp,
    readError: {
      code: "store_write_failed",
      params: { cause: "other", detail: "disk I/O error: Error code 10: SQLITE_IOERR" },
      message: "The app could not read or write its own data: disk I/O error: Error code 10: SQLITE_IOERR",
    },
  }, [
    (ui) => ui.waitForControl(ui.t("error.tryAgain")),
  ]),
  preview("relay-reconnecting", "MCP relay reconnecting", "The local service stays available while the relay reconnects. Try again retries the selected relay.", relayFixture("reconnecting"), [
    (ui) => ui.waitForText(ui.t("remoteDaemons.state.reconnecting")),
    showDetails,
  ], "exceptional"),
  preview("relay-signing", "MCP TLS signing failed", "A TLS signing failure keeps the internet address available for retry from the app. New internet approvals wait for a working TLS connection.", {
    ...connected,
    relay: { profile: secure, running: { profile: secure, state: "online", signingFailed: true } },
  }, [(ui) => ui.waitForText(ui.t("settings.externalMcp.signing")), showDetails], "exceptional"),
  preview("relay-invalid", "Invalid MCP relay profile", "An invalid managed profile leaves internet access off. Review the reason and reload profiles after the administrator repairs the profile.", {
    ...activeExternalMcp,
    relay: { profile: "invalid_configuration" },
  }, [(ui) => ui.waitForText(ui.t("settings.externalMcp.invalid")), showDetails], "exceptional"),
  preview("relay-profile-missing", "Running MCP relay with a missing profile", "The running relay keeps its address and grants. The warning explains which profile to restore before restarting.", {
    ...connected,
    relay: { running: { profile: secure, state: "online" } },
  }, [(ui) => ui.waitForText(ui.t("settings.externalMcp.changed")), showDetails], "exceptional"),
  preview("relay-refused", "MCP relay refused the connection", "Check the device registration before retrying the relay. The local address stays available.", relayFixture("refused"), [
    (ui) => ui.waitForText(ui.t("settings.externalMcp.refused")),
    showDetails,
  ], "exceptional"),
  preview("relay-previous-grants", "MCP token for another internet profile", "Previous build monitor belongs to the profile installed on disk. The active tunnel still uses the profile for Release reports. Compare the token marked Other profile with the current and local tokens.", {
    ...connected,
    tokens: [...connected.tokens, retired],
    relay: { profile: previousSecure, running: { profile: secure, state: "online" } },
  }, [(ui) => ui.waitForText(retired.name), showDetails], "exceptional"),
  preview("relay-replaced", "MCP relay route taken over", "Check which computer is using this route before retrying. Local access stays available.", relayFixture("replaced"), [
    (ui) => ui.waitForText(ui.t("settings.externalMcp.replaced")),
    showDetails,
  ], "exceptional"),
];
