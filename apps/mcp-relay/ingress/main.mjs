import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { env } from "node:process";
import { createIngress } from "./server.mjs";

const port = Number(env.INGRESS_PORT);
if (!isIP(env.INGRESS_ADDRESS) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Set ingress address and port");
const server = createIngress({
  relay: env.RELAY_ORIGIN,
  suffix: env.RELAY_ZONE,
  secret: readFileSync(env.INGRESS_KEY_FILE, "utf8").trim(),
  ca: env.RELAY_CA_FILE ? readFileSync(env.RELAY_CA_FILE) : undefined,
});
server.listen(port, env.INGRESS_ADDRESS);
