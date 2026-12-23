import { ChevronUp } from "lucide-react";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import { HandoffOnUnmount } from "../components/focus/HandoffOnUnmount";
import { PanelFlash } from "../components/panel/PanelFlash";
import { PanelFrameProvider } from "../components/panel/PanelHeader";
import { ResizeSeparator } from "../components/panel/ResizeSeparator";
import { useT } from "../i18n/react";
import { PANEL_CARD_CLASS } from "../layout/paneOverlay";
import type { Session } from "../protocol";
import type { ViewedFile } from "../viewer/viewedFile";
import { COMPOSER_SELECTOR, useComposerInUse } from "./composerCover";
import { QuestionsPanel } from "./QuestionsPanel";

const noop = () => {};

/** The card's id, which the handoff on its going names. */
export const QUESTIONS_CARD_ID = "questions-card";

/**
 * The Questions card: the questions of the selected session's pending set, one to a page (`QuestionsPanel`, which has the
 * header), in the panels' card look, floating over the top of the conversation view's terminal, over its older output,
 * with the floating card inset and the stack gap beside a docked panel. The caller hands it to the terminal
 * (`TerminalPane`'s `questionsCard`), which draws it first in its top notice slot, `--peek-gap` below the terminal's
 * top like the panel cards. The card fits the shown question unless the user sets a height. Either way it can cover the
 * terminal's input and the composer, leaving room for any bars below the card and a gap at the bottom, where the resize
 * grip is. While the user is in the composer (`useComposerInUse`), the automatic height stops above it, so that they do
 * not type out of sight. The terminal's input has no such exception by the user's decision: it stays covered while it has
 * focus, and collapsing the card uncovers it.
 *
 * The header's Close collapses the card into the terminal's banner (`QuestionsBanner`), which expands it again; the set
 * is not dismissed, and the drafts are kept. The card is the F6 region `questions`, as the banner is while it stands in
 * its place, and where F6 lands in it is the panel's own root (`QuestionsPanel`). It takes no focus as it arrives, since
 * the user may be typing; a card that goes while holding focus (collapsed, answered, withdrawn) hands it to the terminal.
 */
export function QuestionsCard({
  area,
  session,
  setId,
  besideDockedPanel = false,
  onCollapse,
  focusTerminal,
  onViewFile,
  flash,
}: {
  /** The conversation area includes the composer below the terminal. */
  area: React.RefObject<HTMLElement | null>;
  /** The selected session and the id of its pending set, which the card shows. */
  session: Session;
  setId: string;
  /** The adjacent docked card shares the panel stack's gap with this one. */
  besideDockedPanel?: boolean;
  onCollapse: () => void;
  focusTerminal: () => void;
  /** Shows a file in the window's file viewer (an attachment of a written answer opens there). */
  onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void;
  /** Set while the card announces itself (`PanelFlash`); a new value plays it again. */
  flash?: number;
}): React.ReactElement {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const dragStart = useRef<number | undefined>(undefined);
  const [manual, setManual] = useState<{ setId: string; height: number }>();
  const height = manual?.setId === setId ? manual.height : undefined;
  const composerInUse = useComposerInUse();
  // All zero until measured. `aboveComposer` is the maximum that leaves the composer clear.
  const [size, setSize] = useState({ value: 0, min: 0, max: 0, aboveComposer: 0, available: 0 });
  const measure = () => {
    const card = ref.current;
    const slot = card?.parentElement;
    const bounds = area.current;
    if (!card || !slot || !bounds) return;
    const rect = card.getBoundingClientRect();
    const value = Math.round(rect.height);
    const style = getComputedStyle(card);
    const min = Math.ceil(parseFloat(style.minHeight) || 0);
    const bars = slot.getBoundingClientRect().height - rect.height;
    const box = bounds.getBoundingClientRect();
    const available = box.bottom - rect.top;
    const bottomGap = parseFloat(style.getPropertyValue("--questions-bottom-gap")) || rect.top - box.top;
    const maxWithin = (room: number) => Math.max(min, Math.floor(room - bars - bottomGap));
    const max = maxWithin(available);
    const composer = bounds.querySelector(COMPOSER_SELECTOR);
    const aboveComposer = composer ? maxWithin(composer.getBoundingClientRect().top - rect.top) : max;
    setSize((old) => old.value === value && old.min === min && old.max === max && old.aboveComposer === aboveComposer && old.available === available
      ? old
      : { value, min, max, aboveComposer, available });
  };
  // Before the first paint, which would otherwise show a long question past the maximum height.
  useLayoutEffect(measure);
  // Again after paint: the area ref belongs to an ancestor, and is not attached yet in the layout effects of a card that
  // mounts together with it.
  useEffect(() => {
    measure();
    const card = ref.current;
    const slot = card?.parentElement;
    const bounds = area.current;
    if (!card || !slot || !bounds || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    observer.observe(slot);
    observer.observe(bounds);
    const composer = bounds.querySelector(COMPOSER_SELECTOR);
    if (composer) observer.observe(composer);
    return () => observer.disconnect();
  });
  const clamp = (next: number) => Math.min(size.max, Math.max(size.min, next));
  const displayed = height === undefined ? undefined : clamp(height);
  const maxHeight = displayed === undefined && composerInUse ? size.aboveComposer : size.max;
  // Move the hit target up at the window edge. The visible grip stays in the gap below the card.
  const room = Math.max(0, size.available - (displayed ?? size.value));
  const gripCenter = `min(calc(var(--panel-stack-gap) / 2), ${Math.max(2, room - 2)}px)`;
  const overhang = `min(${room}px, calc(12px + ${gripCenter}))`;
  return (
    <>
      {/* First among what goes away with the card, so focus inside it is still found. */}
      <HandoffOnUnmount from={`#${QUESTIONS_CARD_ID}`} to={focusTerminal} />
      {/* The card's keyboard ring is lit by the root's own mark (`data-focus-visible` on `data-questions-root`), not by
          `has-ui-keyboard-focus:`, which would light it whenever a control inside the card has keyboard focus. */}
      <section
        ref={ref}
        id={QUESTIONS_CARD_ID}
        style={{ height: displayed, maxHeight: maxHeight || undefined }}
        data-region="questions"
        role="region"
        aria-label={t("panel.questions.name")}
        className={`control-fills pointer-events-auto relative ms-(--peek-gap) flex min-h-[calc(var(--pane-header-height-floating)+8rem)] min-w-0 flex-col self-stretch rounded-xl [--questions-bottom-gap:var(--panel-stack-gap)] max-tablet:[--questions-bottom-gap:var(--peek-gap)] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-2 after:ring-inset after:ring-focus after:opacity-0 has-[[data-questions-root][data-focus-visible]]:after:opacity-100 ${besideDockedPanel ? "me-(--panel-stack-gap)" : "me-(--peek-gap)"}`}
      >
        <div className={`flex min-h-0 flex-auto flex-col ${PANEL_CARD_CLASS}`}>
          <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: noop, onClose: onCollapse, closeLabel: t("questions.collapse"), CloseIcon: ChevronUp }}>
            <QuestionsPanel session={session} setId={setId} {...(onViewFile && { onViewFile })} />
          </PanelFrameProvider>
        </div>
        <ResizeSeparator
          orientation="horizontal"
          value={size.value}
          min={size.min}
          max={size.max}
          label={t("panel.questions.name")}
          grow={1}
          appearance="grip"
          tooltip={t("pane.resize")}
          onChange={(next, options) => {
            // In the narrow inset the grip's centre would otherwise travel past the last pointer pixel.
            if (options?.commit === false && dragStart.current === undefined) dragStart.current = size.value;
            const atBottom = dragStart.current !== undefined && next > dragStart.current && size.max - next <= 3;
            setManual({ setId, height: atBottom ? size.max : clamp(next) });
          }}
          onCommit={() => { dragStart.current = undefined; }}
          onReset={() => setManual(undefined)}
          style={{ bottom: `calc(-1 * ${overhang})`, "--grip-offset": `calc(12px + ${gripCenter} - ${overhang})` } as React.CSSProperties}
          className="absolute inset-x-0 h-[24px] z-10 [&>div]:translate-y-(--grip-offset) [@media(hover:none)]:[&>div]:opacity-100"
        />
        {flash !== undefined && <PanelFlash key={flash} />}
      </section>
    </>
  );
}
