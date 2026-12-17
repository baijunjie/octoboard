import { createPersistedPreference } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";

/** How many question sets' closed Questions panels are remembered: the most recent ones, so that sets that are gone do
 * not pile up in storage for good. */
const MAX_CLOSED_QUESTION_SETS = 200;

/** The ids of the question sets whose Questions panel the user closed, oldest first. A set not in it has the panel open
 * (the default), so a new set and one that replaces another, which have new ids, open by themselves, and a closed one
 * stays closed across a session switch and a reload. */
export const closedQuestionSetsPreference = createPersistedPreference<readonly string[]>(
  PREFERENCE_KEYS.closedQuestionSets,
  (raw) => {
    try {
      const value: unknown = raw === null ? [] : JSON.parse(raw);
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(-MAX_CLOSED_QUESTION_SETS) : [];
    } catch {
      return [];
    }
  },
  (ids) => (ids.length > 0 ? JSON.stringify(ids) : null),
  { scope: "daemon" },
);

/** Records that the user closed the Questions panel of `set`. */
export function closeQuestionSet(set: string): void {
  const others = closedQuestionSetsPreference.get().filter((id) => id !== set);
  closedQuestionSetsPreference.set([...others, set].slice(-MAX_CLOSED_QUESTION_SETS));
}

/** Takes `set` off the closed ones again: the panel is open. */
export function reopenQuestionSet(set: string): void {
  const closed = closedQuestionSetsPreference.get();
  if (closed.includes(set)) closedQuestionSetsPreference.set(closed.filter((id) => id !== set));
}
