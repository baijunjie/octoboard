import { useEffect, useState } from "react";

import { DEFAULT_SSH_PORT } from "../remoteDaemons/sshDestination";
import type { RemoteConnectionCapability, RemoteConnectionTarget } from "../platform";

/** The SSH host and port a remote window's connection goes to: `undefined` while the shell has not answered, `null` in
 * a window with no such connection and where the shell cannot tell (the details are then offered at the daemon's own
 * addresses alone). */
export function useConnectionTarget(connection: RemoteConnectionCapability | undefined): RemoteConnectionTarget | null | undefined {
  const [target, setTarget] = useState<RemoteConnectionTarget | null | undefined>(connection ? undefined : null);
  useEffect(() => {
    if (!connection) return;
    let current = true;
    void Promise.resolve().then(() => connection.target()).then(
      (answer) => current && setTarget(answer),
      () => current && setTarget(null),
    );
    return () => {
      current = false;
    };
  }, [connection]);
  return target;
}

/** The hosts the connection details can be given at, in the order the picker lists them: the one this window reaches
 * the daemon's computer at (`target`, in a remote window), then the addresses the daemon lists for it, each once. */
export function connectionHosts(target: RemoteConnectionTarget | null, addresses: readonly string[]): string[] {
  const hosts: string[] = [];
  for (const host of [...(target ? [target.host] : []), ...addresses]) {
    if (!hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

/** The SSH port a command or the details are to reach where it is not the default one: `target`'s, else undefined. */
export function targetPort(target: RemoteConnectionTarget | null | undefined): number | undefined {
  return target && target.port !== DEFAULT_SSH_PORT ? target.port : undefined;
}
