// Runs the push service's offline check in a workerd binary that is already on this machine:
//   node apps/push-worker/runtime-check/run.mjs <path to the workerd binary>
// macOS only: the system's sandbox denies the process every network operation, loopback included. Nothing is
// downloaded or listened on, and the sandbox lets workerd write only to a temporary directory, removed at the end. A
// manual check, since the repository does not depend on workerd.
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const binary = process.argv[2];
if (process.platform !== "darwin" || !binary) {
  console.error("usage (macOS): node apps/push-worker/runtime-check/run.mjs <path to the workerd binary>");
  process.exit(2);
}
const state = realpathSync(mkdtempSync(path.join(tmpdir(), "octoboard-push-check-")));
process.on("exit", () => rmSync(state, { recursive: true, force: true }));
const PROFILE = `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath ${JSON.stringify(state)}) (literal "/dev/null"))`;
const sandboxed = (command, args, options = {}) => spawnSync("/usr/bin/sandbox-exec", ["-p", PROFILE, command, ...args], { encoding: "utf8", timeout: 60_000, ...options });

// The denial is itself checked first, on a loopback port nothing needs to listen on: refused by the system, not by a peer.
const probe = sandboxed(process.execPath, ["-e", "require('node:net').connect(9, '127.0.0.1').on('error', (error) => console.log(error.code)).on('connect', () => console.log('connected'))"]);
if (probe.stdout.trim() !== "EPERM") {
  console.error(`The sandbox does not deny network access (${probe.stdout.trim() || probe.stderr.trim()}); not running.`);
  process.exit(1);
}
console.log("network access denied by the sandbox: yes");
console.log(sandboxed(binary, ["--version"]).stdout.trim());

// Throwaway keys, handed over in the environment of this one process.
const daemon = generateKeyPairSync("ed25519");
const apple = generateKeyPairSync("ec", { namedCurve: "P-256" });
const { x, y } = apple.publicKey.export({ format: "jwk" });
const keys = {
  CHECK_COUNT: process.env.CHECK_COUNT ?? "100",
  CHECK_DAEMON_KEY: daemon.publicKey.export({ format: "jwk" }).x,
  CHECK_DAEMON_PRIVATE_KEY: daemon.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  CHECK_APNS_KEY: apple.privateKey.export({ format: "pem", type: "pkcs8" }),
  CHECK_APNS_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]).toString("base64url"),
  CHECK_TOKEN_KEY: randomBytes(32).toString("base64url"),
};
const config = path.join(path.dirname(fileURLToPath(import.meta.url)), "config.capnp");
const { status, signal, error } = sandboxed("/usr/bin/time", ["-p", binary, "test", "--experimental", `--directory-path=state=${state}`, config], { stdio: "inherit", env: keys });
if (error || signal) console.error(`workerd did not finish: ${error?.message ?? signal}`);
process.exit(status ?? 1);
