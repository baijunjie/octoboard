import { expect, it } from "vitest";

import type { ConnectionCheck } from "../../protocol";
import { type ServerFacts, mainStatus } from "./mainStatus";

const facts = (fields: Partial<ServerFacts> = {}): ServerFacts => ({ off: false, secretNotSet: false, missingVariables: [], signingIn: false, signIn: undefined, connection: undefined, overridden: false, ...fields });
const check = (result: ConnectionCheck["result"], fields: Partial<ConnectionCheck> = {}): ConnectionCheck => ({ result, at: 1, ...fields });

it("reads a server nothing is known of as not tested", () => {
  expect(mainStatus(facts())).toEqual({ kind: "notTested", color: "default" });
});

it("gives a connected server's tool count, and none where the test did not count", () => {
  expect(mainStatus(facts({ connection: check("connected", { tools: 4 }) }))).toEqual({ kind: "connected", color: "success", tools: 4 });
  expect(mainStatus(facts({ connection: check("connected") }))).toEqual({ kind: "connected", color: "success", tools: undefined });
});

it("reads a signed-in server as signed in until a test says otherwise", () => {
  expect(mainStatus(facts({ signIn: "signed_in" })).kind).toBe("signedIn");
  expect(mainStatus(facts({ signIn: "signed_in", connection: check("unreachable") })).kind).toBe("unreachable");
});

it("puts a value not set before everything but the server being off, and tells which values are not set", () => {
  const everything = facts({ secretNotSet: true, missingVariables: ["A"], signingIn: true, signIn: "expired", connection: check("failed"), overridden: true });
  expect(mainStatus(everything).kind).toBe("valuesNotSet");
  expect(mainStatus({ ...everything, missingVariables: [] }).kind).toBe("secretNotSet");
  expect(mainStatus({ ...everything, secretNotSet: false }).kind).toBe("variablesNotSet");
  expect(mainStatus({ ...everything, off: true }).kind).toBe("disabled");
});

it("puts the sign-in states before the connection test, and the connection test before an agent's own server", () => {
  const problem = facts({ connection: check("failed"), overridden: true });
  expect(mainStatus({ ...problem, signingIn: true, signIn: "expired" }).kind).toBe("signingIn");
  expect(mainStatus({ ...problem, signIn: "expired" }).kind).toBe("expired");
  expect(mainStatus({ ...problem, signIn: "signed_out" }).kind).toBe("signedOut");
  expect(mainStatus(problem).kind).toBe("failed");
});

it.each([
  ["auth_required", "authRequired"],
  ["unreachable", "unreachable"],
  ["failed", "failed"],
  ["left_out", "leftOut"],
] as const)("puts a connection that is %s before an agent's own server", (result, kind) => {
  expect(mainStatus(facts({ connection: check(result), overridden: true })).kind).toBe(kind);
});

it("puts an agent's own server before a connected result", () => {
  expect(mainStatus(facts({ connection: check("connected", { tools: 2 }), overridden: true })).kind).toBe("overridden");
});

it("reads a result this build does not know as failed", () => {
  expect(mainStatus(facts({ connection: check("teleported" as never) })).kind).toBe("failed");
});
