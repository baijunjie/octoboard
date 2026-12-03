// What the Skills and plugins section asks of a package, apart from how it words it (`extensionWords.ts`).
import type { ExtensionPackage } from "../../protocol";

/** Whether `pkg` can be brought up to date: it was installed from a marketplace that is still added. */
export function updatable(pkg: ExtensionPackage): boolean {
  return pkg.origin === "marketplace" && pkg.marketplace !== undefined;
}
