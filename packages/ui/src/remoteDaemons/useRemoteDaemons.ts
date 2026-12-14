import { useCallback, useEffect, useState } from "react";

import { alertFailure } from "../components/alerts/raiseError";
import { t } from "../i18n/language";
import type { RemoteDaemonEntry, RemoteDaemonLeftBehind, RemoteDaemonsCapability, RemoteDaemonStatus } from "../platform";

/** The shell's saved remote daemons, which of them are connected and which a launch left unconnected for a version
 * mismatch (`leftBehind`), read again whenever the shell says they changed (`onChanged`: an entry saved or removed, a
 * window opened or closed, a connection dropped or back, a daemon left behind). `reload` reads them now, answering once
 * every read has ended. A failed read of the list is an alert, titled
 * in the language of the moment it fails, and leaves the list as it was; a failed read of the states, or of those left
 * behind, leaves those. `entriesRead` and `statusesRead` turn true once the list and the states were first read (or
 * failed to be). */
export function useRemoteDaemons(capability: RemoteDaemonsCapability | undefined): {
  entries: RemoteDaemonEntry[];
  entriesRead: boolean;
  statuses: RemoteDaemonStatus[];
  statusesRead: boolean;
  leftBehind: RemoteDaemonLeftBehind[];
  reload: () => Promise<void>;
} {
  const [entries, setEntries] = useState<RemoteDaemonEntry[]>([]);
  const [entriesRead, setEntriesRead] = useState(false);
  const [statuses, setStatuses] = useState<RemoteDaemonStatus[]>([]);
  const [statusesRead, setStatusesRead] = useState(false);
  const [leftBehind, setLeftBehind] = useState<RemoteDaemonLeftBehind[]>([]);
  const reload = useCallback(async () => {
    if (!capability) return;
    await Promise.all([
      capability.list().then(setEntries, (error: unknown) => alertFailure({ title: t("remoteDaemons.listFailedTitle") })(error)).finally(() => setEntriesRead(true)),
      capability.status().then(setStatuses, () => {}).finally(() => setStatusesRead(true)),
      capability.leftBehind().then(setLeftBehind, () => {}),
    ]);
  }, [capability]);
  useEffect(() => {
    void reload();
    return capability?.onChanged(() => void reload());
  }, [capability, reload]);
  return { entries, entriesRead, statuses, statusesRead, leftBehind, reload };
}
