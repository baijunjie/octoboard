import React, { useContext } from "react";

import type { ImageOrigin } from "../../protocol";
import { DescriptionDocument } from "../../viewer/markdown/DescriptionDocument";
import { UntrustedMarkdown } from "../../viewer/markdown/UntrustedMarkdown";
import { HeadingLevelContext } from "./headingLevel";

/** The level of the first headings of a text: one below the heading it sits under. */
const useFirstHeadingLevel = () => Math.min(useContext(HeadingLevelContext) + 1, 6) as 4 | 5 | 6;

/** A page's Markdown block. While the renderer loads, and where it cannot, the text itself is shown. */
export function PageMarkdown({ text, imageSources }: { text: string; imageSources?: Record<string, ImageOrigin> }): React.ReactElement {
  return (
    <UntrustedMarkdown
      text={text}
      headingLevel={useFirstHeadingLevel()}
      imageSources={imageSources}
      className="text-sm leading-normal"
      fallback={<p dir="auto" className="text-sm leading-normal align-match-parent break-words whitespace-pre-wrap">{text}</p>}
    />
  );
}

/** The description of a field on a page. */
export function PageDescription({ text }: { text: string }): React.ReactElement {
  return <DescriptionDocument text={text} headingLevel={useFirstHeadingLevel()} />;
}
