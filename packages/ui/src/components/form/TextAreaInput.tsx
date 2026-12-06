import React from "react";

import { Label, TextArea, TextField } from "../../primitives";

import { FieldErrorMessage, hasErrorMessage } from "./FieldErrorMessage";
import { TextFieldDescription, TextLengthHint } from "./TextFieldDescription";

/** A labelled multi-line text field, in HeroUI's variant for a field on a surface, for free text
 * the user writes at length. It does not trim what is typed, so leading and trailing whitespace
 * survive while editing and the form decides what to do with them, and Enter adds a line rather
 * than submitting the dialog. The placeholder names what an empty field means; `description`
 * carries anything else the field has to say. */
export function TextAreaInput({
  label,
  value,
  onChange,
  placeholder,
  description,
  isDisabled,
  rows = 6,
  errorMessage,
  characterLimit,
  code = false,
  onBlur,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  description?: string;
  isDisabled?: boolean;
  rows?: number;
  errorMessage?: React.ReactNode;
  characterLimit?: number;
  /** The text is code: set in the monospace face and, once there is any, read left to right whatever the UI's direction;
   * the placeholder, which is prose, follows the UI's. */
  code?: boolean;
  /** Called as the field loses focus. */
  onBlur?: () => void;
}): React.ReactElement {
  const invalid = hasErrorMessage(errorMessage);
  return (
    <TextField fullWidth variant="secondary" value={value} onChange={onChange} onBlur={onBlur} disabled={isDisabled} invalid={invalid}>
      <Label>{label}</Label>
      <TextArea rows={rows} placeholder={placeholder} code={code} dir={code && value ? "ltr" : undefined} />
      <TextFieldDescription value={value} characterLimit={characterLimit} description={description} />
      <FieldErrorMessage>
        {invalid ? errorMessage : null}
        {invalid && characterLimit !== undefined && <TextLengthHint value={value} limit={characterLimit} />}
      </FieldErrorMessage>
    </TextField>
  );
}
