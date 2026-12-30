import { digest, Refusal } from "./wire.mjs";

export const hour = 3600000;
export const day = 24 * hour;
export const replayQuarantine = 90000;
export const limits = {
  room: { computer: 24, client: 100 }, hourly: 60,
  source: { attempts: 500, rooms: 96 }, group: { attempts: 900, rooms: 192 },
};

export function createWindows(sql) {
  sql.exec("CREATE TABLE IF NOT EXISTS windows (id TEXT PRIMARY KEY, until INTEGER, data TEXT) WITHOUT ROWID");
}
// Free writes minus the shared push reserve, failed dials and cleanup margin.
const maxDaily = Math.floor((100000 - 61250 - 1500 - 1250) / 8);

export function allowances(cap = maxDaily) {
  const hosts = Math.ceil(cap / 3);
  return { computer: hosts, client: cap - hosts, failed: 500 };
}

export function roomExpiry(reset, at) {
  return Math.max(reset, at + hour);
}

export function validDaily(value) {
  return /^[1-9]\d{0,3}$/.test(value) && Number(value) <= maxDaily;
}

function limited(ms) {
  const error = new Refusal("limited", 429);
  error.delay = Math.max(1, Math.ceil(ms / 1000));
  throw error;
}

function windowLimit(times, now, window, count) {
  const recent = times.filter((at) => at > now - window);
  if (recent.length >= count) limited(recent[0] + window - now);
}

// Keep one row per IPv4 or IPv6 /48 and one per room. An hourly scan avoids maintaining
// an expiry index on every update. Logical expiry is enforced on every read.
export class Budget {
  constructor(storage, now, recovering = false) {
    this.sql = storage.sql;
    const restored = this.sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='windows'").toArray().length;
    createWindows(this.sql);
    this.kv = storage.kv;
    const guard = this.kv.get("guard");
    this.lost = !restored || !guard;
    if (this.lost) {
      // Losing a window loses per-source and per-room usage as well as nonces. Only a new store can
      // start with an empty allowance after quarantine. Otherwise wait out every affected window.
      const last = Math.max(now, guard?.last ?? now);
      const reset = (Math.floor(last / day) + 1) * day;
      const start = restored || guard || recovering ? Math.max(reset, last + hour) : last + replayQuarantine;
      this.kv.put("guard", { day: -1, computer: 0, client: 0, failed: 0, ...guard, start, last });
    }
    this.last = this.kv.get("guard").last;
  }

  time(now) {
    if (now < this.last - 1000) {
      const guard = this.kv.get("guard");
      this.kv.put("guard", { ...guard, start: Math.max(guard.start, this.last + replayQuarantine) });
    }
    this.last = Math.max(now, this.last);
    return this.last;
  }

  read(id) {
    const row = this.sql.exec("SELECT data FROM windows WHERE id=?", id).toArray()[0];
    return row && JSON.parse(row.data);
  }

  save(id, until, data) {
    this.sql.exec("INSERT INTO windows VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, until=excluded.until", id, until, JSON.stringify(data));
  }

  purge(now) {
    const next = (Math.floor(now / hour) + 1) * hour;
    if (this.kv.get("cleanup") !== next) {
      this.sql.exec("DELETE FROM windows WHERE until<=?", now);
      this.kv.put("cleanup", next);
    }
    return this.sql.exec("SELECT 1 FROM windows LIMIT 1").toArray().length ? next : Infinity;
  }

  // Nothing before commit consumes a daily allowance. Failed dials only count
  // against their own pool, indexed by client key within the source row.
  prepare(a, source, now, cap, wide) {
    const guard = this.kv.get("guard");
    if (!guard || ![guard.start, guard.last, guard.day, guard.computer, guard.client, guard.failed].every(Number.isSafeInteger)) limited(replayQuarantine);
    if (now < guard.start) limited(guard.start - now);
    const today = Math.floor(now / day);
    const reset = (today + 1) * day;
    if (guard.day < today) Object.assign(guard, { day: today, computer: 0, client: 0, failed: 0 });
    // Group IPv6 subnets in one bounded row to avoid another write per admission.
    const id = "source/" + (wide ?? source);
    const group = this.read(id) ?? { sources: {} };
    if (group.day !== today) {
      Object.assign(group, { day: today, count: 0, rooms: 0 });
      for (const [prefix, item] of Object.entries(group.sources)) {
        if (item.times.at(-1) <= now - hour) delete group.sources[prefix];
        else Object.assign(item, { count: 0, rooms: 0 });
      }
    }
    const stats = group.sources[source] ??= { times: [], failures: [], count: 0, rooms: 0 };
    stats.times = stats.times.filter((at) => at > now - 60000);
    stats.failures = stats.failures.filter(({ at }) => at > now - hour);
    const key = digest(a.client);
    const room = "room/" + digest(a.room);
    const usage = this.read(room) ?? { recent: [] };
    if (usage.day !== today) Object.assign(usage, { day: today, computer: 0, client: 0 });
    const recent = usage.recent.filter(({ at }) => at > now - hour);
    const nonce = digest(a.role + "/" + a.nonce);
    if (recent.some((entry) => entry.nonce === nonce)) throw new Refusal("replay", 409);
    return (failed = false) => {
      const pool = failed ? "failed" : a.role;
      const allowance = allowances(cap)[pool];
      const full = guard[pool] >= allowance || stats.count >= limits.source.attempts || group.count >= limits.group.attempts;
      if (failed) {
        // A saturated accounting window must not change the actual dial result.
        const attempts = stats.failures.filter((item) => item.key === key);
        if (full || attempts.length >= limits.hourly || attempts.filter(({ at }) => at > now - 60000).length >= 6
          || stats.times.length >= 30 || stats.times.filter((at) => at > now - 10000).length >= 5) return false;
        stats.failures.push({ at: now, key });
      } else {
        const first = pool === "computer" && !usage.computer;
        if (full || usage[pool] >= limits.room[pool]
          || (first && (stats.rooms >= limits.source.rooms || group.rooms >= limits.group.rooms))) limited(reset - now);
        windowLimit(stats.times, now, 10000, 5);
        windowLimit(stats.times, now, 60000, 30);
        const times = recent.filter(({ role }) => role === pool).map(({ at }) => at);
        windowLimit(times, now, 60000, 6);
        windowLimit(times, now, hour, limits.hourly);
        if (first) {
          stats.rooms++;
          group.rooms++;
        }
        usage[pool]++;
        usage.recent = [...recent, { at: now, nonce, role: pool }];
        this.save(room, roomExpiry(reset, now), usage);
      }
      group.count++;
      stats.times.push(now);
      stats.count++;
      this.save(id, reset + hour, group);
      guard[pool]++;
      guard.last = now;
      this.kv.put("guard", guard);
      return true;
    };
  }
}

export function capacity(role, count, local) {
  return role === "computer" ? count < 3584 && local < 48 : count < 4096 && local < 64;
}

export function lease(mode, count) {
  if (mode === "pair") return 120000;
  return count >= 3072 ? hour : 24 * hour;
}
