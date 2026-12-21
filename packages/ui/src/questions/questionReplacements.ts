import { useEffect } from "react";

import { useDaemon } from "../store";
import type { Daemon } from "../store";
import { carryQuestionDraft } from "./questionDrafts";

/**
 * Carries a draft only when the session moves from the set named by `supersedes` to its replacement,
 * even if the card is hidden. The new set opens by default and keeps its own collapse preference.
 * Returns what stops the subscription.
 */
export function watchQuestionReplacements(store: Daemon["store"]): () => void {
  return store.subscribe((state, before) => {
    if (state.sessions === before.sessions) return;
    for (const session of state.sessions.values()) {
      const pending = session.pending_question_set;
      const from = pending?.supersedes;
      if (!pending || !from || before.sessions.get(session.id)?.pending_question_set?.id !== from) continue;
      const previous = before.questionSets.get(session.id);
      carryQuestionDraft(store, from, pending.id, previous);
    }
  });
}

/** Has the window follow the replacing question sets (`watchQuestionReplacements`) while it has its daemon. */
export function useQuestionReplacements(): void {
  const { store } = useDaemon();
  useEffect(() => watchQuestionReplacements(store), [store]);
}
