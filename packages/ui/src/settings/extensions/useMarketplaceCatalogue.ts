import { useEffect, useRef, useState } from "react";

import type { ExtensionMarketplace, ExtensionPackage, MarketplacePlugin } from "../../protocol";
import { useDaemon } from "../../store";

/** Where one marketplace's catalogue stands: the plugins it offers once read, why it could not be, how many times it was
 * asked (for a failure's announcement to repeat), and asking again. */
export interface MarketplaceCatalogue {
  value: readonly MarketplacePlugin[] | undefined;
  status: "loading" | "ready" | "failed";
  failure: unknown;
  attempt: number;
  retrying: boolean;
  retry: () => void;
}

/** The catalogues of all the marketplaces, kept in one place so that a row and the dialog opened from it show the same
 * read: each is read as its marketplace appears and again when it is refreshed (its `refreshed_at` changes), and a Try
 * again from either updates both. A read for an earlier `refreshed_at` that answers late is dropped by its key. Replies
 * are dropped only once the caller unmounts, not when `keys` or `turn` change: `asked` still records a read that is out,
 * so cancelling it with the effect would leave its catalogue loading for good (Refresh all asks several at once). */
export interface MarketplaceCatalogues {
  of: (marketplace: ExtensionMarketplace) => MarketplaceCatalogue;
}

type Held = { value?: readonly MarketplacePlugin[]; failure?: { error: unknown }; attempt: number; retrying: boolean };

function keyOf(marketplace: ExtensionMarketplace): string {
  return `${marketplace.id}:${marketplace.refreshed_at}`;
}

export function useMarketplaceCatalogues(marketplaces: readonly ExtensionMarketplace[]): MarketplaceCatalogues {
  const { request } = useDaemon();
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(new Map());
  const asked = useRef(new Map<string, number>());
  const [turn, setTurn] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const keys = marketplaces.map(keyOf).join("\n");
  useEffect(() => {
    for (const marketplace of marketplaces) {
      const key = keyOf(marketplace);
      const attempt = held.get(key)?.attempt ?? 0;
      if (asked.current.get(key) === attempt) continue;
      asked.current.set(key, attempt);
      request({ type: "list_marketplace_plugins", marketplace: marketplace.id }).then(
        (reply) => mounted.current && setHeld((all) => new Map(all).set(key, { value: reply.plugins, attempt, retrying: false })),
        (error: unknown) => mounted.current && setHeld((all) => new Map(all).set(key, { failure: { error }, attempt, retrying: false })),
      );
    }
  }, [keys, turn]);
  const retry = (key: string) => {
    setHeld((all) => {
      const before = all.get(key);
      return new Map(all).set(key, { ...before, attempt: (before?.attempt ?? 0) + 1, retrying: true });
    });
    setTurn((n) => n + 1);
  };
  return {
    of: (marketplace) => {
      const key = keyOf(marketplace);
      const entry = held.get(key);
      const failed = entry?.failure;
      return {
        value: entry?.value,
        status: failed ? "failed" : entry?.value === undefined ? "loading" : "ready",
        failure: failed?.error,
        attempt: entry?.attempt ?? 0,
        retrying: entry?.retrying ?? false,
        retry: () => retry(key),
      };
    },
  };
}

/** The package of the library that `plugin`, offered by `marketplace`, is installed as, if it is: the one the catalogue
 * names for it, else the one of that name from that marketplace (never one of the same name from elsewhere). Only the
 * library says so, since the catalogue's own read does not follow a delete. */
export function installedPackage(packages: readonly ExtensionPackage[], marketplace: ExtensionMarketplace, plugin: MarketplacePlugin): ExtensionPackage | undefined {
  return (plugin.extension === undefined ? undefined : packages.find((pkg) => pkg.id === plugin.extension))
    ?? packages.find((pkg) => pkg.marketplace === marketplace.id && pkg.name === plugin.name);
}
