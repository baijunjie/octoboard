import type { BoxWait, HeldMessage, QueuedMessage } from "../protocol";

/** A message's wait on its session's input box as this window keeps it: until when at the latest on this window's
 * clock, in place of the length the daemon sent (`BoxWait.within_ms`), which only means something as it arrives. */
export type ShownWait = Omit<BoxWait, "within_ms"> & {
  /** In milliseconds since the epoch. */
  sends_by?: number;
};
export type ShownQueuedMessage = WithShownWait<QueuedMessage>;
export type ShownHeldMessage = WithShownWait<HeldMessage>;

/** A message of the wire as this window keeps it. */
export type WithShownWait<M> = Omit<M, "wait"> & (M extends { wait: BoxWait } ? { wait: ShownWait } : { wait?: ShownWait });

/** How far a time told again may be from the one kept before it counts as another: a message's way here takes a
 * little longer or shorter each time, and the row's time is not to change with it. */
const SAME_TIME_MS = 2000;

function shownWait({ within_ms, ...wait }: BoxWait, kept: ShownWait | undefined, now: number): ShownWait {
  if (within_ms === undefined) return wait;
  const sendsBy = now + within_ms;
  const same = kept?.sends_by !== undefined && Math.abs(kept.sends_by - sendsBy) < SAME_TIME_MS;
  return { ...wait, sends_by: same ? kept.sends_by : sendsBy };
}

/** `messages` as they arrive at `now`, each wait with its time (`ShownWait`): the one `kept` holds for that message
 * where the daemon means the same. */
export function withShownWaits<M extends { id: string; wait?: BoxWait }>(
  messages: readonly M[],
  kept: ReadonlyArray<{ id: string; wait?: ShownWait }> | undefined,
  now: number,
): Array<WithShownWait<M>> {
  return messages.map((message) => (message.wait
    ? { ...message, wait: shownWait(message.wait, kept?.find((held) => held.id === message.id)?.wait, now) }
    : message) as WithShownWait<M>);
}
