import { randomId } from "./encoding.mjs";
import {
  DEPLOYMENT_PAIRS, DEPLOYMENT_REVOCATIONS, IP_PAIRS, MAX_BINDINGS_PER_PHONE, NEW_REQUESTS, NEW_SENDS,
  BINDING_LIFETIME, BINDING_SENDS, CLOCK_WINDOW, DAEMON_REQUESTS, DEPLOYMENT_CHANGES, DEPLOYMENT_REQUESTS, DEPLOYMENT_SENDS, ENDED_BINDING_KEPT,
  GRANT_LIFETIME, HALT_COOLDOWN, INSTALLATION_REQUESTS, MAX_BINDINGS_PER_DAEMON, MAX_EVENT_LIFETIME, OCCURRENCE_KEPT, PROVIDER_TOKEN_LIFETIME, REVOCATIONS,
} from "./limits.mjs";

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS bindings (
    binding TEXT PRIMARY KEY, daemon TEXT NOT NULL, installation TEXT NOT NULL,
    state TEXT NOT NULL, generation INTEGER NOT NULL, expires_at INTEGER NOT NULL, ended_at INTEGER,
    token TEXT, token_digest TEXT, token_set_ms INTEGER
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS by_daemon ON bindings(daemon, state, expires_at);
  CREATE INDEX IF NOT EXISTS by_installation ON bindings(installation, state, expires_at);
  CREATE INDEX IF NOT EXISTS by_token ON bindings(token_digest, expires_at) WHERE token_digest IS NOT NULL;
  CREATE TABLE IF NOT EXISTS occurrences (
    binding TEXT NOT NULL, occurrence TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, retry_at INTEGER, kept_until INTEGER NOT NULL,
    PRIMARY KEY (binding, occurrence)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS nonces (key TEXT NOT NULL, nonce TEXT NOT NULL, kept_until INTEGER NOT NULL, PRIMARY KEY (key, nonce)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS counters (scope TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS daily (
    subject TEXT PRIMARY KEY, day INTEGER NOT NULL, reserved INTEGER NOT NULL, settled INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS provider (name TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, value TEXT, set_at INTEGER NOT NULL) WITHOUT ROWID;
`;

/**
 * Everything the service remembers, in one SQLite database that one object owns, so each operation below is one
 * transaction no other request can interleave with. A refusal is a returned `error`; a throw means the store failed,
 * the transaction rolled back and the caller must refuse.
 *
 * `store` has `all(query, ...values)` and `transaction(callback)`; `now` gives milliseconds.
 */
export class PushState {
  #store;
  #now;
  #daemons;
  #blocked;
  #registration;
  #daily;
  #provider;
  #signing;

  constructor({ store, now, daemons, blocked, registration, daily, provider }) {
    this.#store = store;
    this.#now = now;
    this.#daemons = daemons;
    this.#blocked = blocked;
    this.#registration = registration;
    this.#daily = daily;
    this.#provider = provider;
    store.all(SCHEMA);
  }

  #allowed(key) {
    return !this.#blocked.has(key) && (this.#daemons === null || this.#daemons.has(key));
  }

  pair(signer, { installation, source }) {
    return this.#store.transaction(() => {
      if (!this.#allowed(signer.key)) return { error: "daemon_not_authorized" };
      if (this.#blocked.has(installation)) return { error: "installation_blocked" };
      if (!this.#registration) return { error: "rate_limited", retry_after: 3600 };
      const now = this.#seconds();
      const [{ live }] = this.#store.all("SELECT COUNT(*) AS live FROM bindings WHERE daemon = ? AND state IN ('pending', 'active') AND expires_at > ?", signer.key, now);
      if (live >= MAX_BINDINGS_PER_DAEMON) return { error: "rate_limited", retry_after: GRANT_LIFETIME };
      const refused = this.#admit(signer, [
        [`key ${signer.key}`, DAEMON_REQUESTS], [`pairs ${source}`, IP_PAIRS], ["pairs", DEPLOYMENT_PAIRS], ["changes", DEPLOYMENT_CHANGES],
      ]);
      if (refused) return refused;
      const binding = randomId();
      this.#store.all(
        "INSERT INTO bindings (binding, daemon, installation, state, generation, expires_at) VALUES (?, ?, ?, 'pending', 0, ?)",
        binding, signer.key, installation, now + GRANT_LIFETIME,
      );
      this.#store.all("INSERT INTO counters (scope, window_start, count) VALUES (?, ?, 1)", `new ${binding}`, now);
      return { binding, grant_expires_at: now + GRANT_LIFETIME, capabilities: [] };
    });
  }

  enroll(signer, { binding }, token) {
    return this.#changeByInstallation(signer, binding, (row, now) => {
      if (row.state === "active") return row.token_digest === token.digest ? tokenAnswer(row) : { error: "already_enrolled" };
      if (!this.#registration) return { error: "rate_limited", retry_after: 3600 };
      const [{ live }] = this.#store.all(
        "SELECT COUNT(*) AS live FROM bindings WHERE installation = ? AND daemon <> ? AND state = 'active' AND expires_at > ?", signer.key, row.daemon, now,
      );
      if (live >= MAX_BINDINGS_PER_PHONE || this.#phoneFull(row, token, now)) return { error: "rate_limited", retry_after: 3600 };
      this.#store.all(
        "UPDATE bindings SET state = 'revoked', ended_at = ?, token = NULL, token_digest = NULL WHERE daemon = ? AND installation = ? AND state = 'active'",
        now, row.daemon, row.installation,
      );
      return this.#setToken(row, token, now);
    });
  }

  refresh(signer, { binding, generation }, token) {
    return this.#changeByInstallation(signer, binding, (row, now) => {
      if (row.state === "pending") return { error: "unknown_binding" };
      if (row.token_digest === token.digest) {
        // Also the repeat of a refresh whose answer was lost, which still names the generation before it.
        // The fresh sealing is kept, which carries the token over to a new sealing key.
        this.#store.all("UPDATE bindings SET expires_at = ?, token = ? WHERE binding = ?", now + BINDING_LIFETIME, token.sealed, binding);
        return tokenAnswer({ ...row, expires_at: now + BINDING_LIFETIME });
      }
      if (this.#phoneFull(row, token, now)) return { error: "rate_limited", retry_after: 3600 };
      if (row.generation !== generation) return { error: "stale_generation" };
      return this.#setToken(row, token, now);
    });
  }

  revoke(signer, { binding }) {
    return this.#byParty(signer, binding, (row, now) => {
      if (row.state === "pending" || row.state === "active") {
        this.#end(row, "revoked", now);
        return { state: "revoked", at: now };
      }
      return { state: row.state, at: row.ended_at };
    }, { duringDrain: true, budgets: [[`revoke ${signer.key}`, REVOCATIONS], ["revocations", DEPLOYMENT_REVOCATIONS]] });
  }

  status(signer, { binding }) {
    return this.#byParty(signer, binding, (row) => ({
      state: row.state, generation: row.generation, needs_token: row.state === "active" && row.token === null, expires_at: row.expires_at,
    }), { duringDrain: true });
  }

  /**
   * Claims one submission. `submit` is present only for the caller that may now contact APNs, and the claim is stored
   * before it is returned: whoever asks again meanwhile, or after that caller vanished, is told `unknown`.
   */
  async claim(signer, event) {
    const fingerprint = await this.#provider.fingerprint();
    const claimed = this.#byParty(signer, event.binding, (row, now) => this.#claim(row, event, fingerprint, now), { daemonOnly: true });
    if (!claimed.submit) return claimed;
    try {
      claimed.submit.providerToken = await this.#providerToken(fingerprint);
      return claimed;
    } catch {
      // The key cannot sign. Nothing was submitted.
      return this.settle(claimed.submit, { outcome: "halt", after: HALT_COOLDOWN });
    }
  }

  #claim(row, { binding, occurrence, expires_at: expiresAt }, fingerprint, now) {
    if (row.state !== "active") return { result: "inactive", reason: row.state };
    const [seen] = this.#store.all("SELECT * FROM occurrences WHERE binding = ? AND occurrence = ?", binding, occurrence);
    if (seen?.state === "accepted") return { result: "accepted" };
    if (seen?.state === "dropped") return { result: "dropped", reason: seen.reason };
    if (seen && seen.state !== "retry") return { result: "unknown" };
    if (expiresAt <= now) return { result: "dropped", reason: "expired" };
    if (expiresAt > now + MAX_EVENT_LIFETIME + CLOCK_WINDOW) return { error: "malformed" };
    if (seen && seen.retry_at > now) return { result: "retry", retry_after: seen.retry_at - now };
    if (row.token === null) return { result: "inactive", reason: "token_invalid", generation: row.generation };
    const [halted] = this.#store.all("SELECT * FROM provider WHERE name = 'halted' AND fingerprint = ?", fingerprint);
    if (halted && halted.set_at + HALT_COOLDOWN > now) return { error: "unavailable", retry_after: halted.set_at + HALT_COOLDOWN - now };
    const user = [
      [`daemon ${row.daemon}`, this.#daily.daemon, "daemon"],
      [`installation ${row.installation}`, this.#daily.phone, "phone"],
      [`phone ${row.token_digest}`, this.#daily.phone, "phone"],
    ];
    const day = now - now % DEPLOYMENT_SENDS.window;
    const reset = day + DEPLOYMENT_SENDS.window;
    const keys = user.map(([key]) => key);
    const usage = this.#store.all("SELECT subject, reserved, settled FROM daily WHERE day = ? AND subject IN (?, ?, ?)", day, ...keys);
    for (const [key, limit, scope] of user) {
      const used = usage.find((row) => row.subject === key);
      if (used?.reserved >= limit.max && used.settled < limit.max) return { error: "rate_limited", retry_after: 60 };
      if (used?.reserved >= limit.max) return { error: "daily_limit", scope, reset_at: reset, retry_after: reset - now };
    }
    const budgets = [["sends", DEPLOYMENT_SENDS, "deployment"]];
    if (row.fresh) budgets.push(["new sends", NEW_SENDS, "new"]);
    budgets.push([`binding ${binding}`, BINDING_SENDS]);
    const over = this.#count(budgets);
    if (over) return over;
    // The settlement can arrive after midnight or after the token changed. Refund only the
    // original subjects and day. Deployment and hourly budgets count attempts even on refusal.
    this.#store.all(
      `INSERT INTO daily VALUES (?, ?, 1, 0), (?, ?, 1, 0), (?, ?, 1, 0)
       ON CONFLICT(subject) DO UPDATE SET day = excluded.day,
         reserved = CASE WHEN day = excluded.day THEN reserved + 1 ELSE 1 END,
         settled = CASE WHEN day = excluded.day THEN settled ELSE 0 END`,
      keys[0], day, keys[1], day, keys[2], day,
    );
    const reservation = { user, day };
    // This alert is the probe. The rest starts again before it leaves, so every other one waits for its outcome, also
    // when that never comes.
    if (halted) this.#store.all("UPDATE provider SET set_at = ? WHERE name = 'halted'", now);
    this.#store.all(
      "INSERT INTO occurrences (binding, occurrence, state, kept_until) VALUES (?, ?, 'submitting', ?) ON CONFLICT DO UPDATE SET state = 'submitting', retry_at = NULL, kept_until = excluded.kept_until",
      binding, occurrence, expiresAt + OCCURRENCE_KEPT,
    );
    return { submit: { reservation, binding, occurrence, generation: row.generation, token: row.token, fingerprint, probe: halted !== undefined } };
  }

  /** Records what became of a claimed submission and gives the answer the daemon gets. */
  settle({ reservation, binding, occurrence, generation, fingerprint, probe }, { outcome, after, reason = null, invalidSince = null, renewProviderToken = false }) {
    return this.#store.transaction(() => {
      const now = this.#seconds();
      // A delayed answer can reach the original site after a return move. A classified claim is final.
      const [claim] = this.#store.all("SELECT state FROM occurrences WHERE binding = ? AND occurrence = ?", binding, occurrence);
      if (claim?.state !== "submitting") return { result: "unknown" };
      let exhausted;
      const keys = reservation.user.map(([key]) => key);
      if (outcome === "accepted" || outcome === "unknown") {
        const usage = this.#store.all(
          "UPDATE daily SET settled = settled + 1 WHERE day = ? AND subject IN (?, ?, ?) RETURNING subject, settled", reservation.day, ...keys,
        );
        // Preserve daemon priority even when SQLite returns rows in another order.
        for (const [key, limit, scope] of reservation.user) {
          if (usage.find((row) => row.subject === key)?.settled >= limit.max) {
            exhausted = { scope, reset_at: reservation.day + DEPLOYMENT_SENDS.window };
            break;
          }
        }
      } else {
        this.#store.all("UPDATE daily SET reserved = reserved - 1 WHERE day = ? AND subject IN (?, ?, ?)", reservation.day, ...keys);
      }
      const record = (state, retryAt = null) => this.#store.all(
        "UPDATE occurrences SET state = ?, reason = ?, retry_at = ? WHERE binding = ? AND occurrence = ?", state, reason, retryAt, binding, occurrence,
      );
      if (outcome === "halt") {
        this.#store.all("INSERT OR REPLACE INTO provider (name, fingerprint, set_at) VALUES ('halted', ?, ?)", fingerprint, now);
      }
      // Only an accepted probe shows that both the identity and the topic are good again. An alert that was under way as
      // the halt began does not end it.
      if (probe && outcome === "accepted") this.#store.all("DELETE FROM provider WHERE name = 'halted' AND fingerprint = ?", fingerprint);
      if (renewProviderToken) this.#store.all("DELETE FROM provider WHERE name = 'token'");
      if (outcome === "token_invalid") {
        const [row] = this.#store.all("SELECT * FROM bindings WHERE binding = ?", binding);
        // APNs says since when the token has been invalid: a token registered later is not the one it means.
        const replaced = row?.generation !== generation || (invalidSince !== null && invalidSince < row.token_set_ms);
        record("retry", now);
        if (row?.state === "active" && replaced) return { result: "retry", retry_after: 1 };
        this.#store.all("UPDATE bindings SET token = NULL, token_digest = NULL WHERE binding = ? AND generation = ?", binding, generation);
        return { result: "inactive", reason: "token_invalid", generation };
      }
      if (outcome === "retry" || outcome === "halt") {
        record("retry", now + after);
        return { result: "retry", retry_after: after };
      }
      record(outcome);
      return outcome === "dropped" ? { result: "dropped", reason } : { result: outcome, ...exhausted };
    }, { duringDrain: true });
  }

  /** Deletes what is past its deadline. Returns whether anything with a deadline is left. */
  purge() {
    return this.#store.transaction(() => {
      const now = this.#seconds();
      this.#store.all("DELETE FROM bindings WHERE state = 'pending' AND expires_at <= ?", now);
      this.#store.all("UPDATE bindings SET state = 'expired', ended_at = expires_at, token = NULL, token_digest = NULL WHERE state = 'active' AND expires_at <= ?", now);
      this.#store.all("DELETE FROM bindings WHERE ended_at <= ?", now - ENDED_BINDING_KEPT);
      this.#store.all("DELETE FROM occurrences WHERE kept_until <= ?", now);
      this.#store.all("DELETE FROM nonces WHERE kept_until <= ?", now);
      this.#store.all("DELETE FROM daily WHERE day <= ?", now - DEPLOYMENT_SENDS.window);
      this.#store.all("DELETE FROM counters WHERE window_start <= ?", now - Math.max(DAEMON_REQUESTS.window, DEPLOYMENT_SENDS.window));
      this.#store.all("DELETE FROM provider WHERE name = 'token' AND set_at <= ?", now - PROVIDER_TOKEN_LIFETIME);
      return ["bindings", "occurrences", "nonces", "counters"].some((table) => this.#store.all(`SELECT 1 FROM ${table} LIMIT 1`).length > 0);
    });
  }

  #seconds() {
    return Math.floor(this.#now() / 1000);
  }

  /** The binding as it stands now, seen by one of its two parties; anyone else learns nothing of it. */
  #byParty(signer, binding, work, { daemonOnly = false, installationOnly = false, duringDrain = false, budgets } = {}) {
    return this.#store.transaction(() => {
      const now = this.#seconds();
      const [stored] = this.#store.all("SELECT * FROM bindings WHERE binding = ?", binding);
      const isDaemon = stored?.daemon === signer.key;

      if (!(isDaemon && !installationOnly) && !(stored?.installation === signer.key && !daemonOnly)) return { error: "unknown_binding" };
      if (!budgets && !this.#allowed(stored.daemon)) return { error: "daemon_not_authorized" };
      if (!budgets && this.#blocked.has(stored.installation)) return { error: "installation_blocked" };
      const limits = budgets ?? [
        [`key ${signer.key}`, isDaemon ? DAEMON_REQUESTS : INSTALLATION_REQUESTS],
        ["requests", DEPLOYMENT_REQUESTS, daemonOnly ? "deployment" : undefined],
      ];
      stored.fresh = this.#store.all("SELECT 1 FROM counters WHERE scope = ? AND window_start > ?", `new ${binding}`, now - NEW_REQUESTS.window).length > 0;
      if (!budgets && stored.fresh) limits.push(["new requests", NEW_REQUESTS, daemonOnly ? "new" : undefined]);
      const refused = this.#admit(signer, limits);
      if (refused) return refused;
      const lapsed = (stored.state === "active" || stored.state === "pending") && stored.expires_at <= now;
      return work(lapsed ? { ...stored, state: "expired", ended_at: stored.expires_at } : stored, now);
    }, { duringDrain });
  }

  #changeByInstallation(signer, binding, work) {
    return this.#byParty(signer, binding, (row, now) => {
      if (row.state === "revoked" || row.state === "expired") return { error: row.state };
      return this.#count([["changes", DEPLOYMENT_CHANGES]]) ?? work(row, now);
    }, { installationOnly: true });
  }

  /** Uses up the request's nonce, within `budgets`. */
  #admit({ key, nonce, timestamp }, budgets) {
    if (this.#store.all("SELECT 1 FROM nonces WHERE key = ? AND nonce = ?", key, nonce).length > 0) return { error: "replayed" };
    const over = this.#count(budgets);
    if (over) return over;
    this.#store.all("INSERT INTO nonces (key, nonce, kept_until) VALUES (?, ?, ?)", key, nonce, timestamp + CLOCK_WINDOW + 1);
    return undefined;
  }

  /**
   * Counts one use of each budget, a `[scope, limit]`, or of none when any is used up: a flood past one limit then costs
   * no stored rows and takes nothing from a budget it shares with others.
   */
  #count(budgets) {
    const now = this.#seconds();
    // Only the number of placeholders varies. All scopes, including external identifiers, stay bound.
    const stored = this.#store.all(`SELECT * FROM counters WHERE scope IN (${budgets.map(() => "?").join(",")})`, ...budgets.map(([scope]) => scope));
    const uses = budgets.map(([scope, { window, max }, subject]) => {
      const row = stored.find((entry) => entry.scope === scope);
      const start = window === DEPLOYMENT_SENDS.window ? now - now % window : now;
      const current = row && row.window_start + window > now ? row : { window_start: start, count: 0 };
      return { scope, subject, ...current, full: current.count >= max, frees_at: current.window_start + window };
    });
    const full = uses.filter((use) => use.full);
    const daily = full.find((use) => use.subject);
    if (daily) return { error: "daily_limit", scope: daily.subject, reset_at: daily.frees_at, retry_after: daily.frees_at - now };
    if (full.length > 0) return { error: "rate_limited", retry_after: Math.max(...full.map((use) => use.frees_at)) - now };
    this.#store.all(
      `INSERT OR REPLACE INTO counters (scope, window_start, count) VALUES ${uses.map(() => "(?, ?, ?)").join(",")}`,
      ...uses.flatMap(({ scope, window_start: start, count }) => [scope, start, count + 1]),
    );
    return undefined;
  }

  #phoneFull(row, token, now) {
    const [{ live }] = this.#store.all(
      "SELECT COUNT(*) AS live FROM bindings WHERE token_digest = ? AND expires_at > ? AND NOT (daemon = ? AND installation = ?)",
      token.digest, now, row.daemon, row.installation,
    );
    return live >= MAX_BINDINGS_PER_PHONE;
  }

  #setToken(row, token, now) {
    const next = { ...row, generation: row.generation + 1, expires_at: now + BINDING_LIFETIME };
    this.#store.all(
      "UPDATE bindings SET state = 'active', generation = ?, expires_at = ?, token = ?, token_digest = ?, token_set_ms = ? WHERE binding = ?",
      next.generation, next.expires_at, token.sealed, token.digest, this.#now(), row.binding,
    );
    return tokenAnswer(next);
  }

  #end(row, state, now) {
    this.#store.all("UPDATE bindings SET state = ?, ended_at = ?, token = NULL, token_digest = NULL WHERE binding = ?", state, now, row.binding);
  }

  /** One provider token for the whole deployment, kept across restarts of this object: APNs refuses frequent new ones. */
  async #providerToken(fingerprint) {
    const now = this.#seconds();
    const [stored] = this.#store.all("SELECT * FROM provider WHERE name = 'token' AND fingerprint = ? AND set_at > ?", fingerprint, now - PROVIDER_TOKEN_LIFETIME);
    if (stored) return stored.value;
    this.#signing ??= this.#provider.sign(now).then((value) => {
      this.#store.transaction(() => {
        this.#store.all("INSERT OR REPLACE INTO provider (name, fingerprint, value, set_at) VALUES ('token', ?, ?, ?)", fingerprint, value, now);
      }, { duringDrain: true });
      return value;
    }).finally(() => {
      this.#signing = undefined;
    });
    return this.#signing;
  }
}

const tokenAnswer = ({ binding, generation, expires_at }) => ({ binding, generation, expires_at });
