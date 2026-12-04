import type React from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Ref, type RefObject } from "react";

import { type FocusVisibleProps, hasKeyboardFocus, ScrollShadow, scrollShadowAutoProps, scrollShadowClassName, scrollShadowStripStyle, type ScrollShadowVisibility, useFocusVisibleProps, useObjectRef, useScrollShadow } from "../../primitives";

/** The fade's size in pixels. A row scrolled to the list's edge has to stop this far short of it to
 * be clear of the fade, so whatever scrolls the list by hand keeps this margin too. */
export const FADE_SIZE = 24;

/** The mask of a sticky heading's surface-coloured exit overlay. It grows from the covered edge
 * only as the section pushes the heading above its pinned position, keeping pinned content clear. */
function stickyHeadingExitMask(displacement: number): string {
  const covered = Math.max(0, displacement);
  return covered === 0 ? "none" : `linear-gradient(to bottom, #000 ${covered}px, transparent ${covered + Math.min(covered, FADE_SIZE)}px)`;
}

/** One watch per scroller for all its pinned headings and strips, including headings the virtualizer
 * positions. The overlay fades their contents without fading their opaque surface or replacing any
 * descendant's own mask. A nested scroller owns its own headings. */
function useStickyExitFade(ref: RefObject<HTMLElement | null>, enabled = true): void {
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (!enabled || !scroller) return;
    let headings: HTMLElement[] = [];
    let frame: number | undefined;
    const nearestScroller = (heading: HTMLElement) => {
      for (let parent = heading.parentElement; parent; parent = parent.parentElement) {
        if (/^(auto|scroll|hidden|overlay)$/.test(getComputedStyle(parent).overflowY)) return parent;
      }
      return undefined;
    };
    const measure = () => {
      const top = scroller.getBoundingClientRect().top + scroller.clientTop;
      const placements = headings.map((heading) => {
        const box = heading.getBoundingClientRect();
        const offset = parseFloat(getComputedStyle(heading).top) || 0;
        const covered = Math.max(0, top + offset - box.top);
        return { heading, covered, height: Math.min(box.height, covered + Math.min(covered, FADE_SIZE)) };
      });
      for (const { heading, covered, height } of placements) {
        heading.style.setProperty("--sticky-exit-height", `${height}px`);
        heading.style.setProperty("--sticky-exit-mask", stickyHeadingExitMask(covered));
      }
    };
    const resize = new ResizeObserver(measure);
    const watch = () => {
      resize.disconnect();
      headings = Array.from(scroller.querySelectorAll<HTMLElement>("[data-sticky-heading]")).filter((heading) => nearestScroller(heading) === scroller);
      resize.observe(scroller);
      for (const heading of headings) {
        resize.observe(heading);
        if (heading.parentElement) resize.observe(heading.parentElement);
      }
      measure();
    };
    // A scroll's virtualizer can commit its new positions after the event's other listeners ran.
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; measure(); });
    };
    const mutation = new MutationObserver(watch);
    mutation.observe(scroller, { childList: true, subtree: true });
    scroller.addEventListener("scroll", schedule, { passive: true });
    watch();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      scroller.removeEventListener("scroll", schedule);
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const heading of headings) {
        heading.style.removeProperty("--sticky-exit-height");
        heading.style.removeProperty("--sticky-exit-mask");
      }
    };
  });
}

type Orientation = "vertical" | "horizontal";

/** The top scroll padding of a list with sticky headings `headingHeight` tall: what scrolls into view
 * stops clear of the heading and the fade below it. The controls inside the heading, pinned in view
 * already, are exempted from it by `useStickyHeadingFocus`. */
export function stickyScrollPaddingTop(headingHeight: number): number {
  return headingHeight + FADE_SIZE;
}

/** The scroll padding that keeps whatever the browser or react-aria scrolls into view (a control
 * that takes focus) clear of the fade rather than under it; it goes on the axis that fades. */
function scrollPadding(orientation: Orientation, endInset = 0): CSSProperties {
  return orientation === "horizontal"
    ? { scrollPaddingInlineStart: FADE_SIZE, scrollPaddingInlineEnd: FADE_SIZE + endInset }
    : { scrollPaddingBlock: FADE_SIZE };
}

/** What draws no fade: the scroll-driven mask and its animation, off. */
const NO_FADE: CSSProperties = { maskImage: "none", WebkitMaskImage: "none", animation: "none" };

/** Keep the mask composited while descendants animate, so WKWebView does not shift their rasterized
 * text and icons between pixel rows. The transform makes the scroller a containing block for
 * positioned descendants. Unmasked overlay fades need no such layer. */
const MASKED_FADE_CLASS = "transform-gpu";

/**
 * The scroll-driven fade, taken off while the scroller has nothing to scroll. A scroll timeline goes
 * inactive once its scroller stops overflowing, which should drop both fades to 0px, but Chromium and
 * WebKit both keep the animation at the progress it had last: content that shrinks to fit, or a box
 * that grows around it, while scrolled away from the start leaves the start edge faded with nothing
 * left to scroll it clear. Removing the animation drops that stale progress, and putting it back
 * once there is overflow again starts it fresh on the live timeline. Only the animation goes: the
 * mask stays, so the scroller remains the stacking context it is while it overflows.
 *
 * The overflow is the one HeroUI's watch reports, which also follows content that changes inside a
 * box of fixed size; until its first report nothing is taken off. That watch attaches once per
 * container ref, so `watchRef` is a new one for each element the caller's ref points at: given to
 * `useScrollShadow`, it moves the watch to a scroller React replaced in place (the viewer's document on
 * a new subject), which gets the animation back before paint until the watch reports on it.
 */
function useFadeAtRest(ref: RefObject<HTMLElement | null>, onVisibilityChange: ((visibility: ScrollShadowVisibility) => void) | undefined): {
  style: CSSProperties;
  onVisibilityChange: (visibility: ScrollShadowVisibility) => void;
  watchRef: RefObject<HTMLElement | null>;
} {
  const [atRest, setAtRest] = useState(false);
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (ref.current === element) return;
    setElement(ref.current);
    setAtRest(false);
  });
  const watchRef = useMemo(() => ({ current: element }), [element]);
  return {
    watchRef,
    style: atRest ? { animation: "none" } : {},
    onVisibilityChange: (visibility) => {
      setAtRest(visibility === "none");
      onVisibilityChange?.(visibility);
    },
  };
}

/** The room the scrollbars take at the box's end edges, measured: the scrollbar plus the end border,
 * since both the mask and the sticky overlays are placed from the border box's edge. An overlay
 * scrollbar (macOS by default) takes none, and leaves only the border. */
function scrollbarSizes(element: HTMLElement): { inline: number; block: number } {
  const css = getComputedStyle(element);
  const border = (...sides: string[]) => sides.reduce((sum, side) => sum + (parseFloat(css.getPropertyValue(`border-${side}-width`)) || 0), 0);
  return {
    inline: Math.max(0, element.offsetWidth - element.clientWidth - border("left")),
    block: Math.max(0, element.offsetHeight - element.clientHeight - border("top")),
  };
}

/**
 * The strips the fade's mask leaves undimmed for the scrollbars, sized to the scrollbars the scroller
 * really has. HeroUI reserves a fixed 10px strip (`--scroll-shadow-scrollbar-size`) along the edge
 * its scrollbar sits on, so where the scrollbar overlays the content and takes no room, that strip
 * of content and background stays at full strength while the rest of the edge fades. The vertical
 * fade's strip is the vertical scrollbar's width, the horizontal one's the horizontal scrollbar's
 * height.
 *
 * It also says whether a vertical fade can scroll sideways, for it to leave the horizontal scrollbar
 * undimmed too (see `[data-scrolls-sideways]` in `primitives/ScrollShadow.css`, whose bottom strip is
 * `--scroll-shadow-scrollbar-block-size`). Only a vertical fade needs that: the library's horizontal
 * one already reserves the strip along the bottom itself.
 *
 * It runs on every commit of the caller rather than once, with no dependencies, because what makes
 * a surface start or stop scrolling sideways often leaves nothing an observer would see: the same
 * `pre` takes a new file as one text node, and the word-wrap choice changes only a class. Re-running
 * is also what re-attaches the observer to a scroller React replaced in place, which the viewer's
 * document does on a new subject. A `ResizeObserver` covers the rest — a lazy render finishing, the
 * window resizing — and reads back the same answer when nothing moved, which React drops.
 */
function useScrollbarStrips(ref: RefObject<HTMLElement | null>, orientation: Orientation): {
  marker: { "data-scrolls-sideways"?: true };
  style: CSSProperties;
  /** The vertical scrollbar's measured width, for a caller that keeps its own overlays clear of it. */
  inline: number;
  sideways: boolean;
} {
  const [sideways, setSideways] = useState(false);
  const [inline, setInline] = useState(0);
  const [block, setBlock] = useState(0);
  // Before paint: the inline value replaces HeroUI's default, so a first frame at 0 would dim a classic scrollbar.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      setSideways(false);
      return;
    }
    const measure = () => {
      setSideways(orientation === "vertical" && element.scrollWidth > element.clientWidth);
      const sizes = scrollbarSizes(element);
      setInline(sizes.inline);
      setBlock(sizes.block);
    };
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    for (const child of element.children) resize.observe(child);
    measure();
    return () => resize.disconnect();
  });
  return {
    marker: sideways ? { "data-scrolls-sideways": true } : {},
    style: orientation === "vertical" ? scrollShadowStripStyle({ size: inline, blockSize: block }) : scrollShadowStripStyle({ size: block }),
    inline,
    sideways,
  };
}

function joinClasses(...names: (string | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

type RegionProps = FocusVisibleProps & {
  tabIndex?: 0;
  role?: "region";
  "aria-label"?: string;
  "aria-labelledby"?: string;
};

const RING = "ring-2 ring-focus";
const INSET_RING = "ring-2 ring-focus ring-inset";
const OVERLAY_RING = "after:pointer-events-none after:absolute after:inset-0 after:z-10 after:ring-2 after:ring-focus after:ring-inset";

export interface FadeRegion {
  /** The scroller overflows, so it is the focusable region `props` make it (always, with `always`). */
  overflows: boolean;
  /** The scroller has keyboard focus that should show a ring; the caller draws it on the element
   * around the scroller. */
  focused: boolean;
  /** The classes that draw the focus ring while `focused`, empty otherwise: `ring` around the element, `insetRing`
   * inside it for one that spans its container, `overlayRing` on the element's `::after` for one whose content would
   * cover a ring of its own (the element is then positioned). */
  ring: string;
  insetRing: string;
  overlayRing: string;
  props: RegionProps;
  className: string;
  onVisibilityChange?: (visibility: ScrollShadowVisibility) => void;
}

/**
 * Makes a faded scroller a focusable `region` the keyboard can scroll, for `FadedScroller` or
 * `useScrollFade` to take as their `region`. A scroller nothing else on the screen would scroll
 * needs it, or the fade at its edge says there is more where the keyboard cannot go.
 *
 * The caller draws the focus ring, on the element around the scroller and from `ring`, `insetRing` or `overlayRing`: the fade
 * is a mask that clips by the scroller's border box, so a ring on the scroller itself is cut off.
 * Which element that is differs at every site, and a scroller that spans the window needs the ring
 * inset, so it stays the caller's to place.
 *
 * By default the region exists only while the scroller overflows, since a tab stop that scrolls
 * nothing is one the user passes for no reason. `always` is for a region that is for more than
 * scrolling (the viewer's reading surfaces, where focus also carries Select All and copy).
 *
 * The name is the caller's `label`, copy from the catalog, or `labelledBy`, the id of an element
 * that already names it.
 */
export function useFadeRegion(
  { always = false, ...name }: ({ label: string } | { labelledBy: string | undefined }) & { always?: boolean },
): FadeRegion {
  const [overflows, setOverflows] = useState(false);
  const focus = useFocusVisibleProps();
  const active = always || overflows;
  const focused = active && hasKeyboardFocus(focus);
  return {
    overflows,
    focused,
    ring: focused ? RING : "",
    insetRing: focused ? INSET_RING : "",
    overlayRing: focused ? OVERLAY_RING : "",
    props: active
      ? {
        ...focus,
        tabIndex: 0,
        role: "region",
        ...("label" in name ? { "aria-label": name.label } : { "aria-labelledby": name.labelledBy }),
      }
      : {},
    className: active ? "outline-none" : "",
    // A region that is always there has no overflow to watch, so it asks the scroller for nothing.
    onVisibilityChange: always ? undefined : (visibility) => setOverflows(visibility !== "none"),
  };
}

type FadedScrollerProps = Omit<React.ComponentProps<typeof ScrollShadow>, "size" | "onVisibilityChange"> & {
  region?: FadeRegion;
  /** Sticky headings paint above overlay fades; a mask would dim every descendant regardless of z-index. The
   * top fade follows the first element marked `data-sticky-heading` (see `useStickyHeadingFocus`). */
  stickyHeadingHeight?: number;
  /** The surface the overlay fades fade into, with `stickyHeadingHeight`: the side panes' by default. */
  stickySurface?: StickySurface;
  /** Draws no fade, keeping the rest: the scroll padding, the overflow watch and the focusable region. For a scroller
   * with a control pinned at its end edge, which a mask would dim; the pinned control's own edge says there is more. */
  fade?: boolean;
  /** Room at the end edge that something pinned there takes, in pixels, added to the scroll padding there so that
   * focus scrolled into view stops clear of it as well as of the fade. */
  endInset?: number;
};

/**
 * A scroller with the project's fade at the edges it hides content behind: HeroUI's `ScrollShadow`
 * with the size and the matching scroll padding supplied, so no caller states either. Use it for
 * every scroller that may be a wrapper around its content; `useScrollFade` is for one that has to
 * be the element itself.
 *
 * It sets no overflow of its own beyond the vertical (or horizontal) one the fade's classes carry,
 * so a surface that scrolls the other axis too asks for it in `className`. What the fade and a
 * `region` set is applied after the caller's own props, so neither can be written over from a site.
 * While the scroller overflows sideways it carries `data-scrolls-sideways`, which keeps the
 * horizontal scrollbar clear of the mask (`primitives/ScrollShadow.css`).
 *
 * A list with sticky headings (the sidebar's, the Settings agent strip, the Settings groups') passes `stickyHeadingHeight`
 * and uses overlays instead: its headings paint at z-3 above the z-2 fades, and the top fade and
 * scroll padding start below the heading. The top fade follows the first element marked `data-sticky-heading`: at the
 * scroller's edge while that one still sits further down, below it once it is pinned. The wrapper
 * supplies their shared stacking context; the measured gutter keeps the scrollbar uncovered.
 */
export function FadedScroller({ orientation = "vertical", region, style, className, ref: forwarded, stickyHeadingHeight, stickySurface, fade = true, endInset, ...props }: FadedScrollerProps): React.ReactElement {
  const ref = useObjectRef(forwarded);
  useStickyExitFade(ref, fade && orientation === "vertical" && stickyHeadingHeight !== undefined);
  const strips = useScrollbarStrips(ref, orientation);
  const rest = useFadeAtRest(ref, undefined);
  const [visibility, setVisibility] = useState<ScrollShadowVisibility>("none");
  // The fade follows one axis, but keyboard access must cover either axis of a two-way scroller.
  useEffect(() => {
    region?.onVisibilityChange?.(visibility === "none" && strips.sideways ? "right" : visibility);
  }, [region?.onVisibilityChange, visibility, strips.sideways]);
  const [topOffset, setTopOffset] = useState(stickyHeadingHeight ?? 0);
  // Like `useScrollbarStrips`, it re-runs on every commit, to pick up children React replaced.
  useEffect(() => {
    const element = ref.current;
    if (stickyHeadingHeight === undefined || !element) return;
    const place = () => {
      const sticky = element.querySelector("[data-sticky-heading]");
      const gap = sticky ? sticky.getBoundingClientRect().top - element.getBoundingClientRect().top : 0;
      setTopOffset(Math.min(stickyHeadingHeight, Math.max(0, stickyHeadingHeight - gap)));
    };
    // The heading's place moves with a resize or a re-wrap as well as with scrolling, so what the content
    // is made of is watched too.
    const resize = new ResizeObserver(place);
    resize.observe(element);
    for (const child of element.children) resize.observe(child);
    element.addEventListener("scroll", place, { passive: true });
    place();
    return () => {
      resize.disconnect();
      element.removeEventListener("scroll", place);
    };
  });
  const scroller = (
    <ScrollShadow
      orientation={orientation}
      size={FADE_SIZE}
      {...props}
      {...strips.marker}
      ref={ref}
      onVisibilityChange={(value) => {
        setVisibility(value);
        rest.onVisibilityChange(value);
      }}
      {...region?.props}
      style={{ ...scrollPadding(orientation, endInset), ...(fade ? {} : NO_FADE), ...style, ...strips.style, ...rest.style, ...(stickyHeadingHeight === undefined ? {} : {
        maskImage: "none", WebkitMaskImage: "none", animation: "none",
        scrollPaddingTop: stickyScrollPaddingTop(stickyHeadingHeight),
      }) }}
      className={joinClasses(fade && stickyHeadingHeight === undefined ? MASKED_FADE_CLASS : undefined, className, region?.className)}
    />
  );
  if (stickyHeadingHeight === undefined) return scroller;
  return <StickyFadeFrame visibility={visibility} gutter={strips.inline} topOffset={topOffset} surface={stickySurface}>{scroller}</StickyFadeFrame>;
}

type StickySurface = "sidebar" | "overlay";

/** Whole class names, for Tailwind to find: the fades' start colour is the surface the list sits on. */
const FADE_FROM: Record<StickySurface, string> = { sidebar: "from-panel-sidebar", overlay: "from-overlay" };

function StickyFadeFrame({ children, visibility, gutter, topOffset, bottomGutter = 0, surface = "sidebar" }: {
  children: React.ReactNode;
  visibility: ScrollShadowVisibility;
  gutter: number;
  topOffset: number;
  bottomGutter?: number;
  surface?: StickySurface;
}): React.ReactElement {
  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col">
      {children}
      {(visibility === "top" || visibility === "both") && (
        // Cover the heading's side gutters too: shadows can extend beyond its inset background.
        <div aria-hidden="true" className={`pointer-events-none absolute top-0 start-0 z-2 bg-linear-to-b ${FADE_FROM[surface]} from-[length:var(--sticky-fade-offset)] to-transparent`}
          style={{ "--sticky-fade-offset": `${topOffset}px`, height: topOffset + FADE_SIZE, insetInlineEnd: gutter } as CSSProperties} />
      )}
      {(visibility === "bottom" || visibility === "both") && (
        <div aria-hidden="true" className={`pointer-events-none absolute bottom-0 start-0 z-2 bg-linear-to-t ${FADE_FROM[surface]} to-transparent`}
          style={{ bottom: bottomGutter, height: FADE_SIZE, insetInlineEnd: gutter }} />
      )}
    </div>
  );
}

/** A scroller with sticky section headings or one pinned row, virtualized or not, that has to be the
 * element itself: native scrolling and its collection role stay on the element, while fades paint in
 * a shared stacking context below the pinned element. Unlike `FadedScroller` its top fade does not follow
 * `data-sticky-heading`: the top fade sits at the fixed `stickyHeadingHeight`, so a caller whose
 * pinned element can be absent passes 0 then. */
export function useStickyScrollFade({ ref: forwarded, className, stickyHeadingHeight, stickySurface }: {
  ref?: Ref<HTMLDivElement>;
  className: string;
  stickyHeadingHeight: number;
  /** The surface the overlay fades fade into: the side panes' by default. */
  stickySurface?: StickySurface;
}): {
  props: { ref: RefObject<HTMLDivElement | null>; className: string; style: CSSProperties };
  wrap: (children: React.ReactNode) => React.ReactElement;
} {
  const ref = useObjectRef(forwarded);
  useStickyExitFade(ref);
  const [visibility, setVisibility] = useState<ScrollShadowVisibility>("none");
  const [gutter, setGutter] = useState(0);
  const [bottomGutter, setBottomGutter] = useState(0);
  useScrollShadow({ ref, orientation: "vertical", onVisibilityChange: setVisibility });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const sizes = scrollbarSizes(element);
      setGutter(sizes.inline);
      setBottomGutter(sizes.block);
    };
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    measure();
    return () => resize.disconnect();
  });
  return {
    props: { ref, className, style: { ...scrollPadding("vertical"), scrollPaddingTop: stickyScrollPaddingTop(stickyHeadingHeight) } },
    wrap: (children) => <StickyFadeFrame visibility={visibility} gutter={gutter} topOffset={stickyHeadingHeight} bottomGutter={bottomGutter} surface={stickySurface}>{children}</StickyFadeFrame>,
  };
}

/**
 * The same fade on a scroll container that is not a `ScrollShadow` itself, for a scroller that has
 * to be the element. Three reasons make it so, and a site has one of them:
 *
 * - It is virtualized: a list inside react-aria's `Virtualizer` must stay the scroll container of
 *   its own rows, so a wrapper around it would not be the one that scrolls.
 * - It carries its own role, name and key handling (a tree, a list box, a reading surface), which a
 *   wrapper cannot take over.
 * - Its ancestor animates away: the fade's animation never finishes, and an exit transition waits
 *   on the animations of its own element, so the fade goes on the scrolling list inside a popover,
 *   never on the popover.
 *
 * The scroll shadow's mask comes from its classes, so this applies those to the element itself. Where
 * `animation-timeline: scroll()` is supported the fade is pure CSS, switched on by the automatic mode that
 * `scrollShadowAutoProps` sets; `useScrollShadow` is called for the engines without scroll timelines (an
 * older WKWebView, say), whose `data-*` attributes the fade follows there, and in every engine for the
 * overflow that takes the animation off at rest (`useFadeAtRest`).
 *
 * The element is a `div` unless the type parameter says otherwise (a `pre` of preformatted text).
 *
 * The caller's own `style`, `className` and `ref` go in here and come back in the one `props`
 * object to spread on the element, so none of them can be lost beside it. The caller also spells out
 * its overflow in `className`, never leaving it to the fade's `overflow-y`: the class is a
 * single-class rule in the same cascade layer as the library's own, so which wins would depend on the
 * order of the library's imports (`.list-box { overflow: clip }`), and a surface that scrolls
 * sideways too (unwrapped code, a wide table, a tree of long paths) asks for that axis there, since
 * only one edge fades. The fade keeps that sideways scrollbar clear of the mask all the same, from
 * the `data-scrolls-sideways` this sets while the element overflows that way.
 */
export function useScrollFade<T extends HTMLElement = HTMLDivElement>({
  orientation = "vertical",
  region,
  ref: forwarded,
  fade = true,
  style,
  className,
}: {
  orientation?: Orientation;
  region?: FadeRegion;
  /** Let the content paint its own fade, keeping native scrolling and scroll padding. */
  fade?: boolean;
  ref?: Ref<T>;
  style?: CSSProperties;
  className?: string;
} = {}): {
  ref: RefObject<T | null>;
  className: string;
  style: CSSProperties;
  "data-scrolls-sideways"?: true;
} & Omit<ReturnType<typeof scrollShadowAutoProps>, "style"> &
  RegionProps {
  const ref = useObjectRef(forwarded);
  return { ...useFadeProps(ref as RefObject<HTMLElement | null>, { orientation, region, fade, style, className }), ref };
}

/** What `useScrollFade` puts on its element, the element's ref aside: the classes, the style and the attributes. */
function useFadeProps(
  ref: RefObject<HTMLElement | null>,
  { orientation, region, fade, style, className }: { orientation: Orientation; region?: FadeRegion; fade: boolean; style?: CSSProperties; className?: string },
): { className: string; style: CSSProperties; "data-scrolls-sideways"?: true } & Omit<ReturnType<typeof scrollShadowAutoProps>, "style"> & RegionProps {
  const rest = useFadeAtRest(ref, region?.onVisibilityChange);
  useScrollShadow({ ref: rest.watchRef, orientation, onVisibilityChange: rest.onVisibilityChange });
  const strips = useScrollbarStrips(ref, orientation);
  const { style: autoStyle, ...autoAttributes } = scrollShadowAutoProps(FADE_SIZE);
  return {
    ...region?.props,
    ...strips.marker,
    className: joinClasses(scrollShadowClassName(orientation), fade ? MASKED_FADE_CLASS : undefined, className, region?.className),
    style: { ...autoStyle, ...scrollPadding(orientation), ...style, ...strips.style, ...rest.style, ...(fade ? {} : NO_FADE) } as CSSProperties,
    ...autoAttributes,
  };
}

/** A style property as the element's `style.setProperty` takes it: a custom property as it is, any other from React's
 * camel case (`WebkitMaskImage` to `-webkit-mask-image`); a number is pixels, as every one the fade sets is. */
function cssProperty(name: string, value: unknown): [string, string] {
  const property = name.startsWith("--") ? name : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  return [property, typeof value === "number" ? `${value}px` : String(value)];
}

/**
 * The same fade on a scroll container a library renders and owns, such as CodeMirror's `.cm-scroller`, which no
 * props can reach: what `useScrollFade` would have the caller spread is set on the element directly, after every
 * commit, and only where it changed, so nothing the fade already set is taken off and put back, which would restart
 * its animation. What the library itself writes on the element is left alone, and what this set is taken off again
 * when the element changes or the caller unmounts.
 *
 * `element` is the scroller once the library has made it, as state (`null` before), so the watch and the
 * measurements attach to it on the commit it arrives on. The caller spells out the overflow in `className`, as
 * with `useScrollFade`. A library that scrolls its own scroller by script ignores the scroll padding that keeps what
 * is scrolled to clear of the fade, so the caller gives it the same margins, `FADE_SIZE` at each edge, through the
 * library's own API.
 */
export function useForeignScrollFade(element: HTMLElement | null, { orientation = "vertical", className }: { orientation?: Orientation; className?: string } = {}): void {
  const ref = useMemo(() => ({ current: element }), [element]);
  const props = useFadeProps(ref, { orientation, fade: true, className });
  const applied = useRef<Applied | null>(null);
  useLayoutEffect(() => {
    if (applied.current?.element !== element) {
      undo(applied.current);
      applied.current = element ? { element, classes: new Set(), style: new Map(), attributes: new Map() } : null;
    }
    const target = applied.current;
    if (!target) return;
    const { className: classes, style, ...attributes } = props;
    const nextClasses = new Set(classes.split(/\s+/).filter(Boolean));
    for (const name of target.classes) if (!nextClasses.has(name)) target.element.classList.remove(name);
    for (const name of nextClasses) if (!target.classes.has(name)) target.element.classList.add(name);
    target.classes = nextClasses;
    const nextStyle = new Map(Object.entries(style).map(([name, value]) => cssProperty(name, value)));
    for (const name of target.style.keys()) if (!nextStyle.has(name)) target.element.style.removeProperty(name);
    for (const [name, value] of nextStyle) if (target.style.get(name) !== value) target.element.style.setProperty(name, value);
    target.style = nextStyle;
    const nextAttributes = new Map(Object.entries(attributes).filter(([, value]) => value !== undefined && value !== false).map(([name, value]): [string, string] => [name, value === true ? "true" : String(value)]));
    for (const name of target.attributes.keys()) if (!nextAttributes.has(name)) target.element.removeAttribute(name);
    for (const [name, value] of nextAttributes) if (target.attributes.get(name) !== value) target.element.setAttribute(name, value);
    target.attributes = nextAttributes;
  });
  // Undone and forgotten, so a run again on the same element (StrictMode's) applies the fade afresh.
  useEffect(() => {
    const current = applied;
    return () => {
      undo(current.current);
      current.current = null;
    };
  }, []);
}

/** What `useForeignScrollFade` has set on an element, to change only what differs and take it all off again. */
type Applied = { element: HTMLElement; classes: Set<string>; style: Map<string, string>; attributes: Map<string, string> };

function undo(applied: Applied | null): void {
  if (!applied) return;
  for (const name of applied.classes) applied.element.classList.remove(name);
  for (const name of applied.style.keys()) applied.element.style.removeProperty(name);
  for (const name of applied.attributes.keys()) applied.element.removeAttribute(name);
}
