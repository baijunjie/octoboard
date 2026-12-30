import { DurableObject } from "cloudflare:workers";
import { createProvider } from "./apns.mjs";
import { readConfig } from "./config.mjs";
import { PURGE_INTERVAL } from "./limits.mjs";
import { Ownership } from "../../../packages/worker-runtime/transfer/ownership.mjs";
import { transfer } from "../../../packages/worker-runtime/transfer/service.mjs";
import { pushTransfer } from "./transfer.mjs";
import { handle, send } from "./service.mjs";
import { PushState } from "./state.mjs";

// The operator must still supply a valid configuration and explicitly select on or drain.
const RELEASED = true;

export const createWorker = ({ released, now }) => ({
  async fetch(request, env) {
    const config = released ? readConfig(env) : { mode: "off", problems: [] };
    if (config.problems?.length > 0) console.error(`Push service is off; missing or malformed settings: ${config.problems.join(", ")}`);
    const state = config.mode === "off" ? undefined : env.PUSH_STATE.get(env.PUSH_STATE.idFromName("deployment"));
    return handle(request, { config, state, rateLimiter: env.RATE_LIMITER, now });
  },
});

export default createWorker({ released: RELEASED, now: () => Date.now() });

/** The one object holding the deployment's state. Its public methods are what the Worker calls over RPC. */
export class PushStateObject extends DurableObject {
  #state;
  #config;
  #fetch;
  #handoff;
  #inFlight = 0;

  constructor(ctx, env, outbound = (...args) => fetch(...args)) {
    super(ctx, env);
    this.#config = readConfig(env);
    this.#fetch = outbound;
    try {
      this.#handoff = pushTransfer(ctx.storage, env, this.#config, () => !this.#inFlight);
      this.#refresh();
    } catch {
      this.#state = undefined;
    }
  }

  #refresh() {
    const { storage } = this.ctx;
    const { owner } = this.#handoff;
    if (owner && (!Ownership.provisioned(storage) || !["active", "draining"].includes(owner.status().phase))) {
      this.#state = undefined;
      return;
    }
    if (this.#state) return;
    const { daemons = new Set(), blocked, registration, daily, apns } = this.#config;
    const transaction = (callback, options) => owner ? owner.write(callback, options) : storage.transactionSync(callback);
    const open = () => {
      if (owner) this.#handoff.resumed();
      return new PushState({
        store: {
          all: (query, ...values) => storage.sql.exec(query, ...values).toArray(),
          transaction,
        },
        now: this.#handoff.now,
        daemons, blocked, registration, daily,
        provider: apns && createProvider(apns),
      });
    };
    this.#state = owner ? owner.write(open, { duringDrain: true }) : open();
  }

  pair(...args) { return this.#run("pair", args); }
  enroll(...args) { return this.#run("enroll", args); }
  refresh(...args) { return this.#run("refresh", args); }
  revoke(...args) { return this.#run("revoke", args); }
  status(...args) { return this.#run("status", args); }
  deliver(...args) { return this.#run("deliver", args); }

  // Keep the dispatch inside the object so the freeze can distinguish a live provider call from a claim
  // stranded by a previous process. The HTTP client cannot obtain a token or authorize a later submission.
  async #run(operation, args) {
    const duringDrain = operation === "revoke" || operation === "status";
    if (this.#config.mode === "off" || (!duringDrain && this.#config.mode === "drain")) return { error: "unavailable" };
    const pending = await this.ctx.storage.getAlarm();
    if (!this.#allowed(duringDrain)) return { error: "unavailable" };
    if (pending === null) await this.#schedulePurge();
    if (!this.#allowed(duringDrain)) return { error: "unavailable" };
    if (operation !== "deliver") return this.#state[operation](...args);
    this.#inFlight++;
    try {
      const [signer, fields] = args;
      const config = readConfig(this.env);
      if (config.mode !== "on") return { error: "unavailable" };
      return await send({ config, state: this.#state, signer, fields, fetch: this.#fetch });
    } finally {
      this.#inFlight--;
    }
  }

  #allowed(duringDrain) {
    if (!this.#state) return false;
    const phase = this.#handoff.owner?.status().phase ?? "active";
    return phase === "active" || (duringDrain && phase === "draining");
  }

  async alarm() {
    if (this.#allowed(false) && this.#state.purge()) await this.#schedulePurge();
  }

  #schedulePurge() {
    return this.ctx.storage.setAlarm(Date.now() + PURGE_INTERVAL * 1000);
  }

  async transfer(command, value) {
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        const { owner } = this.#handoff;
        if (!owner) return;
        if (["prepare", "drain", "freeze", "stage", "activate"].includes(command)) await this.#handoff.checkSettings();
        const reply = await transfer(owner, command, value);
        this.#refresh();
        if (this.#allowed(false) && await this.ctx.storage.getAlarm() === null) await this.#schedulePurge();
        return { reply };
      } catch {
        return;
      }
    });
    if (!result) throw new Error("State transfer refused");
    return result.reply;
  }
}
