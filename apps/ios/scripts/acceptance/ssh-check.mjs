#!/usr/bin/env node
// Checks an acceptance host's SSH server with the system's `ssh` client: each way of signing in and its refusal, the
// host key, the app's commands, what is refused, and a daemon connection through `proxy`.
//
//   node ssh-check.mjs <connection.json>
//
// The host must be one `host.mjs` started without `--application`, with its daemon running; the check stops and starts
// that daemon and renews the host key. `ssh` is given no configuration, agent, identity or known host of the user's,
// and the password only through a file its owner alone reads.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const generation = JSON.parse(fs.readFileSync(new URL("../../../../contracts/protocol/control-output.schema.json", import.meta.url), "utf8"))["x-octoboard-protocol"].generation;
const connectionFile = path.resolve(process.argv[2] ?? "");
const here = path.dirname(fileURLToPath(import.meta.url));
const connection = () => JSON.parse(fs.readFileSync(connectionFile, "utf8"));
const host = connection();
const dir = path.dirname(connectionFile);
const work = fs.mkdtempSync(path.join(dir, "ssh-check-"));
const at = (name) => path.join(work, name);
const secret = (name, text) => {
  fs.writeFileSync(at(name), text, { mode: 0o600 });
  return at(name);
};

fs.writeFileSync(at("askpass"), '#!/bin/sh\ncat "$ACCEPTANCE_PASSWORD_FILE"\n', { mode: 0o700 });
const right = secret("right", host.password);
const wrong = secret("wrong", randomBytes(12).toString("hex"));
const pin = () => secret("known", `[127.0.0.1]:${host.sshPort} ${fs.readFileSync(path.join(dir, "ssh/host_key.pub"), "utf8")}`);

/** The options of a client that signs in with `password` (a file) or `key` (a private key file). */
function client({ password, key, user = host.user }) {
  const method = password
    ? ["-o", "PreferredAuthentications=password", "-o", "PubkeyAuthentication=no"]
    : ["-o", "PreferredAuthentications=publickey", "-o", "IdentitiesOnly=yes", "-i", key];
  const options = [
    ...["-F", "/dev/null", "-p", String(host.sshPort), "-l", user, "-o", "IdentityAgent=none", "-o", "ControlPath=none"],
    ...["-o", `UserKnownHostsFile=${at("known")}`, "-o", "GlobalKnownHostsFile=/dev/null", "-o", "StrictHostKeyChecking=yes"],
    ...["-o", "NumberOfPasswordPrompts=1", "-o", "ConnectTimeout=10", "-o", "LogLevel=ERROR", ...method],
  ];
  const env = { PATH: "/usr/bin:/bin", SSH_ASKPASS: at("askpass"), SSH_ASKPASS_REQUIRE: "force", ACCEPTANCE_PASSWORD_FILE: password ?? "" };
  return { options, env };
}

/** Runs `command` over SSH; `extra` are further options, before the host's name. */
function ssh(as, command, extra = []) {
  const { options, env } = client(as);
  const args = [...options, ...extra, "127.0.0.1", ...(command === undefined ? [] : [command])];
  const { status, signal, stdout, stderr } = spawnSync("/usr/bin/ssh", args, { env, encoding: "utf8", input: "", timeout: 15_000 });
  return { status: signal ? `ended by ${signal}` : status, stdout, stderr: stderr.trim() };
}
const told = (...words) => {
  const done = spawnSync(process.execPath, [path.join(here, "host.mjs"), connectionFile, ...words], { encoding: "utf8" });
  if (done.status !== 0) throw new Error(`${words.join(" ")}: ${done.stderr}`);
};

let failed = 0;
function check(name, passed, detail) {
  if (!passed) failed += 1;
  console.log(`${passed ? "pass" : "FAIL"}  ${name}${passed ? "" : `: ${JSON.stringify(detail)}`}`);
}
const denied = (run) => run.status === 255 && /Permission denied/.test(run.stderr);

const probe = "echo %OS% $env:OS";
const word = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const daemon = word(host.octoboardd);
const own = { key: host.privateKeyFile };
pin();

let run = ssh({ password: right }, probe);
check("the password signs in", run.status === 0 && run.stdout.startsWith("%OS%"), run);
check("another password is refused", denied((run = ssh({ password: wrong }, probe))), run);
check("another user is refused", denied((run = ssh({ password: right, user: "nobody" }, probe))), run);
run = ssh(own, probe);
check("the private key signs in", run.status === 0, run);

for (const [name, spelled] of [["its path", daemon], ["$HOME", `"$HOME"/${word(path.relative(host.home, host.octoboardd))}`]]) {
  run = ssh(own, `${spelled} address --json`);
  check(`address by ${name}`, run.status === 0 && JSON.parse(run.stdout).generation === generation, run.status);
}
check("octoboardd is missing elsewhere", (run = ssh(own, "'octoboardd' address --json")).status === 127, run);

const escape = path.join(work, "escaped");
for (const command of ["ls", "id", `touch ${escape}`, `sh -c 'touch ${escape}'`, `${daemon} address --json; touch ${escape}`, `${daemon} stop --force`, "/bin/zsh -l"]) {
  run = ssh(own, command);
  check(`refused: ${command.replaceAll(work, "…").replaceAll(host.home, "…")}`, run.status === 126 && run.stdout === "", run);
}
run = ssh(own, undefined);
check("no login shell", run.status !== 0 && run.stdout === "", run);
run = ssh(own, "sftp", ["-s"]);
check("no subsystem", run.status !== 0 && run.stdout === "", run);
run = ssh(own, undefined, ["-W", `127.0.0.1:${host.daemonPort}`]);
check("no forwarding", run.status !== 0 && run.stdout === "", run);
check("nothing refused left a trace", !fs.existsSync(escape));

// The app's own key: made here, added by the app's script, then taken out again.
spawnSync("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "Acceptance phone", "-f", at("device")]);
const line = fs.readFileSync(at("device.pub"), "utf8").trim();
const body = line.split(" ")[1];
const script = (name) => {
  const text = fs.readFileSync(path.join(here, "ssh-host/src", name), "utf8");
  return `sh -c ${word(text.replaceAll("{body}", body).replaceAll("{line}", line))}`;
};
const device = { key: at("device") };
const listed = () => fs.readFileSync(path.join(host.home, ".ssh/authorized_keys"), "utf8").split("\n").filter((each) => each.includes(body)).length;
check("a key not added is refused", denied((run = ssh(device, probe))), run);
run = ssh({ password: right }, script("add-key.sh"));
check("the app's script adds the key", run.status === 0 && listed() === 1, run);
check("the added key signs in", (run = ssh(device, probe)).status === 0, run);
run = ssh(device, script("add-key.sh"));
check("adding it again changes nothing", run.status === 0 && listed() === 1, run);
const lock = path.join(host.home, ".ssh/authorized_keys.octoboard-lock");
fs.mkdirSync(path.join(lock, "held"), { recursive: true });
run = ssh(device, script("remove-key.sh"));
check("a change kept out by another says so and changes nothing", run.status === 5 && run.stdout === "file-locked" && listed() === 1, run);
check("and leaves the lock to its owner", fs.existsSync(path.join(lock, "held")));
fs.rmSync(lock, { recursive: true });
run = ssh(device, script("remove-key.sh"));
check("the app's script takes the key out", run.status === 0 && listed() === 0, run);
check("the key is refused again", denied((run = ssh(device, probe))), run);
check("taking it out again finds none", (run = ssh(own, script("remove-key.sh"))).status === 3, run);

/** The first frame of a control connection through `proxy`, the daemon's `hello`. */
async function hello() {
  const { owner_key: key } = JSON.parse(ssh(own, `${daemon} address --json`).stdout);
  const { options, env } = client(own);
  const children = [];
  const bridge = net.createServer((socket) => {
    const child = spawn("/usr/bin/ssh", [...options, "127.0.0.1", `${daemon} proxy`], { env, stdio: ["pipe", "pipe", "ignore"] });
    children.push(child);
    child.stdin.on("error", () => {});
    socket.on("error", () => {});
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  await new Promise((resolve) => bridge.listen(0, "127.0.0.1", resolve));
  try {
    return await new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error("no hello")), 15_000).unref();
      const socket = new WebSocket(`ws://127.0.0.1:${bridge.address().port}/ws/control?key=${key}`);
      socket.onerror = () => reject(new Error("the connection was refused"));
      socket.onmessage = ({ data }) => {
        resolve(JSON.parse(data));
        socket.close();
      };
    });
  } finally {
    bridge.close();
    for (const child of children) child.kill();
  }
}
const first = await hello().catch((error) => ({ type: error.message }));
check("proxy carries the daemon's hello", first.type === "hello" && first.generation === generation, first.type);

told("daemon", "stop");
check("address says no daemon runs", (run = ssh(own, `${daemon} address --json`)).status === 3, run.status);
check("start starts the daemon", (run = ssh(own, `${daemon} start`)).status === 0, run.status);
check("address finds it again", (run = ssh(own, `${daemon} address --json`)).status === 0, run.status);
told("daemon", "refresh");

told("host-key", "renew");
run = ssh(own, probe);
check("another host key is refused", run.status === 255 && /host key/i.test(run.stderr), run);
pin();
check("the new host key is accepted once pinned", (run = ssh(own, probe)).status === 0, run);
told("ssh", "down");
check("nothing listens while the port is down", (run = ssh(own, probe)).status === 255 && /refused/.test(run.stderr), run);
told("ssh", "up");
check("the port comes back", (run = ssh(own, probe)).status === 0, run);

fs.rmSync(work, { recursive: true });
console.log(failed === 0 ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
