import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { readFileSync } from "node:fs";
import { check } from "../deployment/check.mjs";
import { upload } from "../deployment/secrets.mjs";
import { createDeployment, ORIGIN } from "./support.mjs";

afterEach(() => mock.timers.reset());
const config = JSON.parse(readFileSync(new URL("../deployment/wrangler.json.example", import.meta.url), "utf8"));

test("the production template ships dark with no account, route, identifiers or keys", () => {
  assert.equal(config.vars.PUSH_MODE, "off");
  assert.equal(config.vars.REGISTRATION, "off");
  assert.equal(config.vars.DAEMON_ADMISSION, "open");
  assert.equal(config.vars.APNS_ENVIRONMENT, "production");
  assert.equal(config.vars.DAEMON_DAILY_SENDS, "100");
  assert.equal(config.vars.PHONE_DAILY_SENDS, "100");
  assert.deepEqual(config.routes, []);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.observability.enabled, false);
  assert.equal(config.account_id, undefined);
  for (const name of ["APNS_TEAM_ID", "APNS_KEY_ID", "APNS_TOPIC", "PUSH_ORIGIN", "DAEMON_KEYS", "TOKEN_KEY", "APNS_KEY"]) assert.ok(!config.vars[name]);
  assert.equal(config.ratelimits[0].name, "RATE_LIMITER");
  assert.equal(config.durable_objects.bindings[0].name, "PUSH_STATE");
  assert.deepEqual(config.migrations[0].new_sqlite_classes, [config.durable_objects.bindings[0].class_name]);
});

test("only validated secrets for a confirmed disabled configuration reach the CLI over stdin", async () => {
  const { env } = await createDeployment();
  const run = mock.fn(() => ({ status: 0 }));
  const { APNS_KEY: key, TOKEN_KEY: token } = env;
  for (const args of [[config, "wrong", key, token], [config, config.name, "bad", token], [config, config.name, key, "bad"],
    [{ ...config, vars: { PUSH_MODE: "on" } }, config.name, key, token]]) {
    assert.throws(() => upload(...args, run));
  }
  assert.equal(run.mock.callCount(), 0);
  upload(config, config.name, key, token, run);
  const [command, args, options] = run.mock.calls[0].arguments;
  assert.equal(command, "wrangler");
  assert.deepEqual(args, ["secret", "bulk", "--config", "wrangler.json"]);
  assert.deepEqual(JSON.parse(options.input), { APNS_KEY: key.trim(), TOKEN_KEY: token });
  assert.throws(() => upload(config, config.name, key, token, () => ({ status: 1 })));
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
