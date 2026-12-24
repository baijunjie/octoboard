import { expect, it } from "vitest";

import { heldMessage } from "../fixtures/builders";
import { withShownWaits } from "./boxWaits";

const NOW = 1_800_000_000_000;
const waiting = (within_ms: number) => heldMessage({ id: "l:1", text: "x", wait: { reason: "text", place: 0, within_ms } });

it("turns how long a message waits at most into a time on this window's clock", () => {
  const [shown] = withShownWaits([waiting(20_000)], undefined, NOW);
  expect(shown!.wait).toEqual({ reason: "text", place: 0, sends_by: NOW + 20_000 });
});

it("keeps the time it has where the daemon tells the same one again, a little early or late", () => {
  const kept = withShownWaits([waiting(20_000)], undefined, NOW);
  expect(withShownWaits([waiting(14_900)], kept, NOW + 5_000)).toEqual(kept);
  // Another wait of the same message: its own time.
  expect(withShownWaits([waiting(30_000)], kept, NOW + 5_000)[0]!.wait.sends_by).toBe(NOW + 35_000);
});

it("gives a message no time where the daemon tells none, and none to one that does not wait", () => {
  const behind = heldMessage({ id: "l:2", text: "x", wait: { reason: "behind", place: 1 } });
  const idle: { id: string; wait?: typeof behind.wait } = { id: "m1" };
  expect(withShownWaits([behind], undefined, NOW)).toEqual([behind]);
  expect(withShownWaits([idle], undefined, NOW)).toEqual([idle]);
});
