import React, { useLayoutEffect, useMemo, useRef, useState } from "react";

import { PaneFailure } from "../components/alerts/PaneFailure";
import { raiseError } from "../components/alerts/raiseError";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { HandoffOnUnmount } from "../components/focus/HandoffOnUnmount";
import { PanelHeader } from "../components/panel/PanelHeader";
import { LoadingState } from "../components/panel/LoadingState";
import { FadedScroller, useFadeRegion } from "../components/scroll/scrollFade";
import { MAX_MESSAGE_IMAGES } from "../composer/attachments";
import { CodedError } from "../errors/codedError";
import { useT } from "../i18n/react";
import { Button } from "../primitives";
import type { QuestionSet, Session } from "../protocol";
import { PageFormContext, type PageFormState } from "../report/page/PageFormContext";
import { CheckboxesFieldView, RadioFieldView } from "../report/page/fields";
import { defaultValues, issuesOf, pageVisibility, questionFields, submissionOf, type FieldValue } from "../report/page/formModel";
import { useDaemon } from "../store";
import type { ViewedFile } from "../viewer/viewedFile";
import { noteAnswersSent } from "./answersSent";
import { QuestionAnswerField } from "./QuestionAnswerField";
import { QuestionImages } from "./QuestionImages";
import { carryWritten, setQuestionPhase, updateQuestionDraft, useQuestionDraft } from "./questionDrafts";
import { answerSegments, answersHeldBack, sentValues } from "./questionAnswers";
import { questionPages, type QuestionPage } from "./questionPages";
import { useQuestionSet } from "./useQuestionSet";

/** Shows a file in the window's file viewer, focus going back to `returnFocus`'s element as it closes. */
type ViewFile = (file: ViewedFile, returnFocus?: () => boolean) => void;

/** What a failed submit puts focus on in a field: its control. */
const CONTROLS = "input:not([type=hidden]), textarea, [contenteditable], button, [role=spinbutton]";

/** The column the body and the footer share, so a panel as wide as the window keeps a readable measure. */
const COLUMN_CLASS = "mx-auto flex w-full max-w-2xl flex-col";

/** The panel's root, which is where F6 and every handoff land: the card above 768 px and the floating stack's card at 768
 * px and below hold the same element. */
const ROOT_ATTRIBUTE = "data-questions-root";

/** Hands focus that goes with a move or a replacement to the panel's root, whose region it stays in. */
const focusRoot = () => document.querySelector<HTMLElement>(`[${ROOT_ATTRIBUTE}]`)?.focus({ preventScroll: true });

/**
 * The content of the Questions panel: the pending question set `setId` of `session`, one question to a page. While it
 * is being loaded (`useQuestionSet`) it shows the header only; a load that failed shows the shared failure card with Try
 * again. What it shows is keyed by the session and the set, so another session's set, or a replacing one, starts on its
 * own draft.
 *
 * It has a root of its own, outside that key, which is where F6 and every handoff land: focusable as a whole and taking
 * no key, never an option or a button, since a set can arrive while the user is typing a message.
 */
export function QuestionsPanel({ session, setId, onViewFile }: { session: Session; setId: string; onViewFile?: ViewFile }): React.ReactElement {
  return (
    <div {...{ [ROOT_ATTRIBUTE]: "" }} tabIndex={-1} data-region-landing="" className="flex min-h-0 min-w-0 flex-1 flex-col outline-none ui-keyboard-focus:ring-2 ui-keyboard-focus:ring-inset ui-keyboard-focus:ring-focus">
      <QuestionsLoaded key={`${session.id}:${setId}`} session={session} setId={setId} {...(onViewFile && { onViewFile })} />
    </div>
  );
}

function QuestionsLoaded({ session, setId, onViewFile }: { session: Session; setId: string; onViewFile?: ViewFile }): React.ReactElement {
  const t = useT();
  const loaded = useQuestionSet(session.id, setId);
  if (loaded.state === "loaded") return <QuestionsOf session={session} set={loaded.set} {...(onViewFile && { onViewFile })} />;
  if (loaded.state === "failed") {
    return (
      <>
        <PanelHeader title={t("panel.questions.name")} />
        <PaneFailure title={t("questions.loadFailed")} message={loaded.error} announce attempt={loaded.attempts} pending={loaded.retrying} onRetry={loaded.retry} />
      </>
    );
  }
  return (
    <>
      <StatusAnnouncer text={t("questions.loading")} />
      <PanelHeader title={t("panel.questions.name")} />
      <LoadingState label={t("questions.loading")} size="md" />
    </>
  );
}

function QuestionsOf({ session, set, onViewFile }: { session: Session; set: QuestionSet; onViewFile?: ViewFile }): React.ReactElement {
  const t = useT();
  const pages = useMemo(() => questionPages(set), [set]);
  if (pages.length === 0) {
    return (
      <>
        <PanelHeader title={t("panel.questions.name")} />
        <PaneFailure title={t("questions.loadFailed")} summary={t("questions.unreadable")} announce />
      </>
    );
  }
  return <Questions session={session} set={set} pages={pages} {...(onViewFile && { onViewFile })} />;
}

function Questions({ session, set, pages, onViewFile }: { session: Session; set: QuestionSet; pages: QuestionPage[]; onViewFile?: ViewFile }): React.ReactElement {
  const t = useT();
  const { request, store } = useDaemon();
  const draft = useQuestionDraft(store, set.id);
  const { content } = set;
  const values = useMemo(() => draft.values ?? defaultValues(content), [draft.values, content]);
  const index = Math.min(draft.index, pages.length - 1);
  const page = pages[index];
  const last = index === pages.length - 1;
  const questions = useMemo(() => questionFields(content), [content]);
  const isShown = useMemo(() => pageVisibility(content, values, questions), [content, values, questions]);
  // A written field is checked and sent as the text it sends, so an attachment alone answers it.
  const sent = useMemo(() => sentValues(content, values, draft.attachments), [content, values, draft.attachments]);
  const hold = answersHeldBack(content, values, draft.attachments, isShown);
  const heldBack = hold === "attaching" ? t("questions.attaching") : hold === "tooManyImages" ? t("composer.tooManyImages", { count: MAX_MESSAGE_IMAGES }) : undefined;
  // No error shows before the first press on Submit; from then on each question shows its own as its fields change.
  const [attempted, setAttempted] = useState(false);
  // `sending`: the request is out. `sent`: the daemon took the set, and the fields stay disabled until the session's record
  // arrives without it and the panel goes. Held with the draft, so a panel closed and opened mid-send comes back disabled.
  const { phase } = draft;
  const disabled = phase !== "editing";
  const issues = useMemo(() => (attempted ? issuesOf(content, sent, isShown) : new Map()), [attempted, content, sent, isShown]);
  const formRef = useRef<HTMLFormElement>(null);
  // Where focus goes once the question `index` is on screen: the control named, else the question's first. Read after
  // every commit, since the move is written to the draft store and lands in a commit of its own.
  const landing = useRef<{ index: number; name?: string }>(undefined);
  useLayoutEffect(() => {
    const root = formRef.current;
    if (!landing.current || root?.dataset.questionPage !== String(landing.current.index)) return;
    const { name } = landing.current;
    landing.current = undefined;
    const field = name === undefined ? root : [...root.querySelectorAll<HTMLElement>("[data-page-field]")].find((element) => element.dataset.pageField === name);
    // Once the commit is over: under StrictMode a question's effects are set up again after the commit's layout
    // effects, which would see focus already inside the question and hand it back to the panel's root.
    queueMicrotask(() => {
      if (root.isConnected) field?.querySelector<HTMLElement>(CONTROLS)?.focus();
    });
  });

  const goTo = (next: number, land?: { name?: string }) => {
    if (land) landing.current = { index: next, name: land.name };
    updateQuestionDraft(store, set.id, (held) => ({ ...held, index: next }));
    // A jump to the question already shown changes no draft, so the commit that shows its errors reads the landing.
    if (next === index) setAttempted(true);
  };

  const submit = () => {
    if (disabled || heldBack !== undefined) return;
    const wrong = issuesOf(content, sent, isShown);
    if (wrong.size > 0) {
      setAttempted(true);
      const first = wrong.keys().next().value as string;
      goTo(Math.max(0, pages.findIndex((candidate) => candidate.names.includes(first))), { name: first });
      return;
    }
    const { id } = set;
    setQuestionPhase(store, id, "sending");
    // Each shown written field that holds anything also goes as the segments of a composer message, which carry its
    // mentions and its attachments.
    const segments = answerSegments(content, values, draft.attachments, isShown);
    request({ type: "submit_question_set", question_set: set.id, data: submissionOf(content, sent, isShown), ...(segments && { segments }) }).then(
      () => {
        setQuestionPhase(store, id, "sent");
        noteAnswersSent();
      },
      (error: unknown) => {
        // The daemon has used the set up: the answers may be in the session, so the fields stay disabled until the panel goes.
        setQuestionPhase(store, id, error instanceof CodedError && error.code === "message_acceptance_unconfirmed" ? "sent" : "editing");
        raiseError(error, { title: t("questions.submitFailedTitle"), session: session.id });
      },
    );
  };

  const form: PageFormState = {
    values,
    setValue: (name: string, value: FieldValue) => {
      updateQuestionDraft(store, set.id, (held) => {
        const next = { ...(held.values ?? defaultValues(content)), [name]: value };
        const changed = pages.find((candidate) => candidate.choice.name === name);
        if (!changed) return { ...held, values: next };
        // One editor serves the note and the written answer: what was written moves to the one the new selection shows.
        const shown = pageVisibility(content, next, questions);
        const active = changed.answer && shown(changed.answer) ? changed.answer.name : changed.note && shown(changed.note) ? changed.note.name : undefined;
        return carryWritten(held, next, { note: changed.note?.name, answer: changed.answer?.name }, active);
      });
    },
    issues,
    // Every field is disabled outright while the set is being sent and after, whichever question shows, with nothing of the
    // locked look a submitted page has.
    locked: false,
    disabled,
    pending: phase === "sending",
    pressed: undefined,
    submitKeys: new Map(),
    submission: null,
    isShown,
    answerNames: questions.answers,
    press: () => {},
    checkPattern: () => {},
    fieldExtras: (name) => <QuestionImages images={pages.find((candidate) => candidate.choice.name === name)?.images ?? []} />,
  };
  const region = useFadeRegion({ label: t("panel.questions.name") });
  // The one editor of the question: the written answer while Other is chosen, else the note while a preset is.
  const editor = page.answer && isShown(page.answer) ? page.answer : page.note && isShown(page.note) ? page.note : undefined;
  const ChoiceView = page.choice.type === "radio" ? RadioFieldView : CheckboxesFieldView;

  return (
    <PageFormContext.Provider value={form}>
      <StatusAnnouncer text={phase === "sending" ? t("questions.submitting") : undefined} />
      <PanelHeader title={t("panel.questions.name")} growChildren>
        {pages.length > 1 && (
          <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-app-muted">
            {/* A position is a range written with `/`, which reads left to right whatever the interface direction is. The
                question moves only by the footer's Back and Next. */}
            <span dir="ltr" className="whitespace-nowrap">{t("questions.position", { index: index + 1, total: pages.length })}</span>
          </div>
        )}
      </PanelHeader>
      <React.Fragment key={index}>
        {/* First among what goes with the move, so focus inside the question left is still found; it names the question's
            own index, since the question that replaces it carries the attribute too. */}
        <HandoffOnUnmount from={`[data-question-page="${index}"]`} to={focusRoot} />
        <FadedScroller region={region} className="min-h-0 flex-1 px-(--pane-inset) pt-2 pb-3">
          <form ref={formRef} data-question-page={index} noValidate onSubmit={(event) => event.preventDefault()} className={`${COLUMN_CLASS} gap-6`}>
            <ChoiceView component={page.choice as never} />
            {editor && <QuestionAnswerField key={page.choice.name} component={editor} siblings={page.names.filter((name) => name !== editor.name && name !== page.choice.name)} session={session} setId={set.id} {...(onViewFile && { onViewFile })} />}
          </form>
        </FadedScroller>
      </React.Fragment>
      <div className="px-(--pane-inset) pt-2 pb-3">
        <div className={`${COLUMN_CLASS} flex-row! items-center justify-between gap-2`}>
          <div>
            {index > 0 && (
              <>
                <HandoffOnUnmount from="#questions-back" to={focusRoot} />
                <Button id="questions-back" variant="secondary" disabled={disabled} onPress={() => goTo(index - 1, {})}>{t("questions.back")}</Button>
              </>
            )}
          </div>
          {/* Two buttons of their own, so a second press meant for Next never lands on Submit. */}
          {last ? (
            <React.Fragment key="submit">
              <HandoffOnUnmount from="#questions-submit" to={focusRoot} />
              <Button id="questions-submit" variant="primary" pending={disabled} unavailable={heldBack} onPress={submit}>{t("questions.submit")}</Button>
            </React.Fragment>
          ) : (
            <React.Fragment key="next">
              <HandoffOnUnmount from="#questions-next" to={focusRoot} />
              <Button id="questions-next" variant="primary" disabled={disabled} onPress={() => goTo(index + 1, {})}>{t("questions.nextButton")}</Button>
            </React.Fragment>
          )}
        </div>
      </div>
    </PageFormContext.Provider>
  );
}
