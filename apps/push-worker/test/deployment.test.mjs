import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { check } from "../deployment/check.mjs";
import { isDeepStrictEqual } from "node:util";
import { createDeployment, ORIGIN } from "./support.mjs";

afterEach(() => mock.timers.reset());
test("only public push settings and the existing SQLite migration are committed", () => {
  const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  // Never include the actual configuration in a failed assertion.
  assert.ok(isDeepStrictEqual(config, {
    name: "octoboard-push", main: "src/index.mjs", compatibility_date: "2026-09-21",
    keep_vars: true, workers_dev: false, preview_urls: false, observability: { enabled: false },
    durable_objects: { bindings: [{ name: "PUSH_STATE", class_name: "PushStateObject" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["PushStateObject"] }],
    ratelimits: [{ name: "RATE_LIMITER", namespace_id: "20261", simple: { limit: 60, period: 60 } }],
    vars: {
      DAEMON_ADMISSION: "open", DAEMON_DAILY_SENDS: "100", PHONE_DAILY_SENDS: "100",
      PUSH_ORIGIN: "https://push.octoboard.dev", APNS_ENVIRONMENT: "production", APNS_TOPIC: "dev.octoboard.ios",
    },
  }), "Unexpected push deployment settings");
});

for (const mode of ["off", "drain", "on"]) {
  test(`the ${mode} check never enrolls or sends and cleans up its grant`, async () => {
    const d = await createDeployment({ env: { PUSH_MODE: mode, DAEMON_ADMISSION: "open", DAEMON_KEYS: undefined } });
    const paths = [];
    await check(d.env, mode, async (url, init) => {
      assert.equal(init.redirect, "error");
      assert.equal(new URL(url).origin, ORIGIN);
      const path = new URL(url).pathname;
      paths.push(path);
      const { status, ...body } = await d.request(path, init);
      return Response.json(body, { status });
    });
    assert.deepEqual(paths, mode === "on" ? ["/v1/pair", "/v1/status", "/v1/revoke"] : ["/v1/pair", "/v1/status"]);
    assert.equal(d.alerts.length, 0);
    assert.equal(d.storage.db.prepare("SELECT COUNT(*) AS n FROM bindings WHERE state <> 'revoked'").get().n, 0);
  });
}

test("a failed status check still revokes the pending grant", async () => {
  const d = await createDeployment({ env: { DAEMON_ADMISSION: "open", DAEMON_KEYS: undefined } });
  await assert.rejects(check(d.env, "on", async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/v1/status") throw new Error("lost status");
    const { status, ...body } = await d.request(path, init);
    return Response.json(body, { status });
  }), /lost status/);
  assert.equal(d.storage.db.prepare("SELECT state FROM bindings").get().state, "revoked");
  assert.equal(d.alerts.length, 0);
});

test("the build root contains exactly one Wrangler configuration", () => {
  const files = readdirSync(new URL("../", import.meta.url));
  assert.deepEqual(files.filter((file) => /^wrangler(?:\..+)?\.(jsonc?|toml)$/i.test(file)), ["wrangler.jsonc"]);
});
