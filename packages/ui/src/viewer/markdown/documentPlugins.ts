// What a Markdown document is read with: the plugins of `remark` and `rehype`, in order, for each kind of document. Loaded
// with the renderer (`MarkdownDocument.tsx`), and by the generator of the iOS app's case table of descriptions
// (`apps/ios/scripts/text-markdown-cases.mjs`).
import type { Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import type { ImageOrigin } from "../../protocol";
import { type Direction, type DirectionNode, firstStrongDirection } from "./blockDirection";
import { layOutDescription, readDescription } from "./descriptionSyntax";
import { markdownHtmlSchema, rawHtmlAsText, sanitizedFragments, untrustedMarkdownSchema } from "./markdownHtml";
import { collectDataImages, headingIds, limitRenderings, prepareMarkdown } from "./markdownPlugins";
import type { MarkdownStyle } from "./markdownStyle";

/** Puts the document's content in the frame `<div data-markdown-document>`, which takes the
 * direction of the first strong letter of the whole text, or `fallback` when it has none, and the
 * classes of the document's `style` (`markdown.css`). Done on the syntax tree because the wrapper
 * has to be told a direction that only the tree can give: the library is a component of its own,
 * which draws after the one around it. Called with that direction before it is placed in the plugin
 * list, so this returns the plugin: unified calls each entry to obtain the transformer, and a
 * transformer placed in the list runs once at setup and never on the tree. */
function frameDocument(fallback: Direction, style: MarkdownStyle, idPrefix: string) {
  return () => (tree: DirectionNode & { children: DirectionNode[] }) => {
    tree.children = [
      {
        type: "element",
        tagName: "div",
        properties: {
          dir: firstStrongDirection(tree) ?? fallback,
          dataMarkdownDocument: "",
          dataMarkdownIdPrefix: idPrefix,
          dataMarkdownStyle: style,
          className: style === "tailwind" ? "markdown-prose prose prose-sm max-w-none" : "markdown-prose markdown-styled",
        },
        children: tree.children,
      },
    ];
  };
}

/** Gives the footnotes' heading, whose id the library fixes as `footnote-label`, an id of its own,
 * and points the references that the library describes by it (`aria-describedby`) there, so
 * documents side by side do not share one. */
function scopeFootnoteLabel(scope: string) {
  const scoped = `footnote-label-${scope}`;
  return () => (tree: DirectionNode & { children: DirectionNode[] }) => {
    const visit = (node: DirectionNode & { properties?: Record<string, unknown>; children?: DirectionNode[] }) => {
      const props = node.properties;
      if (props?.id === "footnote-label") props.id = scoped;
      if (Array.isArray(props?.ariaDescribedBy)) {
        props.ariaDescribedBy = props.ariaDescribedBy.map((id) => (id === "footnote-label" ? scoped : id));
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** The plugins for `text`. `embedded`, `untrusted`, `description` and `imageSources` are `MarkdownDocument`'s; `direction` is
 * that of a text with no strong letter, `idScope` keeps the ids of documents side by side apart, and `idPrefix` starts
 * those the text gives. */
export function documentPlugins({ text, path, embedded, untrusted, description, imageSources, style, direction, idScope, idPrefix }: {
  text: string;
  path: string;
  embedded: boolean;
  untrusted: boolean;
  description: boolean;
  imageSources?: Record<string, ImageOrigin>;
  style: MarkdownStyle;
  direction: Direction;
  idScope: string;
  idPrefix: string;
}): { remarkPlugins: NonNullable<Options["remarkPlugins"]>; rehypePlugins: NonNullable<Options["rehypePlugins"]> } {
  return {
    remarkPlugins: [description ? [remarkGfm, { singleTilde: false }] : remarkGfm, remarkMath, prepareMarkdown(text), ...(description ? [readDescription(text)] : [])],
    rehypePlugins: [
      ...(untrusted ? [rawHtmlAsText] : [rehypeRaw]),
      ...(embedded ? [scopeFootnoteLabel(idScope)] : []),
      [rehypeSanitize, { ...(untrusted ? untrustedMarkdownSchema : markdownHtmlSchema), clobberPrefix: idPrefix }],
      sanitizedFragments(idPrefix),
      limitRenderings(path),
      [collectDataImages, untrusted ? imageSources : undefined],
      ...(!embedded ? [headingIds] : []),
      ...(description ? [layOutDescription(text)] : []),
      frameDocument(direction, style, idPrefix),
    ],
  };
}
