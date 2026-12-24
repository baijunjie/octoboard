import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useLatest } from "../components/hooks/useLatest";

/** The width the row's controls take with their labels: the labelled row neither wraps nor lets an item shrink, so each
 * has its natural width even where they do not fit. Offset widths, which a pressed button's scale does not change, are
 * rounded, hence the pixel more for each. */
function widthOnOneLine(row: HTMLElement): number {
  const widths = [...row.children].map((item) => (item as HTMLElement).offsetWidth).filter((width) => width > 0);
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
  return widths.reduce((sum, width) => sum + width + 1, 0) + gap * Math.max(0, widths.length - 1);
}

/**
 * The row of controls under a rich text input. Its icon buttons show their labels while all of them fit on one line, and
 * all turn into icons together where they do not: `children` draws the controls, given whether they are to be `compact`.
 *
 * What fits depends on the language, the mode chosen and which controls there are, so it is measured, never a breakpoint.
 * The labels can only be measured while they are drawn: a compact row remembers the width it lacked, and draws its
 * labels again, to be measured before the paint, once it is that wide or what it says has changed.
 *
 * Only the compact row wraps. A row losing width can be painted once before it turns compact, and a second line in that
 * frame would take height from the terminal above and resize its session for nothing.
 */
export function ComposerToolbar({ children }: { children: (compact: boolean) => React.ReactNode }): React.ReactElement {
  const rowRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  /** The width the labels need, as last measured. */
  const needed = useRef(0);
  /** What the compact row says, as of its first measurement since it turned compact. */
  const compactText = useRef<string | undefined>(undefined);
  const measure = useLatest(() => {
    const row = rowRef.current;
    const width = row?.getBoundingClientRect().width ?? 0;
    // Not laid out: hidden behind a page.
    if (!row || width === 0) return;
    if (!compact) {
      compactText.current = undefined;
      needed.current = widthOnOneLine(row);
      if (width < needed.current) setCompact(true);
      return;
    }
    const text = row.textContent ?? "";
    if (compactText.current === undefined) compactText.current = text;
    if (width >= needed.current || text !== compactText.current) setCompact(false);
  });
  useLayoutEffect(() => measure.current());
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const observer = new ResizeObserver(() => measure.current());
    observer.observe(row);
    let live = true;
    // Labels measured in the fallback font are measured again in the interface's own.
    void document.fonts?.ready.then(() => {
      if (!live) return;
      needed.current = 0;
      measure.current();
    });
    return () => {
      live = false;
      observer.disconnect();
    };
  }, []);
  return <div ref={rowRef} className={`flex items-center gap-2 *:shrink-0 ${compact ? "flex-wrap" : ""}`}>{children(compact)}</div>;
}
