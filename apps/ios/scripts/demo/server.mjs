import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { scenarios } from "./scenes.mjs";

const run = promisify(execFile);
const sim = async (...args) => (await run("xcrun", ["simctl", ...args], { timeout: 30000 })).stdout.trim();
const asset = (name) => readFile(new URL(name, import.meta.url), "utf8");
const strings = JSON.parse(await asset("zh-CN.json"));
const presets = scenarios(strings.notice);
const app = fileURLToPath(new URL("../../build/DerivedData/Build/Products/Debug-iphonesimulator/Octoboard.app", import.meta.url));
const bundle = "dev.octoboard.ios";

// A name alone could select somebody else's simulator. Only reuse the UUID returned by our own create.
async function dedicatedDevice() {
  const dir = join(homedir(), "Library/Application Support/Octoboard-iOS-Demo");
  const marker = join(dir, "udid");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const devices = Object.values(JSON.parse(await sim("list", "-j", "devices")).devices).flat();
  const matches = devices.filter((device) => device.name === strings.device);
  let id;
  try {
    id = (await readFile(marker, "utf8")).trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (matches.length) throw new Error(strings.untrusted, { cause: error });
    id = await sim("create", strings.device, "iPhone 17 Pro");
    await writeFile(marker, id, { flag: "wx", mode: 0o600 });
    return id;
  }
  if (matches.length !== 1 || matches[0].udid !== id || !matches[0].isAvailable) throw new Error(strings.untrusted);
  return id;
}

const token = randomBytes(32).toString("hex");
const ids = Object.values(strings.groups).flatMap(Object.keys);
if (ids.some((id) => !presets.has(id)) || new Set(ids).size !== presets.size) throw new Error("Scene labels and presets differ");
const assets = new Map([
  ["/", ["text/html", (await asset("index.html")).replace("{{expired}}", strings.expired)]],
  ["/catalog.js", ["text/javascript", await asset("catalog.js")]],
  ["/catalog.css", ["text/css", await asset("catalog.css")]],
]);
await access(join(app, "zh-Hans.lproj/DemoToast.strings")).catch(() => {
  throw new Error("Build the Debug simulator app first: pnpm --filter @octoboard/ios build");
});
const id = await dedicatedDevice();
await run("xcrun", ["simctl", "bootstatus", id, "-b"], { timeout: 600000 });
await run("open", ["-a", "Simulator", "--args", "-CurrentDeviceUDID", id, "-OpenDeviceOnStart", "NO"]);
await sim("install", id, app);

let current;
async function launch(scene, appearance) {
  await sim("ui", id, "appearance", appearance);
  await sim("launch", "--terminate-running-process", id, bundle, ...presets.get(scene));
  current = { scene, appearance };
}
await launch("gallery", "light");

let busy = false;
const host = "127.0.0.1";
const server = createServer(async (req, res) => {
  const authority = host + ":" + server.address().port;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
  const reply = (status, data = "", type = "text/plain") => {
    res.writeHead(status, { "Content-Type": type + "; charset=utf-8" });
    res.end(data);
  };
  if (req.headers.host !== authority) return reply(403);
  if (req.method === "GET" && assets.has(req.url)) {
    const [type, data] = assets.get(req.url);
    return reply(200, data, type);
  }
  if (req.method !== "POST" || req.headers.origin !== "http://" + authority || req.headers.authorization !== "Bearer " + token) return reply(403);
  if (req.url === "/catalog") return reply(200, JSON.stringify({ strings, current }), "application/json");
  const scene = req.headers["x-scene"];
  const appearance = req.headers["x-appearance"];
  if (req.url !== "/launch" || !presets.has(scene) || !["light", "dark"].includes(appearance)) return reply(400);
  if (busy) return reply(409);
  busy = true;
  try {
    await launch(scene, appearance);
    reply(200);
  } catch (error) {
    console.error(error.message);
    reply(500);
  } finally {
    busy = false;
  }
});
server.listen(0, host, async () => {
  const url = "http://" + host + ":" + server.address().port + "/#" + token;
  console.log(url);
  await run("open", [url]).catch(() => console.error(strings.openManually));
});
