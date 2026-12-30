import { serviceOwner } from "../../../packages/worker-runtime/transfer/service.mjs";
import { allowances, createWindows, day, hour, limits, roomExpiry, validDaily } from "./budget.mjs";
import { serviceMode } from "./edge.mjs";
import { validOrigin } from "./origin.mjs";
import { digest } from "./wire.mjs";

const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const hash = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{43}$/.test(value);
const count = (value, maximum) => integer(value) && value <= maximum;
const keys = (value, fields) => value && Object.keys(value).sort().join(" ") === fields;
const sorted = (items) => items.every((at, i) => integer(at) && (!i || items[i - 1] <= at));

function validRoom(row, until) {
  if (!keys(row, "client computer day recent") || !count(row.computer, limits.room.computer) || !count(row.client, limits.room.client)
    || !Array.isArray(row.recent) || !row.recent.length || row.recent.length > 2 * limits.hourly) return false;
  const last = row.recent.at(-1).at;
  const start = row.day * day;
  if (until !== roomExpiry(start + day, last) || Math.floor(last / day) !== row.day) return false;
  const seen = new Set();
  const totals = { client: 0, computer: 0 };
  const current = { client: 0, computer: 0 };
  for (const item of row.recent) {
    if (!keys(item, "at nonce role") || !["computer", "client"].includes(item.role) || !hash(item.nonce) || seen.has(item.nonce)) return false;
    if (item.at <= last - hour || ++totals[item.role] > limits.hourly) return false;
    if (item.at >= start) current[item.role]++;
    seen.add(item.nonce);
  }
  // During the first hour since midnight no admission from today can have aged out of this row.
  return sorted(row.recent.map((item) => item.at)) && Object.keys(current).every((role) =>
    last < start + hour ? current[role] === row[role] : current[role] <= row[role]);
}

function validGroup(row) {
  if (!keys(row, "count day rooms sources") || !count(row.count, limits.group.attempts) || !count(row.rooms, limits.group.rooms)
    || !row.sources || Array.isArray(row.sources)) return false;
  let total = 0, rooms = 0;
  for (const [prefix, stats] of Object.entries(row.sources)) {
    if (!hash(prefix) || !keys(stats, "count failures rooms times") || !count(stats.count, limits.source.attempts)
      || !count(stats.rooms, limits.source.rooms) || stats.rooms > stats.count || !Array.isArray(stats.times)
      || !stats.times.length || !sorted(stats.times) || !Array.isArray(stats.failures)
      || !stats.failures.every((item) => keys(item, "at key") && hash(item.key))
      || !sorted(stats.failures.map((item) => item.at))) return false;
    total += stats.count;
    rooms += stats.rooms;
  }
  return total > 0 && total === row.count && rooms === row.rooms;
}

function validBudget(guard, windows, today) {
  const maximum = allowances();
  if (!keys(guard, "client computer day failed last start") || !integer(guard.start) || !integer(guard.last)
    || !(guard.day === -1 || integer(guard.day)) || !count(guard.computer, maximum.computer)
    || !count(guard.client, maximum.client) || !count(guard.failed, maximum.failed)) return false;
  let computer = 0, client = 0, sources = 0, rooms = 0, first = 0;
  const seen = new Set();
  for (const record of windows) {
    if (!Array.isArray(record) || record.length !== 3) return false;
    const [id, until, data] = record;
    if (typeof id !== "string" || seen.has(id) || !integer(until) || typeof data !== "string") return false;
    seen.add(id);
    const row = JSON.parse(data);
    if (!integer(row.day) || row.day > guard.day || until < (row.day + 1) * day) return false;
    if (id.startsWith("room/") && hash(id.slice(5)) && validRoom(row, until)) {
      if (row.day === guard.day) {
        computer += row.computer;
        client += row.client;
        if (row.computer) first++;
      }
    } else if (id.startsWith("source/") && hash(id.slice(7)) && validGroup(row) && until === (row.day + 1) * day + hour) {
      if (row.day === guard.day) {
        sources += row.count;
        rooms += row.rooms;
      }
    } else return false;
  }
  // Once the UTC day ends the hourly alarm can legitimately delete rows from that day's guard.
  return guard.day < today || (computer === guard.computer && client === guard.client
    && sources === computer + client + guard.failed && rooms === first);
}

export function directOwner(ctx, env, clock) {
  const { storage } = ctx;
  const { sql, kv } = storage;
  const controls = [serviceMode(env), env.DIRECT_DAILY];
  const owner = serviceOwner(storage, env, {
    service: "direct", schema: 1,
    deployment: digest(JSON.stringify([env.DIRECT_ORIGIN, env.DIRECT_RATE_KEY])),
  }, {
    sections: ["controls", "guard", "windows"],
    settled: () => ctx.getWebSockets().every((ws) => ws.readyState > 1),
    read() {
      return {
        controls: kv.get("direct.stagedControls") ?? controls,
        guard: [kv.get("guard")],
        windows: Array.from(sql.exec("SELECT id,until,data FROM windows ORDER BY id").raw()),
      };
    },
    valid(records) {
      return JSON.stringify(records.controls) === JSON.stringify(controls) && records.guard.length === 1
        && validBudget(records.guard[0], records.windows, Math.floor(clock() / day));
    },
    restore(records) {
      createWindows(sql);
      sql.exec("DELETE FROM windows");
      for (const row of records.windows) sql.exec("INSERT INTO windows VALUES (?,?,?)", ...row);
      kv.put("guard", records.guard[0]);
      kv.put("direct.stagedControls", records.controls);
      kv.delete("cleanup");
    },
  });
  if (owner && (!validOrigin(env.DIRECT_ORIGIN) || !/^[0-9a-f]{64}$/.test(env.DIRECT_RATE_KEY)
    || !validDaily(env.DIRECT_DAILY) || !["on", "drain", "off"].includes(controls[0]))) {
    throw new Error("State transfer refused");
  }
  return owner;
}
