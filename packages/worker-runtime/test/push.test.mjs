import { generateKeyPairSync, randomBytes } from "node:crypto";
import { test } from "node:test";
import { native } from "./native.mjs";

test("the packaged Push worker accepts signed pairing, status and revocation with its rate limiter", async (t) => {
  const run = await native(t, "push", "./push-workerd.mjs", {
    vars: { PUSH_ORIGIN: "https://push.example.test", APNS_ENVIRONMENT: "sandbox", APNS_TOPIC: "dev.example.push" },
  });
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  run({
    PUSH_MODE: "on",
    REGISTRATION: "on",
    BLOCKED_KEYS: "none",
    APNS_TEAM_ID: "FAKETEAM01",
    APNS_KEY_ID: "FAKEKEY001",
    APNS_KEY: privateKey.export({ format: "pem", type: "pkcs8" }),
    TOKEN_KEY: randomBytes(32).toString("base64url"),
  });
});
