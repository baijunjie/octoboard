// The one module that touches the rendering library (`@pierre/diffs`, over Shiki). It is loaded
// lazily by `codeRenderer.tsx`, so the library and its grammars stay out of the startup bundle, and
// nothing outside it sees a library type: callers hand it plain text and patches. The rendered DOM
// is read elsewhere only by `rendererDom.ts`, which cannot live here, and `expansion.ts`, which
// is the part of it that drives the separators of collapsed lines.
//
// `@pierre/diffs`, `@pierre/theming`, `@shikijs/themes` and `shiki` are exact-pinned in
// `package.json`: the theme shim (`themeShim.ts`) reaches into the first two's internals, and the
// viewer depends on `@pierre/diffs`'s markup and instance, which no type signature guards. Each
// dependency on the library's markup or behavior is noted where it is used.
// `patches/@pierre__diffs@1.5.2.patch` gives an empty line of plain text its newline, without which a copy leaves the
// line out.
import {
  DEFAULT_VIRTUAL_FILE_METRICS,
  getFiletypeFromFileName,
  preloadHighlighter,
  processFile,
  Virtualizer,
  type FileContents,
  type FileDiffMetadata,
  type PostRenderPhase,
} from "@pierre/diffs";
import { File, FileDiff, VirtualizerContext, WorkerPoolContext } from "@pierre/diffs/react";
import { getOrCreateWorkerPoolSingleton, terminateWorkerPoolSingleton } from "@pierre/diffs/worker";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useRenderLatest } from "../../components/hooks/useLatest";
import { watchScrollRowFade } from "../../components/scroll/scrollRowFade";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { RENDER_BUDGETS } from "./budgets";
import { highlightCacheKey } from "./cacheKey";
import { CHANGED_WORD_INK, CODE_THEMES, DIFF_TINTS } from "./codeTheme";
import { readSelection, restoreSelection } from "../textSelection";
import type { ChangeBodies } from "../content";
import type { DiffLayout } from "./diffLayout";
import { EXPANSION_STEP, Expansion, type ExpansionStatus, type HunkExpander, type SeparatorLabels } from "./expansion";
import { findHighlightCss } from "../find/findHighlight";
import { diffRowColumns, isSeparatorRow, registerWindowedDiff, separatorLabels } from "./rendererDom";

// GitHub's high-contrast palettes: of the bundled themes measured, the ones whose every token
// reaches WCAG AA's 4.5:1 on the code background in both appearances.
const THEMES = { light: CODE_THEMES.light.name, dark: CODE_THEMES.dark.name } as const;

/** The renderer's shadow root shares the application's monospace stack and its frame's fill, and
 * paints the find bar's matches (a highlight rule has to be in the shadow root's own stylesheet). */
function readingCss(theme: "light" | "dark"): string {
  // The palette's line-number colour keeps line numbers readable on the lighter dark surface.
  const numbers = theme === "dark" ? `--diffs-fg-number-override: ${CODE_THEMES.dark.numberForeground};` : "";
  return `:host { ${numbers} --diffs-bg: ${CODE_THEMES[theme].background}; --diffs-font-family: var(--font-mono); }${findHighlightCss}`;
}

const FLUSH_TOP_CSS = "[data-code], [data-diff-type=\"split\"] { padding-top: 0 !important; }";

// The horizontal scrollers live inside the shadow root. Grow them with the frame, keeping
// their grid rows at the top rather than stretching short files' lines into the empty space.
// Fenced code in a document keeps its intrinsic height and does not take these rules.
const FILL_FRAME_CSS = `
  :host { display: flex; flex-direction: column; flex: 1 0 auto; min-width: 0; }
  [data-file], [data-diff] { flex: 1 0 auto; }
  [data-file], [data-diff-type="single"] { display: flex; flex-direction: column; }
  [data-code] { flex: 1 0 auto; align-self: stretch; align-content: start; }
  [data-diff-type="split"][data-overflow="wrap"] { align-content: start; }
`;

/**
 * A diff drawn as GitHub draws one, in each appearance (`DIFF_TINTS`): a changed line is tinted, its
 * line number's cell and a changed word within it take a clearly deeper fill of the same hue, and
 * the bars of collapsed lines are blue, with their expanding controls a deeper blue at rest and the
 * accent blue of GitHub when hovered or focused. Nothing is set apart by a gap in the background colour:
 * the library's rules between the line numbers and the code, and round each expanding control, are
 * taken out. A line number keeps the code's foreground on its deeper cell, where the library would
 * draw it in the palette's git colours. The `+` / `-` indicators mark changed lines by more than
 * colour.
 *
 * Every token keeps 4.5:1: on the line tints as it is, and on a changed word's deeper fill by
 * being drawn nearer the foreground (`CHANGED_WORD_INK`), the mix being in sRGB so that
 * `codeTheme.test.ts` takes the same ratio the browser draws.
 *
 * The same sheet draws what the viewer adds to the separators of collapsed lines (`expansion.ts`):
 * the whole-file control, and a focus ring. Every `data-*` selector and `--diffs-*` property in the
 * sheet is the library's own markup and styling, except the attributes the viewer sets itself
 * (`data-whole-file`, `data-focus-visible`, `data-faded-label`), so a library upgrade is checked
 * against them.
 */
function diffCss(theme: "light" | "dark"): string {
  const { addition, deletion, separator } = DIFF_TINTS[theme];
  const ink = `${CHANGED_WORD_INK[theme] * 100}%`;
  return `${readingCss(theme)}
    ${FLUSH_TOP_CSS}
    ${FILL_FRAME_CSS}
    :host {
      --diffs-gap-style: none;
      --diffs-bg-separator-override: ${separator.bar};
      --diffs-fg-number-addition-override: var(--diffs-fg);
      --diffs-fg-number-deletion-override: var(--diffs-fg);
    }
    /* A changed side's row saying its file ends without a newline (\`[data-no-newline]\`, with the
       \`metadata\` cell beside it in the gutter) is filled as the changed line above it. */
    :is([data-line], [data-no-newline])[data-line-type="change-addition"] { background-color: ${addition.line}; }
    :is([data-line], [data-no-newline])[data-line-type="change-deletion"] { background-color: ${deletion.line}; }
    :is([data-column-number], [data-gutter-buffer="metadata"])[data-line-type="change-addition"] { background-color: ${addition.number}; }
    :is([data-column-number], [data-gutter-buffer="metadata"])[data-line-type="change-deletion"] { background-color: ${deletion.number}; }
    [data-line-type="change-addition"] [data-diff-span] { background-color: ${addition.word}; }
    [data-line-type="change-deletion"] [data-diff-span] { background-color: ${deletion.word}; }
    [data-line-type="change-addition"] [data-diff-span],
    [data-line-type="change-deletion"] [data-diff-span] { color: color-mix(in srgb, var(--diffs-fg) ${ink}, var(--diffs-mixer)); }
    /* The \`+\` / \`-\` indicator stands a character clear of the line number's cell, and the code a
       character clear of it, where the library draws it against the cell. */
    [data-indicators="classic"] [data-line],
    [data-indicators="classic"] [data-no-newline] { padding-inline-start: 3ch; }
    [data-indicators="classic"] [data-line]::before,
    [data-indicators="classic"] [data-no-newline]::before { left: 1ch; }
    /* The token colour is the library's own declaration for a token (\`[data-line] span\`), mixed. A
       token with a background of its own (the inline \`--diffs-token-…-bg\`) sits on that, not on the
       word's fill, and keeps its colour. */
    [data-line-type="change-addition"] [data-diff-span] span:not([style*="--diffs-token-${theme}-bg"]),
    [data-line-type="change-deletion"] [data-diff-span] span:not([style*="--diffs-token-${theme}-bg"]) {
      color: color-mix(in srgb, light-dark(var(--diffs-token-light, var(--diffs-light)), var(--diffs-token-dark, var(--diffs-dark))) ${ink}, var(--diffs-mixer));
    }
    /* In the code column (\`[data-content]\`), whose parent \`[data-code]\` is the scroll container when
       lines are not wrapped. Sticky, like the gutter the label and chevrons sit in, so it stays at the visible
       end of the bar and not at the end of the longest line. Because it is in normal flow, not
       absolute, it needs a max-content width, an auto start margin to reach the end and the bar's
       full height; and it overlaps the separator's own wrapper only because the library hides that
       wrapper inside \`[data-content]\`, so a library upgrade is checked against that rule.
       The label sits in the gutter, which paints above the code column (\`z-index\`), and the library
       (\`line-info-basic\`) gives the wrapper's first grid column all of the gutter's width and lets the
       label run on in the next one, past the gutter: a label wider than what is left of the bar would
       paint over the control. So the control is held to \`--whole-file-width\`, that next column ends
       that far short of the end of the visible bar, and the label fades within that column.
       \`[data-code]\` is made a size container so \`cqi\` is that visible width (it has a definite
       width wherever it is a box), and the track is \`max(0px, calc(…))\` rather than the natural
       \`minmax(0, calc(…))\`, which WebKit — the app's own engine — resolves to 0. A wrapped split
       diff is the exception: the library lays both sides out in one grid and makes each side's
       \`[data-code]\` \`display: contents\`, which cannot be a container, so \`cqi\` would fall back to
       the viewport and the bar's label would widen the frame into a sideways scroll. There the grid
       is the container and the deletions side half of it. The column is measured from the gutter's
       physical left, as the library pins the gutter there; the code frame is \`dir="ltr"\`, so the
       control is at the right.
       The additions side of a split diff shows no label and is left alone. */
    [data-separator] { --whole-file-width: 9em; --side-width: 100cqi; --diffs-fg-number: ${separator.text}; }
    [data-code] { container-type: inline-size; }
    [data-diff-type="split"][data-overflow="wrap"] { container-type: inline-size; }
    [data-diff-type="split"][data-overflow="wrap"] [data-separator] { --side-width: 50cqi; }
    [data-code]:not([data-additions]) [data-gutter] [data-separator-wrapper] {
      grid-template-columns: 100% max(0px, calc(var(--side-width) - 100% - var(--whole-file-width)));
    }
    [data-gutter] [data-separator-content] { min-width: 0; }
    /* The native label retains the count the library supplied; its visible sibling is rendered
       by the application, with the same fade and marquee as every other clipped label. */
    [data-gutter] [data-unmodified-lines] { display: none; }
    [data-faded-label] { display: block; min-width: 0; width: 100%; }
    [data-faded-label] > div { overflow: hidden; white-space: nowrap; }
    /* The controls are told from the bar, and the one under the pointer from the other of a
       pair, by their fills alone. The wrapper behind them is the bar's colour, as the
       library's own (the code background) would show at any seam between them. */
    [data-separator-wrapper] { background-color: ${separator.bar}; }
    [data-separator] [data-expand-button] { border: 0; }
    [data-separator] [data-expand-button]:not([data-whole-file]) { background-color: ${separator.control}; }
    [data-separator] [data-expand-button]:not([data-whole-file], [aria-disabled="true"]):hover,
    [data-separator] [data-expand-button]:not([data-whole-file], [aria-disabled="true"])[data-focus-visible] {
      background-color: ${separator.controlActive};
      color: ${separator.onControlActive};
    }
    /* On the deeper fill the focus colour cannot be told from it, so the ring there is the glyph's
       colour, which also tells the focused control of a pair from the one under the pointer. */
    [data-separator] [data-expand-button]:not([data-whole-file], [aria-disabled="true"])[data-focus-visible] {
      outline-color: ${separator.onControlActive};
    }
    /* A control that is unavailable keeps its resting fill, which the focus colour is too near:
       its ring is the colour of its glyph. */
    [data-separator] [data-expand-button]:not([data-whole-file])[aria-disabled="true"][data-focus-visible] {
      outline-color: ${separator.text};
    }
    [data-separator] [data-whole-file] {
      position: sticky;
      inset-inline-end: 0;
      width: max-content;
      max-width: var(--whole-file-width);
      height: 100%;
      margin-inline-start: auto;
      display: flex;
      align-items: center;
      padding-inline: 1ch;
      color: var(--diffs-fg-number);
      cursor: pointer;
      user-select: none;
      white-space: nowrap;
      overflow: hidden;
    }
    [data-separator] [data-whole-file]:hover { text-decoration: underline; }
    /* A separator's height is counted in lines of code, so it keeps its proportion to them, in
       place of the fixed 32px the library gives every one: 1.4 lines for a bar with one control
       and 2 lines for one carrying the two controls of a run longer than one step, which the
       library squeezes into that same single bar. At the 20px line height those are the 28 and 40
       GitHub draws for the same two bars, which is where the proportions come from.

       A SHORTFALL THE USER HAS KEPT ON PURPOSE: the library halves a two-control bar between its
       controls (grid-template-rows: 50% 50%, under pointer: fine), so at 2 lines each of them is
       a 20px pointer target, under the 24px this project otherwise holds to — see
       docs/standards/ui-accessibility.md's "Pointer target size" section. The user chose GitHub's
       proportions over the floor, knowing GitHub's own arrows miss it the same way. Raising this
       multiplier to 2.4 is the fix if that is ever reconsidered; the one-control bar, the
       separator's text and Show whole file all clear 24 as they are.

       Both copies of the separator carry the rule — the gutter's, which shows the controls, and
       the code column's, where the library hides the wrapper — so the two grids keep their rows
       aligned; the wrapper is matched in both. */
    [data-separator="line-info-basic"] { height: calc(var(--diffs-line-height, 20px) * 1.4); }
    [data-separator="line-info-basic"]:has(> [data-separator-multi-button]) { height: calc(var(--diffs-line-height, 20px) * 2); }
    [data-expand-button][data-focus-visible],
    [data-separator-content][data-focus-visible] { outline: 2px solid var(--focus); outline-offset: -2px; }`;
}

/**
 * Options shared by every rendering. The library's own header is off (the viewer's title names the
 * file), and so is everything interactive it can add inside the code — line selection, hover
 * utilities — so the rendered code holds no control that keyboard access would have to reach, apart
 * from the separators of collapsed lines (`expansion.ts`). Whether long lines wrap is the caller's
 * choice (`overflowOption`), added to these. `disableErrorHandling` makes a failure throw to the
 * caller's error boundary instead of printing the library's English stack trace into the page.
 */
const BASE_OPTIONS = {
  theme: THEMES,
  disableFileHeader: true,
  disableErrorHandling: true,
  tokenizeMaxLineLength: RENDER_BUDGETS.tokenizeLineLength,
} as const;

/** The library's name for the wrap choice. Unwrapped, it scrolls long lines sideways in its own
 * elements inside its shadow root, which cannot take keyboard focus; wrapped, the one scrolling
 * element is the caller's focusable frame. */
const overflowOption = (wrap: boolean) => (wrap ? "wrap" : "scroll");

/**
 * The worker pool. Highlighting runs in workers so a large file cannot stall the window; when they
 * cannot start, the library highlights on the main thread instead, within the same budgets. The
 * library's own provider ends its pool whenever the last renderer using it unmounts, which would
 * restart the workers and reload every theme and grammar each time the viewer moved from code to
 * an image and back; so the pool is created once here and ended only by `endRendererPool`, a while
 * after the last viewer closes (`useRendererScope`).
 */
function rendererPool(): ReturnType<typeof getOrCreateWorkerPoolSingleton> {
  return getOrCreateWorkerPoolSingleton({
    poolOptions: { workerFactory: () => new DiffsWorker(), poolSize: 2 },
    highlighterOptions: { theme: THEMES, langs: [] },
  });
}

export function endRendererPool(): void {
  terminateWorkerPoolSingleton();
}

/** The grammar a Markdown fence's info word names, which is a file extension (`ts`, `sh`) as often
 * as a grammar's own name (`typescript`); without one, or one the library does not know, plain
 * text (a name it knows nothing of is told apart only by the grammar failing to load). */
function languageOfHint(hint: string): string {
  const word = hint.trim().toLowerCase();
  if (word === "") return "text";
  const byExtension = getFiletypeFromFileName(`code.${word}`);
  return byExtension === "text" ? word : byExtension;
}

/** Resolves the grammar for `name`, and the themes, before anything is rendered with them. One
 * that fails to load (a chunk that cannot be fetched, a grammar that does not compile under the
 * JavaScript regex engine) would otherwise leave the library waiting on a rejected promise with
 * nothing on screen; here it turns into plain text. */
function useLanguage(name: string, hint?: string): { lang: FileContents["lang"]; failed: boolean } | undefined {
  const detected = hint === undefined ? getFiletypeFromFileName(name) : languageOfHint(hint);
  const [result, setResult] = useState<{ for: string; lang: FileContents["lang"]; failed: boolean }>();
  useEffect(() => {
    let current = true;
    preloadHighlighter({ themes: [THEMES.light, THEMES.dark], langs: [detected] }).then(
      () => current && setResult({ for: detected, lang: detected, failed: false }),
      (error: unknown) => {
        console.warn(`Viewer: cannot highlight ${detected}, showing plain text`, error);
        if (current) setResult({ for: detected, lang: "text", failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [detected]);
  return result?.for === detected ? result : undefined;
}

/** The library's post-render callback, telling `onDrawn` each time code is in its DOM: the library
 * also reports a render of an empty frame while its worker pool starts, which does not count. Stable
 * for the life of the component, so it never changes the options object the library compares. */
function useDrawnCallback<Instance = unknown>(
  onDrawn: (() => void) | undefined,
  /** Also told of every drawing, with the library's instance. */
  onRender?: (node: HTMLElement, instance: Instance, phase: PostRenderPhase) => void,
): (node: HTMLElement, instance: Instance, phase: PostRenderPhase) => void {
  // The library can call back from its own effects within the same commit, which must already see these.
  const latest = useRenderLatest({ onDrawn, onRender });
  return useCallback((node, instance, phase) => {
    latest().onRender?.(node, instance, phase);
    // `[data-code]` is the library's markup for drawn code; a library upgrade is checked against it.
    if (phase !== "unmount" && (node.shadowRoot ?? node).querySelector("[data-code]")) latest().onDrawn?.();
  }, [latest]);
}

export interface FileRenderProps {
  /** The file's name, which picks the grammar. */
  name: string;
  text: string;
  theme: "light" | "dark";
  /** Whether long lines wrap. */
  wrap: boolean;
  /** The grammar by the info word of a Markdown fence, in place of the one `name` picks. */
  language?: string;
  /** Whether lines are numbered; they are unless this is false. */
  lineNumbers?: boolean;
  /** A line to mark as selected (1-based). */
  line?: number;
  /** Told whether the file is shown without highlighting because its grammar or a theme failed to
   * load; the caller passes a new callback for each file, so a second file in the same failing
   * language is reported too. */
  onPlainChange?: (plain: boolean) => void;
  /** Told once the library has put the file's code in its DOM, which can be seconds after it is
   * handed the text while the worker pool starts. */
  onDrawn?: () => void;
}

// Memoised, with every object handed to the library memoised too: the library compares its inputs
// by reference, and a new one re-parses and redraws the whole file, which at the budget's size
// holds the window for most of a second on any unrelated re-render above.
export const HighlightedFile = memo(function HighlightedFile({
  name,
  text,
  theme,
  wrap,
  language: hint,
  lineNumbers = true,
  line,
  onPlainChange,
  onDrawn,
}: FileRenderProps): React.ReactElement | null {
  const language = useLanguage(name, hint);
  const failed = language?.failed;
  useEffect(() => {
    if (failed !== undefined) onPlainChange?.(failed);
  }, [failed, onPlainChange]);
  // The library numbers the empty line after a final newline as a line of its own.
  const file = useMemo<FileContents | undefined>(() => {
    if (!language) return undefined;
    const contents = text.endsWith("\n") ? text.slice(0, -1) : text;
    return { name, contents, lang: language.lang, cacheKey: highlightCacheKey("file", name, language.lang, contents) };
  }, [name, text, language]);
  // Left uncontrolled without a line, so what the user selects themselves is theirs.
  const selection = useMemo(() => (line === undefined ? undefined : { start: line, end: line }), [line]);
  const onPostRender = useDrawnCallback(onDrawn);
  const options = useMemo(
    () => ({ ...BASE_OPTIONS, themeType: theme, overflow: overflowOption(wrap), disableLineNumbers: !lineNumbers, unsafeCSS: readingCss(theme) + (lineNumbers ? FLUSH_TOP_CSS + FILL_FRAME_CSS : ""), onPostRender }) as const,
    [theme, wrap, lineNumbers, onPostRender],
  );
  return (
    <WorkerPoolContext.Provider value={rendererPool()}>
      {file && <File file={file} options={options} selectedLines={selection} disableWorkerPool={file.lang === "text"} />}
    </WorkerPoolContext.Provider>
  );
});

/** One diff in the viewer's existing scroll frame. A second scrolling wrapper would
 * separate keyboard scrolling, edge fades and the find bar from the rendered rows. */
class DiffWindow extends Virtualizer {
  private complete = false;
  private unregister?: () => void;

  override connect(host: HTMLElement, instance: Parameters<Virtualizer["connect"]>[1]): () => void {
    const frame = host.closest<HTMLElement>("[data-viewer-diff-scroll]");
    if (!frame) throw new Error("Missing diff scroll frame");
    this.setup(frame, host);
    const showAll = () => {
      if (this.complete) return;
      this.complete = true;
      // Extend the existing range in place. Keep it whole for the rest of this view
      // so scrolling cannot detach a selection, a find match or a focused control.
      instance.onRender(true);
    };
    // A drag past the viewport or scrolling with selected text must not recycle its anchor.
    const preserveSelection = () => {
      if (this.complete) return;
      const selection = readSelection(frame);
      if (!selection) return;
      const top = frame.scrollTop;
      showAll();
      // WebKit can drop the selection and clamp the scroll offset while the library
      // replaces its spacer with rows, even though the selected nodes survive.
      restoreSelection(selection.ends, frame);
      frame.scrollTop = top;
    };
    frame.addEventListener("scroll", preserveSelection, { passive: true });
    const unregister = registerWindowedDiff(host, showAll);
    this.unregister = () => {
      frame.removeEventListener("scroll", preserveSelection);
      unregister();
    };
    return super.connect(host, instance);
  }

  override getWindowSpecs() {
    if (!this.complete) return super.getWindowSpecs();
    // The library centres its render range and trims at the start. Allow both sides
    // of a fully expanded unified diff, even when every line changed.
    const maxRows = 2 * RENDER_BUDGETS.diffLines;
    return { top: 0, bottom: 2 * maxRows * DEFAULT_VIRTUAL_FILE_METRICS.lineHeight };
  }

  override disconnect(host: HTMLElement): void {
    this.unregister?.();
    this.unregister = undefined;
    super.disconnect(host);
    this.cleanUp();
    this.complete = false;
  }
}

export interface DiffRenderProps {
  /** The file's name, which picks the grammar. */
  name: string;
  /** One change's unified patch, as `git` writes it. */
  patch: string;
  layout: DiffLayout;
  theme: "light" | "dark";
  /** Whether long lines wrap. */
  wrap: boolean;
  /** As `FileRenderProps.onDrawn`. */
  onDrawn?: () => void;
  /** Reads both sides' whole text, for expanding the lines the patch collapses; without it the
   * separators only say how many lines they hide. */
  loadBodies?: () => Promise<ChangeBodies>;
  /** What the separators say, in the app's language. */
  labels: SeparatorLabels;
  /** How many unmodified lines follow the last hunk, where the files' lengths settle it. */
  trailing?: number;
  /** Told how the expansion stands: reading the text, failed, or the change having moved on. */
  onExpansion?: (status: ExpansionStatus) => void;
}

/** A change rendered from its patch. Memoised for the same reason as `HighlightedFile`. */
export const RenderedDiff = memo(function RenderedDiff({
  name,
  patch,
  layout,
  theme,
  wrap,
  onDrawn,
  loadBodies,
  labels,
  trailing,
  onExpansion,
}: DiffRenderProps): React.ReactElement | null {
  const language = useLanguage(name);
  const lang = language?.lang;
  const cacheKey = useMemo(() => lang ? highlightCacheKey("diff", name, lang, patch) : undefined, [name, lang, patch]);
  const fileDiff = useMemo<FileDiffMetadata | undefined>(() => {
    if (!lang) return undefined;
    // Throws on a patch it cannot read, which the caller's boundary turns into the raw patch.
    const metadata = processFile(patch, { throwOnError: true, cacheKey });
    if (!metadata) throw new Error("The patch holds no file change");
    return { ...metadata, lang };
  }, [cacheKey, patch, lang]);
  // The React binding chooses its instance on mount. Remount for a different patch
  // so a complete DOM requested for the last change never carries into the next.
  // Short diffs fit in a few scroll windows and need no observers.
  const windowed = fileDiff !== undefined && fileDiff.unifiedLineCount > 500;
  const [viewport] = useState(() => new DiffWindow());
  // What the expansion has come to for this diff: the whole file shown, or no more offered.
  const [ended, setEnded] = useState<{ diff: FileDiffMetadata; how: "all" | "stopped" }>();
  const how = ended && ended.diff === fileDiff ? ended.how : undefined;
  // Called back with the latest props, so a new callback each render does not reset the expansion.
  // The library can ask for the labels while it draws within the same commit, which must already see these.
  const latest = useRenderLatest({ loadBodies, labels, trailing, onExpansion });
  const [drawnLabels, setDrawnLabels] = useState<ReturnType<typeof separatorLabels>>([]);
  const onLabels = useCallback((root: ShadowRoot) => {
    const next = separatorLabels(root);
    setDrawnLabels((previous) =>
      previous.length === next.length && previous.every((label, index) => label.target === next[index].target && label.text === next[index].text)
        ? previous
        : next,
    );
  }, []);
  // Also for a diff that cannot be expanded: its separators are worded in the app's language all the same.
  const expansion = useMemo(
    () =>
      fileDiff
        ? new Expansion({
          load: () => latest().loadBodies!(),
          labels: () => latest().labels,
          trailing: () => {
            const lines = latest().trailing;
            return lines === undefined ? undefined : { gap: fileDiff.hunks.length, lines };
          },
          report: (status) => latest().onExpansion?.(status),
          showAll: () => setEnded({ diff: fileDiff, how: "all" }),
          stop: () => setEnded({ diff: fileDiff, how: "stopped" }),
          onLabels,
        })
        : undefined,
    [fileDiff, latest, onLabels],
  );
  const expandable = loadBodies !== undefined;
  useEffect(() => () => expansion?.detach(), [expansion]);
  useEffect(() => expansion?.decorate(), [expansion, labels, trailing]);
  // A read of the change again that yields the same patch keeps this expansion, so a failure of the
  // earlier read is dropped by hand.
  useEffect(() => expansion?.forgetFailure(), [expansion, loadBodies]);
  const stopRowFade = useRef<() => void>(undefined);
  const onPostRender = useDrawnCallback<HunkExpander>(onDrawn, (node, instance, phase) => {
    stopRowFade.current?.();
    stopRowFade.current = undefined;
    if (phase === "unmount") {
      expansion?.detach();
      return;
    }
    expansion?.attach(node, instance);
    const scroller = node.closest<HTMLElement>("[data-viewer-diff-scroll]");
    const columns = diffRowColumns(node);
    if (scroller && columns.length) stopRowFade.current = watchScrollRowFade(scroller, node, columns, { fadesWhole: isSeparatorRow });
  });
  const options = useMemo(
    () =>
      ({
        ...BASE_OPTIONS,
        themeType: theme,
        overflow: overflowOption(wrap),
        diffStyle: layout,
        diffIndicators: "classic",
        hunkSeparators: "line-info-basic",
        lineDiffType: "word",
        unsafeCSS: diffCss(theme),
        expansionLineCount: EXPANSION_STEP,
        expandUnchanged: how === "all",
        loadDiffFiles: expansion && expandable && how !== "stopped" ? expansion.files : undefined,
        onPostRender,
      }) as const,
    [theme, layout, wrap, onPostRender, expansion, expandable, how],
  );
  return (
    <WorkerPoolContext.Provider value={rendererPool()}>
      <VirtualizerContext.Provider value={windowed ? viewport : undefined}>
        {/* While a worker starts, a zero-height host makes the virtualizer anchor the
            bottom edge and scroll to the end as soon as the first rows arrive. */}
        {fileDiff && (
          <FileDiff
            key={windowed ? cacheKey : undefined}
            style={windowed ? { minHeight: 1 } : undefined}
            fileDiff={fileDiff}
            options={options}
            disableWorkerPool={lang === "text"}
          />
        )}
      </VirtualizerContext.Provider>
      {drawnLabels.map(({ target, text }, index) => createPortal(
        <span data-faded-label><FadeOverflow dir="auto">{text}</FadeOverflow></span>,
        target,
        String(index),
      ))}
    </WorkerPoolContext.Provider>
  );
});
