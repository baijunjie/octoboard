/** The element a focus handoff (`useFocusHandoff`, `HandoffOnUnmount`) last moved focus to, when it did: a move the user
 * did not ask for, which whatever waits for the user to move focus elsewhere (`landInCard`) must not take for theirs. */
let handedTo: Element | null = null;
let notedAt = 0;
let notes = 0;

/** Records `element` as where a handoff has just put focus. */
export function noteHandedFocus(element: Element | null): void {
  handedTo = element;
  notedAt = ++notes;
}

/** Forgets the note: the user pressed a key or a pointer (`input/lastInput.ts`, window-wide), so focus that sits on the
 * element from now on may be theirs, and a long-lived element (the terminal's input) is not excused for good. A press
 * that makes a handoff (the banner's button) is only complete after its key or pointer goes down, so its note, made
 * afterwards, stays. */
export function forgetHandedFocus(): void {
  handedTo = null;
}

/** How many handoffs have been noted so far, for `isHandedFocus`'s `since`. */
export function handedFocusCount(): number {
  return notes;
}

/** Whether `element` is where a handoff put focus after `since` handoffs had been noted (`handedFocusCount()` as the
 * caller began waiting), with no key or press since. */
export function isHandedFocus(element: Element | null, since: number): boolean {
  return element !== null && element === handedTo && element.isConnected && notedAt > since;
}

/** Clears the note and the count, for a test's teardown. */
export function resetHandedFocusForTest(): void {
  handedTo = null;
  notedAt = 0;
  notes = 0;
}
