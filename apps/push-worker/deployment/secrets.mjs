// Only the pipe to the operator's Wrangler process receives this JSON.
import process from "node:process";
import { readFileSync } from "node:fs";
import { createPrivateKey } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fromBase64Url } from "../src/encoding.mjs";

export function upload(config, confirmed, pem, token, run) {
  const key = pem.trim();
  if (config.vars?.PUSH_MODE !== "off" || !confirmed || config.name !== confirmed || !fromBase64Url(token, 32)
    || !/^-----BEGIN PRIVATE KEY-----[\sA-Za-z0-9+/=]+-----END PRIVATE KEY-----$/.test(key)
    || createPrivateKey(key).asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("Invalid settings");
  const input = JSON.stringify({ APNS_KEY: key, TOKEN_KEY: token });
  const result = run("wrangler", ["secret", "bulk", "--config", "wrangler.json"], { input, stdio: ["pipe", "ignore", "ignore"] });
  if (result.status !== 0) throw new Error("Secret upload failed");
}

if (import.meta.main) {
  try {
    upload(JSON.parse(readFileSync("wrangler.json", "utf8")), process.argv[3], readFileSync(process.argv[2], "utf8"), readFileSync(0, "utf8"), spawnSync);
    console.log("Secrets uploaded. Check the active version before enabling traffic.");
  } catch {
    console.error("Check the disabled deployment, account, key material and Wrangler access.");
    process.exitCode = 1;
  }
}
