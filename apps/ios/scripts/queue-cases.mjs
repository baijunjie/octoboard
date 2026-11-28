// The case table of the messages that wait to be written into a session (`queue-cases.json`): curated queues, each with
// what the desktop window's own functions answer for it, from `packages/ui/src/composer/writeOrder.ts` and
// `store/boxWaits.ts`. The app's ports (`WaitingMessage`, `QueueRows`, `StandingNotices.shown`, `BoxWaitTimes`) run the
// same table in a Swift test (`QueueCaseTests`), and `queue-cases.test.mjs` holds the committed table to a fresh run, so a
// change to the desktop fails until the table, and with it the app, follows.
//
// Its fields:
// - `queues`: a session's composer queue (`queue`) and its messages on none (`held`) as the daemon sends them, reduced
//   to what the rules read, and, from the desktop, the ones that wait on the input box in the order they are written in
//   (`waiting`), whether sending each now sends others with it (`sendsOthers`), the rows of the queue's list (`rows`)
//   and, for each row put where another stands (`moves`), the place in the daemon's queue it takes, null for none;
// - `times`: the lengths of one message's wait as they are told again (`told`: `now` and `within_ms`, left out where the
//   wait has none) and the time shown after each (`sends_by`, null for none).
//
// Regenerate with `pnpm --filter @octoboard/ios generate:queue-cases` after adding a case or changing the desktop.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { format } from "./error-cases.mjs";

export const TABLE = fileURLToPath(new URL("./queue-cases.json", import.meta.url));
// Run with every module they import, which the verify scope derives from them (`IOS_MESSAGE_QUEUE`).
const orderModule = fileURLToPath(new URL("../../../packages/ui/src/composer/writeOrder.ts", import.meta.url));
const waitsModule = fileURLToPath(new URL("../../../packages/ui/src/store/boxWaits.ts", import.meta.url));
const uiDir = path.resolve(path.dirname(orderModule), "../..");

const queued = (id, state = "waiting") => ({ id, state });
const waits = (id, reason, place) => ({ id, state: "sending", wait: { reason, place } });
const held = (id, reason, place) => ({ id, wait: { reason, place } });

const QUEUES = [
  { name: "nothing waits", queue: [queued("a"), queued("b"), queued("c")], held: [] },
  {
    name: "messages of the queue wait among those on none, whatever their place in it",
    queue: [queued("a"), waits("b", "behind", 2), queued("c"), waits("d", "text", 0)],
    held: [held("x", "behind", 3), held("y", "behind", 1)],
  },
  { name: "the first is on its way in", queue: [waits("a", "sending", 0), waits("b", "text", 1)], held: [held("x", "behind", 2)] },
  { name: "all before the last are on their way in", queue: [waits("a", "sending", 0)], held: [held("x", "sending", 1), held("y", "unreadable", 2)] },
  { name: "a reason a newer daemon added", queue: [waits("a", "newer", 0), waits("b", "behind", 1)], held: [] },
  { name: "one is being written with no wait told", queue: [queued("a", "sending"), queued("b"), queued("c")], held: [] },
  { name: "none on the queue", queue: [], held: [held("x", "text", 0)] },
];

const TIMES = [
  { name: "told again as late as it was sent", told: [{ now: 10_000, within_ms: 30_000 }, { now: 12_000, within_ms: 28_500 }, { now: 13_000, within_ms: 26_000 }] },
  { name: "just within the tolerance, and at it", told: [{ now: 0, within_ms: 30_000 }, { now: 0, within_ms: 31_999 }, { now: 0, within_ms: 32_000 }] },
  { name: "earlier, just within the tolerance, and at it", told: [{ now: 0, within_ms: 30_000 }, { now: 0, within_ms: 28_001 }, { now: 0, within_ms: 28_000 }] },
  { name: "with no length for a while", told: [{ now: 0, within_ms: 30_000 }, { now: 500 }, { now: 1000, within_ms: 29_500 }] },
];

/** The table as the desktop's functions answer it now. */
export async function regenerate() {
  const { runnerImport } = await import("vite");
  const load = async (file) => (await runnerImport(file, { configFile: false, root: uiDir, mode: "production", logLevel: "error" })).module;
  const { inWriteOrder, movedPlace, sendsOthers, waitingMessages } = await load(orderModule);
  const { withShownWaits } = await load(waitsModule);
  const queues = QUEUES.map((entry) => {
    const waiting = waitingMessages(entry.queue, entry.held);
    const rows = inWriteOrder(entry.queue).map(({ id }) => id);
    return {
      ...entry,
      waiting: waiting.map(({ id }) => id),
      sendsOthers: waiting.map((_, index) => sendsOthers(waiting, index)),
      rows,
      moves: rows.flatMap((moved) => rows.map((onto) => ({ moved, onto, place: movedPlace(entry.queue, moved, onto) ?? null }))),
    };
  });
  const times = TIMES.map(({ name, told }) => {
    let kept;
    return {
      name,
      told: told.map(({ now, within_ms }) => {
        kept = withShownWaits([{ id: "a", wait: { reason: "text", place: 0, ...(within_ms !== undefined && { within_ms }) } }], kept, now);
        return { now, ...(within_ms !== undefined && { within_ms }), sends_by: kept[0].wait.sends_by ?? null };
      }),
    };
  });
  return {
    description: "The order a session's messages are written in, what follows from it, and the time a wait on the input box is shown to end at, as the desktop window has them (packages/ui/src/composer/writeOrder.ts and store/boxWaits.ts), which the iOS app ports. Generated by apps/ios/scripts/queue-cases.mjs, which says what each field is, held to a fresh run by queue-cases.test.mjs, and run through the ports by a Swift test of the app (QueueCaseTests), so the two cannot drift.",
    queues,
    times,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  writeFileSync(TABLE, format(await regenerate()));
}
