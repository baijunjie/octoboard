import { DurableObject } from "cloudflare:workers";
import { Ownership } from "../../../packages/worker-runtime/transfer/ownership.mjs";
import { transfer } from "../../../packages/worker-runtime/transfer/service.mjs";
import { relayOwner } from "./transfer.mjs";
import { Bandwidth, budget, charge, usageSummary } from "./usage.mjs";
import { configured, refuse } from "./edge.mjs";
import { OPEN, DATA, CREDIT, CLOSE, WINDOW, ID, MAX_CONTROL, MAX_STREAMS, frame, parse } from "./protocol.mjs";

export { default } from "./edge.mjs";

const MAX_SOCKETS = 2048;
const PENDING_MS = 15000;
const state = (ws) => ws.deserializeAttachment();
const active = (ws) => ws?.readyState === 1 && !state(ws)?.closed;
const bytes = (value, size) => Array.isArray(value) && value.length === size && value.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);

// Only forward the small public binding. An untrusted device must never
// be able to overflow or break the authority's shared control channel.
function validBinding(value) {
  return value && Object.keys(value).length === 4 && bytes(value.device_id, 16)
    && bytes(value.public_key, 32) && Number.isSafeInteger(value.generation) && value.generation > 0;
}

function send(ws, data) {
  try {
    if (!active(ws)) return false;
    ws.send(data);
    return true;
  } catch {
    return false;
  }
}

function control(ws, value) {
  return send(ws, JSON.stringify(value));
}

function close(ws, code) {
  try {
    if (ws.readyState === 1) ws.close(code, "");
  } catch {
    // The peer already left. Its binding is invalidated before closing.
  }
}

export class Relay extends DurableObject {
  #owner;
  #limits;
  #bandwidth = new Bandwidth();
  #serving = false;

  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      try {
        this.#limits = budget(env);
        this.#owner = await relayOwner(ctx, env, () => !ctx.getWebSockets().some(active), this.#limits);
        this.#refresh();
      } catch {
        this.#stop();
      }
    });
  }

  #stop() {
    this.#serving = false;
    for (const ws of this.ctx.getWebSockets()) this.drop(ws);
  }

  #refresh() {
    if (!this.#owner || (Ownership.provisioned(this.ctx.storage) && this.#owner.status().phase === "active")) {
      this.#serving = true;
    } else this.#stop();
  }

  // Only available to the operator through the private binding. Do not
  // expose a list of device labels, addresses or connection identifiers.
  metrics() {
    let tunnels = 0;
    let streams = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (!active(ws)) continue;
      const { phase, role } = state(ws);
      if (phase !== "online") continue;
      if (role === "device") tunnels++;
      if (role === "ingress") streams++;
    }
    return { serving: this.#serving, tunnels, streams, ...usageSummary(this.ctx.storage.kv, Date.now(), this.#limits) };
  }

  // Private object RPC only. Drain tears down both legs before the caller
  // can freeze. No stream or pending registration is ever restored.
  async transfer(command, value) {
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      if (!this.#owner) return;
      try {
        const reply = await transfer(this.#owner, command, value);
        this.#refresh();
        if (command === "drain") await this.ctx.storage.deleteAlarm();
        return { reply };
      } catch {
        this.#refresh();
      }
    });
    if (!result) throw new Error("State transfer refused");
    return result.reply;
  }

  live(tag) {
    return this.ctx.getWebSockets(tag).find(active);
  }

  computer(label) {
    return this.ctx.getWebSockets("host/" + label).find((ws) => active(ws) && state(ws).phase === "online");
  }

  drop(ws, code = 4000) {
    const a = state(ws);
    if (!a || a.closed) return;
    // A WebSocket close frame can precede TCP teardown by several
    // seconds. Release the ingress's public socket on the protocol signal.
    if (a.role === "ingress") send(ws, frame(CLOSE, a.id));
    ws.serializeAttachment({ closed: true });
    close(ws, code);
    if (a.role === "authority") {
      for (const child of this.ctx.getWebSockets("authority/" + a.id)) this.drop(child);
    } else if (a.role === "device") {
      for (const stream of this.ctx.getWebSockets("owner/" + a.id)) this.drop(stream);
      if (a.authority) control(this.live("authority-id/" + a.authority), { op: "forget", id: a.id });
    } else if (a.phase !== "waiting") {
      send(this.live("device/" + a.owner), frame(CLOSE, a.id));
    }
  }

  async fetch(request) {
    if (!this.#serving || !configured(this.env)) return refuse(503);
    const role = request.headers.get("Relay-Role");
    const label = request.headers.get("Relay-Label");
    if (!["authority", "ingress", "device"].includes(role) || (role !== "authority" && !ID.test(label ?? ""))) return refuse(400);
    const pending = role !== "authority" ? await this.ctx.storage.getAlarm() : null;
    if (!this.#serving) return refuse(503);
    const authority = this.live("authority");
    const id = crypto.randomUUID().replaceAll("-", "");
    const a = { id, role, label };
    let tags;
    if (role === "authority") {
      if (authority) this.drop(authority, 4001);
      tags = ["authority", "authority-id/" + id];
    } else {
      if (!authority) return refuse(503);
      if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return refuse(429);
      a.authority = state(authority).id;
      a.until = Date.now() + PENDING_MS;
      a.phase = "waiting";
      tags = ["authority/" + a.authority];
      if (role === "device") {
        const preceding = this.ctx.getWebSockets("host/" + label).filter(active);
        if (preceding.length >= 3) return refuse(429);
        // Snapshot order across hibernation, including concurrent challenges.
        // An unauthenticated arrival may never evict a working connection.
        a.preceding = preceding.map((peer) => state(peer).id);
        tags.push("host/" + label, "device/" + id);
      } else {
        const device = this.computer(label);
        if (!device || state(device).authority !== a.authority) return refuse(404);
        a.owner = state(device).id;
        if (this.ctx.getWebSockets("owner/" + a.owner).filter(active).length >= MAX_STREAMS) return refuse(429);
        tags.push("owner/" + a.owner, "stream/" + id);
        a.up = 0;
        a.down = 0;
      }
    }
    const [client, server] = Object.values(new globalThis.WebSocketPair());
    this.ctx.acceptWebSocket(server, tags);
    server.serializeAttachment(a);
    if (role === "ingress" && !control(authority, { op: "open", id: a.owner, stream: id })) this.drop(server);
    if (a.until && (!pending || a.until < pending)) await this.ctx.storage.setAlarm(a.until);
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    if (!this.#serving) return;
    const now = Date.now();
    let next = Infinity;
    for (const ws of this.ctx.getWebSockets()) {
      if (!active(ws)) continue;
      const { until } = state(ws);
      if (until <= now) this.drop(ws);
      else if (until) next = Math.min(next, until);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
  }

  open(peer, stream) {
    const device = this.live("device/" + stream.owner);
    if (!device || stream.until <= Date.now()) return this.drop(peer);
    peer.serializeAttachment({ ...stream, phase: "opening" });
    if (!send(device, frame(OPEN, stream.id))) this.drop(peer);
  }

  ready(device, a) {
    for (const previous of a.preceding) {
      const old = this.live("device/" + previous);
      if (old) this.drop(old, 4001);
    }
    delete a.preceding;
    delete a.until;
    device.serializeAttachment({ ...a, phase: "online" });
    if (!control(device, { ready: true })) this.drop(device);
  }

  registration(ws, a, value) {
    const authority = this.live("authority-id/" + a.authority);
    if (a.phase === "waiting" && validBinding(value) && value.hostname === a.label + "." + this.env.RELAY_ZONE) {
      ws.serializeAttachment({ ...a, phase: "challenging" });
      if (control(authority, { op: "begin", id: a.id, binding: value })) return;
    } else if (a.phase === "challenge" && bytes(value?.proof, 64)) {
      ws.serializeAttachment({ ...a, phase: "verifying" });
      if (control(authority, { op: "finish", id: a.id, proof: value.proof })) return;
    }
    this.drop(ws);
  }

  decision(authority, message) {
    const { op, id, stream, nonce, connection, hostname } = message;
    if (!ID.test(id)) throw new Error("unknown device");
    const device = this.live("device/" + id);
    if (!device) return;
    const a = state(device);
    if (a.authority !== authority.id) return;
    if (op === "deny" || op === "revoke") return this.drop(device, 4003);
    if (a.until <= Date.now()) return this.drop(device);
    if (op === "challenge" && a.phase === "challenging" && bytes(nonce, 32) && bytes(connection, 32)) {
      device.serializeAttachment({ ...a, phase: "challenge" });
      if (!control(device, { nonce, connection })) this.drop(device);
    } else if (op === "ready" && a.phase === "verifying" && hostname === a.label + "." + this.env.RELAY_ZONE) {
      this.ready(device, a);
    } else if (op === "allow" && a.phase === "online" && ID.test(stream)) {
      const peer = this.live("stream/" + stream);
      if (!peer) return;
      const p = state(peer);
      if (p.owner !== id || p.phase !== "waiting") return;
      this.open(peer, p);
    } else this.drop(device);
  }

  relay(ws, a, message) {
    const packet = parse(new Uint8Array(message));
    if (!packet) return this.drop(ws);
    const { id, type } = packet;
    const upstream = a.role === "ingress";
    const stream = upstream ? ws : this.live("stream/" + id);
    if (!stream) return;
    const s = state(stream);
    if (upstream && s.id !== id) return this.drop(stream);
    if (!upstream && (s.owner !== a.id || a.phase !== "online")) return;
    const device = this.live("device/" + s.owner);
    if (!device || state(device).phase !== "online" || s.until <= Date.now() || type === CLOSE) return this.drop(stream);
    if (type === OPEN && !upstream && s.phase === "opening") {
      s.phase = "online";
      delete s.until;
    } else if (s.phase === "online" && type !== OPEN) {
      const counter = (type === DATA) === upstream ? "up" : "down";
      if (type === DATA) s[counter]++;
      if (type === CREDIT) s[counter]--;
      if (s[counter] > WINDOW || s[counter] < 0) return this.drop(stream);
    } else return this.drop(stream);
    if (type === DATA) {
      const now = Date.now();
      const size = packet.payload.length;
      if (!this.#bandwidth.admit(now, s.label, size)) return this.drop(stream);
      const record = () => charge(this.ctx.storage.kv, now, s.label, upstream, size, this.#limits);
      const result = this.#owner ? this.#owner.write(record) : this.ctx.storage.transactionSync(record);
      if (result === "warning") console.warn("MCP relay monthly transfer warning");
      else if (result !== "accepted") return this.drop(stream);
    }
    stream.serializeAttachment(s);
    if (!send(upstream ? device : stream, message)) this.drop(stream);
  }

  webSocketMessage(ws, message) {
    try {
      if (!active(ws)) return;
      const a = state(ws);
      if (!this.#serving || !configured(this.env) || a.until <= Date.now()
        || (a.role !== "authority" && !this.live("authority-id/" + a.authority))) return this.drop(ws);
      if (typeof message !== "string") {
        if (a.role === "authority") return this.drop(ws);
        return this.relay(ws, a, message);
      }
      if (message.length > MAX_CONTROL) return this.drop(ws);
      const value = JSON.parse(message);
      if (a.role === "authority") this.decision(a, value);
      else if (a.role === "device") this.registration(ws, a, value);
      else this.drop(ws);
    } catch {
      this.drop(ws);
    }
  }

  webSocketClose(ws) {
    this.drop(ws);
  }

  webSocketError(ws) {
    this.drop(ws);
  }
}
