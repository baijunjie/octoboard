// What the fixture daemon answers for the Access section: the connection details at a host the client chose.
import { directReply } from "./fixtureDirect";
import { createExternalMcpReplies } from "./fixtureExternalMcp";
import type { ConnectionDetails } from "../protocol";
import { DEFAULT_SSH_PORT } from "../remoteDaemons/sshDestination";
import { QR_ROWS_A, QR_ROWS_B } from "./connectionQr";
import type { FixtureContext, Handlers } from "./fixtureContext";

/** The details of a computer that gave none, so that a request still has an answer. */
const FALLBACK_TEXT = "octoboard+ssh://dev@fixture.local:22?name=Fixture";

/** `details` with `host` and `port` in the place of the ones they carry, as the daemon words them (`octoboardd
 * connection`: an IPv6 address in brackets, whatever the host was given as) and with a QR code that differs with the text: a mock does not encode one, so
 * it takes one of the two it has by the text's length, which changes when the host does. */
export function connectionAt(details: ConnectionDetails | null, host: string, port: number = DEFAULT_SSH_PORT): ConnectionDetails {
  const authority = host.includes(":") ? `[${host}]` : host;
  const text = (details?.text ?? FALLBACK_TEXT).replace(/@[^?]*(?=\?|$)/, `@${authority}:${port}`);
  return { text, qr: text.length % 2 === 0 ? QR_ROWS_A : QR_ROWS_B };
}

/** The replies about the access to the computer: the details at another host, made from the ones the daemon holds, or a
 * refusal for a host the scenario names (`connectionDetailsErrors`). */
export function createRemoteAccessReplies(context: FixtureContext): Handlers {
  const { scenario, store, fail } = context;
  return {
    direct: directReply(context),
    ...createExternalMcpReplies(context),
    connection_details: ({ host, ssh_port }) => {
      const refusal = Object.entries(scenario.connectionDetailsErrors ?? {}).find(([failing]) => failing.toLowerCase() === host.toLowerCase());
      if (refusal) fail(refusal[1]);
      return { type: "connection_details", id: null, connection: connectionAt(store.getState().remoteAccess?.connection ?? null, host, ssh_port) };
    },
  };
}
