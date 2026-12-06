import { expect, it } from "vitest";

import type { ConnectorServer } from "../../protocol";
import { commandLine, connectorTarget, hasUnsetSecret, isKnownServer } from "./connectorWords";

it("words a remote server by its URL", () => {
  expect(connectorTarget({ type: "remote", url: "https://mcp.example.com/mcp", transport: "streamable_http", headers: {} })).toBe("https://mcp.example.com/mcp");
});

it("words a local server as the command line it starts, quoting an argument that is empty or holds a space", () => {
  expect(connectorTarget({ type: "local", command: "npx", args: ["-y", "@acme/mcp"], env: {} })).toBe("npx -y @acme/mcp");
  expect(connectorTarget({ type: "local", command: "run", args: ["two words", "", "plain"], env: {} })).toBe('run "two words" "" plain');
  expect(connectorTarget({ type: "local", command: "run", args: [], env: {} })).toBe("run");
});

it("words no target for a server of a type it does not know", () => {
  const unknown = { type: "stdio2" } as unknown as ConnectorServer;
  expect(isKnownServer(unknown)).toBe(false);
  expect(connectorTarget(unknown)).toBe("");
});

it("quotes an argument that holds a quote or a backslash", () => {
  expect(commandLine("run", ['say "hi"', "a\\b"])).toBe('run "say \\"hi\\"" "a\\\\b"');
});

it("finds a secret that is not set in a variable, a header or the OAuth client secret, and none where every secret is set", () => {
  const unset = { kind: "secret", set: false } as const;
  const set = { kind: "secret", set: true } as const;
  expect(hasUnsetSecret({ type: "local", command: "run", args: [], env: { A: set, B: unset } })).toBe(true);
  expect(hasUnsetSecret({ type: "local", command: "run", args: [], env: { A: set, B: { kind: "plain", text: "x" } } })).toBe(false);
  expect(hasUnsetSecret({ type: "remote", url: "https://x.test", transport: "streamable_http", headers: { H: unset } })).toBe(true);
  expect(hasUnsetSecret({ type: "remote", url: "https://x.test", transport: "streamable_http", headers: {}, oauth: { client_id: "id", client_secret: unset } })).toBe(true);
  expect(hasUnsetSecret({ type: "remote", url: "https://x.test", transport: "streamable_http", headers: {}, oauth: { client_id: "id", client_secret: set } })).toBe(false);
  expect(hasUnsetSecret({ type: "remote", url: "https://x.test", transport: "streamable_http", headers: {} })).toBe(false);
});
