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
