// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { ExtensionPackage, PluginServer } from "../../protocol";
import { connectorSignInTarget, pluginServerSignInTarget, signInKey, signInStateOf, signInWaits, signsInWithOAuth } from "./useConnectorSignIns";

const run = (action: "sign_in" | "sign_out", daemonRun?: number) => ({ action, name: "x", daemonRun, cancelling: false, epoch: 0 });

describe("signInKey", () => {
  it("is the extension's id for a connector, and keeps a plugin's servers of one plugin apart", () => {
    expect(signInKey("ext-a")).toBe("ext-a");
    expect(signInKey("ext-a", "one")).not.toBe(signInKey("ext-a", "two"));
    expect(signInKey("ext-a", "one")).not.toBe(signInKey("ext-a"));
    expect(signInKey("ext-a", "")).not.toBe(signInKey("ext-a"));
  });
});

describe("the targets of a sign-in", () => {
  const connector = { id: "ext-c", name: "atlas", connector_sign_in: { state: "signed_in" } } as ExtensionPackage;
  const plugin = { id: "ext-p", name: "kit" } as ExtensionPackage;
  const server = { name: "api", revision: 0, sign_in: { state: "expired" } } as PluginServer;

  it("names a connector alone, by its own name, with its sign-in", () => {
    expect(connectorSignInTarget(connector)).toEqual({ key: "ext-c", extension: "ext-c", name: "atlas", signIn: { state: "signed_in" } });
  });

  it("names a plugin's server by the plugin's id and the server's name, with the server's sign-in", () => {
    expect(pluginServerSignInTarget(plugin, server)).toEqual({ key: signInKey("ext-p", "api"), extension: "ext-p", server: "api", name: "api", signIn: { state: "expired" } });
  });
});

describe("signInWaits", () => {
  it("waits where the listing says a run waits, or this window's own sign-in has the daemon's run", () => {
    expect(signInWaits({ state: "signed_out", waiting_run: 3 }, undefined)).toBe(true);
    expect(signInWaits(undefined, run("sign_in", 3))).toBe(true);
  });

  it("does not wait before the daemon named the run, for a sign-out, or with nothing", () => {
    expect(signInWaits(undefined, run("sign_in"))).toBe(false);
    expect(signInWaits(undefined, run("sign_out", 3))).toBe(false);
    expect(signInWaits({ state: "signed_out" }, undefined)).toBe(false);
    expect(signInWaits(undefined, undefined)).toBe(false);
  });
});

describe("signInStateOf", () => {
  it("is the state the daemon lists, and signed out for none or one this build does not know", () => {
    expect(signInStateOf({ state: "signed_in" })).toBe("signed_in");
    expect(signInStateOf({ state: "expired" })).toBe("expired");
    expect(signInStateOf({ state: "signed_out" })).toBe("signed_out");
    expect(signInStateOf({ state: "suspended" as never })).toBe("signed_out");
    expect(signInStateOf(undefined)).toBe("signed_out");
  });
});

describe("signsInWithOAuth", () => {
  const connector = (server: ExtensionPackage["connector"]) => ({ connector: server }) as ExtensionPackage;
  it("is true only for a remote connector with OAuth", () => {
    expect(signsInWithOAuth(connector({ type: "remote", url: "https://a.example.com", transport: "streamable_http", headers: {}, oauth: {} }))).toBe(true);
    expect(signsInWithOAuth(connector({ type: "remote", url: "https://a.example.com", transport: "streamable_http", headers: {} }))).toBe(false);
    expect(signsInWithOAuth(connector({ type: "local", command: "x", args: [], env: {} }))).toBe(false);
    expect(signsInWithOAuth(connector(undefined))).toBe(false);
  });
});
