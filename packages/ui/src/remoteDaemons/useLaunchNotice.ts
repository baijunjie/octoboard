import { useEffect, useState } from "react";

import { useStableHandler } from "../components/hooks/useLatest";
import { isolate } from "../i18n/isolate";
import { joinValues } from "../i18n/joinPhrases";
import { currentLanguage, t } from "../i18n/language";
import type { RemoteDaemonEntry, RemoteDaemonHandedOutcome, RemoteDaemonsCapability } from "../platform";
import { usePlatform } from "../platform/react";

/** The target the launch's notice carries, by which choosing it shows the version mismatches. */
export const LAUNCH_NOTICE_TARGET = "remote-daemons:launch-mismatch";

/**
 * The notice of the remote windows a launch could not bring back because their daemon is of another protocol
 * generation: once every connection of the launch has ended, the shell names those daemons (`onLaunchNotice`), once per
 * launch, and one system notification names them, raised by the main window whether it is shown or held hidden. Choosing
 * it (where the platform hears the click), which brings the main window forward, hands `onChosen` the version mismatch
 * of each daemon still left behind then, for the Remote devices page to show as it shows what the shell hands over.
 *
 * The names are read once the list has been read; a daemon removed meanwhile is left out, and nothing is raised for
 * none. Like the waiting sessions' notifications, it is best-effort: without the permission, or with a call failing,
 * nothing is shown, since the page marks those daemons all the same.
 */
export function useLaunchNotice(
  capability: RemoteDaemonsCapability,
  list: { entries: RemoteDaemonEntry[]; entriesRead: boolean },
  onChosen: (items: RemoteDaemonHandedOutcome[]) => void,
): void {
  const { notifications } = usePlatform();
  const { entries, entriesRead } = list;
  const [notice, setNotice] = useState<string[]>();
  const chosen = useStableHandler(onChosen);

  useEffect(() => capability.onLaunchNotice(setNotice), [capability]);

  useEffect(() => {
    if (!notice || !entriesRead) return;
    setNotice(undefined);
    const names = notice.flatMap((id) => entries.find((entry) => entry.id === id)?.name ?? []);
    if (names.length === 0 || !notifications) return;
    void (async () => {
      try {
        if (!(await notifications.ensurePermission())) return;
        await notifications.notify({
          title: t("remoteDaemons.leftBehind.notification.title", { count: names.length }),
          body: t("remoteDaemons.leftBehind.notification.body", { count: names.length, names: joinValues(currentLanguage(), names.map(isolate)) }),
          target: LAUNCH_NOTICE_TARGET,
        });
      } catch {
        // Best-effort — see the function doc.
      }
    })();
  }, [notice, entriesRead, entries, notifications]);

  useEffect(() => {
    if (!notifications?.onChosen) return;
    return notifications.onChosen((target) => {
      if (target !== LAUNCH_NOTICE_TARGET) return;
      capability.leftBehind().then(
        (items) => items.length > 0 && chosen(items),
        () => {},
      );
    });
  }, [notifications, capability]);
}
