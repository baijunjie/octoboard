import { DurableObject } from "cloudflare:workers";
import { createProvider } from "./apns.mjs";
import { readConfig } from "./config.mjs";
import { PURGE_INTERVAL } from "./limits.mjs";
import { handle } from "./service.mjs";
import { PushState } from "./state.mjs";

/**
 * Whether a deployment may do anything at all, whatever its configuration says.
 *
 * TODO(gates 01 and 04 of docs/plans/20261222-ios-remote-notifications pass and the owner approves): set to `true`.
 */
const RELEASED = false;

export const createWorker = ({ released, fetch, now }) => ({
  async fetch(request, env) {
    const config = released ? readConfig(env) : { mode: "off", problems: [] };
    if (config.problems?.length > 0) console.error(`Push service is off; missing or malformed settings: ${config.problems.join(", ")}`);
    const state = config.mode === "off" ? undefined : env.PUSH_STATE.get(env.PUSH_STATE.idFromName("deployment"));
    return handle(request, { config, state, rateLimiter: env.RATE_LIMITER, fetch, now });
  },
});

export default createWorker({ released: RELEASED, fetch: (...args) => fetch(...args), now: () => Date.now() });

/** The one object holding the deployment's state. Its public methods are what the Worker calls over RPC. */
export class PushStateObject extends DurableObject {
  #state;

  constructor(ctx, env) {
    super(ctx, env);
    const { daemons = new Set(), blocked, registration, daily, apns } = readConfig(env);
    this.#state = new PushState({
      store: {
        all: (query, ...values) => ctx.storage.sql.exec(query, ...values).toArray(),
        transaction: (callback) => ctx.storage.transactionSync(callback),
      },
      now: () => Date.now(),
      daemons, blocked, registration, daily,
      provider: apns && createProvider(apns),
    });
  }

  pair(...args) { return this.#run("pair", args); }
  enroll(...args) { return this.#run("enroll", args); }
  refresh(...args) { return this.#run("refresh", args); }
  revoke(...args) { return this.#run("revoke", args); }
  status(...args) { return this.#run("status", args); }
  claim(...args) { return this.#run("claim", args); }
  settle(...args) { return this.#run("settle", args); }

  async alarm() {
    if (this.#state.purge()) await this.#schedulePurge();
  }

  async #run(operation, args) {
    // Armed first: a record must never be left with no purge to come.
    if (await this.ctx.storage.getAlarm() === null) await this.#schedulePurge();
    return this.#state[operation](...args);
  }

  #schedulePurge() {
    return this.ctx.storage.setAlarm(Date.now() + PURGE_INTERVAL * 1000);
  }
}
