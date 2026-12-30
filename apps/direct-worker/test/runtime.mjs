import { WorkerEntrypoint } from "cloudflare:workers";
import { Rendezvous as Production } from "../src/index.mjs";

import { day, replayQuarantine } from "../src/budget.mjs";
import { upgrade } from "../src/edge.mjs";

let now = 1800000001000 - replayQuarantine;
let mode;
export class Rendezvous extends Production {
  clock() {
    return Math.max(now, this.env.INITIAL_CLOCK ?? 0);
  }

  async pendingAlarm() {
    return this.scheduled;
  }

  async schedule(at) {
    const time = Date.now() + day + at - now;
    await super.schedule(time);
    this.scheduled = (await this.ctx.storage.getAlarm()) === time ? at : null;
  }

  async fetch(request) {
    if (request.url.endsWith("/failures")) {
      const dial = { role: "client", room: "absent", client: "test", nonce: "test" };
      for (let i = 0; i < 500; i++) {
        if (!this.budget.prepare(dial, "source-" + i, now, 4500)(true)) throw new Error("Early exhaustion");
      }
      return Response.json(this.ctx.storage.kv.get("guard").failed);
    }
    if (request.url.endsWith("/loss")) {
      this.ctx.storage.sql.exec("DROP TABLE windows");
      return new Response(null);
    }
    if (request.url.endsWith("/alarm")) return Response.json(this.scheduled ?? null);
    if (request.url.endsWith("/clock")) {
      now = Number(request.headers.get("time"));
      this.env = { ...this.env, DIRECT_MODE: request.headers.get("mode") ?? undefined };
      await this.alarm();
      return new Response(null);
    }
    return super.fetch(request);
  }
}

export default class RuntimeProbe extends WorkerEntrypoint {
  async testTransfer(command, value) {
    try {
      return { reply: await this.env.DIRECT.getByName("v1").transfer(command, value) };
    } catch (error) {
      return { error: error.message };
    }
  }

  fetch(request) {
    const { env } = this;
    if (request.url.endsWith("/failures") || request.url.endsWith("/alarm") || request.url.endsWith("/loss")) return env.DIRECT.getByName("v1").fetch(request);
    if (request.url.endsWith("/clock")) {
      mode = request.headers.get("mode") ?? undefined;
      return env.DIRECT.getByName("v1").fetch(request);
    }
    // Miniflare rate bindings use real time. Isolate the rolling object limit
    // when advancing the test clock across an edge window.
    const burst = env.TEST_OBJECT_WINDOW ? { limit: () => ({ success: true }) } : env.BURST;
    return upgrade(request, { ...env, BURST: burst, DIRECT_MODE: mode }, now);
  }
}
