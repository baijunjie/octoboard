import React, { useId, useState } from "react";

import { raiseError } from "../../components/alerts/raiseError";
import { Dialog } from "../../components/dialog/Dialog";
import { useListMotion } from "../../components/motion/useListMotion";
import { StatusBadge } from "../../components/status/StatusBadge";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { ExtensionPackage } from "../../protocol";
import { Button } from "../../primitives";
import { useDaemon } from "../../store";
import { SettingRow, SettingSwitch } from "../SettingRow";
import { updatable } from "./extensionModel";

/** A package's versions and how it is kept up to date. The stored versions are listed newest first, the one new
 * sessions are given marked current and the others marked as kept for the sessions that still use them. A package from
 * a marketplace still added has the automatic-update switch and Update now, which checks the marketplace and installs
 * what it offers (nothing, when the package is up to date); `onUpdate` does it and says what happened, while `updating` says the package is being updated (from here or by Update all), which holds Update now. A built-in package, or one whose marketplace was removed, says why it
 * is not updated here (an imported package has no versions to show, so it never opens this dialog). A failed change is the error alert; the dialog follows the package as the library changes. */
export function ExtensionVersionsDialog({ pkg, updating, onUpdate, onClose }: {
  pkg: ExtensionPackage;
  /** Whether an update of the package is under way, wherever it was started. */
  updating: boolean;
  /** Checks and installs the update, and says what came of it; always settles well. */
  onUpdate: () => Promise<void>;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  // Busy only for an update this dialog started; one begun elsewhere holds Update now alone, and the dialog stays closable.
  const [starting, setStarting] = useState(false);
  const versions = [...pkg.versions].reverse();
  const listRef = useListMotion<HTMLUListElement>();
  const autoUpdateNote = useId();

  const updateNow = () => {
    setStarting(true);
    void onUpdate().finally(() => setStarting(false));
  };
  const switchAutoUpdate = (auto_update: boolean) =>
    request({ type: "set_extension_auto_update", extension: pkg.id, auto_update }).catch((error: unknown) => {
      raiseError(error, { title: t("settings.extensions.autoUpdate.failedTitle") });
    });

  return (
    <Dialog title={t("settings.extensions.versions.title")} onClose={onClose} footer={null} busy={starting}>
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          <Message id="settings.extensions.versions.intro" params={{ name: <InlineReference dir="auto" wrap>{pkg.name}</InlineReference> }} />
        </p>
        <ul ref={listRef} aria-label={t("settings.extensions.versions.list")} className="relative flex flex-col [&>li]:hairline-b [&>li:not(:has(~[data-list-motion]))]:border-b-0">
          {versions.map((version) => (
            <li key={version.id} data-list-motion={version.id} className="flex items-center justify-between gap-4 py-2 text-sm">
              <span dir="ltr" className="font-mono">{version.version ?? t("settings.extensions.version.none")}</span>
              {version.id === pkg.current_version ? (
                <StatusBadge variant="soft" color="accent">{t("settings.extensions.versions.current")}</StatusBadge>
              ) : (
                <StatusBadge variant="soft">{t("settings.extensions.versions.kept")}</StatusBadge>
              )}
            </li>
          ))}
        </ul>
        {updatable(pkg) ? (
          <>
            <SettingRow
              compact
              label={t("settings.extensions.autoUpdate.label")}
              description={<span id={autoUpdateNote}>{t(pkg.auto_update ? "settings.extensions.autoUpdate.description.on" : "settings.extensions.autoUpdate.description.off")}</span>}
            >
              <SettingSwitch label={t("settings.extensions.autoUpdate.label")} describedBy={autoUpdateNote} isSelected={pkg.auto_update} onChange={switchAutoUpdate} />
            </SettingRow>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 text-sm text-app-muted">
                <Message id="settings.extensions.update.description" params={{ updateNow: <InlineReference>{t("settings.extensions.update.now")}</InlineReference> }} />
              </div>
              <Button size="sm" variant="secondary" className="shrink-0" pending={updating} onPress={updateNow}>
                {t("settings.extensions.update.now")}
              </Button>
            </div>
          </>
        ) : (
          <p className="text-sm text-app-muted">
            {t(pkg.origin === "built_in" ? "settings.extensions.versions.builtIn" : "settings.extensions.versions.marketplaceGone")}
          </p>
        )}
      </div>
    </Dialog>
  );
}
