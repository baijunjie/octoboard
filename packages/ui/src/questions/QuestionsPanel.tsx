import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { PaneFailure } from "../components/alerts/PaneFailure";
import { raiseError } from "../components/alerts/raiseError";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { HandoffOnUnmount } from "../components/focus/HandoffOnUnmount";
import { PanelHeader } from "../components/panel/PanelHeader";
import { LoadingState } from "../components/panel/LoadingState";
import { InlineMarkdown } from "../components/text/TextMarkdown";
import { appendDraftLine } from "../composer/composerDrafts";
import { CodedError } from "../errors/codedError";
import { CheckboxesFieldView, FieldView, RadioFieldView, textValue, type ChoiceHeading } from "../forms/fields";
import { pageVisibility, patternTargets, questionFields, submissionOf, type FieldValue, type FormValues, type PatternFinding } from "../forms/formModel";
import { PageFormContext, usePageForm, type PageFormState } from "../forms/PageFormContext";
import { checkPattern } from "../forms/patternCheck";
import { useT } from "../i18n/react";
import { Button, useFocusVisibleProps } from "../primitives";
import type { Component, PageContent, QuestionSet, Session } from "../protocol";
import { useDaemon } from "../store";
import { quotedText } from "../terminal/quotedText";
import { DescriptionDocument } from "../viewer/markdown/DescriptionDocument";
import { SelectablePage } from "../viewer/SelectablePage";
import type { ViewedFile } from "../viewer/viewedFile";
import { noteAnswersSent } from "./answersSent";
import { QuestionAnswerField } from "./QuestionAnswerField";
import { QuestionImages } from "./QuestionImages";
import { carryWritten, setQuestionPhase, updateQuestionDraft, useQuestionDraft } from "./questionDrafts";
import { answerIssues, answerSegments, answersHeldBack, sentValues } from "./questionAnswers";
import { nearestShown, questionDefaults, questionPages, visibleQuestions, type QuestionChoice, type QuestionPage } from "./questionPages";
import { useQuestionSet } from "./useQuestionSet";

/** Shows a file in the window's file viewer, focus going back to `returnFocus`'s element as it closes. */
type ViewFile = (file: ViewedFile, returnFocus?: () => boolean) => void;

/** What a failed submit puts focus on in a field: its control. */
const CONTROLS = "input:not([type=hidden]), textarea, [contenteditable], button, [role=spinbutton]";

/** The column the body and the footer share, so a panel as wide as the window keeps a readable measure. */
const COLUMN_CLASS = "mx-auto flex w-full max-w-2xl flex-col";

/** The panel's root, which is where F6 and every handoff land: the root of `QuestionsCard`. */
const ROOT_ATTRIBUTE = "data-questions-root";

/** Hands focus that goes with a move or a replacement to the panel's root, whose region it stays in. */
const focusRoot = () => document.querySelector<HTMLElement>(`[${ROOT_ATTRIBUTE}]`)?.focus({ preventScroll: true });

/**
 * The content of the Questions card: the pending question set `setId` of `session`, one question to a page. While it
 * is being loaded (`useQuestionSet`) it shows the header only; a load that failed shows the shared failure card with Try
 * again. What it shows is keyed by the session and the set, so another session's set, or a replacing one, starts on its
 * own draft.
 *
 * It has a root of its own, outside that key, which is where F6 and every handoff land: focusable as a whole and taking
 * no key, never an option or a button, since a set can arrive while the user is typing a message. Its keyboard ring is
 * drawn by the card around it (`QuestionsCard`), over the header, which would cover a ring on the root.
 */
export function QuestionsPanel({ session, setId, onViewFile }: { session: Session; setId: string; onViewFile?: ViewFile }): React.ReactElement {
  const focusVisible = useFocusVisibleProps();
  return (
    <div {...focusVisible} {...{ [ROOT_ATTRIBUTE]: "" }} tabIndex={-1} data-region-landing="" className="flex min-h-0 min-w-0 flex-auto flex-col outline-none">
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
      <div className="py-10">
        <LoadingState label={t("questions.loading")} size="md" />
      </div>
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
  const values = useMemo(() => draft.values ?? questionDefaults(content), [draft.values, content]);
  const questions = useMemo(() => questionFields(content), [content]);
  // A written field is sent as the text it sends, so an attachment alone answers it, and a condition reads that text,
  // as the daemon does, not the editor's with the markers its chips stand at.
  const sent = useMemo(() => sentValues(content, values, draft.attachments), [content, values, draft.attachments]);
  const visible = useMemo(() => visibleQuestions(content, pages, sent, questions), [content, pages, sent, questions]);
  const { isShown } = visible;
  // The questions shown, by their place among all the set's: one whose condition is not met is skipped by Back and Next
  // and left out of the position, which follows the answers.
  const shownPages = visible.shown;
  const index = nearestShown(shownPages, Math.min(draft.index, pages.length - 1));
  const page = pages[index];
  const place = shownPages.indexOf(index);
  const last = place === shownPages.length - 1;
  const choices = useMemo(() => pages.flatMap((candidate) => candidate.fields.filter((field): field is QuestionChoice => field.kind === "choice")), [pages]);
  const hold = answersHeldBack(content, values, draft.attachments, isShown);
  const heldBack = hold === "attaching" ? t("questions.attaching") : undefined;
  // No error shows before the first press on Submit; from then on each question shows its own as its fields change.
  const [attempted, setAttempted] = useState(false);
  // `sending`: the request is out. `sent`: the daemon took the set, and the fields stay disabled until the session's record
  // arrives without it and the panel goes. Held with the draft, so a panel closed and opened mid-send comes back disabled.
  const { phase } = draft;
  const { findings, checking, checkField, checkAll } = usePatternFindings(content, values, isShown);
  const disabled = phase !== "editing" || checking;
  const issues = useMemo(() => {
    const found = answerIssues(content, values, draft.attachments, isShown, findings);
    // Until a press on Submit has failed, only what leaving a field turned up is shown.
    return attempted ? found : new Map([...found].filter(([, issue]) => issue.kind === "pattern" || issue.kind === "patternUnchecked"));
  }, [attempted, content, values, draft.attachments, isShown, findings]);
  const pageId = `${useId()}-${index}`;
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
    checkAll(send);
  };

  // Sends the answers, or shows the first question with a field that is wrong, `tests` holding what testing the text
  // fields' patterns came to.
  const send = (tests: ReadonlyMap<string, PatternFinding>) => {
    const wrong = answerIssues(content, values, draft.attachments, isShown, tests);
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
        const next = { ...(held.values ?? questionDefaults(content)), [name]: value };
        const changed = choices.find((candidate) => candidate.choice.name === name);
        if (!changed) return { ...held, values: next };
        // One editor serves the note and the written answer: what was written moves to the one the new selection shows.
        const shown = pageVisibility(content, sentValues(content, next, held.attachments), questions);
        const active = changed.answer && shown(changed.answer) ? changed.answer.name : changed.note && shown(changed.note) ? changed.note.name : undefined;
        return carryWritten(held, next, { note: changed.note?.name, answer: changed.answer?.name }, active);
      });
    },
    issues,
    // Every field is disabled outright while the set is being sent and after, whichever question shows, with nothing of the
    // locked look a submitted page has.
    locked: false,
    disabled,
    submission: null,
    isShown,
    answerNames: questions.answers,
    checkPattern: checkField,
    renderDescription: (text) => <DescriptionDocument text={text} />,
  };
  const lastEditor = useRef<HTMLElement | null>(null);
  const localQuote = () => {
    const root = formRef.current;
    if (!root || disabled) return undefined;
    const last = lastEditor.current;
    const field = last && root.contains(last) ? last : root.querySelector<HTMLElement>("[data-question-editor]");
    const name = field?.dataset.pageField;
    if (!field || !name) return undefined;
    return (selection: string) => {
      const quote = quotedText(selection);
      if (quote) form.setValue(name, appendDraftLine(textValue(values[name]), quote));
      field.querySelector<HTMLElement>("[contenteditable]")?.focus();
    };
  };

  return (
    <PageFormContext.Provider value={form}>
      <StatusAnnouncer text={phase === "sending" ? t("questions.submitting") : undefined} />
      <PanelHeader title={t("panel.questions.name")} growChildren>
        {shownPages.length > 1 && (
          <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-app-muted">
            {/* A position is a range written with `/`, which reads left to right whatever the interface direction is. The
                question moves only by the footer's Back and Next. */}
            <span dir="ltr" className="whitespace-nowrap">{t("questions.position", { index: place + 1, total: shownPages.length })}</span>
          </div>
        )}
      </PanelHeader>
      <React.Fragment key={index}>
        <HandoffOnUnmount from={`[id="${pageId}"]`} to={focusRoot} />
        <SelectablePage id={pageId} label={t("panel.questions.name")} localQuote={localQuote} className="min-h-18 flex-auto">
          <form ref={formRef} data-question-page={index} onFocusCapture={(event) => {
            const editor = event.target.closest<HTMLElement>("[data-question-editor]");
            if (editor) lastEditor.current = editor;
          }} noValidate onSubmit={(event) => event.preventDefault()} className={`${COLUMN_CLASS} gap-6`}>
            <QuestionPageBody page={page} session={session} setId={set.id} {...(onViewFile && { onViewFile })} />
          </form>
        </SelectablePage>
      </React.Fragment>
      <div className="px-(--pane-inset) pt-2 pb-3">
        <div className={`${COLUMN_CLASS} flex-row! items-center justify-between gap-2 [&_button]:relative [&_button]:z-20`}>
          <div>
            {place > 0 && (
              <>
                <HandoffOnUnmount from="#questions-back" to={focusRoot} />
                <Button id="questions-back" variant="secondary" disabled={disabled} onPress={() => goTo(shownPages[place - 1], {})}>{t("questions.back")}</Button>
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
              <Button id="questions-next" variant="primary" disabled={disabled} onPress={() => goTo(shownPages[place + 1], {})}>{t("questions.nextButton")}</Button>
            </React.Fragment>
          )}
        </div>
      </div>
    </PageFormContext.Provider>
  );
}

/** What a question's page shows: its question as the page's heading, a general question's title or a short question's
 * choice, with the question's description one step quieter under it and its images, then its fields. A short question's
 * choice draws neither its label nor its description, which the heading and the description above stand for and name
 * and describe it by. */
function QuestionPageBody({ page, session, setId, onViewFile }: { page: QuestionPage; session: Session; setId: string; onViewFile?: ViewFile }): React.ReactElement {
  const { isShown } = usePageForm();
  const headingId = useId();
  const descriptionId = useId();
  const short = page.title === undefined ? page.fields.find((field): field is QuestionChoice => field.kind === "choice") : undefined;
  const title = page.title ?? short?.choice.label;
  const description = page.description ?? short?.choice.description;
  const heading = short && { labelledBy: headingId, ...(description !== undefined && { describedBy: descriptionId }) };
  return (
    <>
      <div className="flex flex-col gap-2">
        <h3 id={headingId} className="text-lg font-semibold align-match-parent [overflow-wrap:anywhere]" dir="auto">{title !== undefined && <InlineMarkdown text={title} links />}</h3>
        {/* One step quieter than the heading, as an image's caption is. */}
        {description !== undefined && <div className="text-sm [overflow-wrap:anywhere]"><DescriptionDocument id={descriptionId} muted text={description} /></div>}
        <QuestionImages images={page.images} />
      </div>
      {page.fields.map((field) =>
        field.kind === "choice" ? (
          <ChoiceField key={field.choice.name} field={field} {...(field === short && heading && { heading })} session={session} setId={setId} {...(onViewFile && { onViewFile })} />
        ) : field.input.type === "textarea" ? (
          isShown(field.input) && <QuestionAnswerField key={field.input.name} component={field.input} session={session} setId={setId} {...(onViewFile && { onViewFile })} />
        ) : (
          <FieldView key={field.input.name} component={field.input} />
        ),
      )}
    </>
  );
}

/** What testing each text field's `pattern` came to, for the value it held when the user left it (`checkField`) or
 * pressed Submit (`checkAll`, which hands the findings on once every shown field is tested), and whether a press on
 * Submit waits for the tests, which disables the form as a submission out does. */
function usePatternFindings(content: PageContent, values: FormValues, isShown: (component: Component) => boolean): {
  findings: ReadonlyMap<string, PatternFinding>;
  checking: boolean;
  checkField: (name: string) => void;
  checkAll: (then: (findings: ReadonlyMap<string, PatternFinding>) => void) => void;
} {
  const [findings, setFindings] = useState<ReadonlyMap<string, PatternFinding>>(new Map());
  const [checking, setChecking] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const checkField = (name: string) => {
    const target = patternTargets(content, values, isShown).get(name);
    if (target === undefined) return;
    void checkPattern(target.pattern, target.text).then((result) => {
      if (alive.current) setFindings((held) => new Map(held).set(name, { value: target.text, result }));
    });
  };
  const checkAll = (then: (findings: ReadonlyMap<string, PatternFinding>) => void) => {
    const targets = patternTargets(content, values, isShown);
    if (targets.size === 0) {
      then(findings);
      return;
    }
    setChecking(true);
    void Promise.all([...targets].map(async ([name, { pattern, text }]): Promise<[string, PatternFinding]> => [name, { value: text, result: await checkPattern(pattern, text) }])).then((tested) => {
      if (!alive.current) return;
      const tests = new Map([...findings, ...tested]);
      setFindings(tests);
      setChecking(false);
      then(tests);
    });
  };
  return { findings, checking, checkField, checkAll };
}

/** A decision among a question's fields: its choice, and under it the one editor of its note and its written answer: the
 * written answer while Other is chosen, else the note while a preset is. */
function ChoiceField({ field, heading, session, setId, onViewFile }: { field: QuestionChoice; heading?: ChoiceHeading; session: Session; setId: string; onViewFile?: ViewFile }): React.ReactElement | null {
  const { isShown } = usePageForm();
  const { choice, note, answer } = field;
  if (!isShown(choice)) return null;
  const editor = answer && isShown(answer) ? answer : note && isShown(note) ? note : undefined;
  const siblings = [note?.name, answer?.name].filter((name): name is string => name !== undefined && name !== editor?.name);
  return (
    <>
      {choice.type === "radio" ? <RadioFieldView component={choice} {...(heading && { heading })} /> : <CheckboxesFieldView component={choice} {...(heading && { heading })} />}
      {editor && <QuestionAnswerField key={choice.name} component={editor} siblings={siblings} decision session={session} setId={setId} {...(onViewFile && { onViewFile })} />}
    </>
  );
}
