import { DurableObject } from "cloudflare:workers";

const unavailable = () => new Response(null, { status: 503 });

export default {
  async fetch(request, env) {
    if (!["on", "drain"].includes(env.PROBE_MODE) || !env.PROBE_KEY) return unavailable();
    if (request.headers.get("authorization") !== "Bearer " + env.PROBE_KEY) return new Response(null, { status: 401 });
    const path = new URL(request.url).pathname;
    if (env.PROBE_MODE === "drain" && path !== "/status") return unavailable();
    if (path === "/limit") {
      const key = request.headers.get("cf-connecting-ip");
      if (!key) return unavailable();
      try {
        const result = await env.BURST.limit({ key });
        return new Response(null, { status: result.success === true ? 204 : 429 });
      } catch {
        return unavailable();
      }
    }
    return env.STATE.getByName("probe").fetch(request);
  },
};

export class Probe extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.instance = crypto.randomUUID();
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (name TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/socket" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const [client, server] = Object.values(new globalThis.WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ release: this.env.RELEASE, instance: this.instance });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (path === "/write" && request.method === "POST") {
      this.record("writes");
      await this.ctx.storage.setAlarm(Date.now() + 100);
    } else if (path !== "/status") return new Response(null, { status: 404 });
    return Response.json({
      release: this.env.RELEASE,
      ...Object.fromEntries(this.ctx.storage.sql.exec("SELECT name, count FROM events").raw()),
    });
  }

  record(name) {
    this.ctx.storage.sql.exec("INSERT INTO events VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET count=count+1", name);
  }

  alarm() {
    this.record("alarms");
  }

  webSocketMessage(socket, message) {
    const { release, instance } = socket.deserializeAttachment();
    socket.send(JSON.stringify({ release, message, woke: instance !== this.instance }));
  }

  webSocketClose(socket, code, reason) {
    if (code !== 1006) socket.close(code, reason);
  }
}
