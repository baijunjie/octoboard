import { useSyncExternalStore } from "react";

let sent = 0;
const listeners = new Set<() => void>();

/** Notes that the answers to a question set were accepted, for the announcer outside the Questions panel to say: the panel
 * is gone by the time the request's outcome is known. */
export function noteAnswersSent(): void {
  sent += 1;
  for (const listener of listeners) listener();
}

/** How many sets this window has had answered. */
export function useAnswersSent(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sent,
  );
}
