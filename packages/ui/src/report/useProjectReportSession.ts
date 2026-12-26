import { useEffect, useState } from "react";

import type { AsideOwner } from "../layout/asideOwner";
import type { Session } from "../protocol";
import { useDaemon, useDaemonStore } from "../store";
import { listPages } from "./listPages";

/**
 * The project session whose Report panel the right pane carries while a project owns it: the
 * selected one, when it belongs to that project and has pages; otherwise none, and the pane has no
 * Report panel and its toggle is not offered (`unavailableKinds` in `app/usePaneLayout.ts`).
 *
 * Pages are not in the daemon's snapshot, so whether the session has any is found by listing them,
 * when the session comes into question and again after every reconnect or `snapshot`, as the panel
 * does (`ReportPanel.tsx`, which shares the listing: `listPages.ts`). A `snapshot` empties the
 * store's pages until that listing answers, so the last answer for the session stands meanwhile:
 * the panel and its toggle do not leave and come back. A listing that fails offers the panel, whose
 * own failure card says why and has Try again. A page pushed or deleted afterwards arrives as an
 * event and moves the answer with no listing.
 *
 * `candidate` is that selected session whether or not it has pages (for what must also see its first page arrive).
 *
 * `settled` is false while the selected session's pages are not known yet (no list in the store, no earlier answer, no
 * failure): whether the panel is offered is not decided until then.
 */
export function useProjectReportSession(owner: AsideOwner | undefined, selected: Session | undefined): { session: string | undefined; candidate: string | undefined; settled: boolean } {
  const { request, store } = useDaemon();
  const connectionState = useDaemonStore((s) => s.connectionState);
  const snapshotEpoch = useDaemonStore((s) => s.snapshotEpoch);
  const session = owner?.kind === "project" && selected?.kind === "project" && selected.project_id === owner.project ? selected.id : undefined;
  // A closed workspace report has no panel to list its pages after a snapshot. Reconcile pushes
  // still counted from before it, in case pages were withdrawn while this window was disconnected.
  const pendingWorkspace = useDaemonStore((s) => {
    if (owner?.kind !== "report") return undefined;
    const id = owner.hubSession;
    if (s.listedPages.has(id) || !s.unseenPages.has(id)) return undefined;
    return id;
  });
  const listing = session ?? pendingWorkspace;
  // How many pages the store holds for the session; `undefined` while it holds no list.
  const count = useDaemonStore((s) => (session === undefined ? undefined : s.pages.get(session)?.length));
  // The last answer for a session, and the session whose listing failed, kept while the store has no list.
  const [answer, setAnswer] = useState<{ session: string; has: boolean }>();
  const [failed, setFailed] = useState<string>();
  if (session !== undefined && count !== undefined && (answer?.session !== session || answer.has !== count > 0)) {
    setAnswer({ session, has: count > 0 });
  }
  // Once the store holds a list the failure is over: a snapshot emptying it later must not bring it back.
  if (count !== undefined && failed !== undefined) setFailed(undefined);

  useEffect(() => {
    // Before the first snapshot the panel cannot be asked for yet, and the snapshot is what lists.
    if (listing === undefined || connectionState !== "open" || snapshotEpoch === 0) return;
    let stale = false;
    listPages({ request, store }, listing, snapshotEpoch).then(
      () => {
        if (!stale) setFailed(undefined);
      },
      () => {
        if (!stale) setFailed(session);
      },
    );
    return () => {
      stale = true;
    };
  }, [listing, session, connectionState, snapshotEpoch, request, store]);

  if (session === undefined) return { session: undefined, candidate: undefined, settled: true };
  const hasPages = count !== undefined ? count > 0 : failed === session || (answer?.session === session && answer.has);
  return { session: hasPages ? session : undefined, candidate: session, settled: count !== undefined || failed === session || answer?.session === session };
}
