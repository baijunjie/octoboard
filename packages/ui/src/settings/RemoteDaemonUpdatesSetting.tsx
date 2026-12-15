import React, { useId, useRef, useState } from "react";

import { CopyCommand } from "../components/controls/CopyBox";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { ExternalLink } from "../components/text/ExternalLink";
import { releaseUrl } from "../components/text/releaseUrl";
import { InlineReference } from "../i18n/InlineReference";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import type { UpdateChannel } from "../platform";
import { useAppVersion } from "../platform/useAppVersion";
import type { DaemonUpdateStatus, Received } from "../protocol";
import { Button } from "../primitives";
import { useDaemonStore } from "../store";
import { restartBlockedReason } from "../updates/restartBlockedReason";
import { UpdateDownloadProgress } from "../updates/UpdateDownloadProgress";
import { isPrerelease } from "../updates/updateChannel";
import { useRemoteDaemonUpdates } from "../updates/UpdatesProvider";
import { isNewerByPrecedence } from "../updates/version";
import { SettingRow } from "./SettingRow";
import { UpdatePreferenceRows } from "./UpdatePreferenceRows";
import { useSettingsWrite } from "./useSettingsWrite";

/** The command that updates a daemon of the server form on its own machine (`octoboardd update`). */
const DAEMON_UPDATE_COMMAND = "octoboardd update";

/** Whether the daemon of a window of the desktop application can be brought to the application's own version
 * (`appVersion`): that version is newer than the daemon's by semantic-version precedence (never a going back), the
 * daemon says it installs the version it is asked for (`installs_version`, which one that lacks it would ignore, and
 * install the newest release instead), nothing is on offer that it cannot install itself (`manual`), no update of it is
 * installed, and the application is not a prerelease for a daemon that follows the stable channel, which the user can
 * change to beta if they want one. A download is allowed through only where this window asked for it (`ownDownload`),
 * which keeps the button, pending, as the application's own Version row keeps its install button; one another client
 * started is not this window's to offer anything for. */
export function canSyncDaemon({ appVersion, daemonVersion, status, channel, ownDownload }: { appVersion: string; daemonVersion: string | undefined; status: DaemonUpdateStatus | null; channel: Received<UpdateChannel>; ownDownload: boolean }): boolean {
  if (!daemonVersion || status?.installs_version !== true || status.manual) return false;
  if (status.phase !== "idle" && status.phase !== "checking" && !(status.phase === "downloading" && ownDownload)) return false;
  if (channel === "stable" && isPrerelease(appVersion)) return false;
  return isNewerByPrecedence(appVersion, daemonVersion);
}

/** The daemon's own settings of its updates, written as any of its settings is, under the version it runs with a link
 * to the release notes of the version the row is about: the one installed, else the one being downloaded, else the one
 * on offer, else the one running. Where the daemon has a version this application is newer than it can be brought to it:
 * Update to that version has the daemon install it itself (`DaemonUpdateStore.sync`), so closing the window changes
 * nothing, the row shows its download as the application's own update does, and once installed the window asks to restart
 * the daemon into it through its exit flow, which asks about what the restart would interrupt; Later leaves Restart now
 * in the row. The window reconnects on its own after it, and the button is gone when the daemon greets with the new
 * version. Checking for updates and installing the newest release are done on the machine the daemon runs on: once the
 * daemon has found a newer version, and is not already downloading or installing it, the row says that it is installed by
 * running `octoboardd update` there; one whose executable it cannot replace gives the install command its status names
 * instead. Either command is in a copy box under the row. Listed only where `useRemoteDaemonUpdatesSection` says. */
export function RemoteDaemonUpdatesSetting(): React.ReactElement {
  const t = useT();
  const commandId = useId();
  const sentenceId = useId();
  const actionId = useId();
  const notesId = useId();
  const actionButton = useRef<HTMLButtonElement>(null);
  // The link stays when the button goes, so focus has somewhere to be.
  const handoffFrom = useHandoffAfterRemoval(() => actionButton.current ?? document.querySelector<HTMLElement>(`[data-release-notes-id="${notesId}"]`));
  const appVersion = useAppVersion();
  const updates = useRemoteDaemonUpdates();
  const [phase, setPhase] = useState(updates?.state.phase);
  const [engaged, setEngaged] = useState(false);
  const version = useDaemonStore((state) => state.daemon?.version);
  // What was held from the daemon before this one greeted is not this one's.
  const status = useDaemonStore((state) => (state.daemonUpdateStale ? null : state.daemonUpdate));
  const autoCheck = useDaemonStore((state) => state.settings.daemon_update_check);
  const channel = useDaemonStore((state) => state.settings.daemon_update_channel);
  const write = useSettingsWrite();
  if (updates && updates.state.phase !== phase) {
    setPhase(updates.state.phase);
    setEngaged(true);
  }
  const state = updates?.state;
  const downloading = state?.phase === "downloading";
  const installed = state?.phase === "installed";
  const target = state?.installTarget;
  const offered = status?.available?.version;
  const available = !downloading && !installed && (status?.phase === "idle" || status?.phase === "checking") ? offered : undefined;
  const manual = available ? status?.manual ?? undefined : undefined;
  // The version this window can bring the daemon to: held, pending, while the install it asked for is under way, and gone for a daemon that refused it for want of a place to write.
  const syncVersion = !installed && !state?.syncRefused && appVersion !== undefined && canSyncDaemon({ appVersion, daemonVersion: version, status, channel, ownDownload: downloading && target !== undefined }) ? appVersion : undefined;
  const blockedReason = state && updates ? restartBlockedReason(t, state) : undefined;
  // What is said of the update under way, which the announcer speaks once it changes while Settings is open.
  const downloadingSentence = !downloading ? undefined : target !== undefined
    ? { text: t("settings.updates.version.remote.downloadingVersion", { version: isolate(target) }), shown: <Message id="settings.updates.version.remote.downloadingVersion" params={{ version: isolate(target) }} /> }
    : { text: t("settings.updates.version.remote.downloading"), shown: <Message id="settings.updates.version.remote.downloading" /> };
  const installedKey = !installed ? undefined
    : blockedReason !== undefined ? (state?.installedVersion ? "settings.updates.version.installedAgentUpdate" : "settings.updates.version.installedAgentUpdateUnknown")
      : state?.installedVersion ? "settings.updates.version.remote.installed" : "settings.updates.version.remote.installedUnknown";
  const installedParams = { installed: isolate(state?.installedVersion ?? "") };
  const announced = engaged ? downloadingSentence?.text ?? (installedKey ? t(installedKey, installedParams) : undefined) : undefined;
  const sentence = !version ? undefined : installedKey ? (
    <Message id={installedKey} params={installedParams} />
  ) : !available ? (
    <Message id="settings.updates.version.remote" params={{ version: isolate(version) }} />
  ) : manual ? (
    <Message id="settings.updates.version.remote.manual" params={{ available: isolate(available), version: isolate(version), path: <InlineReference monospace wrap>{manual.path}</InlineReference> }} />
  ) : (
    // Where Update to is offered for the very version on offer, the command is the other way to install it.
    <Message id={available === syncVersion ? "settings.updates.version.remote.availableAlso" : "settings.updates.version.remote.available"} params={{ available: isolate(available), version: isolate(version) }} />
  );
  // The version the row acts on: installed, else the download's target, else the offer, else the one running.
  const notesVersion = (installed ? state?.installedVersion : undefined) ?? target ?? offered ?? version;
  const action = updates && (installed ? (
    <Button ref={actionButton} data-update-action-id={actionId} size="sm" variant="primary" label={t("settings.updates.restart")} pending={updates.state.restarting} unavailable={blockedReason} onPress={() => void updates.store.restart()}>{t("settings.updates.restart")}</Button>
  ) : syncVersion !== undefined ? (
    <Button ref={actionButton} data-update-action-id={actionId} size="sm" variant="primary" pending={downloading} unavailable={state?.phase === "checking" ? t("settings.updates.version.checking") : undefined} onPress={() => void updates.store.sync(syncVersion)}>
      {t("settings.updates.remote.sync", { version: isolate(syncVersion) })}
    </Button>
  ) : null);
  return (
    <>
      {version && (
        <SettingRow
          searchId="updates.version"
          wrapControls
          label={t("settings.updates.status.label")}
          description={downloadingSentence ? (
            <UpdateDownloadProgress sentenceId={sentenceId} sentence={downloadingSentence.shown} progress={state?.progress} />
          ) : (
            <span id={sentenceId} className="block">{sentence}</span>
          )}
          below={available && (
            <div role="group" aria-labelledby={commandId} className="flex flex-col gap-1.5">
              <p id={commandId} className="text-sm text-app-muted">{t(manual ? "settings.updates.manual.command" : "settings.updates.remote.command")}</p>
              {manual ? (
                <CopyCommand text={manual.command} copyText={t("updates.notice.copyCommand")} failedText={t("updates.notice.copyCommandFailed")} />
              ) : (
                <CopyCommand text={DAEMON_UPDATE_COMMAND} copyText={t("settings.updates.remote.copyCommand")} failedText={t("settings.updates.remote.copyCommandFailed")} />
              )}
            </div>
          )}
        >
          <div className="flex flex-wrap items-center justify-end gap-2">
            {notesVersion && <ExternalLink data-release-notes-id={notesId} href={releaseUrl(notesVersion)} appearance="button" size="sm">{t("settings.updates.notes")}</ExternalLink>}
            {action && (
              <>
                {handoffFrom(`[data-update-action-id="${actionId}"]`)}
                {action}
              </>
            )}
          </div>
          <StatusAnnouncer text={announced} />
        </SettingRow>
      )}
      <UpdatePreferenceRows
        autoCheck={autoCheck}
        channel={channel}
        remote
        onAutoCheck={(value) => write({ daemon_update_check: value }, ["daemon_update_check"])}
        onChannel={(value) => write({ daemon_update_channel: value }, ["daemon_update_channel"])}
      />
    </>
  );
}
