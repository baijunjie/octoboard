import React, { useEffect, useId, useRef } from "react";

import { InlineMarkdown } from "../components/text/TextMarkdown";
import { INACTIVE_VEIL_CLASS } from "../components/status/inactiveVeil";
import { FieldErrorMessage } from "../components/form/FieldErrorMessage";
import { editorHeightOfRows } from "../composer/composerHeight";
import { RichTextInput, type RichTextInputHandle } from "../composer/RichTextInput";
import { linesWithoutInlineMarks, withoutMarks } from "../format/textMarkdown";
import { useT } from "../i18n/react";
import { Label, TEXT_AREA_MAX_ROWS, TextField } from "../primitives";
import type { Component, Session } from "../protocol";
import { FieldDescription } from "../forms/FieldDescription";
import { usePageForm } from "../forms/PageFormContext";
import { textValue, useIssueText } from "../forms/fields";
import { useDaemon } from "../store";
import { FIND_SKIP } from "../viewer/find/findDom";
import type { ViewedFile } from "../viewer/viewedFile";
import { questionSlot, registerQuestionEditor, useQuestionDraft } from "./questionDrafts";

const ALIGN = "align-match-parent";

/**
 * The Questions card's view of a written field: a question's `textarea`, or the one editor of a decision's note and the
 * written answer to its Other choice, which switches between them with the selection (its label, its required state and
 * its errors follow the active one; the panel keeps what was written, `carryWritten`):
 * the rich text input of the composer (`RichTextInput`), named by the label the Report panel's view gives the same
 * component and described by its description and its error. Its value is the editor's text, each chip as its marker, and
 * the files attached to it are held with the set's draft by the field's name (`questionDrafts`). It takes no send key,
 * has no controls beside Attach, and is not resizable: it starts as tall as the component's rows and grows with its text
 * up to `TEXT_AREA_MAX_ROWS` lines (never below the rows), scrolling past them.
 */
export function QuestionAnswerField({ component, siblings = [], decision = false, session, setId, onViewFile }: {
  /** The written field the editor stands for now: a question's text area, or, for a decision, the note while a preset is
   * chosen and the written answer while Other is. */
  component: Extract<Component, { type: "textarea" }>;
  /** Whether the field is a decision's note or written answer, which has a placeholder of the app's own. */
  decision?: boolean;
  /** The names of the question's other written field, which the same editor serves while it is not the active one. */
  siblings?: readonly string[];
  session: Session;
  setId: string;
  onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void;
}): React.ReactElement {
  const t = useT();
  const form = usePageForm();
  const { store } = useDaemon();
  const draft = useQuestionDraft(store, setId);
  const error = useIssueText(component);
  const { name } = component;
  const rows = component.rows ?? 4;
  const text = textValue(form.values[name]);
  const labelId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const inputRef = useRef<RichTextInputHandle>(null);
  // The editor on screen is where a file attached to this field places its chip (`questionSlot`).
  useEffect(() => registerQuestionEditor(store, setId, name, { place: (marker) => inputRef.current?.place(marker) }), [store, setId, name]);
  const describedBy = [component.description ? descriptionId : undefined, error === undefined ? undefined : errorId].filter(Boolean).join(" ");
  return (
    // A press on the visible label puts focus in the editor, which no `label` element can be pointed at.
    <div data-question-editor="" data-page-field={name} onClick={(event) => { if (!form.disabled && (event.target as Element).closest("label")) inputRef.current?.focus(); }}>
      <TextField fullWidth value={text} onChange={(value) => form.setValue(name, value)} disabled={form.disabled} invalid={error !== undefined}>
        <Label id={labelId} dir="auto" className={ALIGN}>
          {form.answerNames.has(name)
            ? <>{t("report.yourAnswer")}<span className="sr-only" dir="auto"> {withoutMarks(component.label)}</span></>
            : <InlineMarkdown text={component.label} />}
        </Label>
        {/* While the set is out the whole input is dimmed alike, frame, chips and Attach, by a veil in the card's colour, not
            by `opacity` on an ancestor (WKWebView blanks the editor under one); Attach keeps its own disabled look off, so the veil
            is the only dimming. */}
        <div {...FIND_SKIP} className={`${INACTIVE_VEIL_CLASS} flex flex-col gap-1 [--disabled-opacity:1] data-disabled:after:bg-panel-sidebar/55 data-disabled:after:rounded-xl`} data-disabled={form.disabled ? "" : undefined}>
          <RichTextInput
            ref={inputRef}
            session={session}
            slot={questionSlot(store, setId, name, session.id, () => form.values, siblings)}
            draft={{ text, attachments: draft.attachments[name] ?? [] }}
            onTextChange={(value) => form.setValue(name, value)}
            labelledBy={labelId}
            {...(describedBy !== "" && { describedBy })}
            required={component.required}
            invalid={error !== undefined}
            {...((component.placeholder ?? decision) && { placeholder: component.placeholder !== undefined ? linesWithoutInlineMarks(component.placeholder) : t(form.answerNames.has(name) ? "questions.answerPlaceholder" : "questions.notePlaceholder") })}
            height={editorHeightOfRows(rows)}
            maxHeight={editorHeightOfRows(TEXT_AREA_MAX_ROWS)}
            historyKey={`${setId} ${name}`}
            disabled={form.disabled ?? false}
            floatingList
            {...(onViewFile && { onViewFile })}
          />
        </div>
        {component.description && <FieldDescription id={descriptionId} text={component.description} />}
        <FieldErrorMessage id={errorId}>{error}</FieldErrorMessage>
      </TextField>
    </div>
  );
}
