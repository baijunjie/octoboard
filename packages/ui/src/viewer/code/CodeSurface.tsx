import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { trackSuspenseFallback } from "../../components/hooks/lazyReadiness";
import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { useFadeRegion, useScrollFade, type FadeRegion } from "../../components/scroll/scrollFade";
import type { PlainMessageKey } from "../../i18n/catalog";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import { diffPlan, textPlan } from "./budgets";
import { CODE_THEMES } from "./codeTheme";
import { HighlightedFile, RenderedDiff, RendererBoundary } from "./codeRenderer";
import type { ChangeBodies } from "../content";
import { LayoutToggle, type DiffLayout } from "./diffLayout";
import type { ExpansionStatus, SeparatorLabels } from "./expansion";
import { FrameSurface } from "../FrameSurface";
import { hasHunks, linesAfterLastHunk, withoutNoNewlineMarkers } from "./patch";
import { FIND_REGION } from "../find/findDom";
import { focusFirstSeparatorControl, revealCodeRangeSideways, revealTextRangeSideways, scrollTextToLine, scrollToLine } from "./rendererDom";
import { codeLineMarks, paintLineMarks, clearLineMarks, textLineMarks, useLineMarkOwner, type LineRange } from "./lineMarks";
import { useHost } from "../../platform/react";
import { isSelectAll, selectCode } from "../selectAll";
import { ViewerEditMenu } from "../ViewerEditMenu";
import { FileNotice, type NoticeTone } from "../notices";
import { LoadingOverlay, Unreadable } from "../viewerStates";
import { BodiesFailureReason } from "../ViewerErrorMessage";
import { WrapToggle, wordWrap } from "./wordWrap";

/** What is said beside the diff when its collapsed lines cannot be expanded, by why (`failed` takes
 * the reason, so it is worded where it is shown). */
const EXPANSION_NOTES: Partial<Record<ExpansionStatus["kind"], PlainMessageKey>> = {
  changed: "viewer.expand.changed",
  overBudget: "viewer.expand.overBudget",
  unavailable: "viewer.expand.unavailable",
};

/** Text as it is, laid out by the browser as one preformatted node: what the viewer falls back to
 * past a budget or when the renderer fails, and cheap at any size the daemon sends. It wraps long
 * lines when the user's word wrap choice says so. */
export function PlainText({
  text,
  label,
  theme,
  line,
  marks,
  scrollKey,
}: {
  text: string;
  label: string;
  theme: "light" | "dark";
  /** A line to bring into view; the line itself is not marked, there being no per-line markup to mark. It is
   * brought into view once for each `scrollKey` (the file shown) and line. */
  line?: number;
  /** Ranges of `line`'s text to mark, for as long as this file is shown at this line. */
  marks?: readonly LineRange[];
  scrollKey?: string;
}): React.ReactElement {
  const frame = useCodeFrame(label);
  const wrap = wordWrap.useValue();
  const colours = CODE_THEMES[theme];
  const fade = useScrollFade<HTMLPreElement>({
    region: frame.region,
    style: { color: colours.foreground },
    // `overflow-auto` rather than the fade's own `overflow-y` alone: unwrapped lines scroll
    // sideways too, and the fade is the vertical one either way.
    className: `min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-5 ${wrap ? "break-words whitespace-pre-wrap" : "whitespace-pre"}`,
  });
  const pre = fade.ref;
  const scrolledTo = useRef<string>(undefined);
  useEffect(() => {
    const asked = `${scrollKey}\0${line}`;
    if (line === undefined || scrolledTo.current === asked || !pre.current) return;
    scrolledTo.current = asked;
    scrollTextToLine(pre.current, line);
    const first = marks?.length ? textLineMarks(pre.current, line, marks)[0] : undefined;
    if (first) revealTextRangeSideways(pre.current, first);
  }, [line, scrollKey, marks]);
  const markOwner = useLineMarkOwner();
  useEffect(() => {
    if (line === undefined || !marks?.length || !pre.current) return;
    paintLineMarks(markOwner, textLineMarks(pre.current, line, marks));
    return () => clearLineMarks(markOwner);
  }, [markOwner, text, line, marks, scrollKey]);
  return (
    <FrameSurface focused={frame.region.focused} background={CODE_THEMES[theme].background}>
      <pre dir="ltr" {...fade} {...FIND_REGION} onKeyDown={frame.onKeyDown}>
        {text}
      </pre>
      <ViewerEditMenu region={pre} content={text} selectAll={selectCode} />
    </FrameSurface>
  );
}

/** What both code frames share as focusable regions, there whether or not they scroll: the region
 * itself named `label`, Select All taking the code alone (`selectCode`), left to the browser's own
 * where that cannot, and Tab entering the controls among a diff's collapsed lines. */
function useCodeFrame(label: string): { region: FadeRegion; onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void } {
  const host = useHost();
  return {
    region: useFadeRegion({ label, always: true }),
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      // Tab from the frame itself goes to the first control among its collapsed lines, if it has one;
      // the dialog's own Tab handling, which would go past it, does not see the frame's key.
      if (event.key === "Tab" && !event.shiftKey && event.target === event.currentTarget && focusFirstSeparatorControl(event.currentTarget)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!isSelectAll(event, host)) return;
      if (selectCode(event.currentTarget)) event.preventDefault();
    },
  };
}

/**
 * The scrolling frame around rendered code. It takes focus so the code can be scrolled from the
 * keyboard, and keeps the code in its own reading direction under a right-to-left language.
 *
 * It says it is loading until the renderer reports the subject's code drawn (`onDrawn`), not only
 * while the renderer's module loads: the library draws nothing until its worker pool has started,
 * which it does again when a viewer opens after the pool has been ended, and a large file would
 * otherwise stand blank for seconds.
 */
function CodeFrame({
  label,
  resetKey,
  text,
  theme,
  preserveRowBackgrounds = false,
  children,
}: {
  label: string;
  resetKey: string;
  /** The text the code is drawn from. */
  text: string;
  theme: "light" | "dark";
  preserveRowBackgrounds?: boolean;
  children: (onDrawn: () => void) => React.ReactNode;
}): React.ReactElement {
  const frame = useCodeFrame(label);
  const fade = useScrollFade({
    region: frame.region,
    fade: !preserveRowBackgrounds,
    className: "relative flex min-h-0 flex-1 flex-col overflow-auto",
  });
  const [drawnFor, setDrawnFor] = useState<string>();
  const onDrawn = useCallback(() => setDrawnFor(resetKey), [resetKey]);
  const drawn = drawnFor === resetKey;
  return (
    <FrameSurface focused={frame.region.focused} background={CODE_THEMES[theme].background}>
      <div dir="ltr" {...fade} {...FIND_REGION} data-viewer-diff-scroll={preserveRowBackgrounds || undefined} onKeyDown={frame.onKeyDown}>
        {!drawn && <LoadingOverlay />}
        <Suspense fallback={trackSuspenseFallback(null)}>{children(onDrawn)}</Suspense>
      </div>
      <ViewerEditMenu region={fade.ref} content={text} selectAll={selectCode} />
    </FrameSurface>
  );
}

/** A text file as code: highlighted within the budget, plain past it or when highlighting fails. */
export function CodeSurface({
  resetKey,
  name,
  text,
  theme,
  line,
  marks,
}: {
  resetKey: string;
  name: string;
  text: string;
  theme: "light" | "dark";
  /** A line to mark and scroll to once drawn. A file shown as plain text has no marked line. */
  line?: number;
  /** Ranges of `line`'s text to mark, plain text included, for as long as this file is shown at this line: they are
   * marked again each time the code is drawn again (a theme or wrap change), and taken off when another file or
   * line is shown. */
  marks?: readonly LineRange[];
}): React.ReactElement {
  const t = useT();
  const [plainFor, setPlainFor] = useState<string>();
  const onPlainChange = useCallback((plain: boolean) => setPlainFor(plain ? resetKey : undefined), [resetKey]);
  const label = t("viewer.contents", { name: isolate(name) });
  const wrap = wordWrap.useValue();
  // A state rather than a ref, so the line is looked for again once the box is in the page: a renderer that reports its
  // drawing from its own layout effect does so before the box around it is attached.
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  // The line is brought into view once for each file and line asked for: the renderer reports every
  // drawing (a theme change, a wrap change), and the reader may have scrolled on since.
  const scrolledTo = useRef<string>(undefined);
  const showLine = useCallback(() => {
    const asked = `${resetKey}\0${line}`;
    if (line === undefined || scrolledTo.current === asked || !anchor) return;
    if (!scrollToLine(anchor, line)) return;
    scrolledTo.current = asked;
    // Sideways only for a mark out of view, as on a long line.
    const first = marks?.length ? codeLineMarks(anchor, line, marks)[0] : undefined;
    if (first) revealCodeRangeSideways(first);
  }, [resetKey, line, marks, anchor]);
  // A new line in a file already drawn; one asked for with the file is shown once it is drawn.
  useEffect(showLine, [showLine]);
  const markOwner = useLineMarkOwner();
  const markLine = useCallback(() => {
    if (line === undefined || !marks?.length || !anchor) return;
    paintLineMarks(markOwner, codeLineMarks(anchor, line, marks));
  }, [markOwner, resetKey, line, marks, anchor]);
  useEffect(() => {
    markLine();
    return () => clearLineMarks(markOwner);
  }, [markLine, markOwner]);
  if (textPlan(text) === "plain") {
    return (
      <>
        <WrapToggle />
        <FileNotice sentence={t("viewer.plain.large")} />
        <PlainText text={text} label={label} theme={theme} line={line} marks={marks} scrollKey={resetKey} />
      </>
    );
  }
  const fallback = () => (
    <>
      <WrapToggle />
      <FileNotice tone="failed" sentence={t("viewer.plain.unrenderable")} speak />
      <PlainText text={text} label={label} theme={theme} line={line} marks={marks} scrollKey={resetKey} />
    </>
  );
  return (
    <>
      <RendererBoundary resetKey={resetKey} fallback={fallback}>
        {plainFor === resetKey && <FileNotice tone="failed" sentence={t("viewer.plain.failed")} speak />}
        <WrapToggle />
        <CodeFrame label={label} resetKey={resetKey} text={text} theme={theme}>
          {(onDrawn) => (
            <div ref={setAnchor} className="contents">
              <HighlightedFile
                name={name}
                text={text}
                theme={theme}
                wrap={wrap}
                line={line}
                onPlainChange={onPlainChange}
                onDrawn={() => {
                  onDrawn();
                  showLine();
                  markLine();
                }}
              />
            </div>
          )}
        </CodeFrame>
      </RendererBoundary>
    </>
  );
}

/**
 * A change as a diff, rendered from its patch within the budget, with the choice of layout (none
 * when `onLayoutChange` is absent, as for a diff with one side only); past the budget, or
 * when rendering fails, the patch as plain text, without the layout choice it no longer has. The
 * word wrap choice is offered in every one of these forms.
 *
 * Git's "\ No newline at end of file" marker lines are taken out before rendering and said in a
 * notice of their own: the library draws the marker as a line of the change, in English.
 */
export function DiffSurface({
  resetKey,
  name,
  patch,
  layout,
  onLayoutChange,
  theme,
  loadBodies,
  lines,
}: {
  resetKey: string;
  name: string;
  patch: string;
  layout: DiffLayout;
  onLayoutChange?: (layout: DiffLayout) => void;
  theme: "light" | "dark";
  /** Reads the whole text of both sides, which offers expanding the lines the patch collapses. */
  loadBodies?: () => Promise<ChangeBodies>;
  /** How many lines each side holds, where the daemon counted them. */
  lines?: { old?: number | null; new?: number | null };
}): React.ReactElement {
  const t = useT();
  const label = t("viewer.contents", { name: isolate(name) });
  const wrap = wordWrap.useValue();
  const marked = useMemo(() => withoutNoNewlineMarkers(patch), [patch]);
  const trailing = useMemo(() => linesAfterLastHunk(marked.patch, { old: lines?.old, new: lines?.new }), [marked.patch, lines?.old, lines?.new]);
  const labels = useMemo<SeparatorLabels>(
    () => ({
      unmodified: (count) => t("viewer.expand.unmodified", { count }),
      unknown: t("viewer.expand.unknown"),
      above: t("viewer.expand.above"),
      below: t("viewer.expand.below"),
      between: t("viewer.expand.between"),
      hiddenAll: (count) => t("viewer.expand.hiddenAll", { count }),
      all: t("viewer.expand.all"),
      loading: t("viewer.expand.loading"),
      failedHere: t("viewer.expand.failedHere"),
    }),
    [t],
  );
  // How the expansion of this patch's collapsed lines stands; a new subject, or the same one read
  // again (which hands a new `loadBodies`, whether or not its patch differs), starts afresh.
  const [reported, setReported] = useState<{ key: string; read?: () => Promise<ChangeBodies>; status: ExpansionStatus }>();
  const status = reported?.key === resetKey && reported.read === loadBodies ? reported.status : undefined;
  const onExpansion = useCallback((next: ExpansionStatus) => setReported({ key: resetKey, read: loadBodies, status: next }), [resetKey, loadBodies]);
  const note = status && EXPANSION_NOTES[status.kind];
  const expansionNote = status?.kind === "failed" ? t("viewer.expand.failed", { reason: isolate(status.message ?? t("error.unexpected.summary")) }) : note ? t(note) : undefined;
  // The popover sets the cause's names as chips, which the plain sentence (the mark's name) cannot.
  const expansionLine = status?.kind === "failed" && status.message !== undefined
    ? <Message id="viewer.expand.failed" params={{ reason: <BodiesFailureReason message={status.message} messageKey={status.messageKey} failure={status.failure} /> }} />
    : undefined;
  const asText = (reason: string, tone: NoticeTone, speak = false) => (
    <>
      <WrapToggle />
      <FileNotice tone={tone} sentence={reason} speak={speak} />
      <PlainText text={patch} label={label} theme={theme} />
    </>
  );
  if (!hasHunks(patch)) return <Unreadable />;
  if (diffPlan(patch) === "patch") return asText(t("viewer.change.patchLarge"), "explained");
  const ending = marked.old && marked.new ? "viewer.change.noNewlineBoth" : marked.old ? "viewer.change.noNewlineOld" : marked.new ? "viewer.change.noNewlineNew" : undefined;
  return (
    <RendererBoundary resetKey={resetKey} fallback={() => asText(t("viewer.change.patchFailed"), "failed", true)}>
      {onLayoutChange && <LayoutToggle layout={layout} onLayoutChange={onLayoutChange} />}
      <WrapToggle />
      {ending && <FileNotice sentence={t(ending)} />}
      {expansionNote !== undefined && <FileNotice tone={status?.kind === "failed" ? "failed" : "explained"} sentence={expansionNote} line={expansionLine} detail={status?.kind === "failed" ? status.detail : undefined} />}
      <StatusAnnouncer text={status?.kind === "loading" ? t("viewer.expand.loading") : status?.kind === "failed" ? undefined : expansionNote} clearAfterRead />
      <CodeFrame label={label} resetKey={resetKey} text={patch} theme={theme} preserveRowBackgrounds>
        {(onDrawn) => (
          <RenderedDiff
            name={name}
            patch={marked.patch}
            layout={layout}
            theme={theme}
            wrap={wrap}
            onDrawn={onDrawn}
            loadBodies={loadBodies}
            labels={labels}
            trailing={trailing}
            onExpansion={onExpansion}
          />
        )}
      </CodeFrame>
    </RendererBoundary>
  );
}
