import { useEffect, useRef, useState } from "react";

import { useLatest } from "../../components/hooks/useLatest";
import { onWindowFocusReturn } from "../../components/hooks/windowFocus";
import type { ConnectorSignIn, ExtensionMarketplace, ExtensionPackage, ExtensionRule } from "../../protocol";
import { reconcileConnectorSignIns, useDaemon, useDaemonStore } from "../../store";
import { sameValue } from "../../values/sameValue";
import { signInKey } from "./useConnectorSignIns";
import { type MarketplaceCatalogues, useMarketplaceCatalogues } from "./useMarketplaceCatalogue";

/** Where a listing stands: asked for and not answered yet, held, or refused before anything was held. */
export type ListingStatus = "loading" | "ready" | "failed";

/** One listing kept current: what is held, where it stands, why the first one failed, and asking again. */
export interface KeptListing<T> {
  items: readonly T[];
  status: ListingStatus;
  failure: unknown;
  retry: () => void;
  retrying: boolean;
}

/** A listing the daemon does not send in `snapshot`, asked for at mount and after every `snapshot`, and replaced by each
 * broadcast of it (`hear` subscribes `take` to them). A broadcast that arrives while a listing is out is newer than that
 * reply, which is then dropped. A failure after one listing succeeded leaves what is held. */
function useKeptListing<T>(
  ask: () => Promise<readonly T[]>,
  hear: (take: (items: readonly T[]) => void, edit: (change: (items: readonly T[]) => readonly T[]) => void) => () => void,
  refreshOnFocus = false,
): KeptListing<T> {
  const snapshotEpoch = useDaemonStore((s) => s.snapshotEpoch);
  const [items, setItems] = useState<readonly T[]>([]);
  const [status, setStatus] = useState<ListingStatus>("loading");
  const [failure, setFailure] = useState<unknown>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const broadcast = useRef(0);
  const latest = useLatest({ items, status, failure, retrying });

  useEffect(
    () =>
      hear(
        (heard) => {
          broadcast.current += 1;
          setItems(heard);
          setFailure(undefined);
          setStatus("ready");
        },
        // An edit of what is held is not a newer listing: a reply to a request still out is read all the same.
        (change) => setItems(change),
      ),
    [],
  );

  useEffect(() => {
    let current = true;
    let asking = false;
    let queued = false;
    const askAgain = (retryAfterBroadcast: boolean) => {
      if (asking) {
        queued = true;
        return;
      }
      asking = true;
      const seen = broadcast.current;
      const accept = () => {
        if (current && latest.current.retrying) setRetrying(false);
        return current && broadcast.current === seen;
      };
      void ask().then(
        (listed) => {
          if (!accept()) return;
          if (!sameValue(latest.current.items, listed)) setItems(listed);
          if (latest.current.failure !== undefined) setFailure(undefined);
          if (latest.current.status !== "ready") setStatus("ready");
        },
        (error: unknown) => {
          if (!accept() || latest.current.status === "ready") return;
          if (latest.current.failure !== error) setFailure(error);
          if (latest.current.status !== "failed") setStatus("failed");
        },
      ).then(() => {
        asking = false;
        if (!current) return;
        if (queued) {
          queued = false;
          askAgain(refreshOnFocus);
        } else if (retryAfterBroadcast && broadcast.current !== seen) {
          askAgain(false);
        }
      });
    };
    askAgain(refreshOnFocus);
    const stop = refreshOnFocus ? onWindowFocusReturn(() => askAgain(true)) : undefined;
    return () => {
      current = false;
      stop?.();
    };
  }, [snapshotEpoch, attempt, refreshOnFocus, latest]);

  return {
    items,
    status,
    failure,
    retry: () => {
      setRetrying(true);
      setAttempt((n) => n + 1);
    },
    retrying,
  };
}

/** What `useExtensionLibrary` keeps. */
export interface ExtensionLibrary {
  packages: KeptListing<ExtensionPackage>;
  marketplaces: KeptListing<ExtensionMarketplace>;
  catalogues: MarketplaceCatalogues;
  rules: ReadonlyMap<string, readonly ExtensionRule[]>;
}

/** `signIn` as its listing says no sign-in waits. */
function withoutWaiting(signIn: ConnectorSignIn): ConnectorSignIn {
  const { waiting_run: _run, ...rest } = signIn;
  return rest;
}

/** The sign-ins of `pkg` a listing says wait now, by `signInKey`: its connector's, and each plugin server's. */
function waitingRuns(pkg: ExtensionPackage): [string, number][] {
  const waiting: [string, number][] = [];
  if (pkg.connector_sign_in?.waiting_run !== undefined) waiting.push([pkg.id, pkg.connector_sign_in.waiting_run]);
  for (const server of pkg.plugin_servers ?? []) {
    if (server.sign_in?.waiting_run !== undefined) waiting.push([signInKey(pkg.id, server.name), server.sign_in.waiting_run]);
  }
  return waiting;
}

/** `pkg` as its listing says the sign-in `run` of its connector, or of its plugin server `server`, no longer waits; `pkg`
 * itself where that run is not the one it lists. */
function withoutWaitingRun(pkg: ExtensionPackage, server: string | undefined, run: number): ExtensionPackage {
  if (server === undefined) {
    return pkg.connector_sign_in?.waiting_run === run ? { ...pkg, connector_sign_in: withoutWaiting(pkg.connector_sign_in) } : pkg;
  }
  const held = pkg.plugin_servers ?? [];
  if (!held.some((one) => one.name === server && one.sign_in?.waiting_run === run)) return pkg;
  return { ...pkg, plugin_servers: held.map((one) => (one.name === server && one.sign_in ? { ...one, sign_in: withoutWaiting(one.sign_in) } : one)) };
}

/** The extension library as the Skills and plugins section shows it, kept current for as long as the caller is mounted:
 * its packages and its marketplaces (listed at mount and after every `snapshot`, and replaced by broadcasts),
 * its packages also rechecked when the window regains focus,
 * each package's assignment rules (asked for once per package, kept by the broadcasts of each package's rules, and
 * `undefined` for a package whose rules have not been read). */
export function useExtensionLibrary(): ExtensionLibrary {
  const { request, onExtensionChange, store } = useDaemon();
  const snapshotEpoch = useDaemonStore((s) => s.snapshotEpoch);
  const packages = useKeptListing<ExtensionPackage>(
    () => {
      const epoch = store.getState().snapshotEpoch;
      return request({ type: "list_extensions" }).then((reply) => {
        // The listing says which sign-ins wait now: a run kept across a snapshot whose end was lost is dropped.
        reconcileConnectorSignIns(store, new Map(reply.extensions.flatMap(waitingRuns)), epoch);
        return reply.extensions;
      });
    },
    (take, edit) =>
      onExtensionChange((event) => {
        if (event.type === "extension_list") take(event.extensions);
        // The daemon ends the waiting before it announces the end, but a listing held from before says the run still waits.
        else if (event.type === "connector_sign_in_ended") edit((held) => held.map((one) => (one.id === event.extension ? withoutWaitingRun(one, event.server, event.run) : one)));
      }),
    true,
  );
  const marketplaces = useKeptListing<ExtensionMarketplace>(
    () => request({ type: "list_extension_marketplaces" }).then((reply) => reply.marketplaces),
    (take) => onExtensionChange((event) => event.type === "extension_marketplace_list" && take(event.marketplaces)),
  );

  const [rules, setRules] = useState<ReadonlyMap<string, readonly ExtensionRule[]>>(new Map());
  // The packages whose rules have been asked for since the last snapshot: a broadcast or a reply fills them in.
  const asked = useRef(new Set<string>());
  // The packages whose rules a broadcast has told since they were last asked for: a reply to that ask is older.
  const heard = useRef(new Set<string>());
  useEffect(
    () =>
      onExtensionChange((event) => {
        if (event.type !== "extension_rules") return;
        heard.current.add(event.extension);
        setRules((held) => new Map(held).set(event.extension, event.rules));
      }),
    [],
  );
  useEffect(() => {
    asked.current = new Set();
  }, [snapshotEpoch]);
  // Deleting a workspace takes it out of the rules that name it (and a rule left with none goes), so every package's rules
  // are asked for again once a workspace is gone.
  const workspaceIds = useDaemonStore((s) => [...s.workspaces.keys()].join("\n"));
  const [gone, setGone] = useState(0);
  const heldWorkspaces = useRef(workspaceIds);
  useEffect(() => {
    const now = new Set(workspaceIds.split("\n"));
    const lost = heldWorkspaces.current !== "" && heldWorkspaces.current.split("\n").some((id) => !now.has(id));
    heldWorkspaces.current = workspaceIds;
    if (!lost) return;
    asked.current = new Set();
    setGone((n) => n + 1);
  }, [workspaceIds]);
  const ids = packages.items.map(({ id }) => id).join("\n");
  // Replies are dropped only once the caller unmounts, not when the effect runs again: `asked` still records a package
  // whose rules are out, so cancelling that ask would leave its rules unread until the next snapshot.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    for (const { id } of packages.items) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      heard.current.delete(id);
      request({ type: "get_extension_rules", extension: id }).then(
        (reply) => mounted.current && !heard.current.has(id) && setRules((held) => new Map(held).set(id, reply.rules)),
        // Asked again on the next snapshot; until then the package says nothing of its rules.
        () => mounted.current && asked.current.delete(id),
      );
    }
  }, [ids, snapshotEpoch, gone]);

  const catalogues = useMarketplaceCatalogues(marketplaces.items);

  return { packages, marketplaces, catalogues, rules };
}
