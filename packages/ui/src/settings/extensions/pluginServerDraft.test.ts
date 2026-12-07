import { describe, expect, it } from "vitest";

import type { PluginServer } from "../../protocol";
import {
  declaredEntries,
  entryProblems,
  isLocalServer,
  oauthUnavailable,
  orderedEntries,
  pluginDraftOf,
  pluginServerFields,
  placesOf,
  reconcile,
  urlNamesVariable,
} from "./pluginServerDraft";

const remote = (fields: Partial<PluginServer> = {}, url = "https://${HOST}/mcp"): PluginServer => ({
  name: "api",
  revision: 0,
  definition: { type: "remote", url, transport: "streamable_http", headers: { Accept: { kind: "env", text: "application/json" } } },
  ...fields,
});
const local = (fields: Partial<PluginServer> = {}): PluginServer => ({
  name: "db",
  revision: 0,
  definition: { type: "local", command: "serve", args: ["--token", "${TOKEN}"], env: { LOG_LEVEL: { kind: "env", text: "info" } } },
  ...fields,
});

describe("what the plugin's definition declares", () => {
  it("tells a local server from a remote one and from one this build cannot show", () => {
    expect(isLocalServer(local())).toBe(true);
    expect(isLocalServer(remote())).toBe(false);
    expect(isLocalServer({ name: "x", revision: 0 })).toBe(false);
    expect(isLocalServer({ name: "x", revision: 0, definition: { type: "websocket" } as never })).toBe(false);
  });

  it("gives a local server's environment variables, a remote one's headers, and none for one it cannot show", () => {
    expect(Object.keys(declaredEntries(local()))).toEqual(["LOG_LEVEL"]);
    expect(Object.keys(declaredEntries(remote()))).toEqual(["Accept"]);
    expect(declaredEntries({ name: "x", revision: 0 })).toEqual({});
  });

  it("gives the places a variable is named in, and none for a name the plugin does not name", () => {
    const server = remote({ named_variables: [{ name: "HOST", places: ["url", "headers"] }] });
    expect(placesOf(server, "HOST")).toEqual(["url", "headers"]);
    expect(placesOf(server, "OTHER")).toEqual([]);
    expect(placesOf(remote(), "HOST")).toEqual([]);
  });

  it("tells whether the URL names a variable", () => {
    expect(urlNamesVariable(remote({ named_variables: [{ name: "HOST", places: ["url"] }] }))).toBe(true);
    expect(urlNamesVariable(remote({ named_variables: [{ name: "KEY", places: ["headers"] }] }))).toBe(false);
    expect(urlNamesVariable(remote())).toBe(false);
  });
});

describe("pluginDraftOf", () => {
  it("starts a card for each variable the plugin names left to the environment, in its order", () => {
    const draft = pluginDraftOf(local({ named_variables: [{ name: "TOKEN", places: ["args"] }, { name: "ZONE", places: ["command"] }] }));
    expect(draft.variables.map((card) => [card.entry.name, card.inherit])).toEqual([["TOKEN", true], ["ZONE", true]]);
  });

  it("holds a value given to a variable the plugin names, and one it no longer names as a card of its own", () => {
    const draft = pluginDraftOf(local({
      named_variables: [{ name: "TOKEN", places: ["args"] }],
      variables: { TOKEN: { kind: "plain", text: "abc" }, OLD: { kind: "secret", set: true } },
    }));
    expect(draft.variables.map((card) => [card.entry.name, card.inherit, card.entry.kind])).toEqual([["TOKEN", false, "plain"], ["OLD", false, "secret"]]);
    expect(draft.variables[0]!.entry.text).toBe("abc");
    expect(draft.variables[1]!.entry.stored).toBe(true);
  });

  it("starts each declared environment variable or header on the plugin's own value, then the user's own entries", () => {
    const draft = pluginDraftOf(local({ env: { EXTRA: { kind: "plain", text: "1" }, LOG_LEVEL: { kind: "plain", text: "debug" } } }));
    expect(draft.entries.map((card) => [card.entry.name, card.inherit, card.added])).toEqual([["LOG_LEVEL", false, false], ["EXTRA", false, true]]);
    const untouched = pluginDraftOf(remote());
    expect(untouched.entries.map((card) => [card.entry.name, card.inherit, card.added])).toEqual([["Accept", true, false]]);
  });

  it("reads a remote server's headers as the entries, not its environment", () => {
    const draft = pluginDraftOf(remote({ headers: { "X-Team": { kind: "plain", text: "a" } }, env: { IGNORED: { kind: "plain", text: "b" } } }));
    expect(draft.entries.map((card) => card.entry.name)).toEqual(["Accept", "X-Team"]);
  });

  it("holds the sign-in, its client id and whether the client secret is stored", () => {
    const off = pluginDraftOf(remote());
    expect(off.oauth).toBe(false);
    const on = pluginDraftOf(remote({ oauth: { client_id: "app", client_secret: { kind: "secret", set: true } } }));
    expect(on.oauth).toBe(true);
    expect(on.clientId).toBe("app");
    expect(on.clientSecret.stored).toBe(true);
    expect(pluginDraftOf(remote({ oauth: {} })).clientSecret.stored).toBe(false);
  });
});

describe("reconcile", () => {
  it("adds a card for a variable an update brought, keeps the edits, and drops an untouched card of one the plugin no longer names", () => {
    const before = pluginDraftOf(local({ named_variables: [{ name: "TOKEN", places: ["args"] }, { name: "GONE", places: ["command"] }] }));
    before.variables[0]!.inherit = false;
    before.variables[0]!.entry.text = "typed";
    const after = reconcile(before, local({ named_variables: [{ name: "TOKEN", places: ["args"] }, { name: "NEW", places: ["url"] }] }));
    expect(after.variables.map((card) => card.entry.name)).toEqual(["TOKEN", "NEW"]);
    expect(after.variables[0]!.entry.text).toBe("typed");
    expect(after.variables[1]!.inherit).toBe(true);
  });

  it("keeps the card of a variable the plugin stopped naming while it holds a value", () => {
    const before = pluginDraftOf(local({ named_variables: [{ name: "GONE", places: ["command"] }], variables: { GONE: { kind: "plain", text: "x" } } }));
    const after = reconcile(before, local());
    expect(after.variables.map((card) => [card.entry.name, card.inherit])).toEqual([["GONE", false]]);
  });

  it("makes a given entry the user's own once the plugin stops declaring it, and drops an untouched one", () => {
    const before = pluginDraftOf(local({ env: { LOG_LEVEL: { kind: "plain", text: "debug" } } }));
    const updated = local({ definition: { type: "local", command: "serve", args: [], env: {} } });
    expect(reconcile(before, updated).entries.map((card) => [card.entry.name, card.added])).toEqual([["LOG_LEVEL", true]]);
    expect(reconcile(pluginDraftOf(local()), updated).entries).toEqual([]);
  });

  it("starts a card for an environment variable an update declares", () => {
    const before = pluginDraftOf(local());
    const updated = local({ definition: { type: "local", command: "serve", args: [], env: { LOG_LEVEL: { kind: "env", text: "info" }, MODE: { kind: "env", text: "fast" } } } });
    expect(reconcile(before, updated).entries.map((card) => [card.entry.name, card.inherit])).toEqual([["LOG_LEVEL", true], ["MODE", true]]);
  });
});

describe("orderedEntries", () => {
  it("shows the declared entries in the plugin's order, then the user's own in theirs", () => {
    const server = local({ definition: { type: "local", command: "serve", args: [], env: { A: { kind: "env", text: "" }, B: { kind: "env", text: "" } } } });
    const draft = pluginDraftOf(server);
    draft.entries.reverse();
    draft.entries.push({ ...draft.entries[0]!, added: true, entry: { ...draft.entries[0]!.entry, key: "own", name: "OWN" } });
    expect(orderedEntries(draft, server).map((card) => card.entry.name)).toEqual(["A", "B", "OWN"]);
  });
});

describe("entryProblems", () => {
  it("checks only the names the user types: those of entries of their own", () => {
    const server = local();
    const draft = pluginDraftOf(local({ env: { "1BAD": { kind: "plain", text: "x" }, LOG_LEVEL: { kind: "plain", text: "y" } } }));
    expect(entryProblems(draft.entries, server)).toEqual([undefined, "nameInvalid"]);
  });

  it("asks for a name and refuses a repeated one, a header's compared without regard to case", () => {
    const server = remote();
    const draft = pluginDraftOf(remote({ headers: { "x-a": { kind: "plain", text: "1" } } }));
    draft.entries.push({ inherit: false, added: true, entry: { ...draft.entries[1]!.entry, key: "k", name: "X-A" } });
    draft.entries.push({ inherit: false, added: true, entry: { ...draft.entries[1]!.entry, key: "k2", name: "" } });
    expect(entryProblems(draft.entries, server)).toEqual([undefined, undefined, "nameRepeated", "nameRequired"]);
  });
});

describe("oauthUnavailable", () => {
  const withUrl = (url: string, fields: Partial<PluginServer> = {}): PluginServer => ({ ...remote(fields), definition: { type: "remote", url, transport: "streamable_http", headers: {} } });

  it("is not for a server over SSE", () => {
    expect(oauthUnavailable({ ...remote(), definition: { type: "remote", url: "https://a.example.com/sse", transport: "sse", headers: {} } })).toBe("sse");
  });

  it("is not for a local server", () => {
    expect(oauthUnavailable(local())).toBeUndefined();
  });

  it.each([
    ["an https address", "https://mcp.example.com/mcp", undefined],
    ["an http address elsewhere", "http://mcp.example.com/mcp", "insecure"],
    ["an http address on localhost", "http://localhost:8080/mcp", undefined],
    ["an http address on 127.0.0.1", "http://127.0.0.1/mcp", undefined],
    ["an http address on ::1", "http://[::1]:3000/mcp", undefined],
  ] as const)("judges %s", (_, url, expected) => {
    expect(oauthUnavailable(withUrl(url))).toBe(expected);
  });

  it("leaves an http address to the daemon where the URL names a variable", () => {
    expect(oauthUnavailable(withUrl("http://${HOST}/mcp", { named_variables: [{ name: "HOST", places: ["url"] }] }))).toBeUndefined();
  });
});

describe("pluginServerFields", () => {
  it("sends every value the user gave, whole, and none for a card left to the environment or the plugin", () => {
    const draft = pluginDraftOf(local({ named_variables: [{ name: "TOKEN", places: ["args"] }, { name: "ZONE", places: ["command"] }] }));
    draft.variables[0]!.inherit = false;
    draft.variables[0]!.entry.text = "abc";
    expect(pluginServerFields(draft, local())).toEqual({ variables: { TOKEN: { kind: "plain", text: "abc" } }, env: {} });
  });

  it("sends empty maps where every value is taken back", () => {
    expect(pluginServerFields(pluginDraftOf(local()), local())).toEqual({ variables: {}, env: {} });
    expect(pluginServerFields(pluginDraftOf(remote({ oauth: {} })), remote())).toMatchObject({ variables: {}, headers: {} });
  });

  it("keeps a stored secret as set and sends a typed one as its value", () => {
    const server = local({ variables: { TOKEN: { kind: "secret", set: true } }, named_variables: [{ name: "TOKEN", places: ["args"] }] });
    const draft = pluginDraftOf(server);
    expect(pluginServerFields(draft, server).variables).toEqual({ TOKEN: { kind: "secret", set: true } });
    draft.variables[0]!.entry.replacing = true;
    draft.variables[0]!.entry.text = "new";
    expect(pluginServerFields(draft, server).variables).toEqual({ TOKEN: { kind: "secret", value: "new" } });
  });

  it("sends a remote server's headers and its sign-in, null where it is off", () => {
    const off = pluginServerFields(pluginDraftOf(remote()), remote());
    expect(off).toEqual({ variables: {}, headers: {}, oauth: null });
    const server = remote({ oauth: { client_id: "app" } });
    expect(pluginServerFields(pluginDraftOf(server), server)).toMatchObject({ oauth: { client_id: "app" } });
  });

  it("sends the sign-in as off where the server cannot have one", () => {
    const sse: PluginServer = { ...remote({ oauth: {} }), definition: { type: "remote", url: "https://a.example.com/sse", transport: "sse", headers: {} } };
    expect(pluginServerFields(pluginDraftOf(sse), sse).oauth).toBeNull();
  });

  it("sends no sign-in for a local server", () => {
    expect(pluginServerFields(pluginDraftOf(local()), local())).not.toHaveProperty("oauth");
  });
});
