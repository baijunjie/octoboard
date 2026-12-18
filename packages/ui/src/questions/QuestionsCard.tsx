import React, { useLayoutEffect, useRef } from "react";

import { HandoffOnUnmount } from "../components/focus/HandoffOnUnmount";
import { focusLanding, focusLandingWithoutText } from "../components/focus/regionFocus";
import { PanelFlash } from "../components/panel/PanelFlash";
import { PanelFrameProvider } from "../components/panel/PanelHeader";
import { useT } from "../i18n/react";
import { interactionIsTouch, ringForAutomaticFocus } from "../input/lastInput";
import { PANEL_CONTENT_CARD_CLASS } from "../layout/paneOverlay";
import type { Session } from "../protocol";
import { backdropStyle, coverStyle, MAXIMIZED_LAYER_CLASS, useAreaBox } from "../panels/areaCover";
import { panelId, panelRegion } from "../panels/stackState";
import type { ViewedFile } from "../viewer/viewedFile";
import { QuestionsPanel } from "./QuestionsPanel";

const noop = () => {};

/**
 * The Questions panel's card, at every width: the card of a kind that is only ever shown maximized, over the conversation
 * view's area of the selected session, drawn as a maximized panel's card is (`panels/areaCover.ts`) over a backdrop
 * that hides the whole area, with the panels' card look. It has Close and no Maximize, and draws the set's questions
 * one to a page (`QuestionsPanel`, which has the header). The area is made inert beneath it (`App.tsx`).
 *
 * It is drawn here, beside the area, and not in the right pane's stack: the floating group's pane is fixed and hidden
 * while it is not revealed, and the same card must stay mounted as the group docks and floats. At 768 px and below the
 * pane floats one panel at a time, which opens above this card.
 *
 * The card is the region `panel-questions` and where F6 lands in it is the panel's own root (`QuestionsPanel`). It takes
 * focus as it mounts only from what it covers, the conversation view's area, which turns inert in the same commit; focus
 * anywhere else stays. A card that goes while holding focus hands it to the conversation view.
 */
export function QuestionsCard({
  shown,
  session,
  setId,
  area,
  columnShown,
  onClose,
  focusTerminal,
  onViewFile,
  flash,
  focusRequest,
}: {
  /** Whether the card is shown. It is mounted while it is not: React removes what a parent drops before it updates the
   * siblings ahead of it, so a card dropped by `App` would hand its focus on while the area beneath is still inert. */
  shown: boolean;
  /** The selected session and the id of its pending set, which the card shows. */
  session: Session | undefined;
  setId: string | undefined;
  /** The conversation view's area, which the card covers. */
  area: React.RefObject<HTMLElement | null>;
  /** A docked column of panels lies beside the area, so the card keeps the card gap to it. */
  columnShown: boolean;
  onClose: () => void;
  focusTerminal: () => void;
  /** Shows a file in the window's file viewer (an attachment of a written answer opens there). */
  onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void;
  /** Set while the card announces itself (`PanelFlash`); a new value plays it again. */
  flash?: number;
  /** A new value asks the card to take focus once it is on screen, for a press that closed the panel holding it (`usePaneLayout`). */
  focusRequest?: number;
}): React.ReactElement | null {
  const t = useT();
  const box = useAreaBox(area, shown);
  const cardRef = useRef<HTMLElement>(null);
  const measured = box !== undefined;
  const landedRequest = useRef<number>(undefined);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    if (focusRequest !== undefined && landedRequest.current !== focusRequest) {
      landedRequest.current = focusRequest;
      ringForAutomaticFocus();
      (interactionIsTouch() ? focusLandingWithoutText : focusLanding)(card);
      return;
    }
    const held = document.activeElement;
    if (held && area.current?.contains(held)) (interactionIsTouch() ? focusLandingWithoutText : focusLanding)(card);
  }, [measured, area, focusRequest]);
  if (!shown || !box) return null;
  return (
    <>
      {/* First among what goes away with the card, so focus inside it is still found. */}
      <HandoffOnUnmount from={`#${panelId("questions")}`} to={focusTerminal} />
      <div aria-hidden="true" className={`${MAXIMIZED_LAYER_CLASS} bg-panel`} style={backdropStyle(box)} />
      <section
        ref={cardRef}
        id={panelId("questions")}
        data-panel-card
        data-panel-maximized=""
        data-region={panelRegion("questions")}
        role="region"
        aria-label={t("panel.questions.name")}
        style={coverStyle(box, columnShown)}
        className={`control-fills pointer-events-auto flex min-w-0 flex-col ${PANEL_CONTENT_CARD_CLASS} ${MAXIMIZED_LAYER_CLASS}`}
      >
        <PanelFrameProvider value={{ canMaximize: false, maximized: true, onToggleMaximized: noop, onClose }}>
          {session && setId !== undefined && <QuestionsPanel session={session} setId={setId} {...(onViewFile && { onViewFile })} />}
        </PanelFrameProvider>
        {flash !== undefined && <PanelFlash key={flash} />}
      </section>
    </>
  );
}
