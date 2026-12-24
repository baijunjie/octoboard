// What the Skills and plugins section asks of a package, apart from how it words it (`extensionWords.ts`).
import type { ExtensionPackage } from "../../protocol";

/** Whether `pkg` can be brought up to date: it was installed from a marketplace that is still added. */
export function updatable(pkg: ExtensionPackage): boolean {
  return pkg.origin === "marketplace" && pkg.marketplace !== undefined;
}

/** Whether taking `pkg` out of the library is an uninstall rather than a deletion: it was installed from a marketplace,
 * one removed since included. */
export function uninstallable(pkg: ExtensionPackage): boolean {
  return pkg.origin === "marketplace";
}

/** Whether an MCP server of the plugin `pkg` holds something the user gave it (a value, a secret, OAuth client settings
 * or a sign-in), which goes with the plugin. */
export function holdsServerValues(pkg: ExtensionPackage): boolean {
  return (pkg.plugin_servers ?? []).some((server) =>
    [server.variables, server.env, server.headers].some((values) => Object.keys(values ?? {}).length > 0)
    || server.oauth !== undefined
    || (server.sign_in !== undefined && server.sign_in.state !== "signed_out"));
}

/** The packages installed from the marketplace `marketplace`, by the id each was recorded with: neither what the
 * marketplace's catalogue lists now nor a name decides it, so a package of a marketplace since removed is of none. */
export function installedFrom(packages: readonly ExtensionPackage[], marketplace: string): ExtensionPackage[] {
  return packages.filter((pkg) => pkg.marketplace === marketplace);
}

/** Whether two lists hold the same packages, in whatever order and state. */
export function samePackages(one: readonly ExtensionPackage[], other: readonly ExtensionPackage[]): boolean {
  const ids = new Set(one.map(({ id }) => id));
  return ids.size === other.length && other.every(({ id }) => ids.has(id));
}
