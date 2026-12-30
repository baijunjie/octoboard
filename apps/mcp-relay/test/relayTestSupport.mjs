import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Log, Miniflare, convertV4MiniflareOptions } from "miniflare";
import { CLOSE, DATA, OPEN, frame, parse } from "../src/protocol.mjs";

export const labelA = "a".repeat(32);
export const labelB = "b".repeat(32);
export const zone = "secure.mcp.test";
export const authorityKey = "1".repeat(64);
export const ingressKey = "2".repeat(64);
export const origin = "https://relay.mcp.test";
export const usageDay = Date.UTC(2026, 0, 8) / 86400000;
const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));

export const relayVars = config.vars;
export const deviceBurst = config.ratelimits.find(({ name }) => name === "ADMISSIONS").simple.limit;

export async function startRelay(t, { bindings = {}, fixture, persistence } = {}) {
  const entry = fixture ?? config.main;
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../" + entry, import.meta.url))],
    bundle: true, write: false, format: "esm", external: ["cloudflare:workers"],
  });
  const [object] = config.durable_objects.bindings;
  const logs = [];
  class Capture extends Log {
    log(message) { logs.push(String(message)); }
  }
  const mf = new Miniflare(convertV4MiniflareOptions({
    cf: false, logRequests: false, unsafeInspectDurableObjects: true, resourcePersistencePath: persistence,
    log: new Capture(), handleStructuredLogs: (record) => logs.push(record),
    workers: [{
      name: "relay", modules: true, script: outputFiles[0].text, compatibilityDate: config.compatibility_date,
      bindings: {
        ...config.vars, RELAY_MODE: "on", RELAY_ORIGIN: origin.replace("https:", "wss:"), RELAY_ZONE: zone,
        AUTHORITY_KEY: authorityKey, INGRESS_KEY: ingressKey,
        TEST_USAGE_MS: usageDay * 86400000,
        ...bindings,
      },
      durableObjects: { [object.name]: { className: object.class_name, useSQLite: true } },
      ratelimits: Object.fromEntries(config.ratelimits.map(({ name, ...limit }) => [name, limit])),
    }],
  }));
  const sockets = new Set();
  t.after(async () => {
    for (const socket of sockets) {
      if (socket.readyState === 1) {
        socket.accept();
        socket.close(1000);
      }
    }
    await mf.dispose();
  });
  const worker = await mf.getWorker();
  const namespace = await mf.getDurableObjectNamespace(object.name);
  const ownName = "v1";
  const request = async (path, headers = {}) => {
    const response = await worker.fetch(origin + path, {
      headers: { Upgrade: "websocket", "CF-Connecting-IP": "192.0.2.1", ...headers },
      redirect: "manual",
    });
    if (response.webSocket) {
      const socket = response.webSocket;
      sockets.add(socket);
      socket.addEventListener("close", () => sockets.delete(socket), { once: true });
    }
    return response;
  };
  const connect = async (path, key) => {
    const result = await request(path, key === undefined ? {} : { Authorization: "Bearer " + key });
    assert.equal(result.status, 101, path);
    return peer(result.webSocket);
  };
  return {
    request, worker, logs,
    object: () => namespace.getByName(ownName),
    async transfer(command, value, name = ownName) {
      const { reply, error } = await worker.testTransfer(name, command, value);
      if (error) throw new Error(error);
      return reply;
    },
    authority: () => connect("/v1/authority", authorityKey),
    device: (label) => connect("/v1/device/" + label),
    ingress: (label) => connect("/v1/ingress/" + label, ingressKey),
    evict: () => mf.unsafeEvictDurableObject("relay", object.class_name, { name: ownName, webSockets: "hibernate" }),
    storage: () => mf.unsafeGetDurableObjectStorage("relay", object.class_name, { name: ownName }),
  };
}

function peer(socket) {
  let finish;
  const closed = new Promise((resolve) => { finish = resolve; });
  const backlog = [];
  let reader;
  let terminal;
  let closing = false;
  socket.addEventListener("message", ({ data }) => {
    if (reader) {
      reader.resolve(data);
      reader = undefined;
    } else backlog.push(data);
  });
  socket.addEventListener("close", ({ code }) => {
    terminal = Error("Socket closed before message (" + code + ")");
    reader?.reject(terminal);
    reader = undefined;
    finish(code);
  }, { once: true });
  socket.accept();
  const read = () => {
    if (backlog.length) return Promise.resolve(backlog.shift());
    if (terminal) return Promise.reject(terminal);
    assert.equal(reader, undefined, "only one pending read per peer");
    return new Promise((resolve, reject) => { reader = { resolve, reject }; });
  };
  return {
    closed, read,
    close() {
      if (closing || terminal) return;
      closing = true;
      socket.close(1000);
    },
    send: (value) => socket.send(value),
    json: async () => JSON.parse(await read()),
    reply: (value) => socket.send(JSON.stringify(value)),
  };
}

export function binding(label) {
  const byte = Number.parseInt(label[0], 16);
  return { device_id: Array(16).fill(byte), public_key: Array(32).fill(byte), generation: 1, hostname: label + "." + zone };
}

export async function registration(relay, authority, label) {
  const device = await relay.device(label);
  const route = binding(label);
  device.reply(route);
  const begin = await authority.json();
  assert.deepEqual(begin, { op: "begin", id: begin.id, binding: route });
  assert.match(begin.id, /^[0-9a-f]{32}$/);
  const nonce = Array(32).fill(1);
  const connection = Array(32).fill(2);
  return {
    ...device,
    id: begin.id,
    async prove() {
      authority.reply({ op: "challenge", id: begin.id, nonce, connection });
      assert.deepEqual(await device.json(), { nonce, connection });
      const proof = Array(64).fill(3);
      device.reply({ proof });
      assert.deepEqual(await authority.json(), { op: "finish", id: begin.id, proof });
    },
    async approve() {
      authority.reply({ op: "ready", id: begin.id, hostname: route.hostname });
      assert.deepEqual(await device.json(), { ready: true });
    },
  };
}

export async function register(relay, authority, label, accept = true) {
  const device = await registration(relay, authority, label);
  await device.prove();
  if (accept) {
    await device.approve();
  } else {
    authority.reply({ op: "deny", id: device.id });
    assert.equal(await device.closed, 4003);
    assert.deepEqual(await authority.json(), { op: "forget", id: device.id });
  }
  return device;
}

export async function expectFrame(peer, type, id, bytes = Buffer.alloc(0)) {
  const raw = await peer.read();
  assert.notEqual(typeof raw, "string");
  const packet = parse(new Uint8Array(raw));
  assert.ok(packet, "invalid stream frame");
  assert.deepEqual({ ...packet, payload: Buffer.from(packet.payload) }, { type, id, payload: bytes });
}

export async function stream(relay, authority, device, label) {
  const ingress = await relay.ingress(label);
  const { stream: id, ...admission } = await authority.json();
  assert.deepEqual(admission, { op: "open", id: device.id });
  assert.match(id, /^[0-9a-f]{32}$/);
  authority.reply({ op: "allow", id: device.id, stream: id });
  await expectFrame(device, OPEN, id);
  device.send(frame(OPEN, id));
  await expectFrame(ingress, OPEN, id);
  return { ...ingress, id };
}

export async function forward(from, to, id, bytes, type = DATA) {
  from.send(frame(type, id, bytes));
  await expectFrame(to, type, id, bytes);
}

export async function expectIngressClose(client, id = client.id) {
  await expectFrame(client, CLOSE, id);
  // Like the real ingress, start tearing down the socket on CLOSE without
  // waiting for the Worker runtime's transport-level close event.
  client.close();
}

export async function closeStream(client, device) {
  client.close();
  await expectFrame(device, CLOSE, client.id);
}

function number(value, width) {
  const bytes = Buffer.alloc(width);
  bytes.writeUIntBE(value, 0, width);
  return bytes;
}

function vector(width, ...parts) {
  const data = Buffer.concat(parts);
  return Buffer.concat([number(data.length, width), data]);
}

function extension(type, bytes) {
  return Buffer.concat([number(type, 2), vector(2, bytes)]);
}

export function record(payload, version = 0x303) {
  return Buffer.concat([Buffer.of(22), number(version, 2), vector(2, payload)]);
}

// A synthetic TLS handshake message. Nested lengths are independent of the ingress parser.
export function clientHello({ hosts = [labelA + "." + zone], versions = [0x304, 0x303], duplicateSni = false, duplicateVersion = false } = {}) {
  const names = hosts.map((host) => Buffer.concat([Buffer.of(0), vector(2, Buffer.from(host, "latin1"))]));
  const sni = extension(0, vector(2, ...names));
  const supported = extension(43, vector(1, ...versions.map((version) => number(version, 2))));
  return Buffer.concat([
    Buffer.of(1),
    vector(3, number(0x303, 2), Buffer.alloc(32, 13), Buffer.of(0), vector(2, number(0x1301, 2)), vector(1, Buffer.of(0)),
      vector(2, sni, ...(duplicateSni ? [sni] : []), supported, ...(duplicateVersion ? [supported] : []))),
  ]);
}
