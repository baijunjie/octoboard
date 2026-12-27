import { capacity, lease, validDaily } from "../src/budget.mjs";
import { prefixes, upgrade } from "../src/edge.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { validOrigin } from "../src/origin.mjs";
import { requireOff, inventory, requireDeletion, remove, requireTerminal } from "../deployment/operator.mjs";
import { check } from "../deployment/check.mjs";

test("only canonical DNS WSS origins can be pinned", () => {
  for (const host of ["a.example", "xn--bcher-kva.example:8443"]) assert.ok(validOrigin("wss://" + host));
  for (const host of ["127.0.0.1", "0x7f.1", "[::1]", "a.example:443", "a.example:0443", "a.example:65536", "a.example/", "a.example?", "x@a.example", "a.example#z", "A.example", "-a.example", "a.example.", "a.%65xample", "a".repeat(64) + ".example"]) {
    assert.equal(validOrigin("wss://" + host), false, host);
  }
  assert.equal(validOrigin("ws://a.example"), false);
});

test("private TLS failure and redirects stop after one pinned request", async () => {
  for (const result of [301, 307, 308, "invalid certificate"]) {
    const calls = [];
    await assert.rejects(check("wss://private.example:8443", "on", async (url) => {
      calls.push(url);
      if (typeof result === "string") throw new Error(result);
      return { status: result, location: "https://direct.octoboard.dev/v1" };
    }), /Unexpected Direct response|invalid certificate/);
    assert.deepEqual(calls, ["https://private.example:8443/v1"]);
  }
});

test("Direct accepts only public settings and keeps operator controls outside Git", async () => {
  const settings = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  assert.ok(isDeepStrictEqual(settings, {
    name: "octoboard-direct", main: "src/index.mjs", compatibility_date: "2026-09-21",
    keep_vars: true, workers_dev: false, preview_urls: false, observability: { enabled: false },
    durable_objects: { bindings: [{ name: "DIRECT", class_name: "Rendezvous" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["Rendezvous"] }],
    ratelimits: [
      { name: "BURST", namespace_id: "27001", simple: { limit: 5, period: 10 } },
      { name: "MINUTE", namespace_id: "27002", simple: { limit: 30, period: 60 } },
      { name: "WIDE", namespace_id: "27003", simple: { limit: 180, period: 60 } },
    ],
    vars: { DIRECT_ORIGIN: "wss://direct.octoboard.dev", DIRECT_DAILY: "4500" },
  }), "Unexpected Direct deployment settings");
  const result = await upgrade(new Request("https://direct.octoboard.dev/v1"), {
    ...settings.vars, DIRECT_RATE_KEY: "a".repeat(64),
  }, Date.now());
  assert.equal(result.status, 503);
  assert.equal((await result.json()).error, "disabled");
});

test("namespace and Worker absence each require complete successful inventories", async () => {
  const calls = [];
  const result = await inventory(async (path) => {
    calls.push(path);
    if (path.startsWith("scripts")) throw new Error("unavailable");
    const page = Number(path.split("=")[1]);
    const row = page === 1 ? { id: "another" } : { id: "saved", script: "octoboard-direct", class: "Rendezvous" };
    return { success: true, result: [row], result_info: { page, total_count: 2 } };
  }, "saved");
  assert.equal(calls.length, 3);
  assert.deepEqual(result, { worker: "unknown", namespace: "present" });
});

test("partial CLI failure always rechecks both resources and never retries deletion", async () => {
  for (const left of ["worker", "namespace", "neither"]) {
    let checks = 0;
    let runs = 0;
    await assert.rejects(remove(() => { runs++; return false; }, () => {
      if (++checks === 1) return { worker: "present", namespace: "present" };
      return { worker: left === "worker" ? "present" : "absent", namespace: left === "namespace" ? "present" : "absent" };
    }), left === "neither" ? /CLI failed/ : /Stop and inspect/);
    assert.equal(checks, 2);
    assert.equal(runs, 1);
  }
});

test("a live Worker and a missing namespace cannot pass a deletion preflight", async () => {
  await assert.rejects(remove(() => assert.fail("unexpected deletion"), async () => ({ worker: "present", namespace: "absent" })), /namespace absent/);
});

test("mutations require two TTYs", async () => {
  const tty = { isTTY: true };
  assert.throws(() => requireTerminal({}, tty), /terminal/);
  assert.throws(() => requireTerminal(tty, {}), /terminal/);
});

test("recover namespace ID without a local record and require live settings with a pinned origin for deletion", async () => {
  const result = await inventory(async (path) => ({
    success: true, result_info: { page: 1, total_count: 1 },
    result: path.startsWith("scripts") ? [{ id: "octoboard-direct" }] : [{ id: "found", script: "octoboard-direct", class: "Rendezvous" }],
  }));
  assert.deepEqual(result, { worker: "present", namespace: "present", ids: ["found"] });
  const origin = "wss://private.example";
  const resources = { bindings: [
    { type: "plain_text", name: "DIRECT_MODE", text: "on" },
    { type: "plain_text", name: "DIRECT_ORIGIN", text: origin },
  ] };
  assert.throws(() => requireOff(resources, origin), /Unverified/);
  assert.throws(() => requireOff({ bindings: resources.bindings.slice(1) }, origin), /Unverified/);
  resources.bindings[0].text = "off";
  requireOff(resources, origin);
  assert.throws(() => requireOff(resources, "wss://other.example"), /Unverified/);
});

test("a protection outage never passes the operator off probe", async () => {
  await assert.rejects(check("wss://private.example", "off", async () => ({ status: 429, error: "limited", retry: 90 })), /90 seconds/);
});

test("reserve global and per-prefix sockets for clients and shorten leases under pressure", () => {
  assert.ok(capacity("computer", 3583, 47));
  for (const [all, local] of [[3584, 0], [48, 48]]) {
    assert.ok(!capacity("computer", all, local));
    assert.ok(capacity("client", all, local));
  }
  assert.ok(!capacity("client", 4096, 0));
  assert.ok(!capacity("client", 64, 64));
  assert.equal(lease("reconnect", 3072), 3600000);
  assert.equal(lease("pair", 3072), 120000);
  assert.ok(validDaily("4500"));
  assert.ok(!validDaily("4501"));
  assert.deepEqual(prefixes("2001:db8:abcd:4::1"), ["2001:db8:abcd:4", "2001:db8:abcd"]);
});

test("a saturated failure pool still passes the online probe", async () => {
  await check("wss://private.example", "on", async () => ({ status: 409, error: "offline", retry: 61 }));
});

test("the operator only accepts the two guarded deletion actions as mutations", () => {
  const settings = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  for (const action of ["delete", "delete-offline"]) requireDeletion(action, settings);
  for (const action of ["create", "on", "off", "deploy", "rollback", "secret"]) assert.throws(() => requireDeletion(action, settings));
  for (const extra of [{ name: "another" }, { account_id: "another" }]) {
    assert.throws(() => requireDeletion("delete", { ...settings, ...extra }));
  }
});

test("the build root contains exactly one Wrangler configuration", () => {
  const files = readdirSync(new URL("../", import.meta.url));
  assert.deepEqual(files.filter((file) => /^wrangler(?:\..+)?\.(jsonc?|toml)$/i.test(file)), ["wrangler.jsonc"]);
});
