import { useEffect, useState } from "react";

import { useDaemon } from "../store";
import type { ConnectionDetails } from "../protocol";
import { parseConnectionDetails } from "../remoteDaemons/connectionDetails";
import { DEFAULT_SSH_PORT } from "../remoteDaemons/sshDestination";

/** What `useConnectionDetails` gives: the details to show; `shownHost` and `shownPort`, the host and SSH port they name
 * (the ones a choice that failed goes back to); `pending` while the answer to the host asked for is awaited, when `details` are the last ones shown; and
 * `failed` once the daemon could not give them, until the choice moves off that host. */
export interface ShownConnectionDetails {
  details: ConnectionDetails;
  shownHost: string | undefined;
  shownPort: number | undefined;
  pending: boolean;
  failed: boolean;
}

/** Whether `details` already name `host` and `port`, so that the snapshot's details need no request. */
function carries(details: ConnectionDetails, host: string, port: number): boolean {
  const parsed = parseConnectionDetails(details.text);
  return parsed !== undefined && parsed.host.toLowerCase() === host.toLowerCase() && parsed.port === port;
}

/** The connection details to show for `host` at `port` (the SSH port; the default one where omitted): the snapshot's
 * `details` where they already name them, otherwise the daemon's answer to `connection_details`, asked again when the
 * snapshot's details change under it (a new fingerprint, say). The details last shown stay while the answer is awaited
 * (`pending`), and a request that fails leaves them (`failed`: the caller says so where the user is looking, and puts its
 * choice back to `shownHost` and `shownPort`; asking for the same host again retries). */
export function useConnectionDetails(details: ConnectionDetails, host: string | undefined, port: number | undefined): ShownConnectionDetails {
  const { request } = useDaemon();
  const sshPort = port ?? DEFAULT_SSH_PORT;
  const needed = host !== undefined && !carries(details, host, sshPort);
  const key = `${host}\n${sshPort}\n${details.text}`;
  const [answered, setAnswered] = useState<{ key: string; details: ConnectionDetails } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  // A failure belongs to the request that failed: asking for anything else, the same host again included once something
  // else was asked for, is a new attempt.
  if (failedFor !== null && failedFor !== key) setFailedFor(null);
  const failed = failedFor === key;
  const settled = answered?.key === key;
  useEffect(() => {
    if (!needed || settled || failed) return;
    let current = true;
    request({ type: "connection_details", host, ssh_port: port }).then(
      (reply) => current && setAnswered({ key, details: reply.connection }),
      () => current && setFailedFor(key),
    );
    return () => {
      current = false;
    };
  }, [needed, settled, failed, host, port, key, request]);
  // What is shown is what was last shown until the answer for the host asked for is there, not the last one answered.
  const [last, setLast] = useState(details);
  const current = needed ? (answered?.key === key ? answered.details : null) : details;
  if (current !== null && current !== last) setLast(current);
  const shown = current ?? last;
  const parsed = parseConnectionDetails(shown.text);
  return {
    details: shown,
    shownHost: parsed?.host,
    shownPort: parsed?.port,
    pending: needed && !settled && !failed,
    failed,
  };
}
