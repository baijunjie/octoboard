import { useState } from "react";

import type { RemoteDaemonEntry } from "../platform";

/** The keys lent between saved devices: which device's key a new one signs in with until it has its own. */
export interface KeyLoans {
  /** The device whose key `entry` signs in with, as long as `entry` has none of its own and that device still has one. */
  lenderOf: (entry: RemoteDaemonEntry) => RemoteDaemonEntry | undefined;
  /** Has the device `id` sign in with the key of `lentBy`, or with no other device's (`null`). */
  lend: (id: string, lentBy: string | null) => void;
}

/** The devices a new one may sign in with the key of. */
export function devicesWithKey(entries: RemoteDaemonEntry[]): RemoteDaemonEntry[] {
  return entries.filter((entry) => entry.auth === "device");
}

/** Whether the key of `entry` is known to have signed in itself, for an account and under a host key, which is what tells
 * whose key it is: not known of one an earlier version added, until it has signed in with it, whatever its address was
 * changed to since. The shell refuses the key of any other. */
export function hasProvenKey(entry: RemoteDaemonEntry): boolean {
  const place = entry.deviceKey.place;
  return entry.auth === "device" && entry.fingerprint !== null && place !== undefined && place.signedIn && place.user !== "" && place.fingerprint !== null;
}

/** Keeps the loans in this window alone, so that a connection that failed can be made again with the same key; none is
 * saved, and the shell is told of one with each connection that uses it. */
export function useKeyLoans(entries: RemoteDaemonEntry[]): KeyLoans {
  const [loans, setLoans] = useState<ReadonlyMap<string, string>>(new Map());
  return {
    lenderOf: (entry) => {
      if (entry.auth === "device") return undefined;
      const lentBy = loans.get(entry.id);
      return devicesWithKey(entries).find((one) => one.id === lentBy);
    },
    lend: (id, lentBy) =>
      setLoans((current) => {
        const next = new Map(current);
        if (lentBy === null) next.delete(id);
        else next.set(id, lentBy);
        return next;
      }),
  };
}
