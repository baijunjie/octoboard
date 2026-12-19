import React, { useLayoutEffect, useReducer, useRef, useState } from "react";

import { Label, TextArea, TextField } from "../../primitives";

import { FieldErrorMessage, hasErrorMessage } from "./FieldErrorMessage";
import { ReadOnlyMark } from "./ReadOnlyMark";
import { FieldRow } from "./FieldRow";
import { maskText, unmaskEdit } from "./maskedText";
import { RevealToggle } from "./RevealToggle";
import { TextFieldDescription, TextLengthHint } from "./TextFieldDescription";

/** A labelled multi-line text field, in HeroUI's variant for a field on a surface, for free text
 * the user writes at length. It does not trim what is typed, so leading and trailing whitespace
 * survive while editing and the form decides what to do with them, and Enter adds a line rather
 * than submitting the dialog. The placeholder names what an empty field means; `description`
 * carries anything else the field has to say. The area grows with its text from `rows` (`TextArea`). A `secret` field
 * hides what is written until the toggle beside it (below `trailing`) shows it, as a password field does: while hidden
 * the area holds only its mask, a dot for each character with the line breaks kept (`maskText`), so neither the screen
 * nor a screen reader is given the secret, and each edit of the mask is applied to the secret (`unmaskEdit`). */
export function TextAreaInput({
  label,
  hideLabel = false,
  value,
  onChange,
  placeholder,
  description,
  isDisabled,
  isReadOnly,
  readOnlyReason,
  rows = 6,
  errorMessage,
  characterLimit,
  code = false,
  noAssist = false,
  secret = false,
  autoFocus = false,
  trailing,
  onBlur,
}: {
  label: string;
  /** The label is the field's accessible name alone, for a field a dialog's title already names. */
  hideLabel?: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  description?: React.ReactNode;
  isDisabled?: boolean;
  /** Keeps the value focusable and selectable without allowing edits. */
  isReadOnly?: boolean;
  /** Explains the lock on a read-only field. Defaults to “Read-only”. */
  readOnlyReason?: string;
  rows?: number;
  errorMessage?: React.ReactNode;
  characterLimit?: number;
  /** The text is code: set in the monospace face and, once there is any, read left to right whatever the UI's direction;
   * the placeholder, which is prose, follows the UI's. */
  code?: boolean;
  /** The browser offers no spell check, correction or autofill: for text that is none of prose, such as a key. */
  noAssist?: boolean;
  /** The text is a secret, such as a private key: hidden until the toggle beside the field shows it, and offered no
   * assistance by the browser (`noAssist`), shown or not. */
  secret?: boolean;
  autoFocus?: boolean;
  /** A control that belongs to the field, such as a paste button, level with the top of the text area. */
  trailing?: React.ReactNode;
  /** Called as the field loses focus. */
  onBlur?: () => void;
}): React.ReactElement {
  const [shown, setShown] = useState(false);
  const hidden = secret && !shown;
  const areaRef = useRef<HTMLTextAreaElement>(null);
  // The selection to put back once the area's value is drawn anew, after an edit of the mask or as the secret is shown or
  // hidden: the value then differs from what the browser holds, and it would move the caret to the end. The mask is as
  // long as the secret, so the same offsets stand in both.
  const keptSelection = useRef<[number, number] | null>(null);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => {
    const kept = keptSelection.current;
    keptSelection.current = null;
    if (kept) areaRef.current?.setSelectionRange(kept[0], kept[1]);
  });
  const keepSelection = (start: number, end: number) => {
    keptSelection.current = [start, end];
  };
  const change = hidden
    ? (edited: string) => {
      const caret = areaRef.current?.selectionEnd ?? null;
      if (caret !== null) keepSelection(caret, caret);
      const next = unmaskEdit(value, edited, caret);
      // An edit that leaves the secret as it was (a character typed over itself) changes no state, yet React puts the
      // mask back in the area and the caret at its end: a render of its own puts the caret back.
      if (next === value) redraw();
      else onChange(next);
    }
    : onChange;
  const toggle = (next: boolean) => {
    const area = areaRef.current;
    if (area) keepSelection(area.selectionStart, area.selectionEnd);
    setShown(next);
  };
  const reasonId = React.useId();
  const showLock = isReadOnly && !isDisabled;
  const lock = showLock ? <ReadOnlyMark reason={readOnlyReason} descriptionId={reasonId} /> : null;
  const invalid = hasErrorMessage(errorMessage);
  // Dialog fields hold application metadata, so 1Password must not offer identity or login fills.
  const area = <TextArea ref={areaRef} data-1p-ignore rows={rows} placeholder={placeholder} code={code} noAssist={noAssist || secret} masked={hidden} noHistory={secret} dir={code && value ? "ltr" : undefined} />;
  const field = showLock ? (
    <div className="relative min-w-0 flex-1 [&_textarea]:pe-10">
      {area}
      <div className="absolute end-2 top-1.5">{lock}</div>
    </div>
  ) : area;
  const reveal = secret ? <RevealToggle shown={shown} onShownChange={toggle} disabled={isDisabled} /> : null;
  // Beside a multi-line area the controls stack down its side, the field's own `trailing` (a paste button) on top.
  const after = reveal && trailing ? <div className="flex flex-col gap-(--field-row-gap)">{trailing}{reveal}</div> : reveal || trailing;
  return (
    <TextField describedBy={showLock && readOnlyReason ? reasonId : undefined} fullWidth variant="secondary" value={hidden ? maskText(value) : value} onChange={change} onBlur={onBlur} disabled={isDisabled} readOnly={isReadOnly} invalid={invalid} autoFocus={autoFocus}>
      <Label className={hideLabel ? "sr-only" : undefined}>{label}</Label>
      {after ? (
        <FieldRow align="start">
          <div className="min-w-0 flex-1">{field}</div>
          {after}
        </FieldRow>
      ) : field}
      <TextFieldDescription value={value} characterLimit={characterLimit} description={description} />
      <FieldErrorMessage>
        {invalid ? errorMessage : null}
        {invalid && characterLimit !== undefined && <TextLengthHint value={value} limit={characterLimit} />}
      </FieldErrorMessage>
    </TextField>
  );
}
