#!/usr/bin/env node
// Checks the daemon's side of the slow-link acceptance: replies at the top of their budgets and uploads, moved in the
// parts the iOS app moves them in over a throttled link, on a connection the daemon has to keep. Each check has a link
// and a connection of its own, so they run at once. It speaks to the daemon's own port, without SSH or the app.
//
//   node slow-link.mjs <connection.json> [--uploads | --prepare]
//
// The host must be one `host.mjs` started, with its daemon running. It makes its own workspace and project, once per
// home. `--uploads` adds the uploads, which need a session: a `codex` in the home's `bin`. `--prepare` checks nothing:
// it leaves the project for the app's own tests, named in `slow-link.json` beside the connection file, and where the home
// has that `codex` also a session, with an image and a file to attach, `upload.png` and `upload.bin`.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { Link } from "./link.mjs";

// What the app asks for: `DeviceClient.replyPartBytes`, `PastedImage.partBytes` and `FileDownload.partBytes`.
const PART = 256 * 1024;
const RANGE = 1024 * 1024;
const MIB = 1024 * 1024;
// Slow enough that each of these replies takes longer than the daemon's 30 s write limit, and each upload longer than
// its 45 s of silence.
const DOWN = { downKbps: 1000, upKbps: 500, latencyMs: 80 };
const UP = { downKbps: 4000, upKbps: 1600, latencyMs: 80 };

const [connectionFile, option] = process.argv.slice(2);
if (!connectionFile || (option && !["--uploads", "--prepare"].includes(option))) {
  console.error("usage: slow-link.mjs <connection.json> [--uploads | --prepare]");
  process.exit(1);
}
const { home, daemonPort, daemonKey } = JSON.parse(fs.readFileSync(connectionFile, "utf8"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const digest = (data) => createHash("sha256").update(data).digest("hex");

/** A control connection to the daemon, through a link of its own where `speed` is given. */
class Client {
  static async connect(speed) {
    const client = new Client();
    client.link = new Link(() => daemonPort);
    await client.link.open();
    client.link.throttle(speed);
    client.waiting = new Map();
    client.sessions = new Map();
    client.count = 0;
    client.socket = new WebSocket(`ws://127.0.0.1:${client.link.port}/ws/control?key=${daemonKey}`);
    client.closed = new Promise((resolve) => {
      client.socket.onclose = ({ code }) => {
        client.dropped = true;
        for (const { reject } of client.waiting.values()) reject(new Error(`the connection was dropped (${code})`));
        client.waiting.clear();
        resolve();
      };
    });
    client.socket.onerror = () => {};
    await new Promise((resolve, reject) => {
      client.closed.then(() => reject(new Error("the daemon refused the connection")));
      client.socket.onmessage = ({ data }) => {
        const event = JSON.parse(data);
        if (event.type === "snapshot") {
          client.snapshot = event;
          resolve();
        }
        if (event.type === "session_upserted") client.sessions.set(event.session.id, event.session);
        const waiting = client.waiting.get(event.id);
        if (!waiting) return;
        client.waiting.delete(event.id);
        if (event.type === "error") waiting.reject(Object.assign(new Error(`${event.code ?? event.message}`), { code: event.code }));
        else waiting.resolve(event);
      };
    });
    return client;
  }

  request(body) {
    if (this.dropped) return Promise.reject(new Error("the connection was dropped"));
    const id = `slow-${(this.count += 1)}`;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      const late = setTimeout(() => this.waiting.delete(id) && reject(new Error(`${body.type} was not answered`)), 100_000);
      late.unref();
      this.socket.send(JSON.stringify({ id, ...body }));
    });
  }

  /** A browse reply, read in the app's parts. */
  async browse(body) {
    const first = await this.request({ ...body, part_bytes: PART });
    if (first.type !== "reply_part") throw new Error("the reply was not large enough to come in parts");
    const parts = [Buffer.from(first.data, "base64")];
    let received = parts[0].length;
    while (received < first.total) {
      const next = await this.request({ type: "read_reply_part", reply: first.reply, offset: received });
      parts.push(Buffer.from(next.data, "base64"));
      received += parts.at(-1).length;
    }
    return { reply: JSON.parse(Buffer.concat(parts).toString("utf8")), bytes: received, parts: parts.length };
  }

  /** Uploads the first `end` bytes of `data` in the app's parts; `kind` is `pasted_image` or `attachment`. */
  async upload(kind, data, fields, end = data.length) {
    const { upload } = await this.request({ type: `create_${kind}_upload`, size: data.length, ...fields });
    for (let offset = 0; offset < end; offset += PART) {
      const part = data.subarray(offset, Math.min(offset + PART, end));
      await this.request({ type: `write_${kind}_part`, upload, offset, data: part.toString("base64") });
    }
    return upload;
  }

  async end() {
    this.socket.close();
    await Promise.race([this.closed, sleep(2000)]);
    await this.link.close();
  }
}

/** A repository whose working tree holds a file, a patch and a change list just under the daemon's budgets. */
function makeProject() {
  const dir = path.join(home, "projects/slow-link");
  if (fs.existsSync(dir)) throw new Error(`${dir} exists already: use a fresh host`);
  const git = (...args) => {
    const env = { HOME: home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" };
    const who = ["-c", "user.name=Acceptance", "-c", "user.email=acceptance@example.invalid"];
    const done = spawnSync("git", [...who, ...args], { cwd: dir, env, encoding: "utf8" });
    if (done.status !== 0) throw new Error(`git ${args[0]}: ${done.stderr}`);
  };
  // Long lines, so few of them: XCTest makes an element of every line it reads in the app's viewer, and takes minutes
  // over tens of thousands.
  const lines = (bytes) => Array.from({ length: Math.floor(bytes / 4096) }, () => `${randomBytes(2047).toString("hex")}.\n`).join("");
  fs.mkdirSync(path.join(dir, "many"), { recursive: true });
  git("init", "--quiet", "--initial-branch=main");
  fs.writeFileSync(path.join(dir, "large.txt"), lines(3.95 * MIB));
  // The first line stays, so that it heads the patch as the lines around a change do.
  const head = "The line both versions start with.\n";
  fs.writeFileSync(path.join(dir, "edited.txt"), head + lines(1.9 * MIB));
  git("add", "--all");
  git("commit", "--quiet", "--message", "Start");
  fs.writeFileSync(path.join(dir, "edited.txt"), head + lines(1.9 * MIB));
  const filler = "a-long-name-".repeat(12);
  for (let index = 0; index < 9_990; index += 1) fs.writeFileSync(path.join(dir, `many/${filler}${index}.txt`), "");
  return dir;
}

/** A PNG of random pixels, which no compression makes smaller: 1860 by 1878 of them come just under 10 MiB. */
function noise(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = randomBytes((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) rows[y * (width * 3 + 1)] = 0;
  const image = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
  if (image.length > 10 * MIB) throw new Error(`the image is over the limit: ${image.length}`);
  return image;
}

const results = [];
/** Runs one check on a connection of its own; `drops` is what a control expects instead of an answer. */
async function check(name, speed, body, { drops = false } = {}) {
  const started = performance.now();
  let said;
  let passed;
  let client;
  try {
    client = await Client.connect(speed);
    said = await body(client);
    passed = !client.dropped && !drops;
  } catch (error) {
    said = error.message;
    passed = drops && Boolean(client?.dropped);
  }
  await client?.end();
  results.push(passed);
  console.log(`${passed ? "pass" : "FAIL"}  ${name}: ${said} (${((performance.now() - started) / 1000).toFixed(0)} s)`);
}
const expect = (condition, what) => {
  if (!condition) throw new Error(what);
};

const dir = makeProject();
const direct = await Client.connect();
/** The daemon's state, as a new connection is sent it. */
async function snapshot() {
  const client = await Client.connect();
  await client.end();
  return client.snapshot;
}
await direct.request({ type: "create_workspace", name: "Slow link", default_agent: "codex" });
const made = (await snapshot()).workspaces.find((each) => each.name === "Slow link");
await direct.request({ type: "add_project", workspace_id: made.id, source: "local", path: dir });
const project = (await snapshot()).projects.find((each) => each.path === dir).id;
/** Opens a session in the project and waits until its CLI has started. */
async function openSession() {
  const { session } = await direct.request({ type: "open_session", workspace_id: made.id, project_id: project, agent: "codex", title: "Uploads" });
  const id = session.id ?? session;
  for (let waited = 0; (direct.sessions.get(id)?.status ?? "starting") === "starting"; waited += 200) {
    if (waited > 40_000) throw new Error("the session did not start");
    await sleep(200);
  }
  return id;
}
if (option === "--prepare") {
  const beside = (name) => path.join(path.dirname(connectionFile), name);
  const prepared = { workspace: made.id, project };
  if (fs.existsSync(path.join(home, "bin/codex"))) {
    // Trusted in advance, or the app asks about the folder over whatever it shows.
    fs.mkdirSync(path.join(home, ".codex"), { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(home, ".codex/config.toml"), `\n[projects.${JSON.stringify(fs.realpathSync(dir))}]\ntrust_level = "trusted"\n`);
    prepared.session = await openSession();
    fs.writeFileSync(beside("upload.png"), noise(1860, 1878));
    fs.writeFileSync(beside("upload.bin"), randomBytes(10 * MIB));
  }
  fs.writeFileSync(beside("slow-link.json"), JSON.stringify(prepared), { mode: 0o600 });
  await direct.end();
  process.exit(0);
}
const { changes } = await direct.request({ type: "list_project_changes", project });
const edited = changes.find((each) => each.new?.path === "edited.txt");
const size = (bytes) => `${(bytes / MIB).toFixed(1)} MiB`;

const checks = [
  check("L1 file", DOWN, async (client) => {
    const { reply, bytes, parts } = await client.browse({ type: "read_project_file", project, path: "large.txt" });
    expect(reply.type === "project_file" && JSON.stringify(reply).includes(JSON.stringify(fs.readFileSync(path.join(dir, "large.txt"), "utf8")).slice(1, -1)), "another content arrived");
    return `${size(bytes)} in ${parts} parts`;
  }),
  check("L1 patch", DOWN, async (client) => {
    const change = { group: edited.group, old: edited.old, new: edited.new };
    const { reply, bytes, parts } = await client.browse({ type: "read_project_change", project, change });
    expect(reply.type === "project_change" && reply.patch, `answered with ${reply.type} ${reply.code ?? ""}`);
    return `${size(bytes)} in ${parts} parts`;
  }),
  check("L1 change list", DOWN, async (client) => {
    const { reply, bytes, parts } = await client.browse({ type: "list_project_changes", project });
    expect(reply.complete && reply.changes.length === 9_991, `${reply.changes?.length} changes, complete ${reply.complete}`);
    return `${reply.changes.length} changes, ${size(bytes)} in ${parts} parts`;
  }),
  check("L1 file copied in ranges", DOWN, async (client) => {
    const file = { kind: "project", project, path: "large.txt" };
    const parts = [];
    let version;
    for (let offset = 0, total = 1; offset < total; ) {
      const range = await client.request({ type: "read_file_range", file, offset, length: RANGE, ...(version && { version }) });
      ({ version, size: total } = range);
      parts.push(Buffer.from(range.data, "base64"));
      offset += parts.at(-1).length;
    }
    expect(digest(Buffer.concat(parts)) === digest(fs.readFileSync(path.join(dir, "large.txt"))), "another content arrived");
    return `${size(Buffer.concat(parts).length)} in ${parts.length} parts, identical`;
  }),
];

if (option === "--uploads") {
  const id = await openSession();
  console.log(`session: ${direct.sessions.get(id).status}`);
  const image = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), randomBytes(10 * MIB - 8)]);
  const file = randomBytes(10 * MIB);
  const run = path.join(home, ".octoboard/run", id);
  // An abandoned upload stops at a size no other upload passes through, by which its spool file is told from theirs.
  const stopped = 5 * MIB + 1000;
  const files = () => fs.readdirSync(run, { recursive: true, withFileTypes: true }).filter((each) => each.isFile()).map((each) => path.join(each.parentPath, each.name));
  const sized = (each) => fs.statSync(each, { throwIfNoEntry: false })?.size === stopped;
  const abandoned = (name, leave, wait) =>
    check(`L2 ${name}`, undefined, async () => {
      const other = await Client.connect({ downKbps: 8000, upKbps: 8000, latencyMs: 40 });
      const label = `${name.replaceAll(" ", "-")}.bin`;
      const upload = await other.upload("attachment", file, { session: id, name: label }, stopped);
      const spooled = files().filter(sized);
      expect(spooled.length === 1, `${spooled.length} spool files were seen half-way`);
      await leave(other, upload);
      await sleep(wait);
      const left = files().filter((each) => spooled.includes(each) || sized(each));
      const { dropped } = other;
      await other.end();
      expect(left.length === 0, "its file is still there");
      return `nothing left of the ${stopped} bytes sent${dropped ? ", connection gone" : ""}`;
    });
  checks.push(
    check("L2 image", UP, async (client) => {
      const upload = await client.upload("pasted_image", image, { session: id });
      const saved = await client.request({ type: "save_pasted_image", session: id, upload });
      expect(digest(fs.readFileSync(saved.path)) === digest(image), "another content was saved");
      return `${size(image.length)} in ${Math.ceil(image.length / PART)} parts, identical`;
    }),
    check("L2 attached file", UP, async (client) => {
      const upload = await client.upload("attachment", file, { session: id, name: "attached.bin" });
      const saved = await client.request({ type: "save_attachment", session: id, upload });
      expect(saved.path.startsWith(run) && digest(fs.readFileSync(saved.path)) === digest(file), "another content was saved");
      return `${size(file.length)} in ${Math.ceil(file.length / PART)} parts, identical`;
    }),
    check("control: the image in one frame is dropped", UP, (client) => client.request({ type: "save_pasted_image", session: id, data: image.toString("base64") }), { drops: true }),
  );
  // One after another, so that each sees only its own spool file; the last waits out the daemon's 60 s.
  checks.push(
    (async () => {
      await abandoned("upload discarded half-way", (other, upload) => other.request({ type: "delete_attachment_upload", upload }), 200);
      await abandoned("upload cut off half-way", (other) => other.link.close(), 1500);
      await abandoned("upload left half-way", () => {}, 63_000);
    })(),
  );
  await Promise.all(checks);
  await direct.request({ type: "archive_session", session: id }).catch((error) => console.log(`archive: ${error.message}`));
}
await Promise.all(checks);
await direct.end();
process.exit(results.every(Boolean) ? 0 : 1);
