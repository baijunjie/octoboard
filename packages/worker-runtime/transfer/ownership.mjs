import { requireTransfer, TransferChannel } from "./envelope.mjs";

const control = "octoboard.transfer";
const ticket = ({ epoch, id }) => ({ epoch, id });
const matches = (state, message) => state.epoch === message.epoch && state.id === message.id;

function synchronous(callback) {
  requireTransfer(Object.prototype.toString.call(callback) === "[object Function]");
}

function inventory(adapter, records) {
  const keys = Object.keys(records).sort();
  requireTransfer(keys.length > 0 && JSON.stringify(keys) === JSON.stringify([...adapter.sections].sort()));
  requireTransfer(keys.every((name) => Array.isArray(records[name])));
  requireTransfer(adapter.valid(records) === true);
  return keys.map((name) => [name, records[name].length]);
}

// The control record lives beside the business data and is never part of its export. Only explicit provisioning
// can create it. Each mutation and its authority check must share the same synchronous storage transaction.
export class Ownership {
  #storage;
  #channel;
  #adapter;

  constructor(storage, configuration, adapter) {
    this.#storage = storage;
    this.#channel = new TransferChannel(configuration);
    for (const callback of [adapter.read, adapter.restore, adapter.valid, adapter.settled]) synchronous(callback);
    if (adapter.finalize) synchronous(adapter.finalize);
    this.#adapter = adapter;
  }

  #save(state) {
    this.#storage.kv.put(control, { ...state, identity: this.#channel.identity });
    return state;
  }

  #state() {
    const state = this.#storage.kv.get(control);
    requireTransfer(state?.identity === this.#channel.identity && Number.isSafeInteger(state.epoch) && state.epoch >= 0);
    return state;
  }

  #transaction(action) {
    try {
      return this.#storage.transactionSync(() => action(this.#state()));
    } catch {
      throw new Error("State transfer refused");
    }
  }

  static provisioned(storage) {
    return storage.kv.get(control) !== undefined;
  }

  provision(role) {
    requireTransfer(role === "active" || role === "standby");
    this.#storage.transactionSync(() => {
      requireTransfer(this.#storage.kv.get(control) === undefined);
      this.#save({ phase: role, epoch: 0, id: null });
    });
  }

  status() {
    return this.#transaction(({ phase, epoch, id }) => ({ phase, epoch, id }));
  }

  write(change, { duringDrain = false } = {}) {
    return this.#storage.transactionSync(() => {
      const { phase } = this.#state();
      requireTransfer(phase === "active" || (duringDrain === true && phase === "draining"));
      synchronous(change);
      const result = change();
      requireTransfer(typeof result?.then !== "function");
      return result;
    });
  }

  async prepare() {
    const request = this.#transaction((state) => {
      if (state.phase === "prepared") return ticket(state);
      requireTransfer(state.phase === "standby" && Number.isSafeInteger(state.epoch + 1));
      return ticket(this.#save({ phase: "prepared", epoch: state.epoch + 1, id: crypto.randomUUID() }));
    });
    return { id: request.id, packet: await this.#channel.seal("prepare", request) };
  }

  async drain(packet) {
    const request = await this.#channel.open("prepare", packet);
    this.#transaction((state) => {
      if (state.phase === "draining" && matches(state, request)) return;
      requireTransfer(state.phase === "active" && state.epoch + 1 === request.epoch);
      this.#save({ ...ticket(request), phase: "draining" });
    });
  }

  async freeze(id) {
    const snapshot = this.#transaction((state) => {
      requireTransfer(state.id === id && ["draining", "frozen"].includes(state.phase));
      requireTransfer(this.#adapter.settled() === true);
      if (state.phase === "draining") requireTransfer(this.#adapter.finalize?.() === undefined);
      const records = this.#adapter.read();
      const coverage = inventory(this.#adapter, records);
      this.#save({ ...state, phase: "frozen" });
      return { ...ticket(state), coverage, records };
    });
    return this.#channel.seal("snapshot", snapshot);
  }

  async stage(packet) {
    const message = await this.#channel.open("snapshot", packet);
    if (this.#adapter.verify) {
      this.#transaction((state) => {
        requireTransfer(["prepared", "staged"].includes(state.phase) && matches(state, message));
        inventory(this.#adapter, message.records);
      });
      try {
        requireTransfer(await this.#adapter.verify(message.records) === true);
      } catch {
        throw new Error("State transfer refused");
      }
    }
    this.#transaction((state) => {
      requireTransfer(["prepared", "staged"].includes(state.phase) && matches(state, message));
      const expected = JSON.stringify(message.records);
      const coverage = inventory(this.#adapter, message.records);
      requireTransfer(JSON.stringify(coverage) === JSON.stringify(message.coverage));
      if (state.phase === "prepared") requireTransfer(this.#adapter.restore(message.records) === undefined);
      const restored = this.#adapter.read();
      requireTransfer(JSON.stringify(inventory(this.#adapter, restored)) === JSON.stringify(coverage));
      requireTransfer(JSON.stringify(restored) === expected);
      this.#save({ ...state, phase: "staged" });
    });
  }

  // Cancel and activate are mutually exclusive durable decisions. Retrying either after a lost reply only
  // reissues its receipt. A cancellation stays fenced until the source acknowledges that it resumed.
  async decide(id, choice) {
    requireTransfer(choice === "activate" || choice === "cancel");
    const receipt = this.#transaction((state) => {
      requireTransfer(state.id === id);
      if (state.choice !== choice) {
        requireTransfer(state.phase === "staged" || (state.phase === "prepared" && choice === "cancel"));
        if (choice === "activate") inventory(this.#adapter, this.#adapter.read());
        this.#save({ ...state, choice, phase: choice === "activate" ? "active" : "cancelled" });
      }
      return { ...ticket(state), choice };
    });
    return this.#channel.seal("decision", receipt);
  }

  async finish(packet) {
    const receipt = await this.#channel.open("decision", packet);
    const activate = receipt.choice === "activate";
    requireTransfer(activate || receipt.choice === "cancel");
    this.#transaction((state) => {
      if (matches(state, receipt) && state.completed === receipt.choice) return;
      const cancelledBeforeDrain = !activate && state.phase === "active" && state.epoch + 1 === receipt.epoch;
      const transferable = state.phase === "frozen" || (!activate && state.phase === "draining");
      requireTransfer(cancelledBeforeDrain || (transferable && matches(state, receipt)));
      this.#save({ ...ticket(receipt), completed: receipt.choice, phase: activate ? "standby" : "active" });
    });
    if (!activate) return this.#channel.seal("resumed", ticket(receipt));
  }

  async confirmCancel(packet) {
    const ack = await this.#channel.open("resumed", packet);
    this.#transaction((state) => {
      requireTransfer(matches(state, ack) && state.choice === "cancel");
      this.#save({ ...state, phase: "standby" });
    });
  }
}
