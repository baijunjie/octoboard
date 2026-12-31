import React from "react";
import { UpdateStatus, type UpdatePhase } from "./UpdateStatus";

import { ConfirmDialog, type ConfirmDialogProps } from "../components/dialog/ConfirmDialog";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import type { RemoteDaemonConnectOutcome } from "../platform";
import { useProviders } from "../store";
import { restartQuestion, type RestartWouldInterrupt } from "./RemoteDaemonRestartDialog";

export type GenerationMismatch = Extract<RemoteDaemonConnectOutcome, { outcome: "generation_mismatch" }>;

/** Where an update of a daemon behind this app, offered by the version mismatch dialog, has got to: its restart into
 * the version installed would interrupt work and waits for the owner's answer; the version is installed and waits for
 * a restart; or this app's version turned out to have no build for servers, so no update is offered any more. */
export type UpdateStage =
  | { kind: "interrupts"; restart: RestartWouldInterrupt }
  | { kind: "installed" }
  | { kind: "unavailable" };

/**
 * The version mismatch dialog (`generation_mismatch`): it says which side is behind and offers the daemon's own web
 * interface, which matches its version (`onOpenInBrowser`); with this app behind, it also offers Settings' Updates in
 * this app's own window (`onShowUpdates`), the × then being the way out. With the daemon behind and updating itself
 * (`updateOffered`), it offers to update the daemon to this app's version instead of Cancel (`onUpdate`), the × being
 * the way out, and follows the update through its stages (`update`): the restart question where the restart would
 * interrupt work (`restartQuestion`, whose Later is `onLater`), then the version installed and waiting for a restart,
 * which Restart daemon runs the update again for; once the app's version turns out to have no build for servers, it is
 * the plain mismatch dialog again. Nothing here updates this app.
 *
 * Every stage is one dialog, its question replaced in place (`resetKey`), so that the dialog keeps where focus goes back
 * to as it closes; a question that comes up as an update's answer, or offers one, is not entered with Enter
 * (`unprompted`).
 */
export function RemoteDaemonMismatchDialog({ direct, name, mismatch, update, busy, progress, onOpenInBrowser, onShowUpdates, onUpdate, onLater, onClose }: {
  /** The saved daemon's name, as a chip. */
  name: React.ReactNode;
  direct?: "only" | "both";
  mismatch: GenerationMismatch;
  update: UpdateStage | undefined;
  /** An update of this daemon is running, whichever dialog started it: the dialog is busy until it ends. */
  busy?: boolean;
  progress?: UpdatePhase;
  onOpenInBrowser: () => void;
  onShowUpdates: () => void;
  /** Runs the update: `update` installs the version and restarts into it where that interrupts nothing,
   * `update_and_restart` restarts all the same. Rejects, for the dialog's alert, with a failure of its own. */
  onUpdate: (action: "update" | "update_and_restart") => Promise<void>;
  /** Leaves the restart the update would make for later. */
  onLater: () => void;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const providers = useProviders();
  const older = mismatch.remoteGeneration < mismatch.localGeneration;
  const subject = (
    <Message
      id="remoteDaemons.mismatch.subject"
      params={{ name, remoteVersion: <InlineReference monospace>{mismatch.remoteVersion}</InlineReference>, localVersion: <InlineReference monospace>{mismatch.localVersion}</InlineReference> }}
    />
  );
  let props: ConfirmDialogProps;
  if (direct === "only") {
    props = {
      title: t("remoteDaemons.mismatch.title"), errorTitle: t("remoteDaemons.error.failed.title"),
      subject, message: t(older ? "remoteDaemons.mismatch.older" : "remoteDaemons.mismatch.newer"),
      hideCancel: true, confirmLabel: t(older ? "common.close" : "remoteDaemons.mismatch.goToUpdates"),
      onConfirm: async () => older ? onClose() : onShowUpdates(), onCancel: onClose,
    };
  } else if (update?.kind === "interrupts") {
    props = { ...restartQuestion(t, providers, { name, restart: update.restart, onRestart: () => onUpdate("update_and_restart"), onLater }), resetKey: "restart" };
  } else if (older && mismatch.updateOffered && update?.kind !== "unavailable") {
    const installed = update?.kind === "installed";
    props = {
      title: t("remoteDaemons.mismatch.title"),
      errorTitle: t("remoteDaemons.update.failed.title"),
      resetKey: installed ? "installed" : "offered",
      unprompted: true,
      hideCancel: true,
      otherAction: { label: t(direct ? "remoteDaemons.direct.browser" : "remoteDaemons.browser.open"), onPress: onOpenInBrowser },
      subject,
      message: (
        <p>
          <Message id={installed ? "remoteDaemons.mismatch.update.installed" : "remoteDaemons.mismatch.update.offer"} params={{ version: <InlineReference monospace>{mismatch.localVersion}</InlineReference> }} />
          {`${t("common.sentenceSeparator")}${t("remoteDaemons.mismatch.browser")}`}
        </p>
      ),
      confirmLabel: t(installed ? "remoteDaemons.mismatch.update.restart" : direct ? "remoteDaemons.direct.update" : "remoteDaemons.mismatch.update.confirm"),
      // Run again once installed, it restarts the daemon into the version where that interrupts nothing, and otherwise
      // asks again.
      onConfirm: () => onUpdate("update"),
      onCancel: onClose,
    };
  } else {
    props = {
      title: t("remoteDaemons.mismatch.title"),
      errorTitle: t("remoteDaemons.error.failed.title"),
      resetKey: "mismatch",
      hideCancel: !older,
      otherAction: older ? undefined : { label: t("remoteDaemons.mismatch.goToUpdates"), onPress: onShowUpdates },
      subject,
      message: `${t(older ? "remoteDaemons.mismatch.older" : "remoteDaemons.mismatch.newer")}${t("common.sentenceSeparator")}${t("remoteDaemons.mismatch.browser")}`,
      confirmLabel: t(direct ? "remoteDaemons.direct.browser" : "remoteDaemons.browser.open"),
      onConfirm: async () => onOpenInBrowser(),
      onCancel: onClose,
    };
  }
  return <ConfirmDialog {...props} lending="local" busy={busy} extraControl={busy && progress && <UpdateStatus progress={progress} />} />;
}
