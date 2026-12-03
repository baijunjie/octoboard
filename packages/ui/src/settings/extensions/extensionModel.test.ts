import { expect, it } from "vitest";

import type { ExtensionPackage } from "../../protocol";
import { updatable } from "./extensionModel";

const pkg: ExtensionPackage = { id: "p", kind: "plugin", origin: "marketplace", marketplace: "m", name: "review", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [] };

it("updates a package only from a marketplace that is still added", () => {
  expect(updatable(pkg)).toBe(true);
  expect(updatable({ ...pkg, marketplace: undefined })).toBe(false);
  expect(updatable({ ...pkg, origin: "import" })).toBe(false);
  expect(updatable({ ...pkg, origin: "built_in" })).toBe(false);
});
