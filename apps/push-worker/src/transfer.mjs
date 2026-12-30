import { serviceOwner } from "../../../packages/worker-runtime/transfer/service.mjs";
import { requireTransfer } from "../../../packages/worker-runtime/transfer/envelope.mjs";
import { openToken, tokenDigest } from "./device-token.mjs";
import { fromBase64Url, sha256, utf8 } from "./encoding.mjs";
import { FIELDS } from "./fields.mjs";
import { DEPLOYMENT_SENDS } from "./limits.mjs";
import { SCHEMA } from "./state.mjs";

const staged = "push.stagedControls";
const frozenAt = "push.frozenAt";
const tables = {
  bindings: ["binding", "daemon", "installation", "state", "generation", "expires_at", "ended_at", "token", "token_digest", "token_set_ms"],
  occurrences: ["binding", "occurrence", "state", "reason", "retry_at", "kept_until"],
  nonces: ["key", "nonce", "kept_until"],
  counters: ["scope", "window_start", "count"],
  daily: ["subject", "day", "reserved", "settled"],
  provider: ["name", "fingerprint", "value", "set_at"],
};

const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const key = (value) => fromBase64Url(value, 32) !== null;

function bindingRow([binding, daemon, installation, state, generation, expires, ended, token, digest, registered]) {
  if (!FIELDS.binding(binding) || !key(daemon) || !key(installation) || !integer(generation) || !integer(expires)) return false;
  if (generation === 0 ? registered !== null : !integer(registered)) return false;
  if (state === "active") {
    return generation > 0 && ended === null && (token === null ? digest === null : typeof token === "string" && key(digest));
  }
  if (token !== null || digest !== null) return false;
  if (state === "pending") return generation === 0 && ended === null;
  return (state === "revoked" || state === "expired") && integer(ended);
}

function occurrenceRow([binding, occurrence, state, reason, retry, kept]) {
  if (!FIELDS.binding(binding) || !FIELDS.occurrence(occurrence) || !integer(kept)) return false;
  if (state === "retry") return integer(retry) && reason === null;
  if (state === "dropped") return reason === "rejected" && retry === null;
  return (state === "accepted" || state === "unknown") && retry === null && reason === null;
}

const valid = {
  bindings: bindingRow,
  occurrences: occurrenceRow,
  nonces: ([signer, nonce, kept]) => key(signer) && fromBase64Url(nonce, 16) !== null && integer(kept),
  counters: ([scope, start, count]) => typeof scope === "string" && !!scope && integer(start) && integer(count) && count > 0,
  daily: ([subject, day, reserved, settled]) => typeof subject === "string" && integer(day)
    && day % DEPLOYMENT_SENDS.window === 0 && integer(reserved) && reserved === settled,
  provider: ([name, fingerprint, value, time]) => key(fingerprint) && integer(time)
    && (name === "halted" ? value === null : name === "token" && typeof value === "string" && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)),
};

function consistentCharges({ daily, occurrences, controls }) {
  const seconds = Math.floor(controls[1] / 1000);
  const today = seconds - seconds % DEPLOYMENT_SENDS.window;
  const charges = { daemon: 0, installation: 0, phone: 0 };
  for (const [subject, day, reserved] of daily) {
    const [type, id, extra] = subject.split(" ");
    if (!Object.hasOwn(charges, type) || !key(id) || extra !== undefined || day > today) return false;
    // Older rows roll over independently the first time each subject sends on a new day.
    if (day === today) charges[type] += reserved;
  }
  const retained = occurrences.filter(([, , state]) => state === "accepted" || state === "unknown");
  return charges.daemon === charges.installation && charges.daemon === charges.phone && charges.daemon <= retained.length;
}

async function verifyToken(tokenKey, [binding, , , , , , , sealed, digest]) {
  if (sealed === null) return;
  const token = await openToken(tokenKey, binding, sealed);
  requireTransfer(FIELDS.device_token(token) && await tokenDigest(tokenKey, token) === digest);
}

// A live delivery blocks the freeze. Any remaining reservation belongs to an interrupted request whose
// provider outcome cannot be recovered. Charge it once, including if the source later resumes on cancellation.
function finalizeHandoff(sql, at) {
  // A destination clock behind the source must not let a lapsed grant renew before the next purge.
  sql.exec("UPDATE bindings SET state='expired', ended_at=expires_at, token=NULL, token_digest=NULL WHERE state IN ('pending','active') AND expires_at<=?", Math.floor(at / 1000));
  sql.exec("UPDATE occurrences SET state='unknown' WHERE state='submitting'");
  sql.exec("UPDATE daily SET settled=reserved WHERE settled<reserved");
}

export function pushTransfer(storage, env, config, settled) {
  const { sql, kv } = storage;
  let controls;
  let floor = 0;
  const now = () => Math.max(Date.now(), floor);
  const owner = serviceOwner(storage, env, {
    service: "push", deployment: env.PUSH_ORIGIN, schema: 1,
  }, {
    sections: ["controls", ...Object.keys(tables)],
    settled,
    finalize() {
      const at = now();
      finalizeHandoff(sql, at);
      kv.put(frozenAt, at);
    },
    read() {
      const records = { controls: [kv.get(staged) ?? controls, kv.get(frozenAt)] };
      for (const [table, columns] of Object.entries(tables)) {
        const order = table === "occurrences" || table === "nonces" ? "1,2" : "1";
        const query = "SELECT " + columns.join(",") + " FROM " + table + " ORDER BY " + order;
        records[table] = sql.exec(query).toArray().map((row) => columns.map((column) => row[column]));
      }
      return records;
    },
    valid(records) {
      return !!controls && records.controls.length === 2 && records.controls[0] === controls && integer(records.controls[1])
        && Object.entries(tables).every(([name, columns]) => records[name].every((row) =>
          Array.isArray(row) && row.length === columns.length && valid[name](row))) && consistentCharges(records);
    },
    async verify(records) {
      requireTransfer(records.controls[0] === controls);
      for (let i = 0; i < records.bindings.length; i += 32) {
        await Promise.all(records.bindings.slice(i, i + 32).map((row) => verifyToken(config.tokenKey, row)));
      }
      return true;
    },
    restore(records) {
      sql.exec(SCHEMA);
      for (const [table, columns] of Object.entries(tables)) {
        sql.exec("DELETE FROM " + table);
        const insert = "INSERT INTO " + table + " (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") + ")";
        for (const row of records[table]) sql.exec(insert, ...row);
      }
      kv.put(staged, controls);
      kv.put(frozenAt, records.controls[1]);
    },
  });
  return {
    owner, now,
    async checkSettings() {
      requireTransfer(config.mode === "on");
      const { environment, topic, teamId, keyId, key } = config.apns;
      controls ??= await sha256(utf8(JSON.stringify([
        environment, topic, teamId, keyId, key, config.tokenKey, config.registration,
        config.daemons && [...config.daemons].sort(), [...config.blocked].sort(), config.daily,
      ])));
    },
    resumed() {
      floor = kv.get(frozenAt) ?? 0;
      if (kv.get(staged)) kv.delete(staged);
    },
  };
}
