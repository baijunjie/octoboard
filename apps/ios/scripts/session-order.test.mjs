// The case table of the session status order (`session-order-cases.json`) against the desktop window's own functions
// (`packages/ui/src/sessions/order.ts` and `sessionStatus.ts`). The app's port runs the same table in a Swift test
// (`SessionOrderCaseTests`), so the two cannot drift: a change to the desktop's order fails here until the table, and
// with it the app, follows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const table = JSON.parse(readFileSync(new URL("./session-order-cases.json", import.meta.url), "utf8"));
// Run with every module they import, which the verify scope derives from them (`IOS_SESSION_ORDER`).
const orderModule = fileURLToPath(new URL("../../../packages/ui/src/sessions/order.ts", import.meta.url));
const statusModule = fileURLToPath(new URL("../../../packages/ui/src/sessions/sessionStatus.ts", import.meta.url));
const uiDir = path.resolve(path.dirname(orderModule), "../..");

async function load(file) {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(file, { configFile: false, root: uiDir, mode: "production", logLevel: "error" });
  return module;
}

/** A plain idle session that started at 0, with `fields` over it: the fields the order and the statuses read. */
const session = (fields) => ({
  status: "idle",
  started_at: 0,
  pinned: false,
  paused: false,
  background_tasks: [],
  has_conversation: false,
  switching_account: false,
  holder_link: null,
  bound_to: null,
  ...fields,
});

test("the desktop orders and shows every case as the table says", async () => {
  const { compareSessions } = await load(orderModule);
  const { delegatingSessionIds, sessionShownStatusKind } = await load(statusModule);
  for (const entry of table.cases) {
    const sessions = entry.sessions.map(session);
    const delegating = delegatingSessionIds(sessions);
    const queued = new Set(entry.queued);
    // The order reads only when each session entered its rank, not the rank held with it.
    const entries = new Map(Object.entries(entry.entries ?? {}).map(([id, since]) => [id, { rank: 0, since }]));
    const order = [...sessions].sort((a, b) => compareSessions(a, b, { delegating, queuedSwitches: queued, entries }, "status")).map((s) => s.id);
    assert.deepEqual(order, entry.order, `${entry.name}: order`);
    const shown = Object.fromEntries(sessions.map((s) => [s.id, sessionShownStatusKind(s, delegating, queued)]));
    assert.deepEqual(shown, entry.shown, `${entry.name}: shown statuses`);
  }
});

test("the desktop tracks the rank entries every tracking case says", async () => {
  const { trackRankEntries } = await load(orderModule);
  const { delegatingSessionIds } = await load(statusModule);
  for (const entry of table.tracking) {
    const sessions = entry.sessions.map(session);
    const previous = new Map(Object.entries(entry.previous));
    const next = trackRankEntries(previous, sessions, delegatingSessionIds(sessions), new Set(entry.queued), entry.now);
    assert.deepEqual(Object.fromEntries(next), entry.entries, entry.name);
  }
});
