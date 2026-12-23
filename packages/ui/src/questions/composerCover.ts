import { useEffect, useState } from "react";

import { afterFrames } from "../components/focus/afterFrames";
import { onWindowFocusLoss } from "../components/hooks/windowFocus";

/** The message composer below the terminal, which the Questions card can cover. */
export const COMPOSER_SELECTOR = "[data-region=composer]";

/** The window's region `target` is in, or null in what belongs to none. */
const regionOf = (target: EventTarget | null) => (target instanceof Element ? target.closest("[data-region]") : null);

/** Whether the Questions card lies over the composer's editor as they are laid out now: a read of the layout, for an
 * event handler and never a render. The editor's frame is measured, since its text moves up out of view as a long draft
 * scrolls. */
export function coversComposer(cardId: string): boolean {
  const card = document.getElementById(cardId);
  const editor = document.querySelector(`${COMPOSER_SELECTOR} .composer-editor`);
  if (!card || !editor) return false;
  return card.getBoundingClientRect().bottom > editor.getBoundingClientRect().top;
}

/**
 * Whether the user is working in the message composer: from when it takes focus until another region of the window does.
 * Focus in what belongs to no region, such as a menu the composer opened, or on nothing, does not end it, so the card
 * does not cover the composer and uncover it again around a menu. Focus that leaves by a pointer press ends it only once
 * the press is over: the card grows on that change, and the control being pressed in it would otherwise move from under
 * the pointer.
 */
export function useComposerInUse(): boolean {
  const [inUse, setInUse] = useState(() => regionOf(document.activeElement)?.matches(COMPOSER_SELECTOR) ?? false);
  useEffect(() => {
    let pressing = false;
    let leaving = false;
    let cancel: (() => void) | undefined;
    const onFocusIn = (event: FocusEvent) => {
      const region = regionOf(event.target);
      if (!region) return;
      leaving = !region.matches(COMPOSER_SELECTOR);
      if (!leaving) setInUse(true);
      else if (!pressing) setInUse(false);
    };
    const onPress = () => {
      cancel?.();
      pressing = true;
    };
    // The click follows the release, so the change waits for a frame after it.
    const onRelease = () => {
      cancel?.();
      cancel = afterFrames(1, () => {
        pressing = false;
        if (leaving) setInUse(false);
      });
    };
    // Focus may have moved since the render read it: the composer of a session switched away from hands it on as it goes.
    const region = regionOf(document.activeElement);
    if (region && region.matches(COMPOSER_SELECTOR) !== inUse) setInUse(!inUse);
    // A press the window loses focus during may never be seen to end.
    const undoFocusLoss = onWindowFocusLoss(onRelease);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("pointerup", onRelease, true);
    document.addEventListener("pointercancel", onRelease, true);
    return () => {
      undoFocusLoss();
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("pointerup", onRelease, true);
      document.removeEventListener("pointercancel", onRelease, true);
      cancel?.();
    };
  }, []);
  return inUse;
}
