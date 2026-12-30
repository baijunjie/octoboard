import entry from "./entry.mjs";
import { VpsLimits as Limits } from "./limits.mjs";

export { Probe, VpsRateLimit } from "./entry.mjs";

const ORIGIN = "https://runtime.example.test";

export class VpsLimits extends Limits {
  constructor(ctx, env) {
    super(ctx, env);
    // Freeze the counter's clock far beyond the runtime's current time to prevent a wall-clock alarm.
    const nextPeriod = env.CHECK_PHASE === "expired" ? env.VPS_RULES.BURST.period * 1000 : 0;
    Date.now = () => Date.UTC(2100, 0, 1) + nextPeriod;
  }
}

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(label + " expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
  }
}

export default {
  async test(_controller, env) {
    const peer = "192.0.2.37";
    const request = (path, metadata, spoof, options = {}) => new Request(ORIGIN + path, {
      ...options,
      cf: metadata === null ? undefined : { clientIp: metadata },
      headers: { Authorization: "Bearer " + env.PROBE_KEY, "CF-Connecting-IP": spoof },
    });
    const limited = async (ip, port, spoof) => (
      await entry.fetch(request("/limit", ip + ":" + port, spoof), env)
    ).status;
    const address = (port) => peer + ":" + port;
    if (env.CHECK_PHASE === "first") {
      const limitedTogether = [
        limited(peer, 50001, "203.0.113.1"),
        limited(peer, 50002, "203.0.113.2"),
        limited("[::ffff:192.0.2.37]", 50003, "203.0.113.3"),
      ];
      equal((await Promise.all(limitedTogether)).sort(), [204, 204, 429], "limits use the actual peer across concurrent requests");
      equal(await limited("192.0.2.38", 50004, "203.0.113.1"), 204, "each peer has its own quota");
      equal((await entry.fetch(request("/limit", null, peer), env)).status, 503, "a missing peer denies the request");
      equal((await entry.fetch(request("/limit", address(50001), peer), { ...env, BURST: undefined })).status, 503, "a missing limiter denies the request");
      equal(await env.VPS_LIMITS.getByName("BURST").consume("INVALID", peer), { success: false }, "an undeclared limiter denies quota");
    } else if (env.CHECK_PHASE === "restart") {
      equal(await limited(peer, 50004, "203.0.113.4"), 429, "restarting preserves the exhausted window");
    } else if (env.CHECK_PHASE === "expired") {
      equal(await limited(peer, 50005, "203.0.113.5"), 204, "a new window allows requests again");
    } else {
      throw new Error("Unexpected check phase");
    }
  },
};
