import { APNS_HOSTS } from "./config.mjs";
import { sha256, toBase64Url, utf8 } from "./encoding.mjs";
import { APNS_TIMEOUT_MS, HALT_COOLDOWN, RETRY_SERVER_ERROR, RETRY_THROTTLED } from "./limits.mjs";

const ECDSA = { name: "ECDSA", namedCurve: "P-256" };

/** Signs provider tokens. `fingerprint` changes with any setting APNs could have refused. */
export function createProvider({ environment, topic, teamId, keyId, key }) {
  let signer, fingerprint;
  return {
    fingerprint: () => fingerprint ??= sha256(utf8([environment, topic, teamId, keyId, key].join("\n"))),
    async sign(issuedAt) {
      signer ??= await crypto.subtle.importKey("pkcs8", pemBytes(key), ECDSA, false, ["sign"]);
      const part = (value) => toBase64Url(utf8(JSON.stringify(value)));
      const input = `${part({ alg: "ES256", kid: keyId })}.${part({ iss: teamId, iat: issuedAt })}`;
      // Web Crypto returns the raw 64-byte form a JWT takes.
      return `${input}.${toBase64Url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer, utf8(input)))}`;
    },
  };
}

const pemBytes = (pem) => Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")), (char) => char.charCodeAt(0));

/** The alert names only its kind; the app holds the words. */
export const alertPayload = ({ binding, occurrence, kind }) => ({
  aps: { alert: { "loc-key": `remote_notification.${kind}` }, sound: "default" },
  octoboard: { v: 1, binding, occurrence, kind },
});

/** Submits one alert and says what is known of it. Never throws and never submits twice. */
export async function submitAlert({ fetch, apns, providerToken, deviceToken, event }) {
  let response;
  let reason;
  let invalidSince;
  try {
    response = await fetch(`${APNS_HOSTS[apns.environment]}/3/device/${deviceToken}`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(APNS_TIMEOUT_MS),
      headers: {
        "authorization": `bearer ${providerToken}`,
        "apns-topic": apns.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(event.expires_at),
        "apns-collapse-id": event.occurrence,
      },
      body: JSON.stringify(alertPayload(event)),
    });
    const text = await response.text();
    if (text) ({ reason, timestamp: invalidSince } = JSON.parse(text));
  } catch {
    // No answer, or one cut short or not in APNs' form: what the status line alone says still counts below.
    if (!response) return { outcome: "unknown" };
  }
  return classify({ status: response.status, fromApns: response.headers.has("apns-id"), reason, invalidSince });
}

const TOKEN_REFUSALS = ["BadDeviceToken", "DeviceTokenNotForTopic", "ExpiredToken", "Unregistered"];
const SETTING_REFUSALS = ["BadTopic", "MissingTopic", "TopicDisallowed"];

/**
 * What an answer means for the alert and for later ones. APNs puts `apns-id` on its answers; one without it came from
 * something in between, which says nothing about whether APNs took the alert.
 */
export function classify({ status, fromApns, reason, invalidSince }) {
  if (!fromApns) return { outcome: "unknown" };
  if (status === 200) return { outcome: "accepted" };
  if (status === 410 || TOKEN_REFUSALS.includes(reason)) return { outcome: "token_invalid", invalidSince: Number.isSafeInteger(invalidSince) ? invalidSince : null };
  // Only this refusal is cured by signing again; every other 403 needs the operator.
  if (reason === "ExpiredProviderToken") return { outcome: "retry", after: RETRY_THROTTLED, renewProviderToken: true };
  if (status === 403 || SETTING_REFUSALS.includes(reason)) return { outcome: "halt", after: HALT_COOLDOWN };
  if (status === 429) return { outcome: "retry", after: RETRY_THROTTLED };
  if (status === 500 || status === 503) return { outcome: "retry", after: RETRY_SERVER_ERROR };
  if (status >= 400 && status < 500) return { outcome: "dropped", reason: "rejected" };
  return { outcome: "unknown" };
}
