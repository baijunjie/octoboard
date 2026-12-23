import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactElement } from "react";

import { useT } from "../../i18n/react";
import { CopyButton } from "../controls/CopyButton";
import { CODE_SURFACE_CLASS, CodeBlock } from "../text/CodeBlock";
import { FadedScroller, useFadeRegion } from "../scroll/scrollFade";
import { Surface } from "../../primitives";

/** The id of the trigger of the disclosure a block stands in, which names the block's region unless it is given its own
 * `labelledBy`: a block a caller passes as the content of an "Error details" disclosure is labelled by the disclosure
 * without knowing its id. */
export const DiagnosticLabelContext = createContext<string | undefined>(undefined);

/** Raw diagnostics preserve their original line breaks and indentation in every surface. Their height is capped at
 * 40% of the viewport, with both axes scrollable from the named keyboard region. The copy control stays outside the
 * scroller so it is always reachable, never faded, and copies the original text rather than the visible portion.
 * Diagnostics read left to right and keep their lines unwrapped; text the user wrote, shown in such a block
 * (`detailLabel`), takes `dir="auto"` and `wrap`, its long lines wrapping on screen while the copy keeps them whole,
 * and a `failedText` that does not call it error details, with its region named by its label (`labelledBy`). The
 * region is named "Error details" where no `labelledBy` is given and no disclosure labels it. `fromEnd` opens the block
 * scrolled to its last line, for output that ends with what went wrong. */
export function DiagnosticBlock({ children, labelledBy, dir = "ltr", wrap = false, fromEnd = false, failedText }: { children: string; labelledBy?: string; dir?: "ltr" | "auto"; wrap?: boolean; fromEnd?: boolean; failedText?: string }): ReactElement {
  const t = useT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const startedAtEnd = useRef(false);
  const [scrollbarWidth, setScrollbarWidth] = useState(0);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const measure = () => {
      setScrollbarWidth(Math.max(0, scroller.offsetWidth - scroller.clientWidth));
      // Once, at the first measure that finds something to scroll: a block mounted inside a closed disclosure may have
      // no height yet, depending on how the engine hides it, and a later resize must not take the reader away from
      // where they scrolled.
      if (fromEnd && !startedAtEnd.current && scroller.scrollHeight > scroller.clientHeight) {
        startedAtEnd.current = true;
        scroller.scrollTop = scroller.scrollHeight;
      }
    };
    const resize = new ResizeObserver(measure);
    resize.observe(scroller);
    measure();
    return () => resize.disconnect();
  });
  const disclosure = useContext(DiagnosticLabelContext);
  const labelId = labelledBy ?? disclosure;
  const region = useFadeRegion(labelId ? { labelledBy: labelId } : { label: t("error.diagnostics") });
  return (
    <Surface variant="secondary" className={`${CODE_SURFACE_CLASS} diagnostic-block relative shrink-0 ${region.ring}`}>
      <FadedScroller
        // The copy control stays at the physical top right; so does the scrollbar it clears.
        // CodeBlock sets the text's direction independently, including for wrapped user text.
        dir="ltr"
        ref={scrollRef}
        region={region}
        // eslint-disable-next-line ui-class-names/no-physical-direction -- The block is left to right and the copy control sits at its physical right.
        className="min-w-0 max-w-full max-h-[40vh] overflow-auto rounded-md [&>.app-code-block]:pr-[calc(var(--diagnostic-copy-gap)+var(--diagnostic-copy-size))]"
      >
        <CodeBlock dir={dir} wrap={wrap} flush>{children}</CodeBlock>
      </FadedScroller>
      <div className="absolute top-[calc(var(--spacing)*3+0.5lh)] z-10 -translate-y-1/2 rounded-md bg-surface-secondary" style={{ right: `calc(${scrollbarWidth}px + var(--diagnostic-copy-gap))` }}>
        <CopyButton text={children} failedText={failedText ?? t("error.copyDetailsFailed")} size="xs" variant="tertiary" className="diagnostic-copy-button rounded-md" />
      </div>
    </Surface>
  );
}
