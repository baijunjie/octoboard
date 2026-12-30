import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { env } from "node:process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { packageService } from "../scripts/package.mjs";

function output(t) {
  const directory = mkdtempSync(join(tmpdir(), "octoboard-worker-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("Direct, Push and MCP relay each package independently with a single bundle for both targets", async (t) => {
  const root = output(t);
  t.mock.method(globalThis, "fetch", () => assert.fail("packaging JavaScript must run offline"));
  const directories = await Promise.all(["direct", "push", "relay"].map((service) => packageService(service, root)));
  assert.equal(new Set(directories).size, 3);
  const build = (directory) => {
    const wrangler = JSON.parse(readFileSync(join(directory, "wrangler.jsonc"), "utf8"));
    const vps = readFileSync(join(directory, "service.capnp"), "utf8");
    const bundle = readFileSync(join(directory, wrangler.main), "utf8");
    assert.equal(wrangler.no_bundle, true);
    const entry = readFileSync(join(directory, "entry.mjs"), "utf8");
    assert.ok(entry.includes(JSON.stringify("./" + wrangler.main)));
    assert.ok(vps.includes("embed " + JSON.stringify(wrangler.main)));
    assert.ok(vps.includes("compatibilityDate=" + JSON.stringify(wrangler.compatibility_date)));
    for (const { name, class_name } of wrangler.durable_objects.bindings) {
      assert.ok(vps.includes("(name=" + JSON.stringify(name) + ", durableObjectNamespace=" + JSON.stringify(class_name) + ")"));
      assert.ok(vps.includes("uniqueKey=" + JSON.stringify(wrangler.name + "-" + class_name) + ", enableSql=true"));
    }
    return { wrangler, vps, bundle };
  };
  const [direct, push, relay] = directories.map(build);
  assert.equal(new Set([direct, push, relay].map(({ wrangler }) => wrangler.name)).size, 3);
  assert.equal(new Set([direct, push, relay].map(({ bundle }) => bundle)).size, 3);
  assert.doesNotMatch(direct.vps, /PushStateObject|APNS_KEY|RELAY_MODE/);
  assert.doesNotMatch(push.vps, /Rendezvous|DIRECT_RATE_KEY|RELAY_MODE/);
  assert.doesNotMatch(relay.vps, /PushStateObject|APNS_KEY|Rendezvous|DIRECT_RATE_KEY/);
  assert.equal(Object.hasOwn(relay.wrangler.vars, "COMPAT_DEVICES"), false);
  assert.doesNotMatch(relay.vps, /COMPAT_DEVICES|enable_request_signal/);
  assert.ok(!(relay.wrangler.compatibility_flags ?? []).includes("enable_request_signal"));
  for (const name of ["RELAY_MODE", "AUTHORITY_KEY", "INGRESS_KEY", "TRANSFER_SITE", "TRANSFER_KEY"]) {
    assert.ok(relay.vps.includes('(name="' + name + '", fromEnvironment="' + name + '")'));
    assert.ok(!Object.hasOwn(relay.wrangler.vars ?? {}, name), name);
  }
});

test("a disposable runtime credential supplied by the packager's environment is absent from every artifact", async (t) => {
  const key = "throwaway-test-value";
  const previous = env.PROBE_KEY;
  t.after(() => {
    if (previous === undefined) delete env.PROBE_KEY;
    else env.PROBE_KEY = previous;
  });
  env.PROBE_KEY = key;
  const directory = await packageService("fixture", output(t));
  assert.match(readFileSync(join(directory, "service.capnp"), "utf8"), /name="PROBE_KEY", fromEnvironment="PROBE_KEY"/);
  for (const name of readdirSync(directory)) {
    assert.ok(!readFileSync(join(directory, name)).includes(Buffer.from(key)), name);
  }
});

test("the packaging API rejects an unregistered service without creating output", async (t) => {
  const root = output(t);
  await assert.rejects(packageService("unknown-service", root), /registered service/i);
  assert.deepEqual(readdirSync(root), []);
});

const publicRelay = {
  RELAY_ORIGIN: "wss://relay.example.test:8443",
  RELAY_ZONE: "devices.example.test",
};

test("custom relay settings reach both targets without adding runtime credentials to the artifacts", async (t) => {
  const key = "disposable-authority-key";
  const root = output(t);
  const directory = await packageService("relay", root, undefined, {
    ...publicRelay,
    AUTHORITY_KEY: key,
    RELAY_MODE: "on",
  });
  const { vars } = JSON.parse(readFileSync(join(directory, "wrangler.jsonc"), "utf8"));
  const vps = readFileSync(join(directory, "service.capnp"), "utf8");
  for (const [name, value] of Object.entries(publicRelay)) {
    assert.equal(vars[name], value);
    assert.ok(vps.includes('(name="' + name + '", text="' + value + '")'));
  }
  assert.equal(vars.RELAY_MODE, undefined);
  assert.ok(vps.includes('(name="RELAY_MODE", fromEnvironment="RELAY_MODE")'));
  for (const name of readdirSync(directory)) {
    assert.ok(!readFileSync(join(directory, name)).includes(Buffer.from(key)), name);
  }
});

test("invalid or misapplied public relay settings do not produce a package", async (t) => {
  const root = output(t);
  for (const [service, settings, error] of [
    ["relay", { ...publicRelay, RELAY_ORIGIN: "https://relay.example.test" }, /Invalid public relay origin or zone/],
    ["relay", { ...publicRelay, RELAY_ZONE: "*.example.test" }, /Invalid public relay origin or zone/],
    ["direct", publicRelay, /Relay settings require the relay service/],
  ]) {
    await assert.rejects(packageService(service, root, undefined, settings), error);
  }
  assert.deepEqual(readdirSync(root), []);
});
