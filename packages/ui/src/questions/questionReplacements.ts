import { useEffect } from "react";

import { useDaemon } from "../store";
import type { Daemon } from "../store";
import { collapsedQuestionSetsPreference, collapseQuestionSet } from "./collapsedQuestionSets";
import { carryQuestionDraft } from "./questionDrafts";

/**
 * Follows what the daemon says about a question set replacing another (`PendingQuestionSet.supersedes`): when a session's
 * record moves from the replaced set to the new one, what the user entered into the replaced one is carried to the new
 * one (`carryQuestionDraft`), and the new set's card is collapsed as the replaced one's was. Only that move counts: a
 * record that still names the new set, as after a reload or on any later change, is not the replacement happening, so
 * a card the user expanded stays expanded. It runs for as long as the window has the daemon, whether or not the card was
 * ever shown, so that a replacement of a card collapsed into its banner is followed as well. Returns what stops it.
 */
export function watchQuestionReplacements(store: Daemon["store"]): () => void {
  return store.subscribe((state, before) => {
    if (state.sessions === before.sessions) return;
    for (const session of state.sessions.values()) {
      const pending = session.pending_question_set;
      const from = pending?.supersedes;
      if (!pending || !from || before.sessions.get(session.id)?.pending_question_set?.id !== from) continue;
      if (collapsedQuestionSetsPreference.get().includes(from)) collapseQuestionSet(pending.id);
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
