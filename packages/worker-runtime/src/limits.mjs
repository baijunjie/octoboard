import { DurableObject } from "cloudflare:workers";

// One object per binding. Counts survive restarts, but expiry keeps a burst of unique sources from growing the table indefinitely.
export class VpsLimits extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const { sql } = ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS buckets (id BLOB PRIMARY KEY, expires INTEGER NOT NULL, used INTEGER NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS deadlines ON buckets(expires)");
  }

  async consume(name, key) {
    const rule = this.env.VPS_RULES[name];
    if (!rule || typeof key !== "string" || !key || key.length > 256) return { success: false };
    const id = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const storage = this.ctx.storage;
    const scheduled = await storage.getAlarm();
    const now = Date.now();
    const expires = now + rule.period * 1000;
    const sql = storage.sql;
    const success = storage.transactionSync(() => {
      const bucket = sql.exec("SELECT used, expires FROM buckets WHERE id=?", id).toArray()[0];
      if (bucket && bucket.expires > now) {
        if (bucket.used >= rule.limit) return false;
        sql.exec("UPDATE buckets SET used=used+1 WHERE id=?", id);
      } else {
        sql.exec("DELETE FROM buckets WHERE expires <= ?", now);
        if (sql.exec("SELECT count(*) AS n FROM buckets").one().n >= 65536) return false;
        sql.exec("INSERT INTO buckets VALUES (?, ?, 1)", id, expires);
      }
      return true;
    });
    if (scheduled === null) await storage.setAlarm(expires);
    return { success };
  }

  async alarm() {
    const { sql } = this.ctx.storage;
    sql.exec("DELETE FROM buckets WHERE expires <= ?", Date.now());
    const { next } = sql.exec("SELECT min(expires) AS next FROM buckets").one();
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }
}
