import React from "react";

import { type InlineNode, parseInline, parseText, type TextBlock } from "../../format/textMarkdown";
import { ExternalLink } from "./ExternalLink";
import { listMarks } from "./listMarks";

function Nodes({ nodes, links }: { nodes: readonly InlineNode[]; links: boolean }): React.ReactElement {
  return (
    <>
      {nodes.map((node, index) => {
        if (node.kind === "text") return node.text;
        // Inline code of a Markdown document, its fill a little lower so that those on two lines of a description do not touch.
        if (node.kind === "code") return <code key={index} dir="ltr" className="rounded bg-current/10 px-1 py-px font-mono text-[0.9em] leading-none break-words">{node.text}</code>;
        const children = <Nodes nodes={node.children} links={links} />;
        switch (node.kind) {
          case "strong":
            return <strong key={index} className="font-semibold">{children}</strong>;
          case "emphasis":
            return <em key={index}>{children}</em>;
          case "strike":
            return <del key={index}>{children}</del>;
          case "link":
            if (!links || node.href === undefined) return <React.Fragment key={index}>{children}</React.Fragment>;
            // The title shows where it goes, as a link in a Markdown document does.
            return <ExternalLink key={index} href={node.href} title={node.href}>{children}</ExternalLink>;
        }
      })}
    </>
  );
}

/** An agent's text for a place of one line (a label, a heading, a table's cell), with its inline Markdown drawn. Its links
 * are plain text unless `links`, which a place that is itself pressed, or names a control, never passes. */
export function InlineMarkdown({ text, links = false }: { text: string; links?: boolean }): React.ReactElement {
  return <Nodes nodes={parseInline(text)} links={links} />;
}

/** The blocks of a text. A blank line is a small gap rather than an empty line. Every element is a `span`, as the text may stand in a paragraph or a label, where a `ul` is not
 * valid. `item`: they are a list item's, whose first text runs on from its marker. */
function Blocks({ blocks, links, pressable, item = false }: { blocks: readonly TextBlock[]; links: boolean; pressable: boolean; item?: boolean }): React.ReactElement {
  return (
    <>
      {blocks.map((block, index) => {
        // The gap before an item is its own, not its first block's.
        const runsOn = item && index === 0;
        const box = block.gap ? "block indent-0 mt-2" : "block indent-0";
        if (block.kind === "text") {
          return <span key={index} className={runsOn ? "whitespace-pre-wrap" : `whitespace-pre-wrap ${box}`}><Nodes nodes={block.children} links={links} /></span>;
        }
        const { start } = block;
        const { width, mark } = listMarks(block.items.length, start);
        return (
          <span key={index} role={pressable ? undefined : "list"} className={runsOn ? "block indent-0" : box}>
            {block.items.map((blocks, place) => (
              // A hanging indent rather than columns, whose text is copied with the marker on a line of its own.
              <span key={place} role={pressable ? undefined : "listitem"} className={blocks[0]?.gap ? "block mt-2" : "block"} style={{ paddingInlineStart: width, textIndent: `calc(-1 * ${width})` }}>
                {/* A list's role says it is one, so its bullets are not read; the text of a pressable place keeps them, to set
                  the items apart. */}
                <span aria-hidden={(!pressable && start === undefined) || undefined} className="inline-block indent-0 whitespace-pre text-end tabular-nums" style={{ width }}>
                  {mark(place)}
                </span>
                <Blocks blocks={blocks} links={links} pressable={pressable} item />
              </span>
            ))}
          </span>
        );
      })}
    </>
  );
}

/** An agent's text for a place of several lines (a description, a value), with its line breaks, lists and inline Markdown
 * drawn at the size and line height around it. `links` as for `InlineMarkdown`; `pressable` for a text that is part of a
 * control (an option's description), whose content takes no roles of its own and no links. */
export function TextMarkdown({ text, links = false, pressable = false }: { text: string; links?: boolean; pressable?: boolean }): React.ReactElement {
  return <Blocks blocks={parseText(text)} links={links && !pressable} pressable={pressable} />;
}

/** A `TextMarkdown` that describes an option. Its lines stand closer than the application's
 * other text, so that a description of several lines reads as one block, apart from what is above and below it. */
export function DescriptionMarkdown(props: { text: string; links?: boolean; pressable?: boolean }): React.ReactElement {
  return <span className="block leading-description"><TextMarkdown {...props} /></span>;
}
