import { useLayoutEffect } from "react";

import { partSelector } from "../../primitives";

/** Scrolls `scroller` just far enough to bring `tab` into view, honouring the scroll padding and
 * margins the strip and the tab set. The pixel difference is between rects, so it holds in a
 * right-to-left strip, where `scrollLeft` counts from the right edge. */
export function revealInScroller(scroller: HTMLElement, tab: HTMLElement): void {
  const px = (value: string) => parseFloat(value) || 0;
  const strip = getComputedStyle(scroller);
  const own = getComputedStyle(tab);
  const box = scroller.getBoundingClientRect();
  const rect = tab.getBoundingClientRect();
  const beforeEdge = box.left + px(strip.scrollPaddingLeft);
  const afterEdge = box.right - px(strip.scrollPaddingRight);
  const behind = rect.left - px(own.scrollMarginLeft) - beforeEdge;
  const ahead = rect.right + px(own.scrollMarginRight) - afterEdge;
  if (behind < 0) scroller.scrollLeft += behind;
  else if (ahead > 0) scroller.scrollLeft += Math.min(ahead, behind);
}

/** Keeps `tab`, a strip's selected one, in view: as it is selected, however that came about, and as the strip is
 * resized with the panel or the row around it. Scrolling does not resize the strip: its scroll buttons are laid over
 * its ends. Only the strip scrolls: `scrollIntoView` would scroll the page's ancestors too. */
export function useRevealedTab(tab: HTMLElement | null | undefined): void {
  useLayoutEffect(() => {
    const scroller = tab?.closest<HTMLElement>(partSelector.tabScroller);
    if (!tab || !scroller) return;
    const reveal = () => revealInScroller(scroller, tab);
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(scroller);
    return () => resize.disconnect();
  }, [tab]);
}
