import { WorkerEntrypoint } from "cloudflare:workers";
import edge, { Relay as Production } from "../src/index.mjs";
import { DATA } from "../src/protocol.mjs";

export class Relay extends Production {
  #usageTime;

  testUsageTime(now) {
    this.#usageTime = now;
  }

  testMetrics() {
    return this.#atUsageTime(() => JSON.stringify(this.metrics()));
  }

  webSocketMessage(ws, message) {
    if (typeof message === "string" || new Uint8Array(message)[0] !== DATA) return super.webSocketMessage(ws, message);
    // DATA accounting is synchronous. Set its UTC window without changing the clock used for registration alarms.
    return this.#atUsageTime(() => super.webSocketMessage(ws, message));
  }

  #atUsageTime(action) {
    const now = Date.now;
    Date.now = () => this.#usageTime ?? this.env.TEST_USAGE_MS;
    try {
      return action();
    } finally {
      Date.now = now;
    }
  }

  async testAlarm() {
    await this.alarm();
    return this.ctx.storage.getAlarm();
  }

  testUsage(key, value) {
    this.ctx.storage.kv.put(key, value);
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/__test/expire") {
      const due = await this.ctx.storage.getAlarm();
      if (due === null) throw new Error("Missing pending alarm");
      await this.ctx.storage.deleteAlarm();
      const now = Date.now;
      Date.now = () => due;
      try {
        await this.alarm();
      } finally {
        Date.now = now;
      }
      return new Response(null, { status: 204 });
    }
    if (path === "/__test/storage") {
      return Response.json({
        alarm: await this.ctx.storage.getAlarm(),
        rows: [...(await this.ctx.storage.list())],
        attachments: this.ctx.getWebSockets().map((socket) => socket.deserializeAttachment()),
      });
    }
    return super.fetch(request);
  }
}

export default class RelayProbe extends WorkerEntrypoint {
  async testTransfer(name, command, value) {
    try {
      return { reply: await this.env.RELAY.getByName(name).transfer(command, value) };
    } catch (error) {
      return { error: error.message };
    }
  }

  fetch(request) {
    const { env } = this;
    if (["/__test/expire", "/__test/storage"].includes(new URL(request.url).pathname)) {
      return env.RELAY.getByName("v1").fetch(request);
    }
    return edge.fetch(request, env);
  }
}
