// The one status a connector's or plugin server's row shows, from what the library knows of the server.
import type { StatusBadgeColor } from "../../components/status/StatusBadge";
import type { ConnectionCheck, ConnectorSignInState } from "../../protocol";
import { connectionResult } from "./connectionResult";

/** What the row's status is picked from. */
export interface ServerFacts {
  /** The server is turned off, or its plugin is. */
  off: boolean;
  secretNotSet: boolean;
  /** The variables the environment does not set. */
  missingVariables: readonly string[];
  /** A browser sign-in waits now. */
  signingIn: boolean;
  /** The state of the sign-in, for a server Octoboard signs in to; absent for any other. */
  signIn: ConnectorSignInState | undefined;
  connection: ConnectionCheck | undefined;
  /** Agents run their own server of this name instead. */
  overridden: boolean;
}

/** The one status, by what it says: which message and colour, with the tool count of a connected server. */
export type MainStatus =
  | { kind: "disabled" | "secretNotSet" | "variablesNotSet" | "valuesNotSet" | "expired" | "signingIn" | "signedOut" | "authRequired" | "unreachable" | "failed" | "leftOut" | "overridden" | "signedIn" | "notTested"; color: StatusBadgeColor }
  | { kind: "connected"; color: "success"; tools: number | undefined };

/**
 * The one status of a server, the most pressing of what is known winning: turned off, then a secret or variables not set,
 * then a sign-in that waits for the browser, is missing or has expired, then a connection test that did not connect (needs credentials, unreachable,
 * failed, not tried), then an agent's own server in its place, then connected (with its tool count), then signed in. A
 * server nothing is known of reads as not tested, so that its row always has a status to open the details from.
 */
export function mainStatus(facts: ServerFacts): MainStatus {
  if (facts.off) return { kind: "disabled", color: "default" };
  const variables = facts.missingVariables.length > 0;
  if (facts.secretNotSet || variables) return { kind: facts.secretNotSet && variables ? "valuesNotSet" : facts.secretNotSet ? "secretNotSet" : "variablesNotSet", color: "warning" };
  if (facts.signingIn) return { kind: "signingIn", color: "accent" };
  if (facts.signIn === "expired") return { kind: "expired", color: "danger" };
  if (facts.signIn === "signed_out") return { kind: "signedOut", color: "warning" };
  const result = facts.connection === undefined ? undefined : connectionResult(facts.connection);
  if (result === "auth_required") return { kind: "authRequired", color: "warning" };
  if (result === "unreachable") return { kind: "unreachable", color: "danger" };
  if (result === "failed") return { kind: "failed", color: "danger" };
  if (result === "left_out") return { kind: "leftOut", color: "default" };
  if (facts.overridden) return { kind: "overridden", color: "warning" };
  if (result === "connected") return { kind: "connected", color: "success", tools: facts.connection?.tools };
  if (facts.signIn === "signed_in") return { kind: "signedIn", color: "success" };
  return { kind: "notTested", color: "default" };
}
