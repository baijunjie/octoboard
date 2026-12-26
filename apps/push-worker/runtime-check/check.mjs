// Runs inside workerd (`run.mjs`). What only the real runtime can show: that the modules load, that Web Crypto, RPC, the
// SQLite storage and alarms behave as the service expects, and that concurrent requests are kept apart. Lifetimes are
// left to the Node tests, which can move the clock.
import worker, { PushStateObject } from "../src/index.mjs";
import { fromBase64Url, toBase64Url, utf8 } from "../src/encoding.mjs";
import { signedBytes } from "../src/request.mjs";

/** The shipped object with a view of what it stores, and a way to be thrown out of memory. */
export class ProbedState extends PushStateObject {
  #alarms = 0;
  #stats = { statements: 0, writes: 0, rows: 0 };

  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    const exec = sql.exec.bind(sql);
    sql.exec = (...args) => {
      const cursor = exec(...args);
      this.#stats.statements++;
      if (cursor.rowsWritten) this.#stats.writes++;
      this.#stats.rows += cursor.rowsWritten;
      return cursor;
    };
  }

  stats() { return this.#stats; }

  async alarm() {
    await super.alarm();
    this.#alarms += 1;
  }

  async probe() {
    const tables = ["bindings", "occurrences", "nonces", "counters", "provider", "daily"];
    const rows = Object.fromEntries(tables.map((table) => [table, this.ctx.storage.sql.exec(`SELECT * FROM ${table}`).toArray()]));
    return { rows, alarm: await this.ctx.storage.getAlarm(), alarms: this.#alarms };
  }

  // Must not run the product's hourly alarm an hour from now: only its time changes.
  alarmSoon() { return this.ctx.storage.setAlarm(Date.now() + 50); }
  evict() { this.ctx.abort("evicted by the check"); }
}

const TOPIC = "dev.example.octoboard";
const TOKEN = "a1".repeat(32);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function same(actual, expected, message) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}
async function until(condition, message) {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await condition()) return;
    await scheduler.wait(25);
  }
  throw new Error(`timed out: ${message}`);
}

async function createSigner() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  return { key: toBase64Url(await crypto.subtle.exportKey("raw", publicKey)), privateKey };
}

const now = () => Math.floor(Date.now() / 1000);
const nonce = () => toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

const CHECKS = {
  async "the disabled deployment reaches neither storage nor APNs"({ env, daemon, call, state, alerts }) {
    const before = JSON.stringify((await state().probe()).rows);
    const body = await call.sign(daemon, "/v1/pair", { installation: daemon.key, topic: TOPIC, environment: "sandbox" });
    const response = await worker.fetch(new Request(env.PUSH_ORIGIN + "/v1/pair", body), { ...env, PUSH_MODE: "off" });
    same(response.status, 503, "disabled status");
    same(await response.json(), { error: "disabled" }, "disabled answer");
    same((await alerts()).length, 0, "outbound requests");
    same(JSON.stringify((await state().probe()).rows), before, "stored rows");
  },


  async "open enrollment and daily budgets"({ env, call, state }) {
    const daemon = await createSigner();
    const send = (binding, occurrence) => call(daemon, "/v1/send", { binding, occurrence, kind: "waiting", expires_at: now() + 600 });
    const phone = await createSigner();
    let before = await state().stats();
    async function record(label) {
      const after = await state().stats();
      console.log(label, JSON.stringify(Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]))));
      before = after;
    }
    const { binding } = await call(daemon, "/v1/pair", { installation: phone.key, topic: TOPIC, environment: "sandbox" });
    assert(binding, "open pairing");
    await record("pair");
    same((await call(phone, "/v1/enroll", { binding, device_token: "d4".repeat(32) })).generation, 1, "enroll");
    await record("enroll");
    same((await call(daemon, "/v1/status", { binding })).state, "active", "status");
    await record("status");
    for (let i = 1; i <= Number(env.CHECK_COUNT); i++) {
      same((await send(binding, crypto.randomUUID())).result, "accepted", "submission");
      if (i <= 2) await record("send " + i);
    }
    if (env.CHECK_COUNT === "100") {
      await record("next 98 sends");
      same((await send(binding, crypto.randomUUID())).error, "daily_limit", "over budget");
      await record("denied");
      const { daily } = (await state().probe()).rows;
      same(daily.map(({ settled }) => settled), [100, 100, 100], "daemon, installation and token counts");
    }
  },

  async "Ed25519 requests, AES-GCM tokens and the SQLite state work over RPC"({ call, daemon, state, enrolled }) {
    const { binding, phone } = await enrolled();
    same((({ status, state: name, generation }) => [status, name, generation])(await call(phone, "/v1/status", { binding })), [200, "active", 1], "status");
    same(await call(await createSigner(), "/v1/status", { binding }), { status: 404, error: "unknown_binding" }, "a stranger");
    const stored = JSON.stringify((await state().probe()).rows);
    assert(stored.includes(binding) && !stored.includes(TOKEN), "the store holds a readable device token");
    const init = await call.sign(daemon, "/v1/status", { binding });
    same((await call.raw("/v1/status", init)).status, 200, "first use");
    same(await call.raw("/v1/status", init), { status: 409, error: "replayed" }, "second use");
    init.body = init.body.replace(binding, "x".repeat(binding.length));
    same(await call.raw("/v1/status", init), { status: 401, error: "unauthorized" }, "altered body");
  },

  async "an alert carries what the contract says under an ES256 token that verifies"({ env, send, alerts, enrolled }) {
    const { binding } = await enrolled();
    const before = (await alerts()).length;
    const occurrence = crypto.randomUUID();
    same(await send(binding, occurrence), { status: 200, result: "accepted" }, "send");
    const [{ url, headers, body }, ...rest] = (await alerts()).slice(before);
    same(rest.length, 0, "further requests");
    same(url, `https://api.sandbox.push.apple.com/3/device/${TOKEN}`, "destination");
    same([headers["apns-topic"], headers["apns-push-type"], headers["apns-collapse-id"]], [TOPIC, "alert", occurrence], "headers");
    same(JSON.parse(body), { aps: { alert: { "loc-key": "remote_notification.waiting" }, sound: "default" }, octoboard: { v: 1, binding, occurrence, kind: "waiting" } }, "payload");
    const [head, claims, signature] = headers.authorization.replace("bearer ", "").split(".");
    const key = await crypto.subtle.importKey("raw", fromBase64Url(env.APNS_PUBLIC_KEY, 65), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    assert(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromBase64Url(signature, 64), utf8(`${head}.${claims}`)), "the provider token does not verify");
  },

  async "concurrent requests for one occurrence submit once"({ send, alerts, script, enrolled }) {
    const { binding } = await enrolled();
    const before = (await alerts()).length;
    await script({ delay: 300 });
    const occurrence = crypto.randomUUID();
    const answers = await Promise.all(Array.from({ length: 8 }, () => send(binding, occurrence)));
    same((await alerts()).length - before, 1, "submissions");
    same(answers.map(({ result }) => result).sort(), ["accepted", ...Array(7).fill("unknown")], "answers");
  },

  async "enrolling and refreshing at once agree on one generation"({ call, enrolled }) {
    const { binding, phone } = await enrolled();
    const refreshed = await Promise.all(["b2", "c3"].map((byte) => call(phone, "/v1/refresh", { binding, generation: 1, device_token: byte.repeat(32) })));
    same(refreshed.map(({ status }) => status).sort(), [200, 409], "answers");
    same((await call(phone, "/v1/status", { binding })).generation, 2, "generation");
  },

  async "state and the provider token outlive the object"({ send, alerts, state, enrolled }) {
    const { binding } = await enrolled();
    const occurrence = crypto.randomUUID();
    await send(binding, occurrence);
    await state().evict().catch(() => {});
    const before = (await alerts()).length;
    same((await send(binding, occurrence)).result, "accepted", "the repeat");
    same((await alerts()).length, before, "submissions after the restart");
    await send(binding, crypto.randomUUID());
    const tokens = (await alerts()).slice(-2).map(({ headers }) => headers.authorization);
    assert(tokens[0] === tokens[1], "the provider token was signed again");
  },

  async "a gateway's answer is unknown, a refusal can be retried"({ send, script, enrolled }) {
    const { binding } = await enrolled();
    await script({ status: 503, fromApns: false });
    same(await send(binding, crypto.randomUUID()), { status: 200, result: "unknown" }, "gateway");
    await script({ status: 503, reason: "ServiceUnavailable" });
    same(await send(binding, crypto.randomUUID()), { status: 200, result: "retry", retry_after: 900 }, "refusal");
  },

  async "a revocation erases the token and stops sending"({ call, send, alerts, state, enrolled }) {
    const { binding, phone } = await enrolled();
    same((await call(phone, "/v1/revoke", { binding })).state, "revoked", "revoke");
    const before = (await alerts()).length;
    same(await send(binding, crypto.randomUUID()), { status: 200, result: "inactive", reason: "revoked" }, "send");
    same((await alerts()).length, before, "submissions");
    const row = (await state().probe()).rows.bindings.find((entry) => entry.binding === binding);
    same([row.token, row.token_digest], [null, null], "stored token");
  },

  async "the purge alarm is set, fires and is set again"({ state }) {
    const { alarm } = await state().probe();
    assert(alarm > Date.now() && alarm <= Date.now() + 3600_000, "no purge within the hour");
    await state().alarmSoon();
    await until(async () => (await state().probe()).alarms > 0, "the alarm never fired");
    assert((await state().probe()).alarm > Date.now() + 60_000, "the purge was not set again");
  },
};

export default {
  async test(_controller, env) {

    const daemon = {
      key: env.CHECK_PUBLIC_KEY,
      privateKey: await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(env.DAEMON_PRIVATE_KEY), (char) => char.charCodeAt(0)), "Ed25519", false, ["sign"]),
    };
    const sign = async (signer, path, fields) => {
      const body = JSON.stringify(fields);
      const signed = { origin: env.PUSH_ORIGIN, path, timestamp: String(now()), nonce: nonce() };
      const signature = await crypto.subtle.sign("Ed25519", signer.privateKey, await signedBytes({ ...signed, body: utf8(body) }));
      return { method: "POST", body, headers: { "octoboard-key": signer.key, "octoboard-timestamp": signed.timestamp, "octoboard-nonce": signed.nonce, "octoboard-signature": toBase64Url(signature) } };
    };
    const raw = async (path, init) => {
      const response = await worker.fetch(new Request(`${env.PUSH_ORIGIN}${path}`, init), env);
      return { status: response.status, ...await response.json() };
    };
    const call = Object.assign(async (signer, path, fields) => raw(path, await sign(signer, path, fields)), { sign, raw });
    const tools = {
      env, call, daemon,
      state: () => env.PUSH_STATE.get(env.PUSH_STATE.idFromName("deployment")),
      alerts: async () => (await env.APNS.fetch("https://control.test/")).json(),
      script: async (answer) => { await (await env.APNS.fetch("https://control.test/", { method: "POST", body: JSON.stringify(answer) })).text(); },
      send: (binding, occurrence) => call(daemon, "/v1/send", { binding, occurrence, kind: "waiting", expires_at: now() + 600 }),
      async enrolled() {
        const phone = await createSigner();
        const { binding } = await call(daemon, "/v1/pair", { installation: phone.key, topic: TOPIC, environment: "sandbox" });
        same((await call(phone, "/v1/enroll", { binding, device_token: TOKEN })).generation, 1, "enroll");
        return { binding, phone };
      },
    };
    const failed = [];
    for (const [name, check] of Object.entries(CHECKS)) {
      try {
        await check(tools);
        console.log(`ok   ${name}`);
      } catch (error) {
        failed.push(name);
        console.log(`FAIL ${name}\n     ${error.stack}`);
      }
    }
    const strays = (await tools.alerts()).filter(({ url }) => !url.startsWith("https://api.sandbox.push.apple.com/3/device/"));
    console.log(`${Object.keys(CHECKS).length - failed.length} of ${Object.keys(CHECKS).length} checks passed, ${strays.length} requests to another destination`);
    if (strays.length > 0) failed.push("requests to another destination");
    if (failed.length > 0) throw new Error(`failed: ${failed.join("; ")}`);
  },
};
