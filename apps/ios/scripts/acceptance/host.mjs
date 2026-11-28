#!/usr/bin/env node
// A scratch machine for the iOS app's release acceptance: a daemon under a home of its own, reached through a loopback
// SSH server that takes a throwaway password or key. `README.md` beside this file says how to use it.
//
//   node host.mjs start --name <name> --octoboardd <file> --ssh-host <file> [--root <dir>] [--application] [--no-daemon]
//   node host.mjs <connection.json> <command> [arguments]
//
// `start` prints the path of the connection file and nothing else. What it holds (a password, the daemon's key) is
// written to files only their owner reads, never to an argument, the output or the log.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Link } from "./link.mjs";
import { sandboxProfile } from "./sandbox.mjs";

const self = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(self), "../../../..");
const appName = JSON.parse(fs.readFileSync(path.join(repoRoot, "config/app.json"), "utf8")).name;
// The longest path a Unix socket takes on macOS, less the ones the daemon makes below its home.
const LONGEST_ROOT = 103 - "/home/.octoboard/browser.sock".length;

const writePrivate = (file, text) => {
  const partial = `${file}.partial`;
  fs.writeFileSync(partial, text, { mode: 0o600 });
  fs.renameSync(partial, file);
};
const controlSocket = (dir) => path.join(dir, "control.sock");

function run(program, args, options = {}) {
  const result = spawnSync(program, args, { encoding: "utf8", ...options });
  if (result.error) throw result.error;
  return result;
}

function makeKey(file) {
  fs.rmSync(file, { force: true });
  const made = run("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "octoboard-acceptance", "-f", file]);
  if (made.status !== 0) throw new Error(`ssh-keygen: ${made.stderr}`);
}

/** Writes a copy of the key in `file` that `passphrase` encrypts, given on standard input: an argument can be read by
 * every process. `ssh-keygen` reads it there only with neither a terminal, which it would ask on, nor a display, which
 * it would ask on through `ssh-askpass`, ending well without a passphrase where that fails. */
function encryptKey(file, copy, passphrase) {
  fs.copyFileSync(file, copy);
  const input = `${passphrase}\n${passphrase}\n`;
  const made = run("/usr/bin/ssh-keygen", ["-q", "-p", "-P", "", "-f", copy], { input, detached: true, env: {} });
  if (made.status !== 0) throw new Error(`ssh-keygen: ${made.stderr}`);
  const opened = run("/usr/bin/ssh-keygen", ["-y", "-P", "", "-f", copy]);
  if (opened.status === 0) throw new Error("ssh-keygen left the copy of the key without a passphrase");
}

const fingerprint = (file) => run("/usr/bin/ssh-keygen", ["-l", "-E", "sha256", "-f", `${file}.pub`]).stdout.split(" ")[1];

/** Lays out the host's directory and returns what stays the same while it runs. */
function layOut({ name, root, octoboardd, sshHost, application }) {
  if (!/^[a-z0-9-]{1,16}$/.test(name)) throw new Error("--name takes 1 to 16 lower-case letters, digits and dashes");
  const parent = root ? path.resolve(root) : fs.mkdtempSync(path.join(os.tmpdir(), "obacc-"));
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = path.join(fs.realpathSync(parent), name);
  if (dir.startsWith("/Users/")) throw new Error("the sandbox reads nothing below /Users: give a --root elsewhere");
  if (dir.length > LONGEST_ROOT) throw new Error(`the host's directory is too long for its sockets: ${dir}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const home = path.join(dir, "home");
  const binaries = application ? `Applications/${appName}.app/Contents/MacOS` : ".local/bin";
  for (const made of ["ssh", "tmp", "home", "home/bin", "home/.ssh", `home/${binaries}`]) {
    fs.mkdirSync(path.join(dir, made), { recursive: true, mode: 0o700 });
  }
  const daemon = path.join(home, binaries, "octoboardd");
  fs.copyFileSync(octoboardd, daemon);
  fs.chmodSync(daemon, 0o700);
  const profile = path.join(dir, "sandbox.sb");
  writePrivate(profile, sandboxProfile(dir));
  makeKey(path.join(dir, "ssh/host_key"));
  makeKey(path.join(dir, "ssh/client_key"));
  const passphrase = randomBytes(12).toString("hex");
  encryptKey(path.join(dir, "ssh/client_key"), path.join(dir, "ssh/client_key_encrypted"), passphrase);
  const user = os.userInfo().username;
  const settings = {
    // `dev` for a form filled in by hand; the login name is the one the daemon's own connection link gives.
    users: ["dev", user],
    password: randomBytes(12).toString("hex"),
    passphrase,
    hostKeyFile: path.join(dir, "ssh/host_key"),
    authorizedKeysFiles: [path.join(dir, "ssh/client_key.pub"), path.join(home, ".ssh/authorized_keys")],
    home,
    octoboardd: daemon,
    launcher: ["/usr/bin/sandbox-exec", "-f", profile],
    environment: {
      HOME: home,
      LANG: "en_US.UTF-8",
      LOGNAME: user,
      PATH: `${home}/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
      TMPDIR: path.join(dir, "tmp"),
      USER: user,
    },
  };
  writePrivate(path.join(dir, "ssh/settings.json"), JSON.stringify(settings));
  writePrivate(path.join(dir, "host.json"), JSON.stringify({ name, application: Boolean(application), sshHost }));
  return dir;
}

/** The process that holds one host together: the SSH server, the link in front of it and the daemon. */
class Supervisor {
  constructor(dir) {
    this.dir = dir;
    this.host = JSON.parse(fs.readFileSync(path.join(dir, "host.json"), "utf8"));
    this.settingsFile = path.join(dir, "ssh/settings.json");
    this.settings = JSON.parse(fs.readFileSync(this.settingsFile, "utf8"));
    this.link = new Link(() => this.sshPort);
  }

  async startSsh() {
    this.ssh = spawn(this.host.sshHost, [this.settingsFile], {
      env: {},
      stdio: ["pipe", "pipe", fs.openSync(path.join(this.dir, "ssh.log"), "a", 0o600)],
    });
    this.sshPort = await new Promise((resolve, reject) => {
      createInterface({ input: this.ssh.stdout }).once("line", (line) => resolve(Number(line)));
      this.ssh.once("error", reject);
      this.ssh.once("exit", (code) => reject(new Error(`the SSH server ended with ${code}`)));
    });
  }

  async stopSsh() {
    if (!this.ssh || this.ssh.exitCode !== null) return;
    const ended = new Promise((resolve) => this.ssh.once("exit", resolve));
    this.ssh.kill();
    await ended;
  }

  octoboardd(...args) {
    const { launcher, octoboardd, environment, home } = this.settings;
    const [program, ...before] = launcher;
    return run(program, [...before, octoboardd, ...args], { env: environment, cwd: home, timeout: 120_000 });
  }

  /** The running daemon's port and launch key, from its own records; null without one. */
  daemon() {
    const read = (file) => {
      try {
        return fs.readFileSync(path.join(this.settings.home, ".octoboard", file), "utf8").trim().split(" ");
      } catch {
        return [];
      }
    };
    const [owner, port] = read("daemon.owner");
    const [holder, key] = read("daemon.key");
    if (!owner || owner !== holder) return null;
    const pid = Number(owner.split(":")[0]);
    // The record outlives a killed daemon, and its pid may be another process's by then.
    const command = run("/bin/ps", ["-o", "command=", "-p", String(pid)]).stdout.trim();
    if (!command.startsWith(this.settings.octoboardd)) return null;
    return { pid, port: Number(port), key };
  }

  async startDaemon() {
    if (this.daemon()) return "a daemon already runs";
    if (!this.host.application) {
      const started = this.octoboardd("start");
      // What it prints holds the key, so only its status is told.
      if (started.status !== 0) throw new Error(`octoboardd start ended with ${started.status}`);
      return "started";
    }
    // As the desktop application starts it: following a process, whose end it follows.
    const { launcher, octoboardd, environment, home } = this.settings;
    const [program, ...before] = launcher;
    this.child = spawn(program, [...before, octoboardd, "--parent-pid", String(process.pid)], {
      env: environment,
      cwd: home,
      stdio: ["pipe", "pipe", "ignore"],
    });
    await new Promise((resolve, reject) => {
      createInterface({ input: this.child.stdout }).once("line", resolve);
      this.child.once("error", reject);
      this.child.once("exit", (code) => reject(new Error(`the daemon ended with ${code}`)));
    });
    return "started";
  }

  async stopDaemon() {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
      const ended = new Promise((resolve) => this.child.once("exit", resolve));
      this.child.kill("SIGTERM");
      await ended;
      return "stopped";
    }
    // Signalled from here: each command runs in a sandbox of its own, which may not signal the daemon's.
    const daemon = this.daemon();
    if (!daemon) return "no daemon runs";
    process.kill(daemon.pid, "SIGTERM");
    for (let waited = 0; this.daemon()?.pid === daemon.pid; waited += 100) {
      if (waited > 60_000) throw new Error("the daemon did not stop");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return "stopped";
  }

  /** Sends the daemon one request on its control socket and returns the reply. */
  async request(body) {
    const daemon = this.daemon();
    if (!daemon) throw new Error("no daemon runs");
    const socket = new WebSocket(`ws://127.0.0.1:${daemon.port}/ws/control?key=${daemon.key}`);
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("the daemon did not answer")), 20_000);
        socket.onerror = () => reject(new Error("the daemon refused the connection"));
        socket.onopen = () => socket.send(JSON.stringify({ id: "acceptance", ...body }));
        socket.onmessage = ({ data }) => {
          const event = JSON.parse(data);
          if (event.id !== "acceptance") return;
          clearTimeout(timer);
          if (event.type === "error") reject(new Error(`${event.code}`));
          else resolve(event);
        };
      });
    } finally {
      socket.close();
    }
  }

  writeConnection() {
    const daemon = this.daemon();
    writePrivate(
      path.join(this.dir, "connection.json"),
      `${JSON.stringify(
        {
          name: this.host.name,
          sshPort: this.link.port,
          user: "dev",
          password: this.settings.password,
          privateKeyFile: path.join(this.dir, "ssh/client_key"),
          encryptedKeyFile: path.join(this.dir, "ssh/client_key_encrypted"),
          passphrase: this.settings.passphrase,
          hostKeyFingerprint: fingerprint(this.settings.hostKeyFile),
          home: this.settings.home,
          octoboardd: this.settings.octoboardd,
          daemonPort: daemon?.port ?? null,
          daemonKey: daemon?.key ?? null,
        },
        null,
        2,
      )}\n`,
    );
  }

  async command([name, ...args]) {
    switch (`${name} ${args[0] ?? ""}`.trim()) {
      case "daemon start":
        return this.startDaemon();
      case "daemon stop":
        return this.stopDaemon();
      case "daemon refresh":
        return "read again";
      case "remote-access on":
      case "remote-access off":
        return (await this.request({ type: "set_remote_access", allowed: args[0] === "on" })).type;
      case "connection-link": {
        const printed = this.octoboardd("connection", "--text", "--host", "127.0.0.1", "--ssh-port", String(this.link.port));
        if (printed.status !== 0) throw new Error(`octoboardd connection ended with ${printed.status}`);
        return printed.stdout.trim();
      }
      case "ssh down":
        await this.link.close();
        return "down";
      case "ssh up":
        await this.link.open();
        return "up";
      case "host-key renew":
        await this.link.close();
        await this.stopSsh();
        makeKey(this.settings.hostKeyFile);
        await this.startSsh();
        await this.link.open();
        return "renewed";
      case "endpoint remove":
        fs.rmSync(path.join(this.settings.home, ".octoboard/browser.sock"));
        return "removed";
      case "status":
        return JSON.stringify({ daemon: Boolean(this.daemon()), ssh: Boolean(this.link.server), ...this.link.counts() });
      default: {
        if (name === "throttle" && args[0] === "off") {
          this.link.throttle();
          return "off";
        }
        const [downKbps, upKbps, latencyMs] = args.map(Number);
        if (name === "throttle" && downKbps > 0 && upKbps > 0 && latencyMs >= 0) {
          this.link.throttle({ downKbps, upKbps, latencyMs });
          return "on";
        }
        throw new Error("no such command");
      }
    }
  }

  async serve(withDaemon) {
    process.umask(0o077);
    await this.startSsh();
    await this.link.open();
    if (withDaemon) await this.startDaemon();
    this.writeConnection();
    let queue = Promise.resolve();
    const server = net.createServer({ allowHalfOpen: true }, (client) => {
      client.on("error", () => {});
      createInterface({ input: client }).once("line", (line) => {
        queue = queue.then(async () => {
          const words = JSON.parse(line);
          if (words[0] === "stop") {
            await this.stopDaemon().catch(() => {});
            await this.link.close();
            await this.stopSsh();
            client.end(`${JSON.stringify({ said: "stopped" })}\n`, () => process.exit(0));
            return;
          }
          try {
            const said = await this.command(words);
            this.writeConnection();
            client.end(`${JSON.stringify({ said })}\n`);
          } catch (error) {
            client.end(`${JSON.stringify({ failed: error.message })}\n`);
          }
        });
      });
    });
    server.listen(controlSocket(this.dir));
    // The application's daemon follows this process; a signal ends the host as `stop` does.
    for (const signal of ["SIGTERM", "SIGINT"]) {
      process.on(signal, async () => {
        await this.stopDaemon().catch(() => {});
        await this.stopSsh();
        process.exit(0);
      });
    }
  }
}

async function start(args) {
  const { values } = parseArgs({
    args,
    options: {
      name: { type: "string" },
      root: { type: "string" },
      octoboardd: { type: "string" },
      "ssh-host": { type: "string" },
      application: { type: "boolean" },
      "no-daemon": { type: "boolean" },
    },
  });
  if (!values.name || !values.octoboardd || !values["ssh-host"]) throw new Error("--name, --octoboardd and --ssh-host are needed");
  const dir = layOut({
    name: values.name,
    root: values.root,
    octoboardd: path.resolve(values.octoboardd),
    sshHost: path.resolve(values["ssh-host"]),
    application: values.application,
  });
  const log = fs.openSync(path.join(dir, "host.log"), "a", 0o600);
  const held = spawn(process.execPath, [self, "serve", dir, ...(values["no-daemon"] ? [] : ["--daemon"])], {
    detached: true,
    stdio: ["ignore", log, log],
  });
  let ended = false;
  held.once("exit", () => (ended = true));
  while (!fs.existsSync(controlSocket(dir))) {
    if (ended) throw new Error(`the host did not start: see ${path.join(dir, "host.log")}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  held.unref();
  console.log(path.join(dir, "connection.json"));
}

async function tell(connection, words) {
  const dir = path.dirname(path.resolve(connection));
  const client = net.connect(controlSocket(dir));
  const answer = await new Promise((resolve, reject) => {
    client.once("error", reject);
    createInterface({ input: client }).once("line", resolve);
    client.write(`${JSON.stringify(words)}\n`);
  });
  client.end();
  const { said, failed } = JSON.parse(answer);
  if (failed) throw new Error(failed);
  console.log(said);
}

const [first, ...rest] = process.argv.slice(2);
try {
  if (first === "start") await start(rest);
  else if (first === "serve") await new Supervisor(rest[0]).serve(rest.includes("--daemon"));
  else if (first && rest.length > 0) await tell(first, rest);
  else throw new Error("usage: host.mjs start …, or host.mjs <connection.json> <command>");
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
