// A fresh key can create and revoke a pending grant. No device token or alert enters the protocol.
import process from "node:process";
import { readFileSync } from "node:fs";
import { randomId, toBase64Url, utf8 } from "../src/encoding.mjs";
import { signedBytes } from "../src/request.mjs";
import { FIELDS } from "../src/fields.mjs";

export async function check({ PUSH_ORIGIN: origin, APNS_TOPIC: topic, APNS_ENVIRONMENT: environment }, mode, request) {
  if (!["off", "drain", "on"].includes(mode) || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin
    || !FIELDS.topic(topic) || !FIELDS.environment(environment)) throw new Error("Invalid check settings");
  const daemon = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  const key = toBase64Url(await crypto.subtle.exportKey("raw", daemon.publicKey));
  async function post(path, fields, expected) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomId();
    const body = JSON.stringify(fields);
    const bytes = await signedBytes({ origin, path, timestamp, nonce, body: utf8(body) });
    const signature = toBase64Url(await crypto.subtle.sign("Ed25519", daemon.privateKey, bytes));
    const response = await request(origin + path, {
      method: "POST", body, redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { "octoboard-key": key, "octoboard-nonce": nonce, "octoboard-timestamp": timestamp, "octoboard-signature": signature },
    });
    const answer = await response.json();
    if (response.status !== expected || (expected === 503 && answer.error !== "disabled")
      || (expected === 404 && answer.error !== "unknown_binding")) throw new Error("Unexpected response from " + path);
    return answer;
  }
  const phone = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  const installation = toBase64Url(await crypto.subtle.exportKey("raw", phone.publicKey));
  const { binding } = await post("/v1/pair", { installation, topic, environment }, mode === "on" ? 200 : 503);
  if (mode !== "on") {
    await post("/v1/status", { binding: randomId() }, mode === "off" ? 503 : 404);
    return;
  }
  if (!FIELDS.binding(binding)) throw new Error("Missing grant");
  let revoked;
  try {
    if ((await post("/v1/status", { binding }, 200)).state !== "pending") throw new Error("Unexpected binding state");
  } finally {
    revoked = await post("/v1/revoke", { binding }, 200);
  }
  if (revoked.state !== "revoked") throw new Error("Could not revoke grant");
}

if (import.meta.main) {
  await check(JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")).vars, process.argv[2], fetch);
  console.log("Push service check passed.");
}
