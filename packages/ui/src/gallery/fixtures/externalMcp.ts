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
const issue: Step = (ui) => ui.press(ui.t("settings.externalMcp.issue"));
const openActions: Step = (ui) => ui.press(ui.t("settings.externalMcp.actions", { name: recent.name }));

function preview(
  id: string,
  title: string,
  description: string,
  externalMcp = activeExternalMcp,
  steps: Step[] = [(ui) => ui.waitForControl(ui.t("settings.externalMcp.issue"))],
): Scenario {
  return {
    id: `settings-mcp-${id}`,
    group: "Settings",
    category: externalMcp.portUnavailable || externalMcp.readError ? "exceptional" : "normal",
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
  preview("tokens", "MCP access and tokens", "Change port updates the local address and keeps the tokens. At phone width, scroll the token table horizontally to see its dates."),
  preview("enable", "Allow MCP access", "Anyone with a token can view sessions, give instructions and change settings as you. Revoke an app’s token before enabling access to keep it from reconnecting.", { ...activeExternalMcp, enabled: false }, [
    (ui) => ui.press(ui.t("settings.externalMcp.allow")),
  ]),
  preview("issue", "Issue an MCP token", "The name field starts with a suggested name and explains what a token grants.", activeExternalMcp, [issue]),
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
  preview("unavailable", "MCP port unavailable", "The switch remains on while the port is unavailable. Choose Change port and enter an available port to restore the address.", { ...activeExternalMcp, portUnavailable: true }, [
    (ui) => ui.waitForText(ui.t("settings.externalMcp.unavailable")),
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
];
