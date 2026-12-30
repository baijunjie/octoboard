import { Ownership } from "../transfer/ownership.mjs";

// Synthetic records only. Keep administration off the deployed Worker's HTTP surface.
const sections = ["claims", "revocations", "replay", "usage"];

function valid(records) {
  const validRows = sections.every((section) => {
    const rows = records[section];
    const keys = new Set();
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 2) return false;
      const [id, value] = row;
      if (typeof id !== "string" || !id || keys.has(id) || !Number.isSafeInteger(value) || value < 1) return false;
      keys.add(id);
    }
    return true;
  });
  if (!validRows) return false;

  const { claims, replay, usage } = records;
  const guards = new Map(replay);
  return claims.length === guards.size
    && claims.every(([id, count]) => count === 1 && guards.get(id) === 1)
    && usage.every(([key]) => key === "calls" || key === "alarms")
    && (new Map(usage).get("calls") ?? 0) === claims.length;
}

export function ledger(storage, options) {
  const { sql } = storage;
  sql.exec("CREATE TABLE IF NOT EXISTS records (section TEXT, id TEXT, value INTEGER NOT NULL, PRIMARY KEY(section,id)) WITHOUT ROWID");
  const read = () => Object.fromEntries(sections.map((section) => [
    section, Array.from(sql.exec("SELECT id,value FROM records WHERE section=? ORDER BY id", section).raw()),
  ]));
  const ownership = new Ownership(storage, options, {
    sections,
    valid,
    read,
    settled: () => !storage.kv.get("inflight"),
    restore(records) {
      sql.exec("DELETE FROM records");
      for (const section of sections) {
        for (const [id, value] of records[section]) sql.exec("INSERT INTO records VALUES (?, ?, ?)", section, id, value);
      }
    },
  });
  const add = (section, id) => {
    if (!sections.includes(section) || typeof id !== "string" || !id) throw new Error("Invalid ledger entry");
    sql.exec("INSERT INTO records VALUES (?, ?, 1) ON CONFLICT(section,id) DO UPDATE SET value=value+1", section, id);
  };
  return {
    ownership, read,
    claim(id) {
      return ownership.write(() => {
        if (sql.exec("SELECT 1 FROM records WHERE section='claims' AND id=?", id).toArray().length) return false;
        add("claims", id);
        add("replay", id);
        add("usage", "calls");
        return true;
      });
    },
    revoke(id) {
      ownership.write(() => add("revocations", id), { duringDrain: true });
    },
    pending(value) {
      ownership.write(() => storage.kv.put("inflight", value), { duringDrain: value === false });
    },
    alarm() {
      ownership.write(() => add("usage", "alarms"));
    },
  };
}
