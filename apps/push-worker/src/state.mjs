import { randomId } from "./encoding.mjs";
import {
  BINDING_LIFETIME, BINDING_SENDS, CLOCK_WINDOW, DAEMON_REQUESTS, DEPLOYMENT_CHANGES, DEPLOYMENT_REQUESTS, DEPLOYMENT_SENDS, ENDED_BINDING_KEPT,
  GRANT_LIFETIME, HALT_COOLDOWN, INSTALLATION_REQUESTS, MAX_BINDINGS_PER_DAEMON, MAX_EVENT_LIFETIME, OCCURRENCE_KEPT, PROVIDER_TOKEN_LIFETIME, REVOCATIONS,
} from "./limits.mjs";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS bindings (
    binding TEXT PRIMARY KEY, daemon TEXT NOT NULL, installation TEXT NOT NULL,
    state TEXT NOT NULL, generation INTEGER NOT NULL, expires_at INTEGER NOT NULL, ended_at INTEGER,
    token TEXT, token_digest TEXT, token_set_ms INTEGER
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS occurrences (
    binding TEXT NOT NULL, occurrence TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, retry_at INTEGER, kept_until INTEGER NOT NULL,
    PRIMARY KEY (binding, occurrence)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS nonces (key TEXT NOT NULL, nonce TEXT NOT NULL, kept_until INTEGER NOT NULL, PRIMARY KEY (key, nonce)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS counters (scope TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL) WITHOUT ROWID;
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
  #provider;
  #signing;

  constructor({ store, now, daemons, provider }) {
    this.#store = store;
    this.#now = now;
    this.#daemons = daemons;
    this.#provider = provider;
    store.all(SCHEMA);
  }

  pair(signer, { installation }) {
    return this.#store.transaction(() => {
      if (!this.#daemons.has(signer.key)) return { error: "daemon_not_authorized" };
      const refused = this.#admit(signer, requestBudgets(signer, DAEMON_REQUESTS));
      if (refused) return refused;
      const now = this.#seconds();
      const [{ live }] = this.#store.all("SELECT COUNT(*) AS live FROM bindings WHERE daemon = ? AND state IN ('pending', 'active') AND expires_at > ?", signer.key, now);
      if (live >= MAX_BINDINGS_PER_DAEMON) return { error: "rate_limited", retry_after: GRANT_LIFETIME };
      const over = this.#count([["changes", DEPLOYMENT_CHANGES]]);
      if (over) return over;
      const binding = randomId();
      this.#store.all(
        "INSERT INTO bindings (binding, daemon, installation, state, generation, expires_at) VALUES (?, ?, ?, 'pending', 0, ?)",
        binding, signer.key, installation, now + GRANT_LIFETIME,
      );
      return { binding, grant_expires_at: now + GRANT_LIFETIME };
    });
  }

  enroll(signer, { binding }, token) {
    return this.#changeByInstallation(signer, binding, (row, now) => {
      if (row.state === "active") return row.token_digest === token.digest ? tokenAnswer(row) : { error: "already_enrolled" };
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
    }, { budgets: [[`revoke ${signer.key}`, REVOCATIONS]] });
  }

  status(signer, { binding }) {
    return this.#byParty(signer, binding, (row) => ({
      state: row.state, generation: row.generation, needs_token: row.state === "active" && row.token === null, expires_at: row.expires_at,
    }));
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
    const over = this.#count([[`binding ${binding}`, BINDING_SENDS], ["sends", DEPLOYMENT_SENDS]]);
    if (over) return over;
    // This alert is the probe. The rest starts again before it leaves, so every other one waits for its outcome, also
    // when that never comes.
    if (halted) this.#store.all("UPDATE provider SET set_at = ? WHERE name = 'halted'", now);
    this.#store.all(
      "INSERT INTO occurrences (binding, occurrence, state, kept_until) VALUES (?, ?, 'submitting', ?) ON CONFLICT DO UPDATE SET state = 'submitting', retry_at = NULL, kept_until = excluded.kept_until",
      binding, occurrence, expiresAt + OCCURRENCE_KEPT,
    );
    return { submit: { binding, occurrence, generation: row.generation, token: row.token, fingerprint, probe: halted !== undefined } };
  }

  /** Records what became of a claimed submission and gives the answer the daemon gets. */
  settle({ binding, occurrence, generation, fingerprint, probe }, { outcome, after, reason = null, invalidSince = null, renewProviderToken = false }) {
    return this.#store.transaction(() => {
      const now = this.#seconds();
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
      return outcome === "dropped" ? { result: "dropped", reason } : { result: outcome };
    });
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
      this.#store.all("DELETE FROM counters WHERE window_start <= ?", now - Math.max(DAEMON_REQUESTS.window, DEPLOYMENT_SENDS.window));
      this.#store.all("DELETE FROM provider WHERE name = 'token' AND set_at <= ?", now - PROVIDER_TOKEN_LIFETIME);
      return ["bindings", "occurrences", "nonces", "counters"].some((table) => this.#store.all(`SELECT 1 FROM ${table} LIMIT 1`).length > 0);
    });
  }

  #seconds() {
    return Math.floor(this.#now() / 1000);
  }

  /** The binding as it stands now, seen by one of its two parties; anyone else learns nothing of it. */
  #byParty(signer, binding, work, { daemonOnly = false, installationOnly = false, budgets } = {}) {
    return this.#store.transaction(() => {
      const now = this.#seconds();
      const [stored] = this.#store.all("SELECT * FROM bindings WHERE binding = ?", binding);
      const isDaemon = stored?.daemon === signer.key;
      if (isDaemon && !this.#daemons.has(signer.key)) return { error: "daemon_not_authorized" };
      if (!(isDaemon && !installationOnly) && !(stored?.installation === signer.key && !daemonOnly)) return { error: "unknown_binding" };
      const refused = this.#admit(signer, budgets ?? requestBudgets(signer, isDaemon ? DAEMON_REQUESTS : INSTALLATION_REQUESTS));
      if (refused) return refused;
      const lapsed = (stored.state === "active" || stored.state === "pending") && stored.expires_at <= now;
      return work(lapsed ? { ...stored, state: "expired", ended_at: stored.expires_at } : stored, now);
    });
  }

  #changeByInstallation(signer, binding, work) {
    return this.#byParty(signer, binding, (row, now) => {
      if (row.state === "revoked" || row.state === "expired") return { error: row.state };
      if (!this.#daemons.has(row.daemon)) return { error: "daemon_not_authorized" };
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
    const uses = budgets.map(([scope, { window, max }]) => {
      const [row] = this.#store.all("SELECT * FROM counters WHERE scope = ?", scope);
      const current = row && row.window_start > now - window ? row : { window_start: now, count: 0 };
      return { scope, ...current, full: current.count >= max, frees_at: current.window_start + window };
    });
    const full = uses.filter((use) => use.full);
    if (full.length > 0) return { error: "rate_limited", retry_after: Math.max(...full.map((use) => use.frees_at)) - now };
    for (const { scope, window_start: start, count } of uses) {
      this.#store.all("INSERT OR REPLACE INTO counters (scope, window_start, count) VALUES (?, ?, ?)", scope, start, count + 1);
    }
    return undefined;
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
      this.#store.all("INSERT OR REPLACE INTO provider (name, fingerprint, value, set_at) VALUES ('token', ?, ?, ?)", fingerprint, value, now);
      return value;
    }).finally(() => {
      this.#signing = undefined;
    });
    return this.#signing;
  }
}

const requestBudgets = ({ key }, limit) => [[`key ${key}`, limit], ["requests", DEPLOYMENT_REQUESTS]];

const tokenAnswer = ({ binding, generation, expires_at }) => ({ binding, generation, expires_at });
