import { useCallback, useLayoutEffect, useRef } from "react";

/** The room react-aria keeps between an overlay and the window's edges, on each side (`containerPadding`). */
const WINDOW_INSET = 12;

/** How much wider each attempt is. Small enough that the tooltip ends little wider than its text needs. */
const WIDEN_STEP = 1.25;

/** Widens a tooltip past its stylesheet's cap by as little as gives its whole text room in the height react-aria leaves
 * it, up to the window's width. Text that fits at the cap keeps it. */
function fitTooltip(surface: HTMLElement): void {
  // Measured from the cap each time, so that a tooltip whose text or room changed is not left wider than it needs.
  surface.style.maxWidth = "";
  surface.style.width = "";
  const widest = window.innerWidth - 2 * WINDOW_INSET;
  let width = surface.offsetWidth;
  while (surface.scrollHeight > surface.clientHeight + 1 && width < widest) {
    width = Math.min(widest, width * WIDEN_STEP);
    surface.style.maxWidth = `${width}px`;
    // Without a width of its own the surface stops at the window's edge from where react-aria placed the narrower one,
    // which moves it only after this.
    surface.style.width = "max-content";
  }
}

/**
 * Keeps all of a tooltip's text on its surface. react-aria caps the surface's height at the room beside its trigger, and
 * a tooltip takes no pointer, so text past that height could not be scrolled to: it would be drawn below the surface,
 * over the page and out of the window. Returns the ref the surface takes.
 */
export function useTooltipFit(): React.RefCallback<HTMLElement> {
  const surface = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (surface.current) fitTooltip(surface.current);
  });
  return useCallback((element: HTMLElement | null) => {
    if (!element) return;
    surface.current = element;
    // react-aria sets the height after this ref is attached, and again when the window or the trigger changes; each
    // time that leaves too little room the surface changes size.
    const watch = new ResizeObserver(() => fitTooltip(element));
    watch.observe(element);
    return () => {
      surface.current = null;
      watch.disconnect();
    };
  }, []);
}
