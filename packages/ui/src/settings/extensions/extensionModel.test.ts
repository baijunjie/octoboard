import { expect, it } from "vitest";

import type { ExtensionPackage, PluginServer } from "../../protocol";
import { holdsServerValues, uninstallable, updatable } from "./extensionModel";

const pkg: ExtensionPackage = { id: "p", kind: "plugin", origin: "marketplace", marketplace: "m", name: "review", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [] };

it("updates a package only from a marketplace that is still added", () => {
  expect(updatable(pkg)).toBe(true);
  expect(updatable({ ...pkg, marketplace: undefined })).toBe(false);
  expect(updatable({ ...pkg, origin: "import" })).toBe(false);
  expect(updatable({ ...pkg, origin: "built_in" })).toBe(false);
});

it("uninstalls what came from a marketplace, one removed since included, and nothing else", () => {
  expect(uninstallable(pkg)).toBe(true);
  expect(uninstallable({ ...pkg, marketplace: undefined })).toBe(true);
  expect(uninstallable({ ...pkg, kind: "skill" })).toBe(true);
  expect(uninstallable({ ...pkg, origin: "import" })).toBe(false);
  expect(uninstallable({ ...pkg, origin: "built_in" })).toBe(false);
});

it("tells a plugin whose MCP servers were given something from one whose servers hold nothing", () => {
  const holds = (...given: Partial<PluginServer>[]) => holdsServerValues({ ...pkg, plugin_servers: given.map((fields, index) => ({ name: `s${index}`, revision: 0, ...fields })) });
  expect(holdsServerValues(pkg)).toBe(false);
  expect(holds({}, { variables: {}, env: {}, headers: {}, sign_in: { state: "signed_out" } })).toBe(false);
  expect(holds({}, { variables: { ROOT: { kind: "plain", text: "/docs" } } })).toBe(true);
  expect(holds({ env: { TOKEN: { kind: "secret", set: true } } })).toBe(true);
  expect(holds({ headers: { "X-Team": { kind: "plain", text: "docs" } } })).toBe(true);
  expect(holds({ oauth: { client_id: "docs-client" } })).toBe(true);
  expect(holds({ sign_in: { state: "signed_in" } })).toBe(true);
  expect(holds({ sign_in: { state: "expired" } })).toBe(true);
});
