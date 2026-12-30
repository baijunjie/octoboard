import { createServer } from "node:net";
import { performance } from "node:perf_hooks";
import WebSocket from "ws";
import { CHUNK, CLOSE, CREDIT, DATA, HEADER, KEY, OPEN, WINDOW, frame, origin, parse, zone } from "../src/protocol.mjs";
import { Hello } from "./hello.mjs";

const SETUP_MS = 15000;
const IDLE_MS = 5 * 60000;
export const HANDSHAKE_WINDOW_MS = 1000;
const CONNECTIONS = 256;

// Bound work before parsing a ClientHello or opening an upstream socket.
// Existing connections continue to share the relay's bandwidth budget.
export class Handshakes {
  #recent = [];

  admit(now) {
    while (this.#recent.length && now - this.#recent[0] >= HANDSHAKE_WINDOW_MS) this.#recent.shift();
    if (this.#recent.length >= 128) return false;
    this.#recent.push(now);
    return true;
  }
}

export function createIngress({ relay, suffix, secret, ca }) {
  if (!origin(relay) || !zone(suffix) || !KEY.test(secret)) throw new Error("Invalid ingress configuration");
  const attempts = new Handshakes();
  const server = createServer((socket) => {
    if (!attempts.admit(performance.now())) return socket.destroy();
    let hello = new Hello();
    let prefix;
    let ws;
    let stream;
    let outstanding = 0;
    let writing = 0;
    let done = false;
    const setup = setTimeout(stop, SETUP_MS);
    function stop() {
      if (done) return;
      done = true;
      clearTimeout(setup);
      ws?.terminate();
      socket.destroy();
    }
    function receive(bytes, binary) {
      const packet = binary && parse(bytes);
      if (!packet || done || packet.type === CLOSE) return stop();
      const { id, type, payload } = packet;
      if (!stream) {
        if (type !== OPEN) return stop();
        clearTimeout(setup);
        stream = id;
        socket.setTimeout(IDLE_MS, stop);
        pump();
      } else if (stream !== id) stop();
      else if (type === DATA && writing < WINDOW) {
        writing++;
        socket.write(payload, (error) => {
          if (error) return stop();
          writing--;
          if (!done) ws.send(frame(CREDIT, id));
        });
      } else if (type === CREDIT && outstanding > 0) {
        outstanding--;
        pump();
      } else stop();
    }

    function open(label) {
      ws = new WebSocket(relay + "/v1/ingress/" + label, {
        ca,
        headers: { Authorization: "Bearer " + secret },
        perMessageDeflate: false,
        followRedirects: false,
        handshakeTimeout: SETUP_MS,
        maxPayload: CHUNK + HEADER,
      });
      ws.on("error", stop);
      ws.on("close", stop);
      ws.on("message", receive);
    }

    // Stop reading the socket as soon as the peer's receive window fills.
    // Other streams on the same computer continue independently.
    function pump() {
      if (done) return;
      try {
        if (hello) {
          while (socket.readableLength) {
            const chunk = socket.read(Math.min(socket.readableLength, hello.remaining));
            if (!chunk) return;
            const result = hello.push(chunk, suffix);
            if (!result) continue;
            hello = undefined;
            prefix = result.bytes;
            open(result.label);
            return;
          }
          return;
        }
        while (stream && outstanding < WINDOW && (prefix.length || socket.readableLength)) {
          const chunk = prefix.length ? prefix.subarray(0, CHUNK) : socket.read(Math.min(socket.readableLength, CHUNK));
          if (!chunk) return;
          prefix = prefix.subarray(chunk.length);
          outstanding++;
          ws.send(frame(DATA, stream, chunk));
        }
      } catch {
        stop();
      }
    }

    socket.on("error", stop);
    socket.on("close", stop);
    socket.on("end", stop);
    socket.on("readable", pump);
  });
  server.maxConnections = CONNECTIONS;
  return server;
}
