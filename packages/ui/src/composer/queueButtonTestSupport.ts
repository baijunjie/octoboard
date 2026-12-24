// Finds the composer toolbar's queue button (`SessionQueueButton`) and reads the count on it.
import { partSelector } from "../primitives";
import { labelledName } from "../test/dom";

/** The queue button under `scope` that says `state`, or `null`: named by its label and then the state while the label
 * shows, by the state alone where it is `compact`. */
export const composerQueueButton = (scope: ParentNode, state = "2 messages queued", { compact = false } = {}) => {
  const name = compact ? state : `Queued messages ${state}`;
  return [...scope.querySelectorAll<HTMLButtonElement>("button")].find((button) => labelledName(button) === name) ?? null;
};

/** The count on the queue button's corner; `Badge` draws it inert. */
export const queueCount = (scope: ParentNode) => scope.querySelector(`${partSelector.badgeAnchor} [inert]`)?.textContent;
