import React from "react";

import { Label, TextArea, TextField } from "../../primitives";

import { FieldErrorMessage, hasErrorMessage } from "./FieldErrorMessage";
import { ReadOnlyMark } from "./ReadOnlyMark";
import { FieldRow } from "./FieldRow";
import { TextFieldDescription, TextLengthHint } from "./TextFieldDescription";

/** A labelled multi-line text field, in HeroUI's variant for a field on a surface, for free text
 * the user writes at length. It does not trim what is typed, so leading and trailing whitespace
 * survive while editing and the form decides what to do with them, and Enter adds a line rather
 * than submitting the dialog. The placeholder names what an empty field means; `description`
 * carries anything else the field has to say. */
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
  autoFocus?: boolean;
  /** A control that belongs to the field, such as a paste button, level with the top of the text area. */
  trailing?: React.ReactNode;
  /** Called as the field loses focus. */
  onBlur?: () => void;
}): React.ReactElement {
  const reasonId = React.useId();
  const showLock = isReadOnly && !isDisabled;
  const lock = showLock ? <ReadOnlyMark reason={readOnlyReason} descriptionId={reasonId} /> : null;
  const invalid = hasErrorMessage(errorMessage);
  // Dialog fields hold application metadata, so 1Password must not offer identity or login fills.
  const area = <TextArea data-1p-ignore rows={rows} placeholder={placeholder} code={code} noAssist={noAssist} dir={code && value ? "ltr" : undefined} />;
  const field = showLock ? (
    <div className="relative min-w-0 flex-1 [&_textarea]:pe-10">
      {area}
      <div className="absolute end-2 top-1.5">{lock}</div>
    </div>
  ) : area;
  return (
    <TextField describedBy={showLock && readOnlyReason ? reasonId : undefined} fullWidth variant="secondary" value={value} onChange={onChange} onBlur={onBlur} disabled={isDisabled} readOnly={isReadOnly} invalid={invalid} autoFocus={autoFocus}>
      <Label className={hideLabel ? "sr-only" : undefined}>{label}</Label>
      {trailing ? (
        <FieldRow align="start">
          <div className="min-w-0 flex-1">{field}</div>
          {trailing}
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
