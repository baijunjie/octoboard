import React, { useCallback, useLayoutEffect, useRef, useState } from "react";

import { onWindowFocusLoss } from "../../components/hooks/windowFocus";
import { holdsSelectionEnd, watchSelection } from "../heldSelection";

/** `plain` until the highlighting is drawn, `waiting` while it is but has to stay hidden, `drawn` once it is shown. */
type Drawing = "plain" | "waiting" | "drawn";

const PRESS_ENDS = ["pointerup", "pointercancel", "dragend"] as const;

/**
 * When highlighted code takes the place of its plain text: as it is drawn (`onDrawn`), except while a selection starts or
 * ends in the plain text, which taking the text away would lose. It also waits while a pointer is down anywhere: a drag
 * can start from a caret or come back to one, and the highlighted code's other height would move a control below from
 * under the press. `drawable` is whether there is highlighting to come.
 */
export function useHighlightSwap(plainText: React.RefObject<HTMLElement | null>, drawable: boolean): { drawing: Drawing; onDrawn: () => void } {
  const [drawing, setDrawing] = useState<Drawing>("plain");
  const pressed = useRef(false);
  const settled = useCallback(
    (): Drawing => (plainText.current && (pressed.current || holdsSelectionEnd(plainText.current)) ? "waiting" : "drawn"),
    [plainText],
  );
  const onDrawn = useCallback(() => setDrawing(settled()), [settled]);
  // From before the highlighting arrives, to know of a press that began earlier.
  const watching = drawable && drawing !== "drawn";
  useLayoutEffect(() => {
    if (!watching) return;
    let released: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      const next = settled();
      setDrawing((last) => (last === "waiting" ? next : last));
    };
    const onPress = () => {
      clearTimeout(released);
      pressed.current = true;
    };
    // Once the click of this release has been dispatched.
    const onRelease = () => {
      clearTimeout(released);
      released = setTimeout(() => {
        pressed.current = false;
        settle();
      });
    };
    const unwatch = watchSelection(document, settle);
    // A press the window loses focus during may never be seen to end, and WebKit ends one that drags with `dragend` alone.
    const undoFocusLoss = onWindowFocusLoss(onRelease);
    document.addEventListener("pointerdown", onPress, true);
    for (const type of PRESS_ENDS) document.addEventListener(type, onRelease, true);
    return () => {
      unwatch();
      undoFocusLoss();
      clearTimeout(released);
      pressed.current = false;
      document.removeEventListener("pointerdown", onPress, true);
      for (const type of PRESS_ENDS) document.removeEventListener(type, onRelease, true);
    };
  }, [watching, settled]);
  return { drawing, onDrawn };
}
