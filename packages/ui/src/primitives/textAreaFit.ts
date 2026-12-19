import type React from "react";
import { useLayoutEffect } from "react";

/** The most lines a growing text area shows before it scrolls. */
export const TEXT_AREA_MAX_ROWS = 12;

/** The hidden box a growing text area's text is measured in, shared by all of them: measuring in the area itself would
 * mean shrinking it for a moment, which can scroll the dialog or pane around it. A `div` laid out as a text area lays its
 * text out, put at the start of the page once and left there, so measuring changes no page structure (which pseudo-class
 * the last child of the page matches) and adds no text box to it. */
let probe: HTMLDivElement | undefined;

/** The properties that decide how tall a text is in an area of a given width. */
const PROBED = ["box-sizing", "font-family", "font-size", "font-style", "font-weight", "letter-spacing", "line-height", "padding-top", "padding-bottom", "padding-left", "padding-right", "border-top-width", "border-bottom-width", "border-left-width", "border-right-width", "border-style", "tab-size", "text-indent", "text-transform", "word-break", "overflow-wrap", "word-spacing", "direction", "-webkit-text-security"] as const;

function measuringBox(): HTMLDivElement {
  if (!probe) {
    probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    // As a text area wraps: its spaces and line breaks kept, a long word broken.
    Object.assign(probe.style, { position: "absolute", top: "0", left: "0", visibility: "hidden", pointerEvents: "none", whiteSpace: "pre-wrap", overflowWrap: "break-word" });
  }
  if (!probe.isConnected) document.body.prepend(probe);
  return probe;
}

/** Makes `area` at least as tall as its text, up to `maxRows` lines, by its `min-height`: below that its `rows` keep it,
 * past it it scrolls, and a height the user drags it to still holds where it is taller. */
function fitToText(area: HTMLTextAreaElement, maxRows: number): void {
  const style = getComputedStyle(area);
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
  if (!line || !area.isConnected) return;
  const box = measuringBox();
  for (const name of PROBED) box.style.setProperty(name, style.getPropertyValue(name));
  // The layout width, not the drawn one: a dialog scales in as it opens, which `getBoundingClientRect` would count.
  box.style.width = `${area.offsetWidth}px`;
  // A text area gives a line to a final line break, which a box's text does not without something after it.
  box.textContent = `${area.value}\u200b`;
  const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
  const borderBox = style.boxSizing === "border-box";
  // The box's height holds the text, the padding and the border.
  const text = Math.min(box.offsetHeight - padding - border, maxRows * line);
  // The measured text is not kept: it may be a secret.
  box.textContent = "";
  area.style.minHeight = `${Math.ceil(text + (borderBox ? padding + border : 0))}px`;
}

/** Fits the text area `ref` holds to its text while `grows`, up to `maxRows` lines (`fitToText`): after every render,
 * as a style that follows a measurement is (its text, its face or its rows may have changed), and as its width changes,
 * which wraps the text anew; its own growth changes only its height, so it does not loop. Growth stopping clears the
 * height it set. */
export function useTextAreaFit(ref: React.RefObject<HTMLTextAreaElement | null>, grows: boolean, maxRows: number): void {
  useLayoutEffect(() => {
    const area = ref.current;
    if (grows && area) fitToText(area, maxRows);
  });
  useLayoutEffect(() => {
    const area = ref.current;
    if (!grows || !area) return;
    let width = area.offsetWidth;
    const watch = new ResizeObserver(() => {
      const now = area.offsetWidth;
      if (now === width) return;
      width = now;
      fitToText(area, maxRows);
    });
    watch.observe(area);
    return () => {
      watch.disconnect();
      area.style.minHeight = "";
    };
  }, [ref, grows, maxRows]);
}
