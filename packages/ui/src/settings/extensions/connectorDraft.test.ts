import { describe, expect, it } from "vitest";

import type { ConnectorServer, ConnectorValue } from "../../protocol";
import { CONNECTOR_NAME } from "../../values/connectorName";
import { blankDraft, blankEntry, draftOf, entryProblem, HEADER_NAME, holdsStored, serverInput, serverInputOf, VARIABLE_NAME, type ConnectorDraft, type EntryDraft } from "./connectorDraft";

const entry = (patch: Partial<EntryDraft>): EntryDraft => ({ ...blankEntry(), ...patch });
const remote = (patch: Partial<ConnectorDraft> = {}): ConnectorDraft => ({ ...blankDraft(), type: "remote", url: "https://mcp.example.com/mcp", ...patch });

describe("serverInput, a local connector", () => {
  it("sends the command, the non-blank lines of the arguments, and values as written", () => {
    const draft: ConnectorDraft = {
      ...blankDraft(),
      type: "local",
      command: "npx",
      args: "-y\n\n  \n@acme/mcp\n",
      env: [entry({ name: "LOG", kind: "plain", text: "debug" }), entry({ name: "TOKEN", kind: "env", text: "${TOKEN}" })],
    };
    expect(serverInput(draft)).toEqual({
      type: "local",
      command: "npx",
      args: ["-y", "@acme/mcp"],
      env: { LOG: { kind: "plain", text: "debug" }, TOKEN: { kind: "env", text: "${TOKEN}" } },
    });
  });

  it("names the working directory only where one is typed", () => {
    const local = { ...blankDraft(), type: "local" as const, command: "run" };
    expect(serverInput({ ...local, cwd: "" })).not.toHaveProperty("cwd");
    expect(serverInput({ ...local, cwd: "/srv/acme" })).toMatchObject({ cwd: "/srv/acme" });
  });

  it("keeps the arguments the connector had until their text is edited, as a blank argument or one with a line break shows as lines", () => {
    const server: ConnectorServer = { type: "local", command: "run", args: ["a", "", "b\nc"], env: {} };
    const draft = draftOf("c", undefined, server);
    expect(serverInput(draft)).toMatchObject({ args: ["a", "", "b\nc"] });
    expect(serverInput({ ...draft, args: `${draft.args}\nd` })).toMatchObject({ args: ["a", "b", "c", "d"] });
  });
});

describe("serverInput, a secret value", () => {
  const secretIn = (patch: Partial<EntryDraft>) => {
    const server = serverInput(remote({ headers: [entry({ name: "Authorization", kind: "secret", ...patch })] }));
    if (server.type !== "remote") throw new Error("a remote server");
    if (server.headers === undefined) throw new Error("the headers are sent");
    return server.headers.Authorization;
  };

  it("sends a newly typed value as the value, and a blank new secret as one that is not set", () => {
    expect(secretIn({ text: "tok" })).toEqual({ kind: "secret", value: "tok" });
    expect(secretIn({ text: "" })).toEqual({ kind: "secret", set: false });
  });

  it("keeps a stored secret as set unless it is replaced, and sends the replacement as the value", () => {
    expect(secretIn({ stored: true, storedName: "Authorization" })).toEqual({ kind: "secret", set: true });
    expect(secretIn({ stored: true, storedName: "Authorization", replacing: true, text: "new" })).toEqual({ kind: "secret", value: "new" });
  });

  it("clears a secret that is no longer stored and has no value typed", () => {
    expect(secretIn({ stored: false, text: "" })).toEqual({ kind: "secret", set: false });
  });

  it("does not keep a stored secret under a name it was not stored under, sending a typed value or not set", () => {
    const renamed = { stored: true, storedName: "Old", name: "Authorization" };
    expect(holdsStored(entry(renamed))).toBe(false);
    expect(secretIn(renamed)).toEqual({ kind: "secret", set: false });
    expect(secretIn({ ...renamed, text: "tok" })).toEqual({ kind: "secret", value: "tok" });
    expect(secretIn({ ...renamed, storedName: "Authorization" })).toEqual({ kind: "secret", set: true });
  });
});

describe("serverInput, a remote connector", () => {
  it("sends the URL, the transport and the headers by their names", () => {
    const server = serverInput(remote({ url: "https://x.test/sse", transport: "sse", headers: [entry({ name: "X-Key", kind: "plain", text: "v" })] }));
    expect(server).toEqual({ type: "remote", url: "https://x.test/sse", transport: "sse", headers: { "X-Key": { kind: "plain", text: "v" } } });
  });

  it("sends OAuth only for a server over streamable HTTP with the switch on", () => {
    expect(serverInput(remote({ oauth: false }))).not.toHaveProperty("oauth");
    expect(serverInput(remote({ oauth: true }))).toMatchObject({ oauth: {} });
    expect(serverInput(remote({ oauth: true, transport: "sse", clientId: "c" }))).not.toHaveProperty("oauth");
  });

  it("sends the client id, and its secret only where one is kept or typed", () => {
    const clientSecret = (patch: Partial<EntryDraft>) => ({ ...blankDraft().clientSecret, ...patch });
    const oauth = (draft: Partial<ConnectorDraft>) => {
      const server = serverInput(remote({ oauth: true, ...draft }));
      return server.type === "remote" ? server.oauth : undefined;
    };
    expect(oauth({ clientId: "" })).toEqual({});
    expect(oauth({ clientId: "issued" })).toEqual({ client_id: "issued" });
    expect(oauth({ clientId: "issued", clientSecret: clientSecret({ text: "sh" }) })).toEqual({ client_id: "issued", client_secret: { kind: "secret", value: "sh" } });
    expect(oauth({ clientId: "issued", clientSecret: clientSecret({ stored: true }) })).toEqual({ client_id: "issued", client_secret: { kind: "secret", set: true } });
  });

  it("sends no client secret without a client id, so one the connector held is removed", () => {
    const server = serverInput(remote({ oauth: true, clientId: "", clientSecret: { ...blankDraft().clientSecret, stored: true } }));
    expect(server).toMatchObject({ oauth: {} });
    expect(JSON.stringify(server)).not.toContain("client_secret");
  });
});

describe("draftOf", () => {
  it("holds a local server's arguments one to a line and its working directory", () => {
    const server: ConnectorServer = { type: "local", command: "npx", args: ["-y", "pkg"], env: { A: { kind: "plain", text: "1" }, B: { kind: "env", text: "${B}" } }, cwd: "/srv" };
    const draft = draftOf("acme", "Acme", server);
    expect(draft).toMatchObject({ name: "acme", description: "Acme", type: "local", command: "npx", args: "-y\npkg", cwd: "/srv" });
    expect(draft.env.map(({ name, kind, text }) => ({ name, kind, text }))).toEqual([
      { name: "A", kind: "plain", text: "1" },
      { name: "B", kind: "env", text: "${B}" },
    ]);
    expect(draftOf("acme", undefined, { ...server, cwd: undefined }).cwd).toBe("");
    expect(draftOf("acme", undefined, server).description).toBe("");
  });

  it("holds a secret as stored where it is set and never shows a value for it", () => {
    const server: ConnectorServer = { type: "remote", url: "https://x.test", transport: "streamable_http", headers: { Set: { kind: "secret", set: true }, Unset: { kind: "secret", set: false } } };
    const draft = draftOf("c", undefined, server);
    expect(draft.headers.map(({ name, kind, stored, text }) => ({ name, kind, stored, text }))).toEqual([
      { name: "Set", kind: "secret", stored: true, text: "" },
      { name: "Unset", kind: "secret", stored: false, text: "" },
    ]);
  });

  it("holds a value of a kind this build does not know as a secret that is not set, so saving cannot write a guess", () => {
    const unknown = { kind: "vault", path: "x" } as unknown as ConnectorValue;
    const draft = draftOf("c", undefined, { type: "remote", url: "https://x.test", transport: "streamable_http", headers: { K: unknown } });
    expect(draft.headers[0]).toMatchObject({ kind: "secret", stored: false });
    expect(serverInput(draft)).toMatchObject({ headers: { K: { kind: "secret", set: false } } });
  });

  it("reads a transport this build does not know as streamable HTTP", () => {
    const server = { type: "remote", url: "https://x.test", transport: "websocket", headers: {} } as unknown as ConnectorServer;
    expect(draftOf("c", undefined, server).transport).toBe("streamable_http");
  });

  it("holds OAuth, its client id and whether the client secret is stored", () => {
    const server: ConnectorServer = { type: "remote", url: "https://x.test", transport: "streamable_http", headers: {}, oauth: { client_id: "issued", client_secret: { kind: "secret", set: true } } };
    const draft = draftOf("c", undefined, server);
    expect(draft).toMatchObject({ oauth: true, clientId: "issued" });
    expect(draft.clientSecret).toMatchObject({ kind: "secret", stored: true });
    expect(draftOf("c", undefined, { ...server, oauth: undefined })).toMatchObject({ oauth: false, clientId: "" });
  });

  it("keys the entries of a stored server by their names, so that building the draft again keeps every card", () => {
    const server: ConnectorServer = { type: "remote", url: "https://x.test", transport: "streamable_http", headers: { A: { kind: "plain", text: "1" } } };
    expect(draftOf("c", undefined, server).headers.map((entry) => entry.key)).toEqual(["header:A"]);
    expect(draftOf("c", undefined, server).headers[0]!.key).toBe(draftOf("c", undefined, server).headers[0]!.key);
    const local: ConnectorServer = { type: "local", command: "run", args: [], env: { A: { kind: "plain", text: "1" } } };
    expect(draftOf("c", undefined, local).env.map((entry) => entry.key)).toEqual(["env:A"]);
  });

  it("sends back what it was given where nothing is edited", () => {
    const server: ConnectorServer = { type: "remote", url: "https://x.test/mcp", transport: "streamable_http", headers: { A: { kind: "plain", text: "1" }, S: { kind: "secret", set: true } }, oauth: { client_id: "id", client_secret: { kind: "secret", set: true } } };
    expect(serverInput(draftOf("c", undefined, server))).toEqual(server);
  });
});

describe("serverInputOf", () => {
  it("sends a parsed server as it is, its arguments untouched and no secret kept", () => {
    const local: ConnectorServer = { type: "local", command: "run", args: ["a", "", "b\nc"], env: { A: { kind: "plain", text: "1" }, S: { kind: "secret", set: true } }, cwd: "/srv" };
    expect(serverInputOf(local)).toEqual({ type: "local", command: "run", args: ["a", "", "b\nc"], env: { A: { kind: "plain", text: "1" }, S: { kind: "secret", set: false } }, cwd: "/srv" });
    const remoteServer: ConnectorServer = { type: "remote", url: "https://x.test/mcp", transport: "sse", headers: { H: { kind: "env", text: "${H}" } } };
    expect(serverInputOf(remoteServer)).toEqual(remoteServer);
  });

  it("refuses a server of a type this build does not know", () => {
    expect(() => serverInputOf({ type: "stdio-next" } as unknown as ConnectorServer)).toThrow();
  });
});

describe("entryProblem", () => {
  it("asks for a name, refuses an ill-formed one, and refuses one an earlier entry has", () => {
    const entries = [entry({ name: "A" }), entry({ name: "" }), entry({ name: "bad name" }), entry({ name: "A" })];
    expect(entryProblem(entries, 0, VARIABLE_NAME)).toBeUndefined();
    expect(entryProblem(entries, 1, VARIABLE_NAME)).toBe("nameRequired");
    expect(entryProblem(entries, 2, VARIABLE_NAME)).toBe("nameInvalid");
    expect(entryProblem(entries, 3, VARIABLE_NAME)).toBe("nameRepeated");
  });

  it("compares header names without regard to case and variable names as they are", () => {
    const entries = [entry({ name: "X-Key" }), entry({ name: "x-key" })];
    expect(entryProblem(entries, 1, HEADER_NAME)).toBe("nameRepeated");
    expect(entryProblem(entries, 1, VARIABLE_NAME)).toBe("nameInvalid");
    expect(entryProblem([entry({ name: "KEY" }), entry({ name: "key" })], 1, VARIABLE_NAME)).toBeUndefined();
  });

  it("finds no fault in a secret that has no value, which is a secret that is not set", () => {
    expect(entryProblem([entry({ name: "TOKEN", kind: "secret", text: "" })], 0, VARIABLE_NAME)).toBeUndefined();
  });
});

describe("the name rules", () => {
  it("takes letters, digits, hyphens and underscores of one to 64 characters for a connector", () => {
    for (const name of ["github", "My_server-2", "a", "x".repeat(64)]) expect(CONNECTOR_NAME.test(name), name).toBe(true);
    for (const name of ["", "has space", "dot.name", "x".repeat(65), "naïve"]) expect(CONNECTOR_NAME.test(name), name).toBe(false);
  });

  it("takes an environment variable that does not start with a digit", () => {
    expect(VARIABLE_NAME.test("_A1")).toBe(true);
    expect(VARIABLE_NAME.test("1A")).toBe(false);
    expect(VARIABLE_NAME.test("A-B")).toBe(false);
  });
});
