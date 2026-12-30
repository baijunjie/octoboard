import { sha256, utf8 } from "./encoding.mjs";
import { submitAlert } from "./apns.mjs";
import { openToken, sealToken } from "./device-token.mjs";
import { parseFields } from "./fields.mjs";
import { authenticate } from "./request.mjs";

const STATUS = {
  malformed: 400, unauthorized: 401, stale_timestamp: 401, daemon_not_authorized: 403, installation_blocked: 403, unknown_binding: 404, method_not_allowed: 405,
  replayed: 409, stale_generation: 409, already_enrolled: 409, revoked: 410, expired: 410, too_large: 413, wrong_topic: 422, wrong_environment: 422,
  daily_limit: 429, rate_limited: 429, disabled: 503, unavailable: 503,
};

const answer = (body) => Response.json(body, { status: body.error ? STATUS[body.error] : 200 });

/**
 * Each operation: its body's fields, whether it still runs while the deployment drains, a coarse limit of its own where
 * it must not share one, and its work.
 */
const OPERATIONS = {
  "/v1/pair": {
    fields: ["installation", "topic", "environment"],
    ownLimit: "pair",
    async run({ config, state, signer, fields, address, now }) {
      if (fields.topic !== config.apns.topic) return { error: "wrong_topic" };
      if (fields.environment !== config.apns.environment) return { error: "wrong_environment" };
      // The store needs equality within the day only. Do not persist the source address.
      const source = await sha256(utf8(`pair-ip-v1\n${config.tokenKey}\n${Math.floor(now() / 86400000)}\n${address}`));
      return state.pair(signer, { installation: fields.installation, source });
    },
  },
  "/v1/enroll": {
    ownLimit: "enroll",
    fields: ["binding", "device_token"],
    run: async ({ config, state, signer, fields: { device_token: token, ...fields } }) => state.enroll(signer, fields, await sealToken(config.tokenKey, fields.binding, token)),
  },
  "/v1/refresh": {
    fields: ["binding", "generation", "device_token"],
    run: async ({ config, state, signer, fields: { device_token: token, ...fields } }) => state.refresh(signer, fields, await sealToken(config.tokenKey, fields.binding, token)),
  },
  "/v1/send": { fields: ["binding", "occurrence", "kind", "expires_at"], run: ({ state, signer, fields }) => state.deliver(signer, fields) },
  "/v1/revoke": { fields: ["binding"], whileDraining: true, ownLimit: "revoke", run: ({ state, signer, fields }) => state.revoke(signer, fields) },
  "/v1/status": { fields: ["binding"], whileDraining: true, run: ({ state, signer, fields }) => state.status(signer, fields) },
};

export async function send({ config, state, signer, fields, fetch }) {
  const { submit, ...decided } = await state.claim(signer, fields);
  if (!submit) return decided;
  const { token, providerToken, ...claim } = submit;
  let outcome;
  try {
    outcome = await submitAlert({ fetch, apns: config.apns, providerToken, deviceToken: await openToken(config.tokenKey, fields.binding, token), event: fields });
  } catch {
    // Only opening the stored token can throw: it was sealed under another key, and the phone has to send it again.
    outcome = { outcome: "token_invalid" };
  }
  try {
    return await state.settle(claim, outcome);
  } catch {
    // The claim stays, so the occurrence can never be submitted again: the daemon must not be told to retry it.
    return { result: outcome.outcome === "accepted" ? "accepted" : "unknown" };
  }
}

/**
 * Answers one request. `config` comes from `readConfig`, `state` has the operations of `PushState`, `now` gives
 * milliseconds. Anything that fails on the way to a decision is `unavailable`: nothing is allowed by default.
 */
export async function handle(request, { config, state, rateLimiter, now }) {
  const { pathname: path } = new URL(request.url);
  const operation = Object.hasOwn(OPERATIONS, path) ? OPERATIONS[path] : undefined;
  if (config.mode === "off" || (config.mode === "drain" && !operation?.whileDraining)) return answer({ error: "disabled" });
  if (!operation) return new Response(null, { status: 404 });
  if (request.method !== "POST") return answer({ error: "method_not_allowed" });
  try {
    // Before anything costly. The binding counts per location and roughly; the exact budgets are the state's.
    const address = request.headers.get("cf-connecting-ip") ?? "";
    const { success } = await rateLimiter.limit({ key: `${operation.ownLimit ?? "any"} ${address}` });
    if (!success) return answer({ error: "rate_limited", retry_after: 60 });
    const { error, signer, body } = await authenticate(request, { origin: config.origin, path, now: Math.floor(now() / 1000) });
    if (error) return answer({ error });
    if (operation.ownLimit === "pair" && !config.registration) return answer({ error: "rate_limited", retry_after: 3600 });
    const fields = parseFields(body, operation.fields);
    if (!fields) return answer({ error: "malformed" });
    return answer(await operation.run({ config, state, signer, fields, address, now }));
  } catch {
    // The failure's own text could quote what was being handled, so it goes nowhere.
    return answer({ error: "unavailable" });
  }
}
