import { WorkerEntrypoint } from "cloudflare:workers";
import worker from "./worker.mjs";
import { fromSocket } from "./peer.mjs";
export * from "./worker.mjs";
export { VpsLimits } from "./limits.mjs";

// Service bindings reach both fetch and Durable Object constructors, which each receive their own environment.
export class VpsRateLimit extends WorkerEntrypoint {
  limit({ key }) {
    const { name } = this.ctx.props;
    return this.env.VPS_LIMITS.getByName(name).consume(name, key);
  }
}

export default {
  fetch(request, env, ctx) {
    const trusted = fromSocket(request);
    if (!trusted) return new Response(null, { status: 503 });
    return worker.fetch(trusted, env, ctx);
  },
};
