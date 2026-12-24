import { Package } from "lucide-react";
import React, { useRef, useState } from "react";

import { PaneFailure } from "../../components/alerts/PaneFailure";
import { raiseError } from "../../components/alerts/raiseError";
import { Dialog } from "../../components/dialog/Dialog";
import { dialogAround } from "../../components/dialog/dialogElement";
import { useRefocusIfLost } from "../../components/dialog/dialogHooks";
import { useListMotion } from "../../components/motion/useListMotion";
import { EmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { BadgeRow } from "../../components/status/BadgeRow";
import { StatusBadge } from "../../components/status/StatusBadge";
import { errorPresentation } from "../../errors/errorPresentation";
import { InlineReference } from "../../i18n/InlineReference";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import { ringForAutomaticFocus } from "../../input/lastInput";
import type { ExtensionMarketplace, ExtensionPackage } from "../../protocol";
import { Button, partSelector } from "../../primitives";
import { useDaemon } from "../../store";
import { SettingRow } from "../SettingRow";
import { DeletePackageDialog } from "./DeletePackageDialog";
import { ListItem } from "./ListGroup";
import { installedPackage, type MarketplaceCatalogue } from "./useMarketplaceCatalogue";

/**
 * Every plugin one marketplace offers, installed or not: its name, its version, for an installed one the Installed mark,
 * and its description (wrapping onto as many lines as it needs), and at the row's end Uninstall for an installed one and
 * Install for any other. A plugin whose source Octoboard cannot install from keeps Install
 * unavailable, saying why. Installing holds that plugin's button pending (one install at a time) and the dialog
 * unclosable; a refusal is the error alert, and `onInstalled` is given the new package once the daemon has it, the dialog
 * staying open with that plugin's row now marked Installed. Focus on the Install that gave way to Uninstall moves to the next
 * Install still there (else the one before it), or to the dialog's close button when none is left, never to that
 * Uninstall, where one more Enter would ask to undo the install. Uninstall asks first (`DeletePackageDialog`), about the
 * package the row showed as it was pressed, held by its id, so a list or library read again meanwhile never turns the
 * question to another package; once it is gone the row offers Install again, which takes the focus. The
 * catalogue is the one the marketplace's row shows (Try again here and Refresh there update both); a catalogue that could not be read is the pane
 * failure, and one with no plugin says so.
 */
export function MarketplaceCatalogueDialog({ marketplace, catalogue, packages, onInstalled, onClose }: {
  marketplace: ExtensionMarketplace;
  catalogue: MarketplaceCatalogue;
  packages: readonly ExtensionPackage[];
  onInstalled: (pkg: ExtensionPackage) => void;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const [installing, setInstalling] = useState<string>();
  // The id of the package whose uninstall is asked about.
  const [uninstalling, setUninstalling] = useState<string>();
  const asked = packages.find((pkg) => pkg.id === uninstalling);
  const listRef = useListMotion<HTMLDivElement>();
  const plugins = catalogue.value ?? [];
  // Where the dialog puts focus back as its busy period ends (see `Dialog`'s `returnFocusRef`): after an install, in
  // place of the Install that gave way to Uninstall.
  const returnFocus = useRef<HTMLElement | null>(null);
  // Found from the subtitle, which stays while the list goes for a catalogue being read again.
  const subtitleRef = useRef<HTMLParagraphElement>(null);
  const closeButton = () => {
    const dialog = dialogAround(subtitleRef);
    return dialog?.querySelector<HTMLElement>(partSelector.dialogCloseButton) ?? dialog ?? null;
  };
  // The next Install still there after `name`'s that can be pressed (not one unavailable because Octoboard cannot install
  // that plugin), else the one before it, else the dialog's close button. Read while the install is still running, when
  // the other buttons are disabled; the dialog focuses it once they are enabled again.
  const afterInstall = (name: string) => {
    const list = listRef.current;
    const buttons = [...(list?.querySelectorAll<HTMLElement>("[data-install]") ?? [])].filter((button) => button.dataset.install !== name && plugins.some((plugin) => plugin.name === button.dataset.install && plugin.installable));
    const at = plugins.findIndex((plugin) => plugin.name === name);
    const rank = (button: HTMLElement) => plugins.findIndex((plugin) => plugin.name === button.dataset.install);
    const next = buttons.find((button) => rank(button) > at) ?? buttons.filter((button) => rank(button) < at).at(-1);
    return next ?? closeButton();
  };
  // The plugin whose Uninstall was pressed last: the question's close and the uninstall itself each take away what held
  // focus, in either order, and it goes back to that plugin's row.
  const askedPlugin = useRef<string>(undefined);
  const askedRowButton = (action: "install" | "uninstall") =>
    [...(listRef.current?.querySelectorAll<HTMLElement>(`[data-${action}]`) ?? [])].find((button) => button.dataset[action] === askedPlugin.current);
  const refocus = (button: HTMLElement | null | undefined) => {
    // While the question is open the focus is its own, even one it has not taken yet.
    if (installing !== undefined || asked) return null;
    ringForAutomaticFocus();
    return button ?? closeButton();
  };
  useRefocusIfLost(() => refocus(askedRowButton("uninstall") ?? askedRowButton("install")), [uninstalling]);
  useRefocusIfLost(() => refocus(askedRowButton("install")), [packages]);

  const install = (name: string) => {
    setInstalling(name);
    request({ type: "install_marketplace_plugin", marketplace: marketplace.id, plugin: name }).then(
      (reply) => {
        returnFocus.current = afterInstall(name);
        setInstalling(undefined);
        onInstalled(reply.extension);
      },
      (error: unknown) => {
        setInstalling(undefined);
        raiseError(error, { title: t("settings.extensions.marketplace.install.failedTitle") });
      },
    );
  };

  return (
    <>
      <Dialog
        title={t("settings.extensions.marketplace.plugins.title")}
        subtitle={(
          <p ref={subtitleRef} className="text-xs text-app-muted">
            <Message id="settings.extensions.marketplace.plugins.intro" params={{ marketplace: <InlineReference dir="auto" wrap>{marketplace.name}</InlineReference> }} />
          </p>
        )}
        onClose={onClose}
        footer={null}
        size="wide"
        busy={installing !== undefined}
        returnFocusRef={returnFocus}
      >
        {catalogue.status === "loading" && <LoadingState label={t("settings.extensions.marketplace.plugins.loading")} />}
        {catalogue.status === "failed" && (
          <PaneFailure title={t("settings.extensions.marketplace.plugins.loadFailed")} message={errorPresentation(catalogue.failure)} announce attempt={catalogue.attempt} pending={catalogue.retrying} onRetry={catalogue.retry} />
        )}
        {catalogue.status === "ready" && plugins.length === 0 && <EmptyPanel icon={Package} message={t("settings.extensions.marketplace.plugins.none")} />}
        {catalogue.status === "ready" && plugins.length > 0 && (
          <div ref={listRef} role="list" aria-label={t("settings.extensions.marketplace.plugins.list")} className="relative">
            {plugins.map((plugin) => {
              const installed = installedPackage(packages, marketplace, plugin);
              return (
                <ListItem key={plugin.name} motionKey={plugin.name}>
                  <SettingRow
                    compact
                    label={
                      <BadgeRow followed={!!plugin.description}>
                        <span dir="auto" className="min-w-0 break-words">{plugin.name}</span>
                        {plugin.version !== undefined && <StatusBadge dir="ltr">{plugin.version}</StatusBadge>}
                        {installed && <StatusBadge variant="soft" color="accent">{t("settings.extensions.marketplace.plugins.installed")}</StatusBadge>}
                      </BadgeRow>
                    }
                    description={plugin.description && <span dir="auto" className="block break-words">{plugin.description}</span>}
                  >
                    {/* Keyed apart, so that an Install that gives way never hands its element, and the focus on it, to Uninstall. */}
                    {installed ? (
                      <Button
                        key="uninstall"
                        size="sm"
                        variant="danger-soft"
                        data-uninstall={plugin.name}
                        label={t("settings.extensions.uninstall.label", { name: isolate(plugin.name) })}
                        onPress={() => {
                          askedPlugin.current = plugin.name;
                          setUninstalling(installed.id);
                        }}
                      >
                        {t("settings.extensions.uninstall")}
                      </Button>
                    ) : (
                      <Button
                        key="install"
                        size="sm"
                        variant="secondary"
                        data-install={plugin.name}
                        pending={installing === plugin.name}
                        unavailable={plugin.installable ? "" : t("settings.extensions.marketplace.plugins.notInstallable")}
                        label={t("settings.extensions.marketplace.plugins.installLabel", { plugin: isolate(plugin.name) })}
                        onPress={() => install(plugin.name)}
                      >
                        {t("settings.extensions.marketplace.plugins.install")}
                      </Button>
                    )}
                  </SettingRow>
                </ListItem>
              );
            })}
          </div>
        )}
      </Dialog>
      {asked && <DeletePackageDialog pkg={asked} onClose={() => setUninstalling(undefined)} />}
    </>
  );
}
