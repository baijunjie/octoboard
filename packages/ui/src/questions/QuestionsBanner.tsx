import React, { useId, useMemo } from "react";

import { defaultValues } from "../forms/formModel";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useT } from "../i18n/react";
import { Button } from "../primitives";
import type { Session } from "../protocol";
import { useDaemon } from "../store";
import { TerminalNoticeBar } from "../terminal/TerminalNoticeBar";
import { useQuestionDraft } from "./questionDrafts";
import { sentValues } from "./questionAnswers";
import { questionPages, visibleQuestions } from "./questionPages";
import { useQuestionSet } from "./useQuestionSet";

/** How many questions of the set `setId` are shown now, by the conditions the answers entered so far set (one whose
 * condition is not met is skipped by the card); `undefined` while the set is not loaded. */
function useShownQuestionCount(sessionId: string, setId: string): number | undefined {
  const loaded = useQuestionSet(sessionId, setId);
  const { store } = useDaemon();
  const draft = useQuestionDraft(store, setId);
  const set = loaded.state === "loaded" ? loaded.set : undefined;
  return useMemo(() => {
    if (!set) return undefined;
    const { content } = set;
    const pages = questionPages(set);
    if (pages.length === 0) return undefined;
    return visibleQuestions(content, pages, sentValues(content, draft.values ?? defaultValues(content), draft.attachments)).shown.length;
  }, [set, draft.values, draft.attachments]);
}

/**
 * The banner a collapsed Questions card (`QuestionsCard`) is left as, in the terminal's top slot (`TerminalNoticeBar`,
 * where the standing notices' banner is): how many questions wait for an answer, and the one button that expands the
 * card again, the drafts being kept. Its controls take no focus on a press, as everything over the terminal does; the
 * caller makes it a stop of the F6 cycle, hands focus back to the terminal when it goes, and lands focus in the card
 * when the button expands it (`onShow`): a deliberate expand goes where the user is working, unlike a card that
 * arrives. Its sentence is hidden from assistive technology, which hears the questions arrive from
 * `QuestionsAnnouncer`, and describes the button, so that a screen reader that reaches the button hears it.
 *
 * It loads the set itself (`useQuestionSet`), for the count, which the card does while it is expanded.
 */
export function QuestionsBanner({ session, setId, onShow }: { session: Session; setId: string; onShow: () => void }): React.ReactElement {
  const t = useT();
  const count = useShownQuestionCount(session.id, setId);
  const sentence = count === undefined ? t("panel.questions.name") : t("questions.banner", { count });
  const sentenceId = useId();
  return (
    <TerminalNoticeBar
      compact
      sentence={<FadeOverflow as="span" titleWhenClipped={sentence} className="min-w-0 flex-1">{sentence}</FadeOverflow>}
      controls={(
        <>
          <span id={sentenceId} hidden>{sentence}</span>
          <Button size="xs" variant="primary" describedBy={sentenceId} focusOnPress={false} onPress={onShow}>
            {t("questions.banner.show")}
          </Button>
        </>
      )}
    />
  );
}
