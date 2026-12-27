import process from "node:process";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { bundle, options } from "./harness.mjs";
import { Miniflare } from "miniflare";
import { validOrigin } from "../src/origin.mjs";

const { DIRECT_LOCAL_ORIGIN: origin, DIRECT_LOCAL_KEY: key, DIRECT_LOCAL_CERT: cert } = process.env;
if (!validOrigin(origin) || !new URL(origin).hostname.endsWith(".test") || !new URL(origin).port || !key || !cert) {
  throw new Error("Supply a pinned .test WSS origin with port, local TLS key and certificate paths");
}
const mf = new Miniflare(options(await bundle("src/index.mjs"), {
  DIRECT_MODE: "on", DIRECT_ORIGIN: origin, DIRECT_RATE_KEY: randomBytes(32).toString("hex"),
}, {
  resourcePersistencePath: process.env.DIRECT_LOCAL_STATE, host: "127.0.0.1", port: Number(new URL(origin).port),
  https: true, httpsKey: readFileSync(key, "utf8"), httpsCert: readFileSync(cert, "utf8"),
}));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => mf.dispose());
await mf.ready;
console.log("Local Direct ready on loopback. An empty store quarantines admission for 90 seconds.");
