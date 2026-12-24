import React from "react";

import { TextMarkdown } from "../../components/text/TextMarkdown";
import { UntrustedMarkdown } from "./UntrustedMarkdown";

/**
 * What an agent wrote to describe a question or a field, as Markdown with tables, headings, quotes and code
 * (`docs/product/text-markdown.md`). It takes the size of the text around it and holds blocks, so it stands in no `p`,
 * `span` or `label`. `muted` draws it one step quieter, and `id` is for what it describes to point to. While the renderer loads, and where it cannot, the text is drawn
 * as the short texts are, which looks the same but for those blocks.
 */
export function DescriptionDocument({ id, text, headingLevel = 4, muted = false }: { id?: string; text: string; headingLevel?: 4 | 5 | 6; muted?: boolean }): React.ReactElement {
  const className = `leading-description${muted ? " text-app-muted" : ""}`;
  return (
    <UntrustedMarkdown
      id={id}
      description
      text={text.replace(/\r\n?/g, "\n")}
      headingLevel={headingLevel}
      className={`description-markdown ${className}`}
      fallback={<p id={id} dir="auto" className={`align-match-parent ${className}`}><TextMarkdown text={text} links /></p>}
    />
  );
}
