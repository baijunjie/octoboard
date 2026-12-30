import { ID } from "./protocol.mjs";

const usage = "relay.usage/";
const totals = "relay.month";
export const BANDWIDTH_WINDOW_MS = 1000;
const dayMs = 86400000;
const month = (day) => new Date(day * dayMs).toISOString().slice(0, 7);
const count = (n) => Number.isSafeInteger(n) && n >= 0;

export function budget(env) {
  const read = (value) => {
    if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value) || !count(Number(value))) {
      throw new Error("Invalid transfer budget");
    }
    return Number(value);
  };
  const daily = read(env.RELAY_DEVICE_DAY_BYTES);
  const warn = read(env.RELAY_MONTH_WARN_BYTES);
  const max = read(env.RELAY_MONTH_MAX_BYTES);
  if (warn >= max) throw new Error("Invalid transfer warning");
  return { daily, warn, max };
}

// A short burst limit per live object. Only the daily and monthly totals
// need to survive hibernation and handoff.
export class Bandwidth {
  #second = -1;
  #total = 0;
  #devices = new Map();

  admit(now, label, size) {
    const second = Math.floor(now / BANDWIDTH_WINDOW_MS);
    if (second > this.#second) {
      this.#second = second;
      this.#total = 0;
      this.#devices.clear();
    }
    const used = this.#devices.get(label) ?? 0;
    if (used + size > 4 * 1024 * 1024 || this.#total + size > 16 * 1024 * 1024) return false;
    this.#devices.set(label, used + size);
    this.#total += size;
    return true;
  }
}

function summary(kv) {
  const saved = kv.get(totals);
  if (saved !== undefined) return saved;
  // A missing aggregate with surviving rows is a storage failure. Treating
  // it as a new installation would erase usage on the next month change.
  if (Array.from(kv.list({ prefix: usage, limit: 1 })).length) throw new Error("Missing relay totals");
  return [0, 0, 0];
}

function clear(kv) {
  for (const key of Array.from(kv.list({ prefix: usage }), ([key]) => key)) kv.delete(key);
}

// Approximate the two legs of the route, excluding framing and transport.
// Read-only polling must not roll over a ledger or create a new one.
export function usageSummary(kv, now, limits) {
  const [day, up, down] = summary(kv);
  const current = month(Math.max(day, Math.floor(now / dayMs)));
  const fresh = current !== month(day);
  const charged = fresh ? 0 : 2 * (up + down);
  return {
    month: current, upstream: fresh ? 0 : up, downstream: fresh ? 0 : down,
    charged, warning: charged >= limits.warn, remaining: Math.max(0, limits.max - charged),
  };
}

// Only DATA admitted to a verified route is charged. Preserve both directions
// and clamp the UTC day across restarts and differences between site clocks.
export function charge(kv, now, label, upstream, size, limits) {
  const aggregate = summary(kv);
  const day = Math.max(aggregate[0], Math.floor(now / dayMs));
  const rollover = day !== aggregate[0] && month(day) !== month(aggregate[0]);
  const before = rollover ? 0 : 2 * (aggregate[1] + aggregate[2]);
  const after = before + 2 * size;
  if (after > limits.max) return "monthly";
  const key = usage + label;
  const row = (!rollover ? kv.get(key) : undefined) ?? [day, 0, 0, 0, 0];
  if (day !== row[0]) {
    row[0] = day;
    row[1] = row[2] = 0;
  }
  if (row[1] + row[2] + size > limits.daily) return "daily";
  if (rollover) {
    if (!validUsage(readUsage(kv))) throw new Error("Inconsistent relay usage");
    clear(kv);
    aggregate.fill(0);
  }
  aggregate[0] = day;
  const direction = upstream ? 1 : 2;
  row[direction] += size;
  row[direction + 2] += size;
  aggregate[direction] += size;
  if (!count(aggregate[direction])) throw new Error("Invalid relay usage");
  kv.put(key, row);
  kv.put(totals, aggregate);
  return before < limits.warn && after >= limits.warn ? "warning" : "accepted";
}

export function readUsage(kv) {
  return {
    month: summary(kv),
    devices: Array.from(kv.list({ prefix: usage }), ([key, row]) => [key.slice(usage.length), row]),
  };
}

export function validUsage(records) {
  if (records.month.length !== 3 || !records.month.every(count)) return false;
  const [day, up, down] = records.month;
  const current = month(day);
  let previous = "", sent = 0, received = 0, latest = 0;
  for (const entry of records.devices) {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    const [label, row] = entry;
    if (typeof label !== "string" || !ID.test(label) || label <= previous || !Array.isArray(row)
      || row.length !== 5 || !row.every(count) || row[0] > day || month(row[0]) !== current
      || row[1] > row[3] || row[2] > row[4] || !(row[1] || row[2])) return false;
    latest = Math.max(latest, row[0]);
    previous = label;
    sent += row[3];
    received += row[4];
  }
  return latest === day && sent === up && received === down;
}

export function restoreUsage(kv, records) {
  clear(kv);
  for (const [label, row] of records.devices) kv.put(usage + label, row);
  kv.put(totals, records.month);
}
