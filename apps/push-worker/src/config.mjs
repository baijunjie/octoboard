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
  const daemonKeys = need("DAEMON_KEYS", (value) => typeof value === "string"
    && value.split(/\s+/).filter(Boolean).every((key) => fromBase64Url(key, 32)));
  const config = { mode: requested, origin };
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
  config.daemons = new Set(daemonKeys.split(/\s+/).filter(Boolean));
  return config;
}
