import { Eye, EyeOff } from "lucide-react";
import React, { useState } from "react";

import { useTrimmedField } from "./useTrimmedField";
import { FieldErrorMessage, hasErrorMessage } from "./FieldErrorMessage";
import { ReadOnlyMark } from "./ReadOnlyMark";
import { FieldRow } from "./FieldRow";
import { TextFieldDescription, TextLengthHint } from "./TextFieldDescription";
import { useT } from "../../i18n/react";
import { Input, Label, OutsideFieldParts, TextField, ToggleButton, Tooltip } from "../../primitives";

/** A labelled single-line text field, in HeroUI's variant for a field on a surface, since it is always on one (a
 * dialog, or a card). The placeholder is a required example or optional default; `description` carries anything else
 * the field has to say, and `errorMessage` marks the field invalid and says what is wrong with it, right under the
 * field — HeroUI hides the description for as long as that lasts.
 * `trailing` is a control that belongs to the field, such as a browse button, and sits beside the input.
 * `endAdornment` is a decoration inside the field's frame at its end (a spinner), seated by HeroUI's input group; it is
 * not interactive. The field keeps one structure for as long as `endAdornment` is given at all (`null` for "nothing at
 * the moment"), so an adornment that comes and goes while the user types does not remount the input and drop its
 * focus. A `password` field gets a toggle after it (before `trailing`) that shows or hides what is typed, named and
 * drawn for what pressing it does next. */
export function TextInput({
  label,
  labelContent,
  labelHelp,
  hideLabel,
  value,
  onChange,
  placeholder,
  description,
  describedBy,
  errorMessage,
  trailing,
  endAdornment,
  autoFocus,
  dir,
  ltrValue,
  isDisabled,
  isReadOnly,
  readOnlyReason,
  characterLimit,
  type,
  onBlur,
}: {
  label: string;
  /** A visible label that shows less than the field's name ("Directory" for "Directory for Notes"): the
   * input is named by `label` alone. `label` must contain the visible text verbatim, so the label stays
   * in the name (WCAG 2.5.3), and this is hidden from assistive technology, so it holds nothing interactive. */
  labelContent?: React.ReactNode;
  /** A `HelpTip` beside the label, for what a description is too short to say. It is a control of its own, not part
   * of the field's name or description. */
  labelHelp?: React.ReactNode;
  /** Use `label` as the accessible name without drawing a label above the field. */
  hideLabel?: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  description?: React.ReactNode;
  /** The id of something outside the field that describes it, such as the Alert under it holding the
   * failure of a lookup the field makes; read after the field's own description and error. */
  describedBy?: string;
  errorMessage?: React.ReactNode;
  trailing?: React.ReactNode;
  endAdornment?: React.ReactNode;
  autoFocus?: boolean;
  /** Draws the field's text left to right whatever the interface's direction, the placeholder included: for a field
   * whose placeholder is itself a value (a port, a path), not an example or prose, which take `ltrValue`. */
  dir?: "ltr";
  /** The value is not prose but its placeholder is (an example, "Ex. …", counts as prose): the field is laid out in
   * the interface's direction while blank, so the placeholder reads as prose does, and left to right once it holds a
   * value. */
  ltrValue?: boolean;
  isDisabled?: boolean;
  /** Keeps the value focusable and selectable without allowing edits. */
  isReadOnly?: boolean;
  /** Explains the lock on a read-only field. Defaults to “Read-only”. */
  readOnlyReason?: string;
  characterLimit?: number;
  /** `password` for a secret: its characters are hidden, until the toggle beside it shows them, and the browser is told
   * not to remember it. */
  type?: "password";
  /** Called as the field loses focus, after it has shown its trimmed value. */
  onBlur?: () => void;
}): React.ReactElement {
  const t = useT();
  const [shown, setShown] = useState(false);
  const trimmed = useTrimmedField(value, onChange);
  const field = { ...trimmed, onBlur: () => { trimmed.onBlur(); onBlur?.(); } };
  const reasonId = React.useId();
  const showLock = isReadOnly && !isDisabled;
  const lock = showLock ? <ReadOnlyMark reason={readOnlyReason} descriptionId={reasonId} /> : null;
  const invalid = hasErrorMessage(errorMessage);
  // Dialog fields hold application metadata, so 1Password must not offer identity or login fills.
  // With an adornment the direction (`dir`, and `ltrValue`'s style) is the input group's, so the adornment stays on the
  // input's side whatever the UI's direction.
  const input = endAdornment !== undefined || showLock ? (
    <Input data-1p-ignore variant="secondary" fullWidth dir={dir} ltrValue={ltrValue} placeholder={placeholder} autoComplete={type === "password" ? "off" : undefined} end={showLock ? <>{endAdornment}{lock}</> : endAdornment} className={trailing || type === "password" ? "min-w-0 flex-1" : undefined} />
  ) : (
    <Input data-1p-ignore dir={dir} ltrValue={ltrValue} placeholder={placeholder} autoComplete={type === "password" ? "off" : undefined} className={trailing || type === "password" ? "min-w-0 flex-1" : undefined} />
  );
  const revealLabel = t(shown ? "common.secret.hide" : "common.secret.show");
  // The toggle is a standard filled button at the default size, as tall as the field; `.icon-toggle` keeps its pressed
  // state from taking a fill, since the icon tells it.
  const reveal = type === "password" ? (
    <Tooltip content={revealLabel}>
      <ToggleButton iconOnly variant="default" className="icon-toggle" label={revealLabel} selected={shown} onSelectedChange={setShown} disabled={isDisabled} focusOnPress={false}>
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </ToggleButton>
    </Tooltip>
  ) : null;
  const labelElement = labelContent ? (
    <Label>
      <span aria-hidden="true">{labelContent}</span>
      <span className="sr-only select-none">{label}</span>
    </Label>
  ) : (
    <Label>{label}</Label>
  );
  const after = reveal || trailing ? <>{reveal}{trailing}</> : null;
  return (
    <TextField
      fullWidth
      label={hideLabel ? label : undefined}
      describedBy={showLock && readOnlyReason ? [describedBy, reasonId].filter(Boolean).join(" ") : describedBy}
      variant="secondary"
      {...field}
      autoFocus={autoFocus}
      disabled={isDisabled}
      readOnly={isReadOnly}
      invalid={invalid}
      type={type === "password" && !shown ? "password" : undefined}
    >
      {/* The visible text is hidden from the name and the plain label stands in for it, so the name
          is exactly `label` and not the two put together (react-aria names the input by the label
          element). The name is not selectable, so copying across the label takes only what is drawn. */}
      {!hideLabel && (labelHelp ? (
        <div className="flex items-center gap-1">
          {labelElement}
          <OutsideFieldParts>{labelHelp}</OutsideFieldParts>
        </div>
      ) : labelElement)}
      {/* The row keeps the trailing control level with the input while the description and the
          error stay under both: HeroUI's text field is a plain flex column whose styling reaches
          its input by descendant selector, so a row of its own around them changes nothing.
          HeroUI's own `InputGroup` would seat the control inside the field's frame, which is a
          different control from the secondary button the project dialog browses with. */}
      {after ? (
        <FieldRow>
          {input}
          {after}
        </FieldRow>
      ) : (
        input
      )}
      <TextFieldDescription value={value} characterLimit={characterLimit} description={description} />
      <FieldErrorMessage>
        {invalid ? errorMessage : null}
        {invalid && characterLimit !== undefined && <TextLengthHint value={value} limit={characterLimit} />}
      </FieldErrorMessage>
    </TextField>
  );
}
