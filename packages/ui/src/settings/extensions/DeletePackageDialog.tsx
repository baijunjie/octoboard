import React from "react";

import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { ExtensionPackage } from "../../protocol";
import { useDaemon } from "../../store";
import { holdsServerValues, uninstallable } from "./extensionModel";
import { wordedKind } from "./extensionWords";

/** Asks before a package is deleted from the library, by its id. One installed from a marketplace is worded as
 * uninstalled, whichever list it is asked from, and its confirmation says when what its MCP servers were given goes with
 * it; any other is worded as deleted. The caller mounts it only while the library holds `pkg`, so it closes without a
 * word once the package has gone. */
export function DeletePackageDialog({ pkg, onClose }: { pkg: ExtensionPackage; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const kind = wordedKind(pkg);
  const name = <InlineReference dir="auto" wrap>{pkg.name}</InlineReference>;
  const words = uninstallable(pkg) && kind !== "connector"
    ? {
      title: t(`settings.extensions.uninstall.title.${kind}`),
      errorTitle: t(`settings.extensions.uninstall.failedTitle.${kind}`),
      subject: <Message id={holdsServerValues(pkg) ? "settings.extensions.uninstall.subject.serverValues" : "settings.extensions.uninstall.subject"} params={{ name }} />,
      confirmLabel: t("settings.extensions.uninstall"),
    }
    : {
      title: t(`settings.extensions.delete.title.${kind}`),
      errorTitle: t(`settings.extensions.delete.failedTitle.${kind}`),
      subject: <Message id={kind === "connector" ? "settings.extensions.delete.subject.connector" : "settings.extensions.delete.subject"} params={{ name }} />,
      confirmLabel: t("common.delete"),
    };
  return (
    <ConfirmDialog
      {...words}
      message={t("settings.extensions.delete.message")}
      destructive
      resetKey={pkg.id}
      onConfirm={async () => {
        await request({ type: "delete_extension", extension: pkg.id });
        onClose();
      }}
      onCancel={onClose}
    />
  );
}
