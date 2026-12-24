import React, { useLayoutEffect, useRef } from "react";

/** The space in pixels over and under the badges that stand under the name. */
const AROUND = 8;
/** The space in pixels between two lines of the row, the row's own `gap-y-1`. */
const BETWEEN = 4;

/**
 * Measures which of `row`'s badges stand under the name, its first child. The row is marked `data-wrapped` while any
 * does, and each that does `data-under-name`, which `StatusPill` reads. The children on the name's line each take the
 * same margin, what the gap to the badges under them lacks, so that they keep their places against one another; a badge
 * that reaches below the name makes the line taller, and the margin smaller by as much.
 */
function markWrapped(row: HTMLElement): void {
  const items = [...row.children] as HTMLElement[];
  // Offsets, unlike client rectangles, do not change with the scale a dialog opens at.
  const bottomOf = (item: HTMLElement) => item.offsetTop + item.offsetHeight;
  const name = items[0];
  // A row that is not laid out (in a closed panel) has no lines.
  const under = items.map((item) => item !== name && name.offsetHeight > 0 && item.offsetTop >= bottomOf(name));
  const wrapped = under.includes(true);
  const lineBottom = Math.max(...items.filter((_, index) => !under[index]).map(bottomOf));
  const margin = wrapped ? `${Math.max(0, AROUND - BETWEEN - (lineBottom - bottomOf(name)))}px` : "";
  row.toggleAttribute("data-wrapped", wrapped);
  items.forEach((item, index) => {
    item.toggleAttribute("data-under-name", under[index]);
    item.style.marginBottom = under[index] ? "" : margin;
  });
}

/**
 * A name that may wrap, the first child, with the badges after it, which go under it where the line has no room for
 * them: where the name takes the whole width, all of them. Badges under the name stand 8px from it and from what
 * follows the row, and 4px from each other's lines. Badges on the name's own line change nothing about the row's height
 * or the space under it.
 *
 * `below` is the space in pixels the place leaves under the row by itself, before the sibling that follows it.
 * `followed` says whether anything follows, for a row alone in its parent whose text stands outside it. `className` sets
 * the alignment and the gap between badges.
 */
export function BadgeRow({ as: Element = "span", id, className = "items-center gap-x-2", below = 0, followed, children }: {
  as?: "span" | "div";
  id?: string;
  className?: string;
  below?: number;
  followed?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const ref = useRef<HTMLElement>(null);
  // CSS cannot tell a wrapped flex row, so it is measured: after every render, and when the row's size changes, which any
  // wrap or unwrap does. What the marks change never moves a wrap, so measuring settles at once.
  useLayoutEffect(() => {
    if (ref.current) markWrapped(ref.current);
  });
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(() => markWrapped(row));
    resize.observe(row);
    return () => resize.disconnect();
  }, []);
  const spaceUnder = followed === undefined ? "data-wrapped:not-last:mb-(--badges-below)" : followed ? "data-wrapped:mb-(--badges-below)" : "";
  return (
    <Element
      ref={ref as React.RefObject<HTMLDivElement & HTMLSpanElement>}
      id={id}
      className={`flex min-w-0 flex-wrap gap-y-1 ${spaceUnder} ${className}`}
      style={{ "--badges-below": `${AROUND - below}px` } as React.CSSProperties}
    >
      {children}
    </Element>
  );
}
