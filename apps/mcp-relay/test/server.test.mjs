import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { createWebSocketStream, WebSocketServer } from "ws";
import { createServer as createHttpsServer } from "node:https";
import { createConnection } from "node:net";
import { test } from "node:test";
import { HANDSHAKE_WINDOW_MS, Handshakes, createIngress } from "../ingress/server.mjs";
import { CLOSE, CREDIT, DATA, OPEN, frame, parse } from "../src/protocol.mjs";
import { clientHello, ingressKey, labelA, labelB, record, zone } from "./relayTestSupport.mjs";
import { cert, key } from "./testCertificate.mjs";

const loopback = "127.0.0.1";

test("new ingress handshakes are bounded over a rolling window", () => {
  const handshakes = new Handshakes();
  const start = 100;
  const middle = start + HANDSHAKE_WINDOW_MS / 2;
  for (let attempt = 0; attempt < 128; attempt++) {
    assert.equal(handshakes.admit(attempt < 64 ? start : middle), true);
  }
  assert.equal(handshakes.admit(start + HANDSHAKE_WINDOW_MS - 1), false);
  for (let attempt = 0; attempt < 64; attempt++) {
    assert.equal(handshakes.admit(start + HANDSHAKE_WINDOW_MS), true);
  }
  assert.equal(handshakes.admit(middle + HANDSHAKE_WINDOW_MS - 1), false);
  assert.equal(handshakes.admit(middle + HANDSHAKE_WINDOW_MS), true);
});

async function listen(t, server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.listen(0, loopback);
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  await once(server, "listening");
  return server.address().port;
}

async function relay(t, ca = cert) {
  const hub = new WebSocketServer({ noServer: true });
  const https = createHttpsServer({ key, cert }, (_request, response) => response.writeHead(404).end());
  https.on("upgrade", (request, socket, head) => {
    const route = /^\/v1\/ingress\/([0-9a-f]{32})$/.exec(request.url ?? "");
    if (!route || request.headers.authorization !== "Bearer " + ingressKey) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    hub.handleUpgrade(request, socket, head, (ws) => hub.emit("connection", ws, request, route[1]));
  });
  const httpsPort = await listen(t, https);
  t.after(() => {
    for (const ws of hub.clients) ws.terminate();
    hub.close();
  });
  const gateway = createIngress({ relay: "wss://localhost:" + httpsPort, suffix: zone, secret: ingressKey, ca });
  const port = await listen(t, gateway);
  return {
    next: async (label) => {
      const [ws, request, actual] = await once(hub, "connection");
      assert.equal(actual, label);
      assert.equal(request.headers["sec-websocket-extensions"], undefined);
      const received = createWebSocketStream(ws, { readableObjectMode: true })[Symbol.asyncIterator]();
      return {
        ws,
        send: (type, payload) => ws.send(frame(type, label, payload)),
        next: async (type) => {
          const { value } = await received.next();
          const packet = value && parse(value);
          assert.ok(packet, "missing relay frame");
          assert.equal(packet.type, type);
          assert.equal(packet.id, label);
          return packet.payload;
        },
      };
    },
    connect: async () => {
      const socket = createConnection({ port, host: loopback });
      await once(socket, "connect");
      t.after(() => socket.destroy());
      return socket;
    },
  };
}

async function attach(relay, tcp, label, tail = Buffer.alloc(0)) {
  const attached = relay.next(label);
  const hello = clientHello({ hosts: [label + "." + zone] });
  const prefix = record(hello.subarray(0, 21), 0x301);
  const rest = Buffer.concat([record(hello.subarray(21)), tail]);
  await write(tcp, prefix.subarray(0, 3));
  await write(tcp, prefix.subarray(3));
  await write(tcp, rest);
  return { wire: Buffer.concat([prefix, rest]), ...await attached };
}

function write(socket, bytes) {
  return new Promise((resolve, reject) => socket.write(bytes, (error) => error ? reject(error) : resolve()));
}

async function readBytes(socket, length) {
  for (;;) {
    const chunk = socket.read(length);
    if (chunk !== null) return chunk;
    assert.ok(!socket.readableEnded, "TCP connection closed before its reply");
    await once(socket, "readable");
  }
}

async function receivePrefix(connection, length) {
  const received = [];
  let total = 0;
  while (total < length) {
    const bytes = await connection.next(DATA);
    received.push(bytes);
    total += bytes.length;
    connection.send(CREDIT);
  }
  return Buffer.concat(received);
}

test("TCP ingress preserves fragmented TLS bytes and replies on each of two isolated connections", async (t) => {
  const gateway = await relay(t);
  const a = await gateway.connect();
  const b = await gateway.connect();
  const aRemote = await attach(gateway, a, labelA, Buffer.of(0, 17, 19, 255));
  const bRemote = await attach(gateway, b, labelB, Buffer.of(255, 0));
  aRemote.send(OPEN);
  bRemote.send(OPEN);
  assert.deepEqual(await receivePrefix(bRemote, bRemote.wire.length), bRemote.wire);
  assert.deepEqual(await receivePrefix(aRemote, aRemote.wire.length), aRemote.wire);

  for (const [socket, upstream, bytes] of [[a, aRemote, Buffer.of(128, 0)], [b, bRemote, Buffer.of(255, 31, 13)]]) {
    const reply = readBytes(socket, bytes.length);
    upstream.send(DATA, bytes);
    assert.deepEqual(await reply, bytes);
    assert.deepEqual(await upstream.next(CREDIT), Buffer.alloc(0));
  }
  const aEnded = once(a, "close");
  const aRemoteEnded = once(aRemote.ws, "close");
  aRemote.send(CLOSE);
  await Promise.all([aEnded, aRemoteEnded]);
  const bEnded = once(bRemote.ws, "close");
  const proof = Buffer.from("still routed");
  await write(b, proof);
  assert.deepEqual(await receivePrefix(bRemote, proof.length), proof);
  b.destroy();
  await bEnded;
});

test("TCP ingress refuses malformed input, wrong zones and untrusted relay TLS", async (t) => {
  const gateway = await relay(t);
  for (const input of [
    Buffer.from("HEAD / HTTP/1.1\r\n\r\n"),
    Buffer.from("CONNECT other.test:443 HTTP/1.1\r\n\r\n"),
    record(clientHello({ hosts: [labelA + ".other.test"] })),
  ]) {
    const tcp = await gateway.connect();
    const closed = once(tcp, "close");
    tcp.on("data", () => assert.fail("refused connection carried a payload"));
    await write(tcp, input);
    await closed;
  }
  const untrusted = await relay(t, "");
  const tcp = await untrusted.connect();
  const closed = once(tcp, "close");
  tcp.on("data", () => assert.fail("untrusted connection carried a payload"));
  await write(tcp, record(clientHello()));
  await closed;
});

test("TCP ingress closes on refusal or data sent before admission", async (t) => {
  const gateway = await relay(t);
  for (const [type, payload] of [[CLOSE, undefined], [DATA, Buffer.from("not yet authorized")]]) {
    const tcp = await gateway.connect();
    const upstream = await attach(gateway, tcp, labelA);
    const ended = once(tcp, "close");
    const remoteEnded = once(upstream.ws, "close");
    tcp.on("data", () => assert.fail("relay payload reached TCP before admission"));
    upstream.send(type, payload);
    await Promise.all([ended, remoteEnded]);
  }
});

test("invalid TCP ingress settings are rejected before listening", () => {
  const base = { relay: "wss://localhost:23456", suffix: zone, secret: ingressKey, ca: cert };
  for (const settings of [{ relay: "ws://localhost:23456" }, { suffix: "" }, { secret: "wrong" }]) {
    assert.throws(() => createIngress({ ...base, ...settings }), /Invalid ingress configuration/);
  }
});
