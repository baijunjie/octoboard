import React from "react";

import { Label, TextArea, TextField } from "../../primitives";

import { FieldErrorMessage, hasErrorMessage } from "./FieldErrorMessage";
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
  const invalid = hasErrorMessage(errorMessage);
  // Dialog fields hold application metadata, so 1Password must not offer identity or login fills.
  const area = <TextArea data-1p-ignore rows={rows} placeholder={placeholder} code={code} noAssist={noAssist} dir={code && value ? "ltr" : undefined} />;
  return (
    <TextField fullWidth variant="secondary" value={value} onChange={onChange} onBlur={onBlur} disabled={isDisabled} invalid={invalid} autoFocus={autoFocus}>
      <Label className={hideLabel ? "sr-only" : undefined}>{label}</Label>
      {trailing ? (
        <FieldRow align="start">
          <div className="min-w-0 flex-1">{area}</div>
          {trailing}
        </FieldRow>
      ) : area}
      <TextFieldDescription value={value} characterLimit={characterLimit} description={description} />
      <FieldErrorMessage>
        {invalid ? errorMessage : null}
        {invalid && characterLimit !== undefined && <TextLengthHint value={value} limit={characterLimit} />}
      </FieldErrorMessage>
    </TextField>
  );
}
