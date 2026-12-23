import React, { Children, cloneElement, isValidElement } from "react";

import { type PrimitiveLabels, usePrimitiveLabels } from "./labels";

const SCROLL_LABELS = new Map<string, keyof PrimitiveLabels["scrollTabs"]>([
  ["Scroll tabs up", "up"],
  ["Scroll tabs down", "down"],
  ["Scroll tabs left", "left"],
  ["Scroll tabs right", "right"],
]);

/** Keeps a press from moving focus to the button, which hides once the strip reaches its end and would drop focus to
 * `<body>`. The buttons are out of the tab order, so nothing else focuses them. */
const keepFocus = (event: React.MouseEvent) => event.preventDefault();

/** Localizes HeroUI's scroll buttons and keeps a press on one from taking focus, without changing their scrolling, refs
 * or styles. HeroUI's list container exposes no button props and bypasses React Aria's locale. When the application
 * supplies no names, HeroUI's stay. */
export function useTabScrollButtons(): (children: React.ReactNode) => React.ReactNode {
  const labels = usePrimitiveLabels()?.scrollTabs;
  return (children) => Children.map(children, (child) => {
    if (!isValidElement<React.ComponentProps<"button">>(child) || child.type !== "button") return child;
    const key = SCROLL_LABELS.get(child.props["aria-label"] ?? "");
    if (!key) return child;
    return cloneElement(child, { onMouseDown: keepFocus, ...(labels && { "aria-label": labels[key] }) });
  });
}
