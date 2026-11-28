import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import net from "node:net";
import { test } from "node:test";
import { Lane, Link } from "./link.mjs";

async function echoServer(t) {
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    // A link taken down resets its connections.
    socket.on("error", () => {});
    socket.pipe(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return server.address().port;
}

async function sendThrough(link, data) {
  const socket = net.connect({ host: "127.0.0.1", port: link.port });
  const received = [];
  socket.on("data", (piece) => received.push(piece));
  socket.end(data);
  await once(socket, "close");
  return Buffer.concat(received);
}

test("a lane spaces data at its rate, after its latency, and holds its sender back", () => {
  const lane = new Lane();
  lane.bytesPerSecond = 1000;
  lane.latencyMs = 50;
  assert.deepEqual(lane.take(100, 0), { arrivesAt: 150, waitMs: 0 });
  assert.deepEqual(lane.take(400, 0), { arrivesAt: 550, waitMs: 300 });
  // An idle link saves nothing up.
  assert.deepEqual(lane.take(100, 10_000), { arrivesAt: 10_150, waitMs: 0 });
});

test("a link carries every byte in order, slowed or not", async (t) => {
  const port = await echoServer(t);
  const link = new Link(() => port);
  await link.open();
  t.after(() => link.close());
  const data = Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7) % 251));
  assert.ok((await sendThrough(link, data)).equals(data));
  link.throttle({ downKbps: 8000, upKbps: 8000, latencyMs: 20 });
  const from = performance.now();
  assert.ok((await sendThrough(link, data)).equals(data));
  assert.ok(performance.now() - from >= 200, "200 kB at 1 MB/s takes at least 0.2 seconds");
  // At least: a program that looks at new listening ports, as a running Octoboard does, may connect as well.
  assert.ok(link.counts().bytesUp >= 400_000);
  assert.ok(link.counts().bytesDown >= 400_000);
});

test("a link taken down drops its connections and comes back on the same port", async (t) => {
  const port = await echoServer(t);
  const link = new Link(() => port);
  await link.open();
  t.after(() => link.close());
  const before = link.port;
  const socket = net.connect({ host: "127.0.0.1", port: before });
  socket.on("error", () => {});
  await once(socket, "connect");
  socket.write("held");
  await once(socket, "data");
  // `once` would reject at the reset, which is what is expected here.
  const dropped = new Promise((resolve) => socket.on("close", resolve));
  await Promise.all([dropped, link.close()]);
  const refused = net.connect({ host: "127.0.0.1", port: before });
  const error = await new Promise((resolve) => refused.on("error", resolve));
  assert.equal(error.code, "ECONNREFUSED");
  await link.open();
  assert.equal(link.port, before);
  assert.equal((await sendThrough(link, Buffer.from("again"))).toString(), "again");
});

test("a slowed link keeps the order of data that arrives less than a millisecond apart", async (t) => {
  const port = await echoServer(t);
  const link = new Link(() => port);
  link.throttle({ downKbps: 200_000, upKbps: 200_000, latencyMs: 20 });
  await link.open();
  t.after(() => link.close());
  const sent = Array.from({ length: 12 }, () => randomBytes(200_000));
  const received = await Promise.all(sent.map((data) => sendThrough(link, data)));
  assert.equal(received.filter((data, index) => data.equals(sent[index])).length, sent.length);
});

test("a link sped up while data is on its way keeps the order", async (t) => {
  const port = await echoServer(t);
  const link = new Link(() => port);
  link.throttle({ downKbps: 8000, upKbps: 8000, latencyMs: 200 });
  await link.open();
  t.after(() => link.close());
  const data = randomBytes(400_000);
  const received = sendThrough(link, data);
  await new Promise((resolve) => setTimeout(resolve, 250));
  link.throttle();
  assert.ok((await received).equals(data));
});
