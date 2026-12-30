import { DurableObject } from "cloudflare:workers";
import { Ownership } from "../../../packages/worker-runtime/transfer/ownership.mjs";
import { transfer } from "../../../packages/worker-runtime/transfer/service.mjs";
import { directOwner } from "./transfer.mjs";
import { Budget, capacity, hour, lease } from "./budget.mjs";
import { disabled, response, serviceMode, settings, unavailable, upgrade } from "./edge.mjs";
import { admission, digest, Refusal, signal, utf8 } from "./wire.mjs";

export default {
  fetch(request, env) {
    return upgrade(request, env, Date.now());
  },
};

function close(ws, error, code = 1008) {
  if (!ws || ws.readyState > 1) return;
  try {
    if (error) ws.send(JSON.stringify({ v: 1, error }));
  } finally {
    ws.close(code, error === "busy" ? "Registration replaced" : "");
  }
}

function attachment(ws) {
  const a = ws.deserializeAttachment();
  if (!a || (a.role === "computer" && !Array.isArray(a.late)) || !Number.isSafeInteger(a.start) || !Number.isSafeInteger(a.until) || !a.registration || !["computer", "client"].includes(a.role)
    || !a.room || !a.client || !a.origin || !["reconnect", "pair"].includes(a.mode)
    || (a.role === "client" && (!a.attempt || !Number.isSafeInteger(a.proof) || ![0, 1, 2, 3].includes(a.phase) || (a.phase && !a.context)))) {
    throw new Refusal();
  }
  return a;
}

export class Rendezvous extends DurableObject {
  #owner;

  constructor(ctx, env) {
    super(ctx, env);
    try {
      this.#owner = directOwner(ctx, env, () => this.clock());
      this.#refresh(true);
    } catch {
      this.#stop();
    }
  }

  #stop() {
    this.budget = undefined;
    for (const ws of this.ctx.getWebSockets()) close(ws, "limited");
  }

  #write(change) {
    return this.#owner ? this.#owner.write(change) : change();
  }

  #refresh(recovering) {
    if (this.#owner && (!Ownership.provisioned(this.ctx.storage) || this.#owner.status().phase !== "active")) {
      this.#stop();
      return;
    }
    if (this.budget) return;
    this.budget = this.#write(() => {
      const { storage } = this.ctx;
      if (storage.kv.get("direct.stagedControls")) storage.kv.delete("direct.stagedControls");
      return new Budget(storage, this.clock(), recovering && !!this.#owner);
    });
    if (this.budget.lost) {
      for (const ws of this.ctx.getWebSockets()) close(ws, "limited");
    } else this.sweep();
  }

  // Only the private namespace binding can call this method. Serialize the role transition and socket teardown
  // so an evicted registration cannot be used on a standby. Never release a transfer packet on refresh failure.
  async transfer(command, value) {
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        if (!this.#owner) return;
        const reply = await transfer(this.#owner, command, value);
        const serving = !!this.budget;
        this.#refresh(command !== "provision");
        if (!serving && this.budget) await this.alarm();
        return { reply };
      } catch {
        if (this.#owner && Ownership.provisioned(this.ctx.storage) && this.#owner.status().phase !== "active") this.#stop();
      }
    });
    if (!result) throw new Error("State transfer refused");
    return result.reply;
  }

  now() {
    return this.#write(() => this.budget.time(this.clock()));
  }

  clock() {
    return Date.now();
  }

  find(tag) {
    return this.ctx.getWebSockets(tag).find((socket) => socket.readyState === 1);
  }

  // Tag both ends independently. A late close event must never tear down a new connection.
  drop(ws, error, code) {
    const a = attachment(ws);
    close(ws, error, code);
    if (a.role === "computer") {
      const peer = this.find("client/" + a.room);
      if (peer && attachment(peer).registration === a.registration) close(peer, error ?? "offline");
    }
  }

  sweep() {
    const now = this.now();
    let next = Infinity;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== 1) continue;
      try {
        const a = attachment(ws);
        if (!settings(this.env) || a.origin !== this.env.DIRECT_ORIGIN) this.drop(ws, serviceMode(this.env) === "off" ? "disabled" : "limited");
        else if (now >= a.until || now < a.start) this.drop(ws, "expired");
        else if (a.role === "client" && !this.computer(a)) close(ws, "offline");
        else next = Math.min(next, a.until);
      } catch {
        close(ws, "invalid");
      }
    }
    return next;
  }

  computer(a) {
    const ws = this.find("computer/" + a.room);
    if (ws && attachment(ws).registration === a.registration) return ws;
  }

  pendingAlarm() {
    return this.ctx.storage.getAlarm();
  }

  schedule(at) {
    if (this.budget) return this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    if (!this.budget) return;
    const now = this.now();
    const expiry = this.#write(() => this.budget.purge(now));
    const leaseEnd = this.sweep();
    const wake = Number.isFinite(leaseEnd) ? (Math.floor(now / hour) + 1) * hour : Infinity;
    const next = Math.min(expiry, leaseEnd, wake);
    if (Number.isFinite(next)) await this.schedule(next);
  }

  async fetch(request) {
    try {
      if (serviceMode(this.env) === "off") return disabled();
      if (!settings(this.env) || !this.budget) return unavailable();
      const pending = await this.pendingAlarm();
      if (!this.budget) return unavailable();
      const now = this.now();
      const next = (Math.floor(now / hour) + 1) * hour;
      const source = request.headers.get("Direct-Source");
      let a;
      try {
        a = admission(request.headers.get("Authorization"), this.env.DIRECT_ORIGIN, now);
      } catch (error) {
        if (error instanceof Refusal) throw error;
        return response("invalid", 400);
      }
      const { origin, room, client, role, mode } = a;
      if (serviceMode(this.env) === "drain" && role === "computer") return disabled();
      const spend = this.budget.prepare(a, source, now, Number(this.env.DIRECT_DAILY), request.headers.get("Direct-Wide"));
      const host = this.live("computer/" + room, now);
      const count = this.ctx.getWebSockets().length;
      const reject = async (error, status) => {
        if (!this.#write(() => spend(true))) return response(error, status, 60);
        if (!pending || pending > next) await this.schedule(next);
        return response(error, status);
      };
      const state = { origin, room, client, role, mode, start: now };
      if (role === "computer") {
        state.until = now + lease(mode, count);
        state.late = [];
        state.registration = digest(a.nonce);
      } else {
        if (!host) return await (this.live("allowed/" + client, now) ? reject("invalid", 403) : reject("offline", 409));
        const registered = attachment(host);
        if (registered.client !== client || registered.mode !== mode || registered.origin !== origin || registered.room !== room) return await reject("invalid", 403);
        if (this.live("client/" + room, now)) return await reject("busy", 409);
        state.registration = registered.registration;
        state.until = Math.min(now + 12000, registered.until, a.expires_at + 30000);
        state.attempt = digest(a.nonce);
        state.proof = a.expires_at;
        state.phase = 0;
      }
      const replacing = role === "computer" && host;
      const prefix = "source/" + source;
      const local = this.ctx.getWebSockets(prefix).filter((ws) => ws.readyState === 1 && ws !== replacing);
      if (!capacity(role, count - (replacing ? 1 : 0), local.length)) return response("limited", 429, 60);
      // No await between inspecting occupancy and spending the nonce and socket slot.
      this.#write(spend);
      if (replacing) this.drop(host, "busy");
      const [socket, server] = Object.values(new globalThis.WebSocketPair());
      this.ctx.acceptWebSocket(server, role === "computer" ? ["computer/" + room, "allowed/" + client, prefix] : ["client/" + room, prefix]);
      server.serializeAttachment(state);
      if (Math.min(next, state.until) < (pending ?? Infinity)) await this.schedule(Math.min(next, state.until));
      if (!this.budget) return unavailable();
      return new Response(null, { status: 101, webSocket: socket, headers: { "Direct-LAN": "1" } });
    } catch (error) {
      return error instanceof Refusal ? response(error.message, error.status, error.delay) : unavailable();
    }
  }

  live(tag, now) {
    for (const ws of this.ctx.getWebSockets(tag)) {
      if (ws.readyState !== 1) continue;
      if (attachment(ws).until > now) return ws;
      this.drop(ws, "expired");
    }
  }

  async shortenAlarm(until) {
    const pending = await this.pendingAlarm();
    if (this.budget && (!pending || pending > until)) await this.schedule(until);
  }

  webSocketMessage(ws, text) {
    if (ws.readyState !== 1) return;
    if (!this.budget) return close(ws, "limited");
    try {
      const sender = attachment(ws);
      if (!settings(this.env) || sender.origin !== this.env.DIRECT_ORIGIN) return this.drop(ws, serviceMode(this.env) === "off" ? "disabled" : "limited");
      if (typeof text !== "string") return this.drop(ws, "invalid");
      if (text.length > 4096 || utf8(text).length > 4096) return this.drop(ws, "limited", 1009);
      const now = this.now();
      if (now >= sender.until) return this.drop(ws, "expired");
      const client = sender.role === "client" ? ws : this.live("client/" + sender.room, now);
      if (sender.role === "computer") {
        const attempt = digest(JSON.parse(text).context.attempt);
        if (!client || attempt !== attachment(client).attempt) {
          const index = sender.late.indexOf(attempt);
          if (index < 0) return this.drop(ws, "invalid");
          sender.late.splice(index, 1);
          ws.serializeAttachment(sender);
          return;
        }
      }
      if (!client) return this.drop(ws, "invalid");
      const session = attachment(client);
      const host = this.computer(session);
      if (!host || (sender.role === "computer" && host !== ws)) return this.drop(ws, "offline");
      if (now < session.start || now >= session.until) return this.drop(ws, "expired");
      signal(text, session, sender.role, now);
      // Only a forwarded request can have a reply in flight. Keep at most one
      // allowance per attempt across client disconnects and object eviction.
      const registration = attachment(host);
      registration.late = registration.late.filter((id) => id !== session.attempt);
      if (sender.role === "client") registration.late = [...registration.late.slice(-59), session.attempt];
      host.serializeAttachment(registration);
      if (session.phase < 4) {
        client.serializeAttachment(session);
        if (session.phase === 1) this.ctx.waitUntil(this.shortenAlarm(session.until));
      }
      (sender.role === "client" ? host : client).send(text);
      if (session.phase === 4) {
        close(client, null, 1000);
        if (session.mode === "pair") close(host, null, 1000);
      }
    } catch (error) {
      try {
        this.drop(ws, error instanceof Refusal ? error.message : "invalid");
      } catch {
        close(ws, "invalid");
      }
    }
  }

  webSocketClose(ws) {
    if (ws.readyState === 2) ws.close();
    try {
      this.drop(ws);
    } catch {
      close(ws, "invalid");
    }
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
