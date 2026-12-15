import { useLayoutEffect, useState } from "react";

const TAB_SELECTOR = "[data-tab-indicator-key]";

/** Measure a horizontal highlight within its own list so movement of a containing dialog cannot move it off the tabs. */
export function useTabIndicatorPosition(selectedKey: string | undefined) {
  const [list, setList] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!list) return;
    const update = () => {
      const tabs = Array.from(list.querySelectorAll<HTMLElement>(TAB_SELECTOR));
      const selected = tabs.find((tab) => tab.dataset.tabIndicatorKey === selectedKey);
      const left = selected ? `${selected.offsetLeft}px` : "";
      const width = selected ? `${selected.offsetWidth}px` : "";
      if (left !== list.style.getPropertyValue("--tab-indicator-left")) list.style.setProperty("--tab-indicator-left", left);
      if (width !== list.style.getPropertyValue("--tab-indicator-width")) list.style.setProperty("--tab-indicator-width", width);
      list.toggleAttribute("data-tab-indicator-ready", selected !== undefined);
    };
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : undefined;
    resize?.observe(list);
    for (const tab of list.querySelectorAll(TAB_SELECTOR)) resize?.observe(tab);
    update();
    return () => resize?.disconnect();
  });
  return setList;
}
