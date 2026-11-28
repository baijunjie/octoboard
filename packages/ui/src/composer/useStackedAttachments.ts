import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** The least width the toolbar's attachment row is given beside the other controls: a row any narrower moves onto a line
 * of its own above the toolbar. */
const MIN_ATTACHMENTS_WIDTH = 64;

/**
 * Whether the attachment row, the `[data-attachments]` child of `toolbar`, would be narrower than
 * `MIN_ATTACHMENTS_WIDTH` beside the toolbar's other visible controls (which never shrink), so it goes on a line of its
 * own. Measured from the toolbar's width, its column gap and the controls' own widths, none of which the row's placement
 * changes, in a layout effect after every commit and again whenever the toolbar or a control is resized; the state is
 * written only when the answer moves. Not stacked while the toolbar has no layout (a test's jsdom) or while `present` is
 * false.
 */
export function useStackedAttachments(toolbar: RefObject<HTMLElement | null>, present: boolean): boolean {
  const [stacked, setStacked] = useState(false);
  const current = useRef(false);
  const measure = () => {
    const element = toolbar.current;
    let next = false;
    if (element && present && element.clientWidth > 0) {
      const beside = Array.from(element.children).filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hasAttribute("data-attachments") && child.offsetWidth > 0);
      const gap = parseFloat(getComputedStyle(element).columnGap);
      if (Number.isNaN(gap)) throw new Error(`The toolbar's column gap is not a length: "${getComputedStyle(element).columnGap}"`);
      const taken = beside.reduce((sum, child) => sum + child.offsetWidth, 0) + beside.length * gap;
      next = element.clientWidth - taken < MIN_ATTACHMENTS_WIDTH;
    }
    if (next === current.current) return;
    current.current = next;
    setStacked(next);
  };
  useLayoutEffect(measure);
  useEffect(() => {
    const element = toolbar.current;
    if (!element || !present) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) if (!child.hasAttribute("data-attachments")) observer.observe(child);
    return () => observer.disconnect();
  }, [present]);
  return stacked;
}
