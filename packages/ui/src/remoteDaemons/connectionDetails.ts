import { DEFAULT_SSH_PORT, parsePort } from "./sshDestination";

/** The scheme of the connection details `octoboardd connection` prints. */
const SCHEME = "octoboard+ssh://";

/** What the connection details give a remote daemon entry. */
export interface ConnectionDetails {
  host: string;
  port: number;
  user: string;
  /** The host key fingerprint to pin, `SHA256:…`; absent when the remote machine could read no host key. */
  fingerprint?: string;
  octoboarddPath?: string;
  /** The name the remote machine gives itself, for the entry's name. */
  name?: string;
}

/** `text` percent-decoded, or undefined when it is not validly encoded. */
function decoded(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

/** Where the parts of the authority of connection details sit in their text: the user starts at `userStart`, the host
 * (an IPv6 one with its brackets) runs from `hostStart` to `hostEnd`, and what follows it (`:<port>`) up to
 * `authorityEnd`. */
export interface ConnectionAuthority {
  userStart: number;
  hostStart: number;
  hostEnd: number;
  authorityEnd: number;
}

/** The authority of the details in `text` (the `<user>@<host>:<port>` after the scheme), or undefined where `text` has no
 * such authority or an empty host. The one place that tells the host from the rest, for the parse below and for a
 * control that takes the host out of the line to edit it. */
export function connectionAuthority(text: string): ConnectionAuthority | undefined {
  const scheme = text.indexOf("://");
  if (scheme < 0) return undefined;
  const userStart = scheme + 3;
  const stop = text.slice(userStart).search(/[?/#]/);
  const authorityEnd = stop < 0 ? text.length : userStart + stop;
  const at = text.slice(userStart, authorityEnd).lastIndexOf("@");
  if (at < 0) return undefined;
  const hostStart = userStart + at + 1;
  const hostPort = text.slice(hostStart, authorityEnd);
  let hostLength: number;
  if (hostPort.startsWith("[")) {
    const close = hostPort.indexOf("]");
    if (close < 0) return undefined;
    hostLength = close + 1;
  } else {
    const colon = hostPort.lastIndexOf(":");
    hostLength = colon < 0 ? hostPort.length : colon;
  }
  if (hostLength === 0) return undefined;
  return { userStart, hostStart, hostEnd: hostStart + hostLength, authorityEnd };
}

/**
 * The connection details in `text`, as `octoboardd connection` prints them —
 * `octoboard+ssh://<user>@<host>:<port>?fingerprint=…&octoboardd=…&name=…` — or undefined when `text` is not such
 * details. Spaces around the text are ignored; fields the application does not know are skipped, so that details of a
 * later `octoboardd` still fill what they can.
 */
export function parseConnectionDetails(text: string): ConnectionDetails | undefined {
  const trimmed = text.trim();
  if (trimmed.slice(0, SCHEME.length).toLowerCase() !== SCHEME) return undefined;
  const authority = connectionAuthority(trimmed);
  if (!authority) return undefined;
  const tail = trimmed.slice(authority.authorityEnd);
  if (tail !== "" && tail !== "/" && !tail.startsWith("?")) return undefined;
  const query = tail.startsWith("?") ? tail.slice(1) : "";

  const user = decoded(trimmed.slice(authority.userStart, authority.hostStart - 1));
  const hostText = trimmed.slice(authority.hostStart, authority.hostEnd);
  const after = trimmed.slice(authority.hostEnd, authority.authorityEnd);
  let portText: string | undefined;
  if (after) {
    if (!after.startsWith(":")) return undefined;
    portText = after.slice(1);
  }
  const host = decoded(hostText.startsWith("[") ? hostText.slice(1, -1) : hostText);
  if (!user || !host || /\s/.test(user) || /\s/.test(host)) return undefined;
  const port = portText === undefined ? DEFAULT_SSH_PORT : /\s/.test(portText) ? undefined : parsePort(portText);
  if (port === undefined) return undefined;

  const details: ConnectionDetails = { host, port, user };
  for (const field of query.split("&")) {
    const equals = field.indexOf("=");
    if (equals < 0) continue;
    const value = decoded(field.slice(equals + 1));
    if (value === undefined) return undefined;
    if (!value.trim()) continue;
    switch (field.slice(0, equals)) {
      case "fingerprint":
        details.fingerprint = value.trim();
        break;
      case "octoboardd":
        details.octoboarddPath = value;
        break;
      case "name":
        details.name = value.trim();
        break;
    }
  }
  return details;
}
