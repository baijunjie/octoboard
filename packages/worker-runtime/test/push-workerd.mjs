import entry from "./entry.mjs";
export { PushStateObject, VpsLimits, VpsRateLimit } from "./entry.mjs";

const utf8 = (text) => new TextEncoder().encode(text);
const url64 = (binary) => btoa(String.fromCharCode(...new Uint8Array(binary))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export default {
  async test(_controller, env) {
    const daemon = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const phone = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const key = url64(await crypto.subtle.exportKey("raw", daemon.publicKey));

    async function post(path, fields) {
      const body = JSON.stringify(fields);
      const digest = url64(await crypto.subtle.digest("SHA-256", utf8(body)));
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = url64(crypto.getRandomValues(new Uint8Array(16)));
      const message = utf8(["octoboard-push-v1", env.PUSH_ORIGIN, path, timestamp, nonce, digest].join("\n"));
      const signature = url64(await crypto.subtle.sign("Ed25519", daemon.privateKey, message));
      const response = await entry.fetch(new Request(env.PUSH_ORIGIN + path, {
        method: "POST",
        body,
        cf: { clientIp: "192.0.2.37:51001" },
        headers: {
          "Octoboard-Key": key,
          "Octoboard-Timestamp": timestamp,
          "Octoboard-Nonce": nonce,
          "Octoboard-Signature": signature,
        },
      }), env);
      const answer = await response.json();
      check(response.status === 200, path + " returned " + response.status + " " + (answer.error ?? ""));
      return answer;
    }

    const installation = url64(await crypto.subtle.exportKey("raw", phone.publicKey));
    const { binding } = await post("/v1/pair", { installation, topic: env.APNS_TOPIC, environment: env.APNS_ENVIRONMENT });
    check(typeof binding === "string" && binding.length > 0, "pair must return a binding");
    check((await post("/v1/status", { binding })).state === "pending", "the new binding must be pending");
    check((await post("/v1/revoke", { binding })).state === "revoked", "revocation must succeed");
    check((await post("/v1/status", { binding })).state === "revoked", "revocation must be durable in the grant");
  },
};
