import { raiseError } from "../../components/alerts/raiseError";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import type { ExtensionPackage } from "../../protocol";
import { useDaemon } from "../../store";

/** What an update did to a package: it installed a newer version, or the package was already up to date. */
export type UpdateOutcome = "updated" | "current";

/** What Update does for the packages. Update always checks and installs in one go; there is no check on its own. */
export interface ExtensionUpdates {
  /** Updates one package from its marketplace: reads the marketplace's catalogue again, then installs the version it
   * offers where that is not the one held. Says what happened as a notice ("Updated X to 2.2.0", "X is up to date");
   * a failure is the error alert. The promise it returns always settles well. */
  updatePackage: (pkg: ExtensionPackage) => Promise<void>;
  /** Updates every package a marketplace still added offers another version of, but those `track` refuses, asked as each install is about to start (it gives back what ends that install, or `undefined` for a package being updated already, which is left out): one check (which reads every
   * marketplace again), then each newer version installed, all at once. Each failure is its own error alert. Settles
   * well with how many were updated, or `undefined` where the check itself failed (its alert is raised). */
  updateAll: (track?: (id: string) => (() => void) | undefined) => Promise<{ updated: number; failed: number } | undefined>;
}

/** The update of the packages of the extension library, as the Skills and plugins section and a package's versions
 * dialog ask for it. */
export function useExtensionUpdates(packages: readonly ExtensionPackage[]): ExtensionUpdates {
  const t = useT();
  const { request, showNotice } = useDaemon();

  const failedTitle = (kind: ExtensionPackage["kind"]) => t(kind === "plugin" ? "settings.extensions.update.failedTitle.plugin" : "settings.extensions.update.failedTitle.skill");
  /** Installs what the package's marketplace offers now; the package as it was is told apart from the one installed by
   * its current version, which only a newer version changes. */
  const install = async (pkg: ExtensionPackage): Promise<{ outcome: UpdateOutcome; installed: ExtensionPackage }> => {
    const { extension } = await request({ type: "install_extension_update", extension: pkg.id });
    return { outcome: extension.current_version === pkg.current_version ? "current" : "updated", installed: extension };
  };

  return {
    updatePackage: async (pkg) => {
      try {
        if (pkg.marketplace !== undefined) await request({ type: "refresh_extension_marketplace", marketplace: pkg.marketplace });
        const { outcome, installed } = await install(pkg);
        const name = isolate(pkg.name);
        if (outcome === "current") showNotice(t("settings.extensions.update.current", { name }));
        else if (installed.version === undefined) showNotice(t("settings.extensions.update.doneUnversioned", { name }));
        else showNotice(t("settings.extensions.update.done", { name, version: isolate(installed.version) }));
      } catch (error) {
        raiseError(error, { title: failedTitle(pkg.kind) });
      }
    },
    updateAll: async (track) => {
      let found: readonly string[];
      try {
        found = (await request({ type: "check_extension_updates" })).updates.map((update) => update.extension);
      } catch (error) {
        raiseError(error, { title: t("settings.extensions.updates.checkFailedTitle") });
        return undefined;
      }
      const outcomes = await Promise.all(
        packages
          .filter((pkg) => found.includes(pkg.id))
          .map((pkg) => {
            const release = track?.(pkg.id);
            if (track && release === undefined) return Promise.resolve("skipped" as const);
            return install(pkg)
              .then(
                ({ outcome }) => outcome,
                (error: unknown) => {
                  raiseError(error, { title: failedTitle(pkg.kind) });
                  return undefined;
                },
              )
              .finally(() => release?.());
          }),
      );
      return { updated: outcomes.filter((outcome) => outcome === "updated").length, failed: outcomes.filter((outcome) => outcome === undefined).length };
    },
  };
}
