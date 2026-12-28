import React, { useId } from "react";

import { AttendedStatusAnnouncer } from "../components/announce/AttendedStatusAnnouncer";
import { useT } from "../i18n/react";
import type { RemoteUpdateProgress } from "../platform";
import { UpdateDownloadProgress } from "../updates/UpdateDownloadProgress";

export type UpdatePhase = RemoteUpdateProgress | { phase: "updating" };

const labels = {
  updating: "remoteDaemons.update.progress.updating",
  downloading: "settings.updates.version.remote.downloading",
  installing: "remoteDaemons.update.progress.installing",
  restarting: "remoteDaemons.update.progress.restarting",
  reconnecting: "remoteDaemons.update.progress.reconnecting",
} as const;

/** A quiet or older SSH updater still has a pending command, but no measurable fraction. */
export function UpdateStatus({ progress }: { progress: UpdatePhase }): React.ReactElement {
  const t = useT();
  const id = useId();
  const sentence = t(labels[progress.phase]);
  return (
    <div className="text-sm">
      <UpdateDownloadProgress
        sentenceId={id}
        sentence={sentence}
        progress={progress.phase === "downloading" ? progress : undefined}
      />
      <AttendedStatusAnnouncer text={sentence} />
    </div>
  );
}
