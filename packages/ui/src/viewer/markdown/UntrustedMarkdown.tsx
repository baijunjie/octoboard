import React, { Suspense, useCallback } from "react";

import { trackSuspenseFallback } from "../../components/hooks/lazyReadiness";
import { retryableLazy } from "../../components/hooks/retryableLazy";
import { usePlatform } from "../../platform/react";
import { useOctoboardTheme } from "../../preferences/theme";
import type { ImageOrigin } from "../../protocol";
import { RendererBoundary } from "../code/codeRenderer";
import { FencedCode } from "./FencedCode";

// The Markdown renderer, with its library, loads the first time a text is drawn.
const markdownDocument = retryableLazy(() => import("./MarkdownDocument").then((module) => ({ default: module.MarkdownDocument })));
const MarkdownDocument = markdownDocument.Component;

/**
 * A text an agent wrote, drawn by the application's own Markdown renderer in its `untrusted` mode: raw HTML stays
 * the text it was written as (shown, not dropped), an image comes only from a `data:` address (any other stays its
 * description, and nothing is requested for it), a relative link or a link to a heading is plain text and an absolute
 * web or mail link opens in the system browser. The text has no say over what the window loads. `id` and `className` are the
 * drawn text's; `fallback` stands in its place while the renderer loads, and where it cannot.
 */
export function UntrustedMarkdown({ id, text, headingLevel, description, imageSources, className, fallback }: {
  id?: string;
  text: string;
  /** The level its first heading level is drawn at. */
  headingLevel: 4 | 5 | 6;
  description?: boolean;
  imageSources?: Record<string, ImageOrigin>;
  className: string;
  fallback: React.ReactElement;
}): React.ReactElement {
  const { resolved: theme } = useOctoboardTheme();
  const links = usePlatform().links;
  const onOpenLink = useCallback((url: string) => links?.open(url), [links]);
  const renderCode = useCallback(
    ({ language, text: code, highlight }: { language?: string; text: string; highlight: boolean }) => (
      <FencedCode language={language} text={code} theme={theme} highlight={highlight} />
    ),
    [theme],
  );
  return (
    <RendererBoundary resetKey={text} fallback={fallback} retry={markdownDocument.retry}>
      <Suspense fallback={trackSuspenseFallback(fallback)}>
        <div id={id} className={`report-markdown ${className}`}>
          <MarkdownDocument embedded headingLevel={headingLevel} untrusted description={description} imageSources={imageSources} text={text} path="" theme={theme} renderCode={renderCode} onOpenLink={links && onOpenLink} />
        </div>
      </Suspense>
    </RendererBoundary>
  );
}
