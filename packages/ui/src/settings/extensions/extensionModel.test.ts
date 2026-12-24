import { expect, it } from "vitest";

import type { ExtensionPackage, PluginServer } from "../../protocol";
import { holdsServerValues, installedFrom, samePackages, uninstallable, updatable } from "./extensionModel";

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

it("takes the packages of a marketplace by its id alone, whatever they or their marketplace are named", () => {
  const other = { ...pkg, id: "q", marketplace: "n", marketplace_name: "m" };
  const orphan = { ...pkg, id: "r", marketplace: undefined, marketplace_name: "m" };
  expect(installedFrom([other, pkg, orphan], "m")).toEqual([pkg]);
  expect(installedFrom([other, orphan], "m")).toEqual([]);
});

it("takes two lists as the same packages whatever their order or state, and not once one is added, gone or replaced", () => {
  const other = { ...pkg, id: "q" };
  expect(samePackages([pkg, other], [{ ...other, enabled: false }, pkg])).toBe(true);
  expect(samePackages([pkg], [pkg, other])).toBe(false);
  expect(samePackages([pkg, other], [pkg])).toBe(false);
  expect(samePackages([pkg], [other])).toBe(false);
});
