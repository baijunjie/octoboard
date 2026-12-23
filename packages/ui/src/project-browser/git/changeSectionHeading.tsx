// What the Git mode's change list puts above a section's changes: the band itself, the control that
// folds the section away and unfolds it, and the key handling that reaches that control, which the
// collection the list is built on does not reach itself.
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, GitCommitVertical, Layers } from "lucide-react";
import React, { useRef } from "react";

import { IconToggle } from "../../components/controls/IconToggle";
import { ROW_ICON_BUTTON_CLASS, RowIconGroup } from "../../components/controls/RowControls";
import { handFocusOff } from "../../components/focus/handFocusOff";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { useCurrentLanguage, useT } from "../../i18n/react";
import { SECTION_LABELS, foldRows, holderOf, sectionKey, type ChangeNode, type ChangeSection } from "./changes";
import { focusedRowKey, focusRowBeforeFold } from "../focusRow";
import { BareButton, Button } from "../../primitives";

/** Every section heading is one line of this height, which, with the rows' (`ROW_HEIGHT`), is what
 * lets the list be virtualized. */
export const HEADING_HEIGHT = 30;
/** A section's heading uses the pane's control fill so it stays a step off the panel, with muted text above 4.5:1 on
 * both fills. `h-[30px]` is `HEADING_HEIGHT`.
 * `ChangeSectionHeading` lays out the band's folding button and any trailing view controls or mark. */
export const HEADING_CLASS = "flex h-[30px] groove-b bg-default text-xs font-medium text-app-muted";

/** What a section's heading says: the section's name and how many changes it holds, followed, when
 * given, by how many commits those changes come from. */
function SectionHeadingText({ section, count, commitCount, commitsCut }: { section: ChangeSection; count: number; commitCount?: number; commitsCut?: number }): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  // Some listed commits have no visible changes. Only the full set of rows represents the limit.
  const commits = commitCount !== undefined && commitCount === commitsCut ? `${commitCount.toLocaleString(language)}+` : commitCount;
  const label = t(SECTION_LABELS[section]);
  return (
    <>
      <FadeOverflow as="span" className="min-w-0" titleWhenClipped={label}>{label}</FadeOverflow>
      <span dir="ltr" className="shrink-0">
        {commits === undefined ? count.toLocaleString(language) : t("git.group.countWithCommits", { count, commits })}
      </span>
    </>
  );
}

/**
 * Keeps a heading's own control focused across a fold, which it holds after one from the keyboard,
 * and after the handoff in `ChangeSectionHeading` below has sent a row's focus there. react-aria answers
 * the row that held its focused key going away by moving focus to the nearest row the list has left,
 * and the user's place is the heading they just pressed rather than a row of another section. It
 * does that from an effect of the collection's, above this component's own, so the two renders it
 * takes have to be out of the way before the heading takes focus back.
 *
 * Only while focus is still inside the list, so a Tab or a press elsewhere in between stands, as
 * `focusRow` keeps the place the user went to.
 */
function keepHeadingFocus(band: HTMLButtonElement | null): void {
  const list = band?.closest<HTMLElement>("[role=treegrid]");
  if (!band || !list || document.activeElement !== band) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (document.activeElement !== band && list.contains(document.activeElement)) band.focus();
    }),
  );
}

/**
 * What a section's heading holds: a button filling the space before its controls, which folds the
 * section's rows away and unfolds them again (its key in `collapsed` is `sectionKey`), showing a
 * chevron, the section's name and its count (with the count of commits, while grouped by commit).
 *
 * The button covers the label and its free space rather than only the chevron, which settles three things at once:
 * a press anywhere before the trailing controls folds the section, the pointer target is the band itself rather
 * than a 14-pixel glyph (the "Pointer target size" section of `docs/standards/ui-accessibility.md`), and the
 * name assistive technology announces is the band's own text, so no label of its own has to repeat
 * the count beside the section's name (the same document's "Names, roles and states"). It is a react-aria
 * button rather than HeroUI's because HeroUI's brings a fill, a size and a padding of its own, where
 * this one has to be the band. It carries no tooltip, the band saying in text what a folder row's
 * icon needs one for; which state it is in reaches assistive technology through `aria-expanded` and
 * the eye through the chevron. The band answers a hover with nothing, where every row of the lists
 * tints: the chevron is the affordance here, and a fill over the heading's control fill is a
 * contrast pair nobody has measured. Measure it before adding one.
 *
 * It is no tab stop of its own, as a control inside a collection's row is none: the list is one tab
 * stop, and `moveAcrossSectionHeadings`, which finds it by the `data-section-heading` it carries,
 * is what reaches it from the keyboard. Nor may a press take focus — react-aria's collection
 * answers focus landing anywhere inside it that is not one of its rows by moving focus to its first
 * row, so a heading that took focus on a mouse press would scroll the list back to the top and
 * leave focus there. Only the running page shows that one: jsdom focuses nothing on a press of its
 * own.
 */
export function ChangeSectionHeading({
  section,
  count,
  collapsed,
  onCollapsedChange,
  topDivider,
  mark,
  byCommit,
  commitsCut,
  commits = [],
  scrollToRow,
}: {
  section: ChangeSection;
  count: number;
  /** The row keys folded away, the heading's own among them when the section is folded. */
  collapsed: ReadonlySet<string>;
  onCollapsedChange: (collapsed: ReadonlySet<string>) => void;
  /** The first heading shares the selector's divider; adjacent headings share the preceding band's. */
  topDivider: boolean;
  /** The mark of this section's failure to be listed or of its list being cut short, beside the
   * count, outside the button that folds the section: a control cannot sit inside one. */
  mark?: React.ReactNode;
  byCommit?: { value: boolean; onChange: (byCommit: boolean) => void };
  commitsCut?: number;
  /** The committed section's commit rows, while it is grouped by commit. */
  commits?: readonly ChangeNode[];
  /** With `commits`: scrolls `list` the least that brings the row of `key` into view as the list's
   * rows stand with `collapsed` folded away, whether or not the virtualizer has rendered it
   * (`scrollToChange`). */
  scrollToRow?: (list: HTMLElement, key: string, collapsed: ReadonlySet<string>) => void;
}): React.ReactElement {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const key = sectionKey(section);
  const isCollapsed = collapsed.has(key);
  const commitKeys = commits.map((commit) => commit.key);
  const toggle = () => {
    const next = new Set(collapsed);
    if (isCollapsed) next.delete(key);
    else {
      next.add(key);
      // Folding takes every row of the section away, and one of them may hold keyboard focus. It
      // goes to the heading, which stands whenever its rows do, and the ring follows how the press
      // came, this press being the trigger ("Focus" in
      // `docs/standards/ui-accessibility.md`). `handFocusOff` is given the band rather than the button itself,
      // whose tab index is -1, so that it reaches the button inside it.
      handFocusOff(button.current?.closest("[role=rowgroup]"), button.current?.closest<HTMLElement>("[role=row]"), false);
      keepHeadingFocus(button.current);
    }
    onCollapsedChange(next);
  };
  const band = (
    <BareButton
      ref={button}
      data-section-heading
      expanded={!isCollapsed}
      tabStop={false}
      focusOnPress={false}
      onPress={toggle}
      className={`flex h-full ${mark ? "after:absolute after:inset-0" : "w-full"} min-w-0 items-center gap-2 border-t border-transparent ${topDivider ? "groove-t" : ""} px-(--pane-inset) text-start outline-none ${mark ? "pe-0" : byCommit ? "pe-2" : ""} ui-keyboard-focus:ring-2 ui-keyboard-focus:ring-focus ui-keyboard-focus:ring-inset`}
    >
      {/* The chevron mirrors under right-to-left while it points along the text. */}
      {isCollapsed ? (
        <ChevronRight className="size-3.5 shrink-0 rtl:-scale-x-100" />
      ) : (
        <ChevronDown className="size-3.5 shrink-0" />
      )}
      {/* Grouped by commit, the count of changes is followed by the count of commits they come from,
          left out while no commit is listed (still loading, or failed) rather than reading as none. */}
      <SectionHeadingText section={section} count={count} commitCount={byCommit?.value && commitKeys.length > 0 ? commitKeys.length : undefined} commitsCut={commitsCut} />
    </BareButton>
  );
  if (!mark && !byCommit) return band;
  const hasOpenCommit = commitKeys.some((key) => !collapsed.has(key));
  const foldLabel = t(hasOpenCommit ? "git.commits.collapseAll" : "git.commits.expandAll");
  // A focused row that folds away with its commit hands focus to that commit's row, the nearest
  // row that stays, scrolled into view, as the tab row's Collapse all folders does with a folder.
  const foldCommits = () => {
    const list = button.current?.closest<HTMLElement>("[role=treegrid]") ?? null;
    const focused = hasOpenCommit ? focusedRowKey(list) : undefined;
    const stays = focused !== undefined ? holderOf(commits, focused) : undefined;
    const next = foldRows(collapsed, commitKeys, hasOpenCommit);
    if (stays !== undefined && list) focusRowBeforeFold(list, stays, scrollToRow && ((afterFold) => scrollToRow(list, stays, afterFold ? next : collapsed)));
    onCollapsedChange(next);
  };
  return (
    <div className="flex h-full w-full min-w-0 items-center pe-(--pane-inset)">
      {/* Extend the folding target across the empty space, with the mark above it as a separate control. */}
      <div className="relative flex h-full min-w-0 flex-1 items-center">
        {band}
        {mark && <div className="relative shrink-0">{mark}</div>}
      </div>
      <RowIconGroup>
        {byCommit?.value && (
          <Button
            tooltip={foldLabel}
            iconOnly size="xs" variant="ghost" className={ROW_ICON_BUTTON_CLASS}
            label={foldLabel} tabStop={false} data-section-heading-control=""
            disabled={commitKeys.length === 0} focusOnPress={false}
            onPress={foldCommits}
          >
            {hasOpenCommit ? <ChevronsDownUp className="size-4" /> : <ChevronsUpDown className="size-4" />}
          </Button>
        )}
        {byCommit && (
          <IconToggle inHeader label={t(byCommit.value ? "git.layout.allCommits" : "git.layout.byCommit")} isSelected={byCommit.value} onChange={byCommit.onChange}>
            {byCommit.value ? <GitCommitVertical className="size-4" /> : <Layers className="size-4" />}
          </IconToggle>
        )}
      </RowIconGroup>
    </div>
  );
}

/**
 * Up and Down across a section heading, and Right and Left between its band and its controls
 * (`moveAlongHeading`), for the capture phase of an element around a change list.
 *
 * A react-aria collection manages focus itself: the list is one tab stop, Up and Down walk its
 * rows, and a control inside a row is reached by the arrow key that runs along the row. A section
 * heading is no row of the collection, and none of that reaches it — in react-aria-components
 * 1.21.1 the keyboard delegate walks items alone, Tab inside the collection jumps to the last
 * tabbable element and leaves it, and focus landing inside the list anywhere but on a row is moved
 * to the list's first row (`ChangeList.test.tsx` pins the last of those). So the heading joins the
 * walk here: the rows and the headings between them are the stops of Up and Down, which is the same
 * model one step wider.
 *
 * This has to run above the rows, because a row answers Up and Down in a capture-phase handler of
 * its own. A move between two rows is left to the collection; only a step onto a heading, or off
 * one, is taken here. Where the next stop is outside what the virtualizer has rendered the key is
 * left to the collection too, which scrolls and renders as it moves, and the heading is then
 * reached by stepping back onto it. The collection moves from its own focused key, which a heading
 * taking focus never updates: for a heading this walk arrived at, that key is the row it last stood
 * on, which lies on the far side of the heading from where the walk is going, so the collection's
 * own move steps over the heading and lands on the stop beyond it; at the ends of the list it has
 * nowhere to go and does nothing. For a heading that holds focus because folding it took the
 * focused row away, the key is wherever react-aria moved it, and where that stop also lies outside
 * what the virtualizer has rendered — both at once, and rare twice over — the move is the
 * collection's to make.
 *
 * react-aria tracks the interaction modality from a capture-phase listener on the document, which
 * runs before this one, so what this focuses draws its ring without `setKeyboardModality`.
 */
function moveAcrossSectionHeadings(event: React.KeyboardEvent<HTMLElement>): void {
  const target = event.target as HTMLElement;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") return moveAlongHeading(event, target);
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const stop = target.closest<HTMLElement>("[role=row]");
  if (!stop) {
    // An empty net diff may still have commits to inspect; the collection has no item to focus.
    if (target.getAttribute("role") !== "treegrid") return;
    const heading = target.querySelector<HTMLElement>("[data-section-heading]");
    if (!heading) return;
    event.preventDefault();
    event.stopPropagation();
    heading.focus();
    return;
  }
  // Virtualizer recycles wrappers in DOM order; their original inline layout offsets still give
  // the collection order, including a sticky heading whose painted position follows scrolling.
  const layoutTop = (row: HTMLElement) => {
    let top = 0;
    for (let element: HTMLElement | null = row; element && element !== event.currentTarget; element = element.parentElement) {
      if (element.style.position === "absolute" || element.style.position === "sticky") top += parseFloat(element.style.top) || 0;
    }
    return top;
  };
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=row]")].sort((a, b) => layoutTop(a) - layoutTop(b));
  const from = stops.indexOf(stop);
  if (from === -1) return;
  const next = stops[from + (event.key === "ArrowDown" ? 1 : -1)];
  const heading = next?.querySelector<HTMLElement>("[data-section-heading]");
  if (!next || (heading === null && target.closest("[data-section-heading], [data-section-heading-control]") === null)) return;
  event.preventDefault();
  event.stopPropagation();
  (heading ?? next).focus();
  // The list's scroll padding includes the sticky heading and fade, so this lands clear of
  // both. jsdom implements no `scrollIntoView`, hence the call through `?.`.
  next.scrollIntoView?.({ block: "nearest" });
}

/**
 * Right through a heading's controls and Left back, as a control inside a collection's row is
 * reached along the row. Under a right-to-left reading direction the controls stand at the other
 * side, so the keys swap. Any other target, or a heading with no controls, is left to the collection,
 * which a row answers with its own
 * (a folder row's expansion, the walk to a control in the row).
 */
function moveAlongHeading(event: React.KeyboardEvent<HTMLElement>, target: HTMLElement): void {
  const row = target.closest<HTMLElement>("[role=row]");
  if (!row) return;
  const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
  const forward = event.key === (rtl ? "ArrowLeft" : "ArrowRight");
  const controls = [...row.querySelectorAll<HTMLElement>("[data-section-heading], [data-section-heading-control]:not([disabled])")];
  const index = controls.findIndex((control) => control === target || control.contains(target));
  if (index === -1) return;
  const destination = controls[index + (forward ? 1 : -1)];
  if (!destination) return;
  event.preventDefault();
  event.stopPropagation();
  destination.focus();
}

/** A change list, inside the key handling that makes its section headings stops of the Up and Down
 * walk (`moveAcrossSectionHeadings`). It lays nothing out (`display: contents`), so the list itself
 * stays the pane's flex item and the scroll container of its own rows. */
export function ChangeSectionHeadingStops({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="contents" onKeyDownCapture={moveAcrossSectionHeadings}>
      {children}
    </div>
  );
}
