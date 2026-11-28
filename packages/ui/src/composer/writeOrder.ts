import type { ShownHeldMessage, ShownQueuedMessage, ShownWait } from "../store/boxWaits";

// The order a session's messages are written in, and what follows from it. The iOS app ports these rules (`WaitingMessage`,
// `QueueRows`, `StandingNotices.shown`), held to them by a case table they generate (`apps/ios/scripts/queue-cases.mjs`).

/** A message of a session's that waits on its input box: one of its composer queue, or one on no queue (`held`). */
export type WaitingMessage =
  | { list: "queued"; id: string; message: ShownQueuedMessage; wait: ShownWait }
  | { list: "held"; id: string; message: ShownHeldMessage; wait: ShownWait };

/** The messages that wait on the input box, those of the queue among the held ones, in the order they are written in. */
export function waitingMessages(messages: readonly ShownQueuedMessage[], held: readonly ShownHeldMessage[]): WaitingMessage[] {
  const waiting: WaitingMessage[] = [
    ...messages.flatMap((message) => (message.wait ? [{ list: "queued" as const, id: message.id, message, wait: message.wait }] : [])),
    ...held.map((message) => ({ list: "held" as const, id: message.id, message, wait: message.wait })),
  ];
  return waiting.sort((a, b) => a.wait.place - b.wait.place);
}

/** Whether sending the message at `index` of `waiting` (`waitingMessages`) now also sends messages before it: those on
 * their way in already are not sent by it. */
export function sendsOthers(waiting: readonly WaitingMessage[], index: number): boolean {
  return waiting.slice(0, index).some(({ wait }) => wait.reason !== "sending");
}

/** `messages`, a session's queue, in the order they are written: those that wait on its input box first. */
export function inWriteOrder(messages: readonly ShownQueuedMessage[]): ShownQueuedMessage[] {
  return [...waitingMessages(messages, []).flatMap((waiting) => (waiting.list === "queued" ? [waiting.message] : [])), ...messages.filter((message) => !message.wait)];
}

/** The place in `messages`, the daemon's queue, that `moved` takes when it is put where `onto` stands; `undefined` where
 * it stays where it is: on itself, where it is delivery's already, or on a message that waits on the input box, which
 * is written first whatever its place. */
export function movedPlace(messages: readonly ShownQueuedMessage[], moved: string, onto: string | undefined): number | undefined {
  const from = messages.find((message) => message.id === moved);
  const to = messages.findIndex((message) => message.id === onto);
  if (!from || to < 0 || moved === onto || from.wait || from.state === "sending" || messages[to]?.wait) return undefined;
  return to;
}
