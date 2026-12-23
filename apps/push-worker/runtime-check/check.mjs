// Runs inside workerd (`run.mjs`). What only the real runtime can show: that the modules load, that Web Crypto, RPC, the
// SQLite storage and alarms behave as the service expects, and that concurrent requests are kept apart. Lifetimes are
// left to the Node tests, which can move the clock.
import shipped, { createWorker, PushStateObject } from "../src/index.mjs";
import { fromBase64Url, toBase64Url, utf8 } from "../src/encoding.mjs";
import { signedBytes } from "../src/request.mjs";

/** The shipped object with a view of what it stores, and a way to be thrown out of memory. */
export class ProbedState extends PushStateObject {
  #alarms = 0;

  async alarm() {
    await super.alarm();
    this.#alarms += 1;
  }

  async probe() {
    const tables = ["bindings", "occurrences", "nonces", "counters", "provider"];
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
  async "the shipped entry is off and reaches neither storage nor the outside"({ env, call, daemon, alerts, state }) {
    const before = JSON.stringify((await state().probe()).rows);
    same(await call(daemon, "/v1/pair", { installation: daemon.key, topic: TOPIC, environment: "sandbox" }, { worker: shipped }), { status: 503, error: "disabled" }, "pair");
    same((await alerts()).length, 0, "outbound requests");
    same(JSON.stringify((await state().probe()).rows), before, "stored rows");
    assert(env.PUSH_MODE === "on", "the configuration was not complete");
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
    const worker = createWorker({ released: true, fetch: (...args) => fetch(...args), now: () => Date.now() });
    const daemon = {
      key: env.DAEMON_KEYS,
      privateKey: await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(env.DAEMON_PRIVATE_KEY), (char) => char.charCodeAt(0)), "Ed25519", false, ["sign"]),
    };
    const sign = async (signer, path, fields) => {
      const body = JSON.stringify(fields);
      const signed = { origin: env.PUSH_ORIGIN, path, timestamp: String(now()), nonce: nonce() };
      const signature = await crypto.subtle.sign("Ed25519", signer.privateKey, await signedBytes({ ...signed, body: utf8(body) }));
      return { method: "POST", body, headers: { "octoboard-key": signer.key, "octoboard-timestamp": signed.timestamp, "octoboard-nonce": signed.nonce, "octoboard-signature": toBase64Url(signature) } };
    };
    const raw = async (path, init, target = worker) => {
      const response = await target.fetch(new Request(`${env.PUSH_ORIGIN}${path}`, init), env);
      return { status: response.status, ...await response.json() };
    };
    const call = Object.assign(async (signer, path, fields, options = {}) => raw(path, await sign(signer, path, fields), options.worker), { sign, raw });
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
