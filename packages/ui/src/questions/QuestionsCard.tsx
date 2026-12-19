import { ChevronUp } from "lucide-react";
import React from "react";

import { HandoffOnUnmount } from "../components/focus/HandoffOnUnmount";
import { PanelFlash } from "../components/panel/PanelFlash";
import { PanelFrameProvider } from "../components/panel/PanelHeader";
import { useT } from "../i18n/react";
import { PANEL_CARD_CLASS } from "../layout/paneOverlay";
import type { Session } from "../protocol";
import type { ViewedFile } from "../viewer/viewedFile";
import { QuestionsPanel } from "./QuestionsPanel";

const noop = () => {};

/** The card's id, which the handoff on its going names. */
export const QUESTIONS_CARD_ID = "questions-card";

/**
 * The Questions card: the questions of the selected session's pending set, one to a page (`QuestionsPanel`, which has the
 * header), in the panels' card look, floating over the top of the conversation view's terminal, over its older output,
 * `--peek-gap` in from its edges. It is not a panel of the right pane's stack. The caller hands it to the terminal
 * (`TerminalPane`'s `questionsCard`), which draws it first in its top notice slot, `--peek-gap` below the terminal's
 * top like the panel cards, with the slot's bars stacked below it, so the newest output and the message composer stay
 * in view and usable; it does not resize the terminal. Its height follows the page shown, the slot being capped at 60%
 * of the terminal's box; the card shrinks first, past which the page scrolls inside it with the header and the footer
 * fixed, down to a few lines of the page (the page's `min-h-18`, with the header and the footer's 3.5rem in the card's
 * `min-h`, which a card that clips its content cannot get from the content): in a window too short for that the card is
 * taller than the cap.
 *
 * The header's Close collapses the card into the terminal's banner (`QuestionsBanner`), which expands it again; the set
 * is not dismissed, and the drafts are kept. The card is the F6 region `questions`, as the banner is while it stands in
 * its place, and where F6 lands in it is the panel's own root (`QuestionsPanel`). It takes no focus as it arrives, since
 * the user may be typing; a card that goes while holding focus (collapsed, answered, withdrawn) hands it to the terminal.
 */
export function QuestionsCard({
  session,
  setId,
  onCollapse,
  focusTerminal,
  onViewFile,
  flash,
}: {
  /** The selected session and the id of its pending set, which the card shows. */
  session: Session;
  setId: string;
  onCollapse: () => void;
  focusTerminal: () => void;
  /** Shows a file in the window's file viewer (an attachment of a written answer opens there). */
  onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void;
  /** Set while the card announces itself (`PanelFlash`); a new value plays it again. */
  flash?: number;
}): React.ReactElement {
  const t = useT();
  return (
    <>
      {/* First among what goes away with the card, so focus inside it is still found. */}
      <HandoffOnUnmount from={`#${QUESTIONS_CARD_ID}`} to={focusTerminal} />
      {/* The card's keyboard ring is lit by the root's own mark (`data-focus-visible` on `data-questions-root`), not by
          `has-ui-keyboard-focus:`, which would light it whenever a control inside the card has keyboard focus. */}
      <section
        id={QUESTIONS_CARD_ID}
        data-region="questions"
        role="region"
        aria-label={t("panel.questions.name")}
        className={`control-fills pointer-events-auto relative flex min-h-[calc(var(--pane-header-height-floating)+8rem)] w-[calc(100%-2*var(--peek-gap))] min-w-0 flex-col ${PANEL_CARD_CLASS} after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-2 after:ring-inset after:ring-focus after:opacity-0 has-[[data-questions-root][data-focus-visible]]:after:opacity-100`}
      >
        <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: noop, onClose: onCollapse, closeLabel: t("questions.collapse"), CloseIcon: ChevronUp }}>
          <QuestionsPanel session={session} setId={setId} {...(onViewFile && { onViewFile })} />
        </PanelFrameProvider>
        {flash !== undefined && <PanelFlash key={flash} />}
      </section>
    </>
  );
}
