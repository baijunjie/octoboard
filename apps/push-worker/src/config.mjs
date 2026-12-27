import { DAEMON_SENDS, PHONE_SENDS } from "./limits.mjs";
import { fromBase64Url } from "./encoding.mjs";

export const APNS_HOSTS = { sandbox: "https://api.sandbox.push.apple.com", production: "https://api.push.apple.com" };

const isOrigin = (text) => {
  try {
    const url = new URL(text);
    return url.protocol === "https:" && url.origin === text;
  } catch {
    return false;
  }
};

/**
 * Reads the deployment's configuration. `mode` is `off` unless everything the requested mode needs is present and well
 * formed; `problems` then names the settings at fault, never their values.
 *
 * `drain` keeps only revoking and asking for a status, and needs nothing of Apple's, so a deployment whose key was
 * withdrawn can still confirm revocations.
 */
export function readConfig(env) {
  const requested = env.PUSH_MODE;
  if (requested !== "on" && requested !== "drain") return { mode: "off", problems: [] };

  const problems = [];
  const need = (name, valid) => {
    if (!valid(env[name])) problems.push(name);
    return env[name];
  };
  const matches = (pattern) => (value) => typeof value === "string" && pattern.test(value);

  const origin = need("PUSH_ORIGIN", (value) => typeof value === "string" && isOrigin(value));
  need("PUSH_STATE", (value) => typeof value?.idFromName === "function");
  need("RATE_LIMITER", (value) => typeof value?.limit === "function");
  const admission = need("DAEMON_ADMISSION", matches(/^(open|allowlist)$/));
  const keys = (value) => typeof value === "string" && value.split(/\s+/).filter(Boolean).every((key) => fromBase64Url(key, 32));
  if (admission === "allowlist") need("DAEMON_KEYS", keys);
  if (admission === "open" && env.DAEMON_KEYS) problems.push("DAEMON_KEYS");
  const blocked = typeof env.BLOCKED_KEYS === "string" ? env.BLOCKED_KEYS.trim() : undefined;
  if (blocked !== "none" && !keys(blocked)) problems.push("BLOCKED_KEYS");
  need("REGISTRATION", matches(/^(on|off)$/));
  const config = { mode: requested, origin, registration: env.REGISTRATION === "on" };
  const daily = (name, base) => {
    if (env[name] === undefined) return base;
    return { ...base, max: Number(need(name, matches(/^[1-9][0-9]{0,5}$/))) };
  };
  config.daily = { daemon: daily("DAEMON_DAILY_SENDS", DAEMON_SENDS), phone: daily("PHONE_DAILY_SENDS", PHONE_SENDS) };
  if (requested === "on") {
    config.apns = {
      environment: need("APNS_ENVIRONMENT", (value) => typeof value === "string" && Object.hasOwn(APNS_HOSTS, value)),
      topic: need("APNS_TOPIC", matches(/^[A-Za-z0-9.-]{1,155}$/)),
      teamId: need("APNS_TEAM_ID", matches(/^[A-Z0-9]{10}$/)),
      keyId: need("APNS_KEY_ID", matches(/^[A-Z0-9]{10}$/)),
      key: need("APNS_KEY", matches(/^\s*-----BEGIN PRIVATE KEY-----[A-Za-z0-9+/=\s]+-----END PRIVATE KEY-----\s*$/)),
    };
    config.tokenKey = need("TOKEN_KEY", (value) => fromBase64Url(value, 32) !== null);
  }
  if (problems.length > 0) return { mode: "off", problems };
  config.daemons = admission === "open" ? null : new Set(env.DAEMON_KEYS.split(/\s+/).filter(Boolean));
  config.blocked = new Set(blocked === "none" ? [] : blocked.split(/\s+/).filter(Boolean));
  return config;
}
