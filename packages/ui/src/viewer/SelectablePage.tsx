import React, { useRef } from "react";

import { FadedScroller, useFadeRegion } from "../components/scroll/scrollFade";
import { usesNativeEditing } from "../input/contextMenuGuard";
import { usePlatform } from "../platform/react";
import { FIND_REGION, selectedReportText } from "./find/findDom";
import { copyDocument, isSelectAll, selectDocument } from "./selectAll";
import { ViewerEditMenu } from "./ViewerEditMenu";

export function SelectablePage({ id, content: shown = id, label, className, localQuote, children }: {
  id: string;
  /** What the page shows, by identity, where it can change under the same `id` (`ViewerEditMenu`'s `content`). */
  content?: unknown;
  label: string;
  className: string;
  localQuote?: () => ((text: string) => void) | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  const region = useFadeRegion({ label, always: true });
  const { host } = usePlatform();
  const content = useRef<HTMLDivElement>(null);
  return (
    <div className={`flex flex-col ${className} ${region.insetRing}`}>
      <FadedScroller
        id={id}
        ref={content}
        region={region}
        className="min-h-0 flex-auto px-(--pane-inset) pt-2 pb-3"
        {...FIND_REGION}
        onKeyDown={(event) => {
          if (!event.defaultPrevented && !usesNativeEditing(event.target) && isSelectAll(event, host) && selectDocument(event.currentTarget)) event.preventDefault();
        }}
        onCopy={(event) => {
          if (!event.defaultPrevented && !usesNativeEditing(event.target)) copyDocument(event, event.currentTarget, selectedReportText);
        }}
      >
        {children}
      </FadedScroller>
      <ViewerEditMenu region={content} content={shown} selectAll={selectDocument} source={selectedReportText} revealOnQuote {...(localQuote && { localQuote })} />
    </div>
  );
}
