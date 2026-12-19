import { createPersistedPreference, storageKeyFor } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";

/** How many question sets' collapsed cards are remembered: the most recent ones, so that sets that are gone do not pile
 * up in storage for good. */
const MAX_COLLAPSED_QUESTION_SETS = 200;

/** What the earlier Questions panel kept before it became the card (the sets whose panel the user had closed, which a collapsed card
 * stands for), carried over once, while no collapsed set is stored yet: stored under the new key, and the old one removed. */
function legacyClosed(): string | null {
  try {
    const legacyKey = storageKeyFor(PREFERENCE_KEYS.closedQuestionSets, "daemon");
    const legacy = localStorage.getItem(legacyKey);
    if (legacy === null) return null;
    localStorage.setItem(storageKeyFor(PREFERENCE_KEYS.collapsedQuestionSets, "daemon"), legacy);
    localStorage.removeItem(legacyKey);
    return legacy;
  } catch {
    return null;
  }
}

/** The ids of the question sets whose Questions card the user collapsed into its banner, oldest first. A set not in it
 * has the card expanded (the default), so a new set and one that replaces another, which have new ids, arrive expanded,
 * and a collapsed one stays collapsed across a session switch and a reload. */
export const collapsedQuestionSetsPreference = createPersistedPreference<readonly string[]>(
  PREFERENCE_KEYS.collapsedQuestionSets,
  (raw) => {
    try {
      const value: unknown = JSON.parse(raw ?? legacyClosed() ?? "[]");
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(-MAX_COLLAPSED_QUESTION_SETS) : [];
    } catch {
      return [];
    }
  },
  (ids) => (ids.length > 0 ? JSON.stringify(ids) : null),
  { scope: "daemon" },
);

/** Records that the user collapsed the Questions card of `set`. */
export function collapseQuestionSet(set: string): void {
  const others = collapsedQuestionSetsPreference.get().filter((id) => id !== set);
  collapsedQuestionSetsPreference.set([...others, set].slice(-MAX_COLLAPSED_QUESTION_SETS));
}

/** Takes `set` off the collapsed ones again: its card is expanded. */
export function expandQuestionSet(set: string): void {
  const collapsed = collapsedQuestionSetsPreference.get();
  if (collapsed.includes(set)) collapsedQuestionSetsPreference.set(collapsed.filter((id) => id !== set));
}
