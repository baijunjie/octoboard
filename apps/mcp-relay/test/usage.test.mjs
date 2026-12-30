import assert from "node:assert/strict";
import { test } from "node:test";
import { BANDWIDTH_WINDOW_MS, Bandwidth, budget, charge, readUsage, restoreUsage, usageSummary, validUsage } from "../src/usage.mjs";
import { labelA, labelB, relayVars } from "./relayTestSupport.mjs";

const defaultLimits = budget(relayVars);
const meter = (kv, now, label, upstream, size) => charge(kv, now, label, upstream, size, defaultLimits);

const first = Date.UTC(2026, 0, 30, 23);
const second = Date.UTC(2026, 0, 31);
const nextMonth = Date.UTC(2026, 1, 1);
const day = (at) => Math.floor(at / 86400000);

function storage() {
  const values = new Map();
  return {
    get: (key) => structuredClone(values.get(key)),
    put: (key, value) => values.set(key, structuredClone(value)),
    delete: (key) => values.delete(key),
    *list({ prefix }) {
      for (const key of [...values.keys()].sort()) {
        if (key.startsWith(prefix)) yield [key, structuredClone(values.get(key))];
      }
    },
  };
}

test("usage records count both directions by UTC day and month across reversed clocks and storage replacement", () => {
  const source = storage();
  meter(source, first, labelB, true, 7);
  meter(source, first, labelA, false, 2);
  meter(source, second, labelB, false, 4);
  meter(source, first, labelA, true, 3);
  const expected = {
    month: [day(second), 10, 6],
    devices: [
      [labelA, [day(second), 3, 0, 3, 2]],
      [labelB, [day(second), 0, 4, 7, 4]],
    ],
  };
  assert.deepEqual(readUsage(source), expected);
  assert.equal(validUsage(expected), true);
  const destination = storage();
  meter(destination, nextMonth, "c".repeat(32), true, 25);
  restoreUsage(destination, expected);
  assert.deepEqual(readUsage(destination), expected);
  meter(destination, nextMonth, labelA, false, 1);
  assert.deepEqual(readUsage(destination), {
    month: [day(nextMonth), 0, 1],
    devices: [[labelA, [day(nextMonth), 0, 1, 0, 1]]],
  });
});

test("budget parameters are ordered positive decimal byte counts", () => {
  assert.deepEqual(budget({ RELAY_DEVICE_DAY_BYTES: "7", RELAY_MONTH_WARN_BYTES: "33", RELAY_MONTH_MAX_BYTES: "50" }), {
    daily: 7, warn: 33, max: 50,
  });
  for (const value of [undefined, "0", "-1", " 25", "1e3", "2.5", 10, "9007199254740992"]) {
    assert.throws(() => budget({ ...relayVars, RELAY_DEVICE_DAY_BYTES: value }), /Invalid transfer budget/);
  }
  for (const max of ["33", "32"]) {
    assert.throws(() => budget({ ...relayVars, RELAY_MONTH_WARN_BYTES: "33", RELAY_MONTH_MAX_BYTES: max }), /Invalid transfer warning/);
  }
});

test("daily usage shares one device limit across directions and does not reset on a backward clock", () => {
  const kv = storage();
  const limits = { daily: 10, warn: 100, max: 200 };
  assert.equal(charge(kv, second, labelA, true, 7, limits), "accepted");
  assert.equal(charge(kv, first, labelA, false, 3, limits), "accepted");
  const before = readUsage(kv);
  assert.equal(charge(kv, first, labelA, false, 1, limits), "daily");
  assert.deepEqual(readUsage(kv), before);
  assert.equal(charge(kv, first, labelB, false, 10, limits), "accepted");
  assert.deepEqual(readUsage(kv), {
    month: [day(second), 7, 13],
    devices: [[labelA, [day(second), 7, 3, 7, 3]], [labelB, [day(second), 0, 10, 0, 10]]],
  });
});

test("monthly allowance doubles accepted bytes and resets only with the next UTC month", (t) => {
  const kv = storage();
  const writes = [t.mock.method(kv, "put"), t.mock.method(kv, "delete")];
  const limits = { daily: 12, warn: 18, max: 30 };
  assert.equal(charge(kv, first, labelA, true, 6, limits), "accepted");
  assert.equal(charge(kv, first, labelA, false, 6, limits), "warning");
  assert.equal(charge(kv, second, labelA, false, 3, limits), "accepted");
  const before = readUsage(kv);
  const writeCounts = writes.map((write) => write.mock.callCount());
  assert.deepEqual(usageSummary(kv, first, limits), {
    month: "2026-01", upstream: 6, downstream: 9, charged: 30, warning: true, remaining: 0,
  });
  assert.equal(charge(kv, first, labelB, false, 1, limits), "monthly");
  assert.equal(charge(kv, nextMonth, labelB, false, 13, limits), "daily");
  assert.deepEqual(usageSummary(kv, nextMonth, limits), {
    month: "2026-02", upstream: 0, downstream: 0, charged: 0, warning: false, remaining: 30,
  });
  assert.deepEqual(readUsage(kv), before);
  assert.deepEqual(writes.map((write) => write.mock.callCount()), writeCounts);

  assert.equal(charge(kv, nextMonth, labelB, true, 9, limits), "warning");
  assert.deepEqual(readUsage(kv), {
    month: [day(nextMonth), 9, 0],
    devices: [[labelB, [day(nextMonth), 9, 0, 9, 0]]],
  });
});

test("bandwidth limits cap one device and their aggregate before recovering in the next window", () => {
  const bandwidth = new Bandwidth();
  const payload = 4 * 1024 * 1024;
  const labels = ["a", "b", "c", "d", "e"].map((char) => char.repeat(32));
  assert.equal(bandwidth.admit(second, labels[0], payload), true);
  assert.equal(bandwidth.admit(second, labels[0], 1), false);
  for (const label of labels.slice(1, 4)) assert.equal(bandwidth.admit(second, label, payload), true);
  assert.equal(bandwidth.admit(second, labels[4], 1), false);
  assert.equal(bandwidth.admit(second - BANDWIDTH_WINDOW_MS, labels[4], 1), false);
  assert.equal(bandwidth.admit(second + BANDWIDTH_WINDOW_MS - 1, labels[4], 1), false);
  assert.equal(bandwidth.admit(second + BANDWIDTH_WINDOW_MS, labels[4], payload), true);
  assert.equal(bandwidth.admit(second + BANDWIDTH_WINDOW_MS, labels[0], payload), true);
});

test("losing the aggregate refuses reads and charges without clearing existing devices", () => {
  const source = storage();
  meter(source, first, labelA, true, 3);
  meter(source, first, labelB, false, 4);
  source.delete("relay.month");
  const rows = Array.from(source.list({ prefix: "relay.usage/" }));
  assert.equal(rows.length, 2);
  assert.throws(() => readUsage(source), /Missing relay totals/);
  for (const at of [second, nextMonth]) {
    assert.throws(() => meter(source, at, labelA, false, 1), /Missing relay totals/);
    assert.deepEqual(Array.from(source.list({ prefix: "" })), rows);
  }
});

test("month rollover refuses to clear device rows when the aggregate was zeroed", () => {
  const source = storage();
  meter(source, first, labelA, true, 3);
  source.put("relay.month", [0, 0, 0]);
  const rows = Array.from(source.list({ prefix: "" }));
  assert.throws(() => meter(source, nextMonth, labelB, false, 1), /Inconsistent relay usage/);
  assert.deepEqual(Array.from(source.list({ prefix: "" })), rows);
});

test("the summary reflects the latest recorded day and allows zero only for an empty ledger", () => {
  const devices = [[labelA, [day(first), 0, 3, 0, 3]]];
  assert.equal(validUsage({ month: [day(first), 0, 3], devices }), true);
  assert.equal(validUsage({ month: [day(second), 0, 3], devices }), false);
  assert.equal(validUsage({ month: [day(first), 0, 0], devices: [] }), false);
  assert.equal(validUsage({ month: [0, 0, 0], devices: [] }), true);
});

test("usage validation rejects invalid labels, sort order, windows, daily caps and inconsistent totals", () => {
  const rowA = [labelA, [day(second), 3, 0, 3, 0]];
  const rowB = [labelB, [day(second), 0, 4, 0, 4]];
  const records = { month: [day(second), 3, 4], devices: [rowA, rowB] };
  assert.equal(validUsage(records), true);
  for (const altered of [
    { month: [day(second), 4, 3] },
    { month: [day(second), -1, 4] },
    { month: [day(second), 0.1, 4] },
    { devices: [rowB, rowA] },
    { devices: [rowA, [labelA, rowB[1]]] },
    { devices: [rowA, ["unrecognized-label", rowB[1]]] },
    { devices: [rowA, [labelB, [day(nextMonth), 0, 4, 0, 4]]] },
    { devices: [rowA, [labelB, [day(second), 0, 5, 0, 4]]] },
  ]) {
    assert.equal(validUsage({ ...records, ...altered }), false, JSON.stringify(altered));
  }
});
