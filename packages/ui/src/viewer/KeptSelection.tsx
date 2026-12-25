import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useStableHandler } from "../components/hooks/useLatest";
import { holdSelection } from "./heldSelection";
import { selectionShape } from "./selectionShape";
import type { SelectionEnds } from "./textSelection";

const NOTHING = { shape: "", x: 0, y: 0 };

/** The boxes directly inside `element`, those in a `display: contents` wrapper included: it has none of its own to watch. */
function boxesIn(element: Element): Element[] {
  return Array.from(element.children).flatMap((child) => (getComputedStyle(child).display === "contents" ? boxesIn(child) : [child]));
}

/**
 * Draws the selection between `ends` in a text surface while its right-click menu is open: the browser stops painting
 * it once focus is in the menu and the surface behind it is inert. A CSS highlight cannot stand in for it, as WebKit
 * paints none on inert text. Rendered beside the surface, over it and under the menu.
 *
 * The native selection is cleared once this is drawn, as Chromium goes on painting it in some surfaces, where it would
 * show through; whoever renders this puts it back.
 */
export function KeptSelection({ ends, region }: {
  ends: SelectionEnds;
  region: React.RefObject<HTMLElement | null>;
}): React.ReactElement {
  const svg = useRef<SVGSVGElement>(null);
  const [drawn, setDrawn] = useState(NOTHING);
  const measure = useStableHandler((): string => {
    if (!svg.current || !region.current) return "";
    const shape = selectionShape(ends, region.current);
    // The shape is in the window's coordinates, while `position: fixed` is placed from an ancestor that has a
    // transform, such as a dialog.
    const { left: x, top: y } = svg.current.getBoundingClientRect();
    setDrawn((last) => (last.shape === shape && last.x === x && last.y === y ? last : { shape, x, y }));
    return shape;
  });
  // Before the native selection is cleared, so that the text is never taken for unselected.
  useLayoutEffect(() => holdSelection(ends), [ends]);
  // Once for each opening, before it is painted. Only here is the native selection cleared: a later measurement could
  // come between its being put back and this leaving the page. New text is not followed: `ViewerEditMenu` takes this
  // away then.
  useLayoutEffect(() => {
    if (measure()) region.current?.ownerDocument.getSelection()?.removeAllRanges();
  }, [ends, region, measure]);
  useEffect(() => {
    const element = region.current;
    if (!element) return;
    const observer = new ResizeObserver(() => measure());
    // The surface's content as well: it can move within a surface that keeps its size, as when an image in it loads.
    for (const box of [element, ...boxesIn(element)]) observer.observe(box);
    // A dialog can move without changing its surface's size.
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [region, ends, measure]);
  return (
    <svg ref={svg} aria-hidden className="kept-selection pointer-events-none fixed start-0 top-0 size-px overflow-visible" data-kept-selection={drawn.shape ? "" : undefined}>
      <path d={drawn.shape} transform={`translate(${-drawn.x} ${-drawn.y})`} />
    </svg>
  );
}
