import { useEffect, useRef } from "react";

import { useStableHandler } from "../components/hooks/useLatest";
import { t } from "../i18n/language";
import type { Session } from "../protocol";
import { usePlatform } from "../platform/react";
import { sessionWithLocation } from "../sessions/sessionLabel";
import { useShownWaitingCount, useWaitingIds } from "../store";
import { useDaemon } from "../store";

/** The target a waiting session's notification carries, by which choosing it opens that session. */
const TARGET_PREFIX = "session:";

/**
 * Fires a system notification and keeps the Dock badge at the number of sessions currently
 * `waiting_user` (the badge leaving out one whose process cannot be reached, which shows *reconnecting*
 * instead: `useShownWaitingCount`), per the "The raised hand" section of docs/product/session-statuses.md.
 *
 * Only a transition into `waiting_user` notifies, each session once: comparing against the
 * previous pass's waiting set (rather than, say, a per-session "already notified" flag that never
 * clears) is what makes a session that waits, gets answered, and waits again notify a second time.
 * `ready` (pass `hosts !== undefined`, i.e. the first `snapshot` has arrived) gates the very first
 * comparison: `App` renders, and this hook with it, before any snapshot exists, so without the gate
 * the baseline would be captured against an empty session list and every session already
 * `waiting_user` when Octoboard started would read as newly waiting. Once `ready` is true it stays
 * true (`hosts` is never cleared again), so a reconnect's re-sent snapshot still diffs against the
 * pre-drop waiting set and correctly notifies nothing for sessions that were already waiting.
 *
 * The notification is raised only while the daemon's `notify_session_waiting` setting is on (the badge and the
 * tree's marker do not depend on it).
 *
 * Both the notification and the badge are best-effort capabilities of the platform adapter: where
 * the platform has none (a browser without notifications, any browser's badge) the feature is
 * absent, and with the permission declined or a call failing they are swallowed rather than
 * surfaced, since the tree's own raised-hand marker already carries the same information.
 *
 * Each notification carries its session as its target, so choosing it (where the platform hears the
 * click) brings the window forward and opens that session through `onOpen`, whichever console it is
 * in; a session gone from the store by then opens nothing.
 *
 * It reads the sessions, consoles and projects from the store itself, the sessions as the ids of the
 * waiting ones, which are the same array until a session starts or stops waiting: a status event that
 * changes nothing about who waits does not render the caller.
 */
export function useWaitingNotifications(ready: boolean, onOpen: (session: Session) => void): void {
  const { notifications, badge } = usePlatform();
  const { store } = useDaemon();
  const waitingList = useWaitingIds();
  const badgeCount = useShownWaitingCount();
  const previousWaitingRef = useRef<Set<string> | undefined>(undefined);
  const lastBadgeCountRef = useRef<number | undefined>(undefined);
  const open = useStableHandler(onOpen);

  useEffect(() => {
    if ((!notifications && !badge) || !ready) return;

    const waitingIds = new Set(waitingList);
    const previousIds = previousWaitingRef.current;
    previousWaitingRef.current = waitingIds;

    if (badge && badgeCount !== lastBadgeCountRef.current) {
      lastBadgeCountRef.current = badgeCount;
      void (async () => {
        try {
          await badge.set(badgeCount);
        } catch {
          // Best-effort — see the function doc.
        }
      })();
    }

    if (!notifications || previousIds === undefined) return;
    const newlyWaiting = waitingList
      .filter((id) => !previousIds.has(id))
      .flatMap((id) => store.getState().sessions.get(id) ?? []);
    if (newlyWaiting.length === 0) return;
    // The daemon's switch, read as the session starts waiting: off, the badge and the raised hand stay and only the
    // notification is left out, and a session already waiting when it is turned on is not notified then.
    // Off only when the daemon says so. The store already takes a setting a daemon does not send from its default
    // (`DEFAULT_SETTINGS`), so this is a second safeguard: a missing value never turns the notification off.
    if (store.getState().settings.notify_session_waiting === false) return;

    void (async () => {
      if (!(await notifications.ensurePermission())) return;
      // Read when the text is made: the consoles and projects only feed it, not the waiting/newly-waiting
      // diff, so a console or project rename alone does not re-run the badge and notify pass.
      const { consoles, projects } = store.getState();
      for (const session of newlyWaiting) {
        try {
          await notifications.notify({
            title: t("notification.waiting.title"),
            body: sessionWithLocation(t, session, consoles, projects),
            target: `${TARGET_PREFIX}${session.id}`,
          });
        } catch {
          // Best-effort — see the function doc.
        }
      }
    })();
  }, [waitingList, badgeCount, ready, notifications, badge]);

  useEffect(() => {
    if (!notifications?.onChosen) return;
    return notifications.onChosen((target) => {
      if (!target.startsWith(TARGET_PREFIX)) return;
      const session = store.getState().sessions.get(target.slice(TARGET_PREFIX.length));
      if (session) open(session);
    });
  }, [notifications, store]);
}
