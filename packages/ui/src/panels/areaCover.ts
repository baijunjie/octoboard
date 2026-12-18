import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

/** Where the conversation view's area is in the row it shares with the right pane (`main` in `App.tsx`, the containing
 * block of what covers it), in px, and which way the row runs. */
export interface AreaBox {
  left: number;
  top: number;
  width: number;
  height: number;
  rtl: boolean;
}

function measureArea(area: HTMLElement): AreaBox {
  return { left: area.offsetLeft, top: area.offsetTop, width: area.offsetWidth, height: area.offsetHeight, rtl: getComputedStyle(area).direction === "rtl" };
}

/**
 * Where the area `area` holds is while `covered`, measured as it changes size (with the window, the sidebar or the
 * pane's width) and laid out before the frame is painted; `undefined` while nothing covers it. What covers the area is
 * a card over it (a maximized panel's, the Questions panel's): `coverStyle` places it. Beneath a maximized panel's card
 * `backdropStyle` hides the area; the Questions card's backdrop is drawn in the area itself (`App.tsx`).
 */
export function useAreaBox(area: RefObject<HTMLElement | null>, covered: boolean): AreaBox | undefined {
  const [box, setBox] = useState<AreaBox>();
  useLayoutEffect(() => {
    const element = covered ? area.current : null;
    if (!element) return setBox(undefined);
    const measure = () => setBox(measureArea(element));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // The offsets are against `main`, which can move the area without resizing it (the row running
    // the other way, as in RTL, puts the pane's column on the other side).
    if (element.offsetParent) observer.observe(element.offsetParent);
    return () => observer.disconnect();
  }, [covered, area]);
  return box;
}

/** The layer of a maximized card, the Questions panel's included: over the conversation view's area and what is in it
 * (`z-1` at the breakpoint), under the pane's width handle (`z-10`) and every overlay (the floating cards and the
 * sidebar's drawer, `z-40`). */
export const MAXIMIZED_LAYER_CLASS = "absolute z-5";

/** A maximized panel's backdrop covers the whole area, including the terminal's scrollbar, while its card covers it. */
export function backdropStyle(box: AreaBox): CSSProperties {
  return { left: box.left, top: box.top, width: box.width, height: box.height };
}

/** A card covering the area keeps the window's edge gaps and the card gap beside any remaining column, whose padding
 * overlaps the area. */
export function coverStyle(box: AreaBox, columnShown: boolean): CSSProperties {
  const gap = "var(--peek-gap)";
  const end = columnShown ? "var(--panel-stack-gap)" : gap;
  return {
    top: `calc(${box.top}px + ${gap})`,
    height: `calc(${box.height}px - 2 * ${gap})`,
    left: `calc(${box.left}px + ${box.rtl ? end : gap})`,
    width: `calc(${box.width}px - ${gap} - ${end})`,
  };
}
