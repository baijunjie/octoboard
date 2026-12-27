import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Budget } from "../src/budget.mjs";

function ledger(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = { exec(query, ...params) {
    const rows = db.prepare(query).all(...params);
    return { toArray: () => rows };
  } };
  const kv = new Map();
  kv.put = kv.set;
  const budget = new Budget({ sql, kv }, 0);
  let i = 0;
  return (role, room, source = "local", wide = "network") => {
    const nonce = String(++i);
    const a = { role, room: String(room), nonce, client: "client" };
    return budget.prepare(a, source, 90000 + i * 12000, 4500, wide)();
  };
}

test("33 staggered registrations survive fourteen further wakes, with a separate new-room cap", (t) => {
  const admit = ledger(t);
  for (let wake = 0; wake < 15; wake++) {
    for (let room = 0; room < 33; room++) assert.ok(admit("computer", room));
  }
  for (let i = 0; i < 5; i++) assert.ok(admit("computer", i));
  assert.throws(() => admit("computer", 5), /limited/);
  const fresh = ledger(t);
  for (let i = 0; i < 96; i++) assert.ok(fresh("computer", i));
  assert.throws(() => fresh("computer", 96), /limited/);
  assert.ok(fresh("computer", 1));
});

test("rotating /64s share /48 room and admission ceilings", (t) => {
  const admit = ledger(t);
  for (let i = 0; i < 192; i++) assert.ok(admit("computer", i, "prefix" + i));
  assert.throws(() => admit("computer", 192, "fresh"), /limited/);
  for (let i = 192; i < 900; i++) assert.ok(admit("client", i % 192, "prefix" + i));
  assert.throws(() => admit("client", 1, "fresh"), /limited/);
  assert.ok(admit("client", 1, "other", "another"));
});

test("room daily pools survive source changes and are independent", (t) => {
  const admit = ledger(t);
  for (let i = 0; i < 24; i++) assert.ok(admit("computer", 1, "prefix" + i));
  assert.throws(() => admit("computer", 1, "fresh"), /limited/);
  for (let i = 0; i < 100; i++) {
    for (let room = 2; room <= 6; room++) admit("client", room, "prefix" + i);
    assert.ok(admit("client", 1, "prefix" + i));
  }
  assert.throws(() => admit("client", 1, "fresh"), /limited/);
});
