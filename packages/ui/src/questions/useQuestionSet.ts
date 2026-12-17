import { useEffect, useState } from "react";

import { errorPresentation, type ErrorPresentation } from "../errors/errorPresentation";
import type { QuestionSet } from "../protocol";
import { useDaemon, useDaemonStore } from "../store";

export type QuestionSetState =
  | { state: "loading" }
  | { state: "failed"; error: ErrorPresentation; retrying: boolean; attempts: number; retry: () => void }
  | { state: "loaded"; set: QuestionSet };

/** The question set `id` of `sessionId`, which the session's record names as its pending one: the one the store holds,
 * else asked for with `get_question_set` once the connection is open and again after a reconnect while it is still not
 * held. The reply reaches the store, which keeps it only while the record still names that id, so an answer for another
 * id, or one that arrives after the session or the id changed, is never shown. */
export function useQuestionSet(sessionId: string, id: string): QuestionSetState {
  const { request } = useDaemon();
  const held = useDaemonStore((state) => state.questionSets.get(sessionId));
  const connectionState = useDaemonStore((state) => state.connectionState);
  const [failure, setFailure] = useState<{ error: ErrorPresentation; attempts: number }>();
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const loaded = held?.id === id ? held : undefined;
  useEffect(() => {
    if (loaded !== undefined || connectionState !== "open") return;
    let stale = false;
    request({ type: "get_question_set", session: sessionId }).then(
      () => {
        if (stale) return;
        setFailure(undefined);
        setRetrying(false);
      },
      (error: unknown) => {
        if (stale) return;
        setFailure((before) => ({ error: errorPresentation(error), attempts: (before?.attempts ?? 0) + 1 }));
        setRetrying(false);
      },
    );
    return () => {
      stale = true;
    };
  }, [sessionId, id, loaded !== undefined, connectionState, attempt, request]);
  if (loaded) return { state: "loaded", set: loaded };
  if (failure) return { state: "failed", error: failure.error, attempts: failure.attempts, retrying, retry: () => { setRetrying(true); setAttempt((n) => n + 1); } };
  return { state: "loading" };
}
