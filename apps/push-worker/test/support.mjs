// A stand-in for the Workers runtime, for tests only: an in-memory SQLite database behind the storage calls the service
// makes, a clock the test moves, and a scripted APNs. It proves the service's own logic and nothing about Cloudflare or
// Apple. Keys are made for each run and identifiers are synthetic.
import { Buffer } from "node:buffer";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import { deserialize, serialize } from "node:v8";
import { signedBytes } from "../src/request.mjs";
import { toBase64Url, utf8 } from "../src/encoding.mjs";

const RUNTIME = `data:text/javascript,${encodeURIComponent("export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }")}`;
registerHooks({ resolve: (specifier, context, next) => specifier === "cloudflare:workers" ? { url: RUNTIME, shortCircuit: true } : next(specifier, context) });
export const { default: shippedWorker, createWorker, PushStateObject } = await import("../src/index.mjs");

export const ORIGIN = "https://push.example.test";
export const TOPIC = "dev.example.octoboard";
export const START = Date.UTC(2027, 0, 15, 8);
export const seconds = () => Math.floor(Date.now() / 1000);

export async function createSigner() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  return { key: toBase64Url(await crypto.subtle.exportKey("raw", publicKey)), privateKey };
}

export async function createAppleKey() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
  return { publicKey, pem: `-----BEGIN PRIVATE KEY-----\n${der.replace(/(.{64})/g, "$1\n")}\n-----END PRIVATE KEY-----\n` };
}

export async function signedRequest(signer, path, fields, { nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16))), timestamp = seconds(), origin = ORIGIN, body = JSON.stringify(fields) } = {}) {
  const signature = await crypto.subtle.sign("Ed25519", signer.privateKey, await signedBytes({ origin, path, timestamp: String(timestamp), nonce, body: utf8(body) }));
  return {
    method: "POST", body,
    headers: { "octoboard-key": signer.key, "octoboard-timestamp": String(timestamp), "octoboard-nonce": nonce, "octoboard-signature": toBase64Url(signature) },
  };
}

/** The storage of one object. `fail` makes every later call throw, as a store that went away. */
export function createStorage() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE test_kv (key TEXT PRIMARY KEY, value BLOB NOT NULL)");
  let alarm = null;
  const storage = {
    db,
    fail: false,
    sql: {
      exec(query, ...values) {
        if (storage.fail) throw new Error("storage unavailable");
        if (values.length === 0 && query.trim().includes(";\n")) {
          db.exec(query);
          return { toArray: () => [] };
        }
        const rows = db.prepare(query).all(...values);
        return { toArray: () => rows.map((row) => ({ ...row })) };
      },
    },
    kv: {
      get(key) {
        if (storage.fail) throw new Error("storage unavailable");
        const row = db.prepare("SELECT value FROM test_kv WHERE key=?").get(key);
        return row && deserialize(row.value);
      },
      put(key, value) {
        if (storage.fail) throw new Error("storage unavailable");
        db.prepare("INSERT OR REPLACE INTO test_kv VALUES (?,?)").run(key, serialize(value));
      },
      delete(key) {
        if (storage.fail) throw new Error("storage unavailable");
        return db.prepare("DELETE FROM test_kv WHERE key=?").run(key).changes !== 0;
      },
    },
    transactionSync(callback) {
      if (storage.fail) throw new Error("storage unavailable");
      db.exec("BEGIN");
      try {
        const result = callback();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    getAlarm: async () => alarm,
    setAlarm: async (time) => { alarm = time; },
    async runAlarm(object) {
      alarm = null;
      await object.alarm();
    },
    dump: () => ["bindings", "occurrences", "nonces", "counters", "daily", "provider"].map((table) => JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())).join("\n"),
    count: (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n,
  };
  return storage;
}

/** What the scripted APNs answers. Written from Apple's documentation, not captured. */
export const apnsAnswer = (status, body) => new Response(body ? JSON.stringify(body) : null, { status, headers: { "apns-id": "00000000-0000-0000-0000-000000000000" } });

export async function createDeployment({ released = true, shipped = false, peer, env: overrides = {} } = {}) {
  if (!peer) mock.timers.enable({ apis: ["Date"], now: START });
  const daemons = peer?.daemons ?? [await createSigner(), await createSigner()];
  const phones = peer?.phones ?? [await createSigner(), await createSigner()];
  const apple = peer?.apple ?? await createAppleKey();
  const storage = createStorage();
  const alerts = [];
  const calls = { state: 0, limiter: 0 };
  let object;
  let barrier = Promise.resolve();
  const deployment = {
    daemons, phones, apple, storage, alerts, calls,
    answers: [],
    env: {
      PUSH_MODE: "on", REGISTRATION: "on", BLOCKED_KEYS: "",
      PUSH_ORIGIN: ORIGIN,
      DAEMON_ADMISSION: "allowlist",
      DAEMON_KEYS: daemons.map(({ key }) => key).join("\n"),
      TOKEN_KEY: peer?.env.TOKEN_KEY ?? toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
      APNS_ENVIRONMENT: "sandbox",
      APNS_TOPIC: TOPIC,
      APNS_TEAM_ID: "FAKETEAM01",
      APNS_KEY_ID: "FAKEKEY001",
      APNS_KEY: apple.pem,
      RATE_LIMITER: { limit: async () => { calls.limiter += 1; return { success: true }; } },
      PUSH_STATE: {
        idFromName: (name) => name,
        // A call over RPC copies its arguments and its result.
        get: () => new Proxy({}, {
          get: (_, method) => async (...args) => {
            // New events wait for the object's current concurrency block. Already running work can settle.
            await barrier;
            calls.state += 1;
            return structuredClone(await object[method](...structuredClone(args)));
          },
        }),
      },
      ...overrides,
    },
    /** Evicts the object, as the platform does between requests: only what is stored survives. */
    restart() {
      barrier = Promise.resolve();
      object = new PushStateObject({
        storage,
        blockConcurrencyWhile(callback) {
          const result = Promise.resolve().then(callback);
          barrier = result.then(() => undefined, () => undefined);
          return result;
        },
      }, deployment.env, deployment.fetch);
    },
    runAlarm: () => storage.runAlarm(object),
    advance: (span) => mock.timers.setTime(Date.now() + span * 1000),
    async fetch(url, init) {
      alerts.push({ url, headers: init.headers, payload: JSON.parse(init.body), redirect: init.redirect });
      const next = deployment.answers.shift() ?? apnsAnswer(200);
      return typeof next === "function" ? next() : next;
    },
    async request(path, init) {
      const response = await worker.fetch(new Request(`${ORIGIN}${path}`, init), deployment.env);
      return { status: response.status, ...JSON.parse(await response.text() || "{}") };
    },
    call: async (signer, path, fields, options) => deployment.request(path, await signedRequest(signer, path, fields, options)),
    async pair(daemon, phone) {
      const { binding } = await deployment.call(daemon, "/v1/pair", { installation: phone.key, topic: TOPIC, environment: "sandbox" });
      return binding;
    },
    async enrolled(daemon, phone, token = TOKEN) {
      const binding = await deployment.pair(daemon, phone);
      await deployment.call(phone, "/v1/enroll", { binding, device_token: token });
      return binding;
    },
    send: (daemon, binding, { occurrence = crypto.randomUUID(), kind = "waiting", expires_at = seconds() + 3600 } = {}, options) => deployment.call(daemon, "/v1/send", { binding, occurrence, kind, expires_at }, options),
  };
  const worker = shipped ? shippedWorker : createWorker({ released, now: () => Date.now() });
  deployment.restart();
  return deployment;
}

export const TOKEN = "a1".repeat(32);
export const OTHER_TOKEN = "b2".repeat(32);
