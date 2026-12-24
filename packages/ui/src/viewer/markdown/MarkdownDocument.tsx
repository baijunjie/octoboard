// The component that draws a Markdown text, with `react-markdown` and the plugins of `documentPlugins.ts`. It is loaded
// lazily, the first time a document (`MarkdownSurface.tsx`) or a text of an agent (`UntrustedMarkdown.tsx`) is shown. Raw
// HTML is parsed and sanitized before it reaches a component, except in an `untrusted` document, which never parses it.
// Diagram and formula libraries load on first use; images may read project files or load HTTP(S) addresses, except in an
// `untrusted` document.
// An address is never followed by the viewer itself: a project file is handed to `onOpenFile`, and
// an absolute web or mail address to `onOpenLink`.
import React, { memo, useEffect, useId, useMemo, useRef } from "react";
import Markdown, { defaultUrlTransform, type Components, type ExtraProps, type Options } from "react-markdown";

import type { ImageOrigin } from "../../protocol";
import { ExternalLink, useExternalLinkAction } from "../../components/text/ExternalLink";
import { textDirection } from "../../i18n/languages";
import { useCurrentLanguage, useT } from "../../i18n/react";
import { type DirectionNode, firstStrongDirection } from "./blockDirection";
import { classNamesOf, codeChild, fenceOf, isImageLink, textOf, type DocumentNode } from "./documentNodes";
import { DescriptionTable } from "./DescriptionTable";
import { DocumentImage } from "./DocumentImage";
import { documentPlugins } from "./documentPlugins";
import type { EmbeddedImage } from "./EmbeddedImagePreview";
import { FormulaView } from "./FormulaView";
import { LinkWithMarks } from "./linkMarks";
import { markdownStyle } from "./markdownStyle";
import { MermaidBlock } from "./MermaidBlock";
import { isDataImage, resolveProjectAddress } from "./projectAddress";
import { useFocusVisibleProps } from "../../primitives";

export { openableAddress } from "../../format/openableAddress";

export interface MarkdownDocumentProps {
  text: string;
  /** The document's own wire path, which relative addresses resolve against. */
  path: string;
  /** The project a relative image is read from. Without it, an image stays its description. */
  project?: string;
  /** Draws a fenced block of code; `language` is the fence's info word, when it has one, and
   * `highlight` is false for a block past the document's budget of highlighted ones. */
  renderCode: (code: { language?: string; text: string; highlight: boolean }) => React.ReactNode;
  /** The appearance a diagram is drawn in. */
  theme: "light" | "dark";
  /** Opens an absolute web or mail address; without it such a link is drawn as its text alone. */
  onOpenLink?: (url: string) => void | Promise<void>;
  /** Opens a project file the document links to, and a heading in it when `fragment` is set.
   * Without it a relative link is drawn as its text alone. */
  onOpenFile?: (path: string, fragment?: string) => void;
  /** A path the project's listing shows as a directory is not opened. */
  isDirectory?: (path: string) => boolean;
  /** A heading to move to once the document is shown, from a link that opened this file. */
  anchor?: string;
  /** The document is one of several inside a view with headings of its own: its headings are
   * demoted (`h1` to `h3`, or to `headingLevel`, none below `h6`) so none outranks the view's, and it gives
   * no heading an id and its footnotes ids of their own, so documents side by side cannot clash.
   * It uses compact Tailwind typography rather than the standalone document's style preference. */
  embedded?: boolean;
  /** With `embedded`, the level an `h1` of the document is drawn at; the headings under it follow, down to `h6`. */
  headingLevel?: 2 | 3 | 4 | 5 | 6;
  /** The text is a report page's, written by an agent for one reading and given no say over what this window
   * loads: raw HTML is not parsed (it stays the text it was written as), an image is drawn only from a `data:`
   * address (any other stays its description, and nothing is requested for it, nor read from the project), and a
   * relative link or one to a heading (a footnote's own links aside) is plain text. Absolute web and mail links still go
   * to `onOpenLink`. */
  untrusted?: boolean;
  imageSources?: Record<string, ImageOrigin>;
  /** The text describes a question or a field (`DescriptionDocument`): it is read by the rules of `descriptionSyntax.ts`, a
   * wide table scrolls sideways, and a link is drawn as in the short texts beside it. */
  description?: boolean;
}

/** What `untrusted` lets an address be: an image's `data:` address, which carries its own bytes; the rest is
 * the library's default (it drops what is not a web, mail or similar address). */
function untrustedUrl(url: string, key: string, node: { tagName?: string }): string {
  if (key === "src" && node.tagName === "img") return isDataImage(url) ? url : "";
  return defaultUrlTransform(url);
}

/** A link in the document. The anchor does not follow `href` itself. `onActivate` scrolls within
 * the document, opens a project file, or hands an absolute address to the platform. */
function DocumentLink({
  href,
  title,
  onActivate,
  image = false,
  children,
  ...attributes
}: Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "onClick" | "onAuxClick" | "className"> & {
  href: string;
  title?: string;
  onActivate: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  image?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const focus = useFocusVisibleProps();
  return (
    <a
      {...attributes}
      href={href}
      // Native, not the app's tooltip, which is the rule everywhere else: on a link `title` is also its
      // accessible description, which a tooltip shown on hover alone cannot give a screen reader.
      // It shows where the link goes before it is followed.
      // eslint-disable-next-line native-title/native-title -- The sanctioned native title: a link in a Markdown document.
      title={title}
      style={image ? { ...attributes.style, textDecoration: "none" } : attributes.style}
      {...focus}
      className="rounded-sm break-words text-(--tint-accent-fg) underline underline-offset-2 outline-none ui-keyboard-focus:ring-2 ui-keyboard-focus:ring-focus"
      onClick={(event) => {
        event.preventDefault();
        onActivate(event);
      }}
      onAuxClick={(event) => event.preventDefault()}
    >
      {children}
    </a>
  );
}

/** Document links share the platform's opening action, while their markup stays document text. */
function DocumentExternalLink({ href, image, onOpen, children }: {
  href: string;
  image: boolean;
  onOpen: (url: string) => void | Promise<void>;
  children: React.ReactNode;
}): React.ReactElement {
  const t = useT();
  const focus = useFocusVisibleProps();
  const action = useExternalLinkAction({ href, onOpen });
  return (
    <a
      {...focus}
      role={action.busy ? "link" : undefined}
      aria-disabled={action.busy || undefined}
      tabIndex={action.busy ? -1 : 0}
      href={action.busy ? undefined : action.address}
      // eslint-disable-next-line native-title/native-title -- The sanctioned native title: a link in a Markdown document.
      title={href}
      target={action.target}
      rel="noopener noreferrer"
      aria-description={t("common.opensExternally")}
      className="rounded-sm break-words text-(--tint-accent-fg) underline underline-offset-2 outline-none ui-keyboard-focus:ring-2 ui-keyboard-focus:ring-focus"
      style={image ? { textDecoration: "none" } : undefined}
      onClick={action.onClick}
      onAuxClick={action.onAuxClick}
    >
      {children}
    </a>
  );
}

/** Moves to the element `fragment` names, inside `root`. A heading id is the slug text; a footnote
 * id is stored percent-encoded and matches the fragment as written, so both are tried. The
 * browser's own navigation to a fragment would move the viewer's page. Focus goes with it, so a
 * screen reader follows. */
export function revealInDocument(root: ParentNode, fragment: string): void {
  let decoded = fragment;
  try {
    decoded = decodeURIComponent(fragment);
  } catch {
    // A fragment that is not valid encoding is compared as written.
  }
  const ids = [...root.querySelectorAll<HTMLElement>("[id]")];
  const prefix = root.querySelector<HTMLElement>("[data-markdown-id-prefix]")?.dataset.markdownIdPrefix
    ?? (root instanceof HTMLElement ? root.dataset.markdownIdPrefix : undefined)
    ?? "user-content-";
  const target = ids.find((element) => element.id === fragment || element.id === decoded)
    ?? ids.find((element) => element.id === `${prefix}${fragment}` || element.id === `${prefix}${decoded}`);
  if (!target) return;
  // Not a no-op: the getter answers -1 for an element with no `tabindex` attribute, a definition's
  // `<li>`, while the setter writes the attribute, which is what lets it take focus from a script. A
  // link back to the reference answers 0, and writing -1 there would take it out of the Tab order.
  if (target.tabIndex < 0) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest" });
}

/** The embedded images the dialog of `node` steps through, and the place of `node` among them, when the plugin listed it. */
function imageSequence(node: DocumentNode | undefined): { images?: readonly EmbeddedImage[]; index?: number } {
  const images = node?.properties?.dataImageSequence;
  const index = node?.properties?.dataImageIndex;
  return Array.isArray(images) && typeof index === "number" ? { images: images as readonly EmbeddedImage[], index } : {};
}

function overBudget(node: DocumentNode | undefined): boolean {
  return node?.properties?.dataOverBudget !== undefined;
}

/** An element the library draws, with a class string of ours merged into the classes the library
 * gives it of its own (`contains-task-list`, `sr-only`, `language-ts`): the `className` prop is
 * merged, never replaced, and both sets of utilities are on the element, the stylesheet and not
 * their order deciding which wins. The one exception is the footnote heading, which the library
 * marks `sr-only` and which keeps to that alone: it is for screen readers, and the styling of a
 * heading would show it (the style sheets leave an `sr-only` element out as well). Made once,
 * here, so every element keeps one identity for the library to keep mounted. A `dir` of
 * "first-strong" gives the element the direction of the first strong letter of its whole text,
 * see `blockDirection.ts`; a block with no strong letter of its own is given no `dir` at all, so
 * that it reads the way the document around it does rather than being pinned left to right the
 * way an unresolved `dir="auto"` would be. */
function styled(
  tag:
    "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "p" | "ul" | "ol" | "li" | "blockquote" | "hr" | "table" | "th" | "td" | "code" | "section",
  base: string,
  dir?: "ltr" | "first-strong",
) {
  return function Styled({ node, className, ...props }: ExtraProps & React.HTMLAttributes<HTMLElement>): React.ReactElement {
    const screenReaderOnly = className?.split(" ").includes("sr-only");
    return React.createElement(tag, {
      dir: dir === "first-strong" ? (node && firstStrongDirection(node as DirectionNode)) : dir,
      ...props,
      className: screenReaderOnly ? className : [base, className].filter(Boolean).join(" "),
      style: ["left", "center", "right", "justify"].includes(String(node?.properties.align))
        ? { ...props.style, textAlign: node?.properties.align as React.CSSProperties["textAlign"] }
        : props.style,
    });
  };
}

// Direction follows each block's text; the document's style (`markdown.css`) owns its visual hierarchy.
const BLOCKS = {
  h1: styled("h1", "", "first-strong"),
  h2: styled("h2", "", "first-strong"),
  h3: styled("h3", "", "first-strong"),
  h4: styled("h4", "", "first-strong"),
  h5: styled("h5", "", "first-strong"),
  h6: styled("h6", "", "first-strong"),
  p: styled("p", "break-words", "first-strong"),
  ul: styled("ul", "", "first-strong"),
  ol: styled("ol", "", "first-strong"),
  li: styled("li", "break-words"),
  blockquote: styled("blockquote", "break-words", "first-strong"),
  hr: styled("hr", ""),
  table: styled("table", "", "first-strong"),
  // GFM's explicit physical column alignment wins over this directional default.
  th: styled("th", "text-start"),
  td: styled("td", "text-start"),
  code: styled("code", "rounded bg-current/10 px-1 py-0.5 font-mono text-[0.9em] break-words", "ltr"),
  section: styled("section", "mt-6 border-t border-current/25 pt-3 text-xs"),
} satisfies Components;

const HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

/** The headings of an embedded document whose `h1` is drawn at level `first`, each below it a level lower, clamped at
 * the last. */
function demotedBlocks(first: number) {
  const at = (index: number) => styled(HEADING_TAGS[Math.min(first - 1 + index, 5)], "", "first-strong");
  return { h1: at(0), h2: at(1), h3: at(2), h4: at(3), h5: at(4), h6: at(5) } satisfies Components;
}

const DEMOTED_BLOCKS = { 2: demotedBlocks(2), 3: demotedBlocks(3), 4: demotedBlocks(4), 5: demotedBlocks(5), 6: demotedBlocks(6) };

// A task list's boxes are drawn as the checked or unchecked state they record, not as controls. The
// library already marks them disabled; this keeps them inert whatever it does.
function TaskBox({ node: _, className, ...props }: ExtraProps & React.InputHTMLAttributes<HTMLInputElement>): React.ReactElement {
  return <input {...props} disabled className={className} />;
}

/** A Markdown text as a document, drawn again only when its text or callbacks change. Each block
 * takes the direction of its own first strong letter, as the document does as a whole, so a
 * right-to-left passage in a left-to-right document, or the reverse, reads from its own side, with
 * its quote bar there too. Sanitized HTML blocks follow the same rules. A document with no strong
 * letter takes the app's direction.
 * A diagram and a formula are left to right of their own, and do not lend their source to the
 * direction of the paragraph they sit in. */
export const MarkdownDocument = memo(function MarkdownDocument({
  text,
  path,
  project,
  renderCode,
  theme,
  onOpenLink,
  onOpenFile,
  isDirectory,
  anchor,
  embedded = false,
  headingLevel = 3,
  untrusted = false,
  imageSources,
  description = false,
}: MarkdownDocumentProps): React.ReactElement {
  const t = useT();
  const appDirection = textDirection(useCurrentLanguage());
  const preferredStyle = markdownStyle.useValue();
  const style = embedded ? "tailwind" : preferredStyle;
  const frameRef = useRef<HTMLDivElement>(null);
  const idScope = useId();
  const idPrefix = embedded ? `user-content-${idScope}-` : "user-content-";
  useEffect(() => {
    if (!anchor) return;
    const root = frameRef.current?.querySelector("[data-markdown-document]");
    if (root) revealInDocument(root, anchor);
  }, [anchor, text]);
  // Not memoised, unlike the components below: the library builds its processor on every render
  // whatever these arrays' identity is, so holding them would buy nothing.
  const { remarkPlugins, rehypePlugins } = documentPlugins({ text, path, embedded, untrusted, description, imageSources, style, direction: appDirection, idScope, idPrefix });
  // Memoised: the library takes a new component for an element to be a new kind of element and
  // mounts it afresh, which would take the focus of a link with it and draw every fenced block again
  // each time the caller renders (as it does when the frame gains or loses its focus ring).
  const components = useMemo<Components>(
    () => ({
      ...BLOCKS,
      ...(embedded ? DEMOTED_BLOCKS[headingLevel] : {}),
      ...(description ? { table: DescriptionTable } : {}),
      input: TaskBox,
      img: ({ src, alt, width, height, node }) => (
        <DocumentImage src={src} alt={alt} width={width} height={height} documentPath={path} project={project} overBudget={overBudget(node)} dataOnly={untrusted} {...imageSequence(node)} />
      ),
      code: ({ node, className, ...props }) => {
        if (classNamesOf(node).includes("math-inline")) {
          return (
            <span className="not-prose">
              <FormulaView
                source={(node ? textOf(node) : "").replace(/\n$/, "")}
                display={node?.properties.dataDisplay !== undefined}
                inline
                overBudget={overBudget(node)}
              />
            </span>
          );
        }
        return <BLOCKS.code node={node} className={className} {...props} />;
      },
      pre: ({ node }) => {
        const code = node && codeChild(node);
        if (node && !code) return <pre dir="ltr" className="not-prose whitespace-pre-wrap break-words">{textOf(node)}</pre>;
        if (code && classNamesOf(code).includes("math-display")) {
          return (
            <div className="not-prose">
              <FormulaView source={fenceOf(node).text} display inline={false} overBudget={overBudget(node) || overBudget(code)} />
            </div>
          );
        }
        if (node && fenceOf(node).language === "mermaid") {
          return (
            <div className="not-prose">
              <MermaidBlock source={fenceOf(node).text} overBudget={overBudget(code)} theme={theme} />
            </div>
          );
        }
        return <div className="not-prose my-4">{node ? renderCode(fenceOf(node)) : null}</div>;
      },
      a: ({ node, href, children, ...rest }) => {
        // The links `remark-gfm` makes for a footnote and back from it. They stay in the document.
        const props = rest as Record<string, unknown>;
        const address = resolveProjectAddress(path, href);
        const unnamed = node ? node.children.map(textOf).join("").trim() === "" : false;
        // The title shows where it goes, as on the links below.
        if (description && address.kind === "external" && !isImageLink(node)) return <ExternalLink href={address.href} title={href}>{unnamed ? address.href : children}</ExternalLink>;
        let link: React.ReactElement | undefined;
        if (href?.startsWith("#") && (props["data-footnote-ref"] !== undefined || props["data-footnote-backref"] !== undefined)) {
          link = (
            <DocumentLink {...rest} image={isImageLink(node)} href={href} onActivate={(event) => revealInDocument(event.currentTarget.closest("[data-markdown-document]") ?? event.currentTarget, href.slice(1))}>
              {children}
            </DocumentLink>
          );
        } else if (address.kind === "anchor" && !untrusted) {
          link = (
            <DocumentLink {...rest} image={isImageLink(node)} href={href ?? "#"} onActivate={(event) => revealInDocument(event.currentTarget.closest("[data-markdown-document]") ?? event.currentTarget, address.id)}>
              {children}
            </DocumentLink>
          );
        } else if (address.kind === "external" && onOpenLink) {
          const image = isImageLink(node);
          link = (
            <DocumentExternalLink href={address.href} image={image} onOpen={onOpenLink}>
              {(!unnamed || (untrusted && image)) && children}
              {unnamed && address.href}
            </DocumentExternalLink>
          );
        } else if (address.kind === "file" && onOpenFile && !isDirectory?.(address.path)) {
          const where = address.fragment ? `${address.path}#${address.fragment}` : address.path;
          link = (
            <DocumentLink image={isImageLink(node)} href={href ?? where} title={where} onActivate={() => onOpenFile(address.path, address.fragment)}>
              {unnamed ? where : children}
            </DocumentLink>
          );
        }
        // Content inside the link places any preview or notice button after the anchor.
        return link ? <LinkWithMarks>{link}</LinkWithMarks> : <>{children}</>;
      },
    }),
    [renderCode, onOpenLink, onOpenFile, isDirectory, path, project, theme, embedded, headingLevel, untrusted, description],
  );
  // The library words the footnotes' heading and each backlink's name in English.
  const remarkRehypeOptions = useMemo<Options["remarkRehypeOptions"]>(
    () => ({
      ...(embedded ? { clobberPrefix: `user-content-${idScope}-` } : {}),
      footnoteLabel: t("viewer.markdown.footnotes"),
      footnoteBackLabel: (referenceIndex, rereferenceIndex) =>
        t("viewer.markdown.footnoteBack", {
          reference: rereferenceIndex > 1 ? `${referenceIndex + 1}-${rereferenceIndex}` : referenceIndex + 1,
        }),
    }),
    [t, embedded, idScope],
  );
  return (
    <div ref={frameRef} className="contents">
      <Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} remarkRehypeOptions={remarkRehypeOptions} components={components} urlTransform={untrusted ? untrustedUrl : undefined}>
        {text}
      </Markdown>
    </div>
  );
});
