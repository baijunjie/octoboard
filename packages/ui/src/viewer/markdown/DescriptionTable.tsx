import React from "react";
import type { ExtraProps } from "react-markdown";

import { FadedScroller, useFadeRegion } from "../../components/scroll/scrollFade";
import { useT } from "../../i18n/react";
import { type DirectionNode, firstStrongDirection } from "./blockDirection";

/** A table in a description: as wide as the text, or, where its columns need more, scrolling sideways in it, and then a
 * region the keyboard reaches. */
export function DescriptionTable({ node, children, ...props }: ExtraProps & React.HTMLAttributes<HTMLElement> & { "data-gap"?: boolean }): React.ReactElement {
  const t = useT();
  const region = useFadeRegion({ label: t("report.table.label") });
  return (
    <div data-gap={props["data-gap"]} className={`description-table rounded-sm ${region.ring}`}>
      <FadedScroller orientation="horizontal" region={region}>
        <table dir={node && firstStrongDirection(node as DirectionNode)}>{children}</table>
      </FadedScroller>
    </div>
  );
}
