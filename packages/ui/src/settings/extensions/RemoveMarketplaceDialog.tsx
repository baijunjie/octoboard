import React, { useId, useRef, useState } from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { FailureAlert } from "../../components/alerts/FailureAlert";
import { ChangedElsewhere } from "../../components/dialog/ChangedElsewhere";
import { ConfirmConsequences } from "../../components/dialog/ConfirmConsequences";
import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { dialogAround } from "../../components/dialog/dialogElement";
import { KeepFocusInDialog } from "../../components/dialog/KeepFocusInDialog";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { ConfirmOption } from "../../components/form/ConfirmOption";
import { OptionDetails } from "../../components/form/OptionDetails";
import { useListMotion } from "../../components/motion/useListMotion";
import { LoadingState } from "../../components/panel/LoadingState";
import { ActionableError } from "../../errors/actionableError";
import { CodedError } from "../../errors/codedError";
import { errorPresentation } from "../../errors/errorPresentation";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { ExtensionMarketplace, ExtensionPackage } from "../../protocol";
import { useDaemon } from "../../store";
import { holdsServerValues, installedFrom, samePackages } from "./extensionModel";
import type { KeptListing } from "./useExtensionLibrary";

const WITH_PLUGINS = "settings.extensions.marketplace.remove.withPlugins";

/**
 * Asks before a marketplace is removed. While packages of the library are from it, by the marketplace's id, an option,
 * unticked each time the dialog opens, uninstalls them along with it; unticked, they stay and only stop being updated.
 *
 * - Ticking the option holds the packages listed then, and the request names exactly those. Once the library's differ, or
 *   the daemon refuses the request for that, the dialog says so and holds Confirm until the user takes the current list or
 *   unticks the option.
 * - Until the library is read, which plugins there are is not known: the dialog says it is being read and holds Confirm,
 *   or says it could not be and offers Try again, the plain removal staying possible.
 * - A failure leaves the dialog open. It never falls back to removing the marketplace alone, a daemon that does not know
 *   the request included.
 *
 * The caller mounts it only while the marketplace is held, so it closes without a word once the marketplace has gone.
 */
export function RemoveMarketplaceDialog({ marketplace, packages, onClose }: {
  marketplace: ExtensionMarketplace;
  packages: KeptListing<ExtensionPackage>;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  // The packages the running request is about: its own broadcasts empty the listing before its reply arrives.
  const [sent, setSent] = useState<readonly ExtensionPackage[]>();
  const installed = sent ?? installedFrom(packages.items, marketplace.id);
  // The packages held as the option was ticked; `undefined` while it is not.
  const [confirmed, setConfirmed] = useState<readonly ExtensionPackage[]>();
  const [refused, setRefused] = useState(false);
  const changed = confirmed !== undefined && (refused || !samePackages(confirmed, installed));
  const uninstalling = confirmed !== undefined && installed.length > 0;
  const hold = (held: readonly ExtensionPackage[] | undefined) => {
    setConfirmed(held);
    setRefused(false);
  };

  // Taking the current list removes the button focus was on: focus goes to the option, or to the dialog when it went too.
  const optionRef = useRef<HTMLDivElement>(null);
  const handoffFrom = useHandoffAfterRemoval(() => optionRef.current?.querySelector("input") ?? dialogAround(optionRef));

  const removeWithPlugins = async (plugins: readonly ExtensionPackage[]) => {
    const failure = await request({ type: "remove_extension_marketplace_with_plugins", marketplace: marketplace.id, extensions: plugins.map(({ id }) => id) }).then(
      () => undefined,
      (error: unknown) => ({ error }),
    );
    if (failure === undefined) return true;
    const { error } = failure;
    setSent(undefined);
    // What the library holds now is asked again, so the list shown is the one a further try would name.
    packages.retry();
    if (error instanceof CodedError && error.code === "extension_marketplace_plugins_changed") {
      setRefused(true);
      return false;
    }
    // How a daemon that predates the request refuses it (see `DaemonClient`): it has done nothing.
    if (error instanceof CodedError && error.code === "unreadable_request") throw new ActionableError(t(`${WITH_PLUGINS}.unsupported`), "none", { cause: error });
    throw error;
  };

  return (
    <ConfirmDialog
      title={t("settings.extensions.marketplace.remove.title")}
      errorTitle={t(uninstalling ? `${WITH_PLUGINS}.failedTitle` : "settings.extensions.marketplace.remove.failedTitle")}
      subject={<Message id="settings.extensions.marketplace.remove.subject" params={{ marketplace: <InlineReference dir="auto" wrap>{marketplace.name}</InlineReference> }} />}
      message={uninstalling ? t(`${WITH_PLUGINS}.message`, { count: installed.length }) : t("settings.extensions.marketplace.remove.message")}
      extraControl={
        <div ref={optionRef} className="contents">
          <PackagesReading packages={packages} />
          <UninstallOption plugins={installed} isSelected={confirmed !== undefined} onChange={(selected) => hold(selected ? installed : undefined)} />
          <ChangedElsewhere changed={changed} text={t(`${WITH_PLUGINS}.changed`)} reloadLabel={t(`${WITH_PLUGINS}.useCurrent`)} onReload={() => hold(installed.length > 0 ? installed : undefined)} handoffFrom={handoffFrom} />
        </div>
      }
      consequences={<ConfirmConsequences lines={uninstalling ? [{ key: "plugins", text: t(`${WITH_PLUGINS}.consequence`) }] : []} />}
      confirmLabel={t(uninstalling ? `${WITH_PLUGINS}.confirm` : "common.remove")}
      confirmDisabled={changed}
      waiting={packages.status === "loading"}
      destructive
      resetKey={marketplace.id}
      onConfirm={async () => {
        setSent(installed);
        if (confirmed !== undefined) {
          if (await removeWithPlugins(confirmed)) onClose();
          return;
        }
        await request({ type: "remove_extension_marketplace", marketplace: marketplace.id }).catch((error: unknown) => {
          setSent(undefined);
          throw error;
        });
        onClose();
      }}
      onCancel={onClose}
    />
  );
}

/** What stands in the option's place while the library has not been read, so that a missing option is not taken for a
 * marketplace nothing is installed from. Try again goes with the failure once a retry succeeds. */
function PackagesReading({ packages }: { packages: KeptListing<ExtensionPackage> }): React.ReactElement {
  const t = useT();
  const loading = t("settings.extensions.packages.loading");
  return (
    <KeepFocusInDialog>
      {packages.status === "loading" && <LoadingState label={loading} />}
      <StatusAnnouncer text={packages.status === "loading" ? loading : undefined} />
      {packages.status === "failed" && (
        <FailureAlert title={t("settings.extensions.packages.loadFailed")} message={errorPresentation(packages.failure)} onRetry={packages.retry} pending={packages.retrying} announce />
      )}
    </KeepFocusInDialog>
  );
}

/** The option of also uninstalling `plugins`, with a disclosure of their names; nothing while there are none. Focus it held
 * goes back to the confirmation once the last of them has gone. */
function UninstallOption({ plugins, isSelected, onChange }: {
  plugins: readonly ExtensionPackage[];
  isSelected: boolean;
  onChange: (selected: boolean) => void;
}): React.ReactElement {
  const t = useT();
  const optionId = useId();
  const listRef = useListMotion<HTMLUListElement>();
  return (
    <KeepFocusInDialog>
      {plugins.length > 0 && (
        <div className="flex flex-col gap-2">
          <div id={optionId}>
            <ConfirmOption isSelected={isSelected} onChange={onChange} label={t(`${WITH_PLUGINS}.label`, { count: plugins.length })} hint={t(plugins.some(holdsServerValues) ? `${WITH_PLUGINS}.hint.serverValues` : `${WITH_PLUGINS}.hint`)} />
          </div>
          <div className="ps-7">
            <OptionDetails describedBy={optionId} name={t("branchCleanup.details")}>
              <ul ref={listRef} className="relative flex min-w-0 list-disc flex-col gap-1 ps-5 text-sm text-foreground">
                {plugins.map((plugin) => (
                  <li key={plugin.id} data-list-motion={plugin.id} className="min-w-0">
                    <InlineReference dir="auto" wrap>{plugin.name}</InlineReference>
                  </li>
                ))}
              </ul>
            </OptionDetails>
          </div>
        </div>
      )}
    </KeepFocusInDialog>
  );
}
