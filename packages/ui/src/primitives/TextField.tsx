import {
  Input as HeroInput,
  InputGroup as HeroInputGroup,
  SearchField as HeroSearchField,
  TextArea as HeroTextArea,
  TextField as HeroTextField,
} from "@heroui/react";
import { textAreaVariants } from "@heroui/styles";
import React, { useEffect, useRef } from "react";
import { TextAreaContext, useSlottedContext } from "react-aria-components";

import { useDisabled } from "./busy";
import { FieldAutoFocusContext, FieldClearContext, FieldLockedContext, type FieldVariant, LOCKED_FIELD_CLASS, OutsideFieldParts, useFieldAutoFocus, useFieldLocked } from "./Field";
import { openingFocus } from "./focus";
import { type DataAttributes, definedProps } from "./props";
import { mergeRefs } from "./refs";
import { TEXT_AREA_MAX_ROWS, useTextAreaFit } from "./textAreaFit";

// WebKit allows selection and caret movement even on disabled inputs. Keep read-only fields selectable.
const DISABLED_TEXT_CLASS = "disabled:select-none disabled:caret-transparent";

/** What a text field and a search field share: the value, how the field is named and described, and its state. */
interface TextFieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** The accessible name, for a field with no visible `Label`. */
  label?: string;
  /** The ids of further elements that describe the field, read after its own description and error. */
  describedBy?: string;
  disabled?: boolean;
  /** Focuses the field's input as it mounts, and marks it as where its dialog's opening focus goes (`openingFocus`). */
  autoFocus?: boolean;
  variant?: FieldVariant;
  fullWidth?: boolean;
  className?: string;
  children: React.ReactNode;
}

/** HeroUI's text field: the field around a `Label`, an `Input` or a `TextArea`, a `Description` and a `FieldError`,
 * which ties them together. With `invalid` it is marked invalid and its `FieldError` shows. Whether a form goes ahead
 * is its own decision: an invalid field never hands the submit to the browser's constraint validation, which would
 * refuse it before the form's handler — and the mark itself only ever appears from that handler. */
export function TextField({ value, onChange, onBlur, label, describedBy, disabled, invalid, readOnly, locked, type, inputMode, autoFocus, variant, fullWidth, className, children }: TextFieldBaseProps & {
  invalid?: boolean;
  /** Shows the value and takes no edit, yet keeps the field focusable and its value selectable (and sent, in a native
   * form): for a form that is locked while its submission is out, or shown after it. */
  readOnly?: boolean;
  /** Draws the input as a value to read (`LOCKED_FIELD_CLASS`), for a field that is `readOnly` because the form it is in
   * is locked rather than because the field never takes an edit. */
  locked?: boolean;
  /** What the input takes, where it is not plain text. */
  type?: "text" | "password";
  /** The keyboard a touch device offers: `decimal` for a number typed as text. */
  inputMode?: "decimal";
}): React.ReactElement {
  return (
    <HeroTextField
      value={value}
      onChange={onChange}
      onBlur={onBlur && (() => onBlur())}
      aria-label={label}
      aria-describedby={describedBy}
      isDisabled={useDisabled(disabled)}
      isInvalid={invalid}
      isReadOnly={readOnly}
      type={type}
      inputMode={inputMode}
      validationBehavior="aria"
      autoFocus={autoFocus}
      variant={variant}
      fullWidth={fullWidth}
      className={className}
    >
      <FieldAutoFocusContext.Provider value={!!autoFocus}>
        <FieldLockedContext.Provider value={!!locked}>{children}</FieldLockedContext.Provider>
      </FieldAutoFocusContext.Provider>
    </HeroTextField>
  );
}

/** HeroUI's input. Inside a `TextField` it is the field's input and takes its value from the field; on its own it
 * holds `value`, named by `label`. With `start` or `end` it is HeroUI's input group, the adornment seated inside its
 * frame at that edge; `dir`, `className` and `onHoverChange` are then the group's, and `inputClassName` the input's.
 * The structure follows whether an adornment is given at all (`null` for "nothing at the moment"), so one that comes
 * and goes while the user types does not remount the input and drop its focus. */
export function Input({
  ref, value, onChange, onBlur, onKeyDown, label, describedBy, invalid, required, placeholder, dir, ltrValue, variant, fullWidth,
  autoComplete, autoCapitalize, autoCorrect, spellCheck, start, end, onHoverChange, className, inputClassName, ...data
}: DataAttributes & {
  ref?: React.Ref<HTMLInputElement>;
  value?: string;
  onChange?: (value: string) => void;
  onBlur?: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  label?: string;
  describedBy?: string;
  /** Marks an input on its own invalid (`aria-invalid`); inside a field, the field's `invalid` does. */
  invalid?: boolean;
  /** Says the input needs a value (`aria-required`); no mark is drawn, and the browser's own validation is not asked. */
  required?: boolean;
  placeholder?: string;
  dir?: "auto" | "ltr";
  /** Draws the text left to right once the input holds a value, and in the interface's direction while it is blank, so a
   * placeholder that reads as prose (an example, "Ex. …") sits at the interface's start. Needs a `placeholder`. The
   * style goes on the input, or on the group with an adornment, so the adornment follows the value's side. */
  ltrValue?: boolean;
  variant?: FieldVariant;
  fullWidth?: boolean;
  autoComplete?: "off";
  autoCapitalize?: "off";
  autoCorrect?: "off";
  spellCheck?: boolean;
  start?: React.ReactNode;
  end?: React.ReactNode;
  onHoverChange?: (hovered: boolean) => void;
  className?: string;
  inputClassName?: string;
}): React.ReactElement {
  const fieldAutoFocus = useFieldAutoFocus();
  const locked = useFieldLocked();
  // Inside a field the field's own `disabled` reaches the input; a busy modal disables it there too.
  const disabled = useDisabled();
  const adorned = start !== undefined || end !== undefined;
  const ltrClass = ltrValue ? "not-placeholder-shown:[direction:ltr]" : undefined;
  const ltrGroupClass = ltrValue ? "has-[>input:not(:placeholder-shown)]:[direction:ltr]" : undefined;
  const inputProps = {
    ...data,
    ...openingFocus(fieldAutoFocus),
    ...definedProps({
      value,
      onChange: onChange && ((event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value)),
      onBlur: onBlur && (() => onBlur()),
      onKeyDown,
      "aria-label": label,
      "aria-describedby": describedBy,
      "aria-invalid": invalid || undefined,
      "aria-required": required || undefined,
      "data-invalid": invalid ? "true" : undefined,
      disabled,
      placeholder,
      autoComplete,
      autoCapitalize,
      autoCorrect,
      spellCheck,
    }),
  };
  if (!adorned) {
    return <HeroInput ref={ref} {...inputProps} {...definedProps({ dir, variant, fullWidth, className: [DISABLED_TEXT_CLASS, className, locked && LOCKED_FIELD_CLASS, ltrClass].filter(Boolean).join(" ") || undefined })} />;
  }
  return (
    <HeroInputGroup {...definedProps({ dir, variant, fullWidth, className: [className, ltrGroupClass].filter(Boolean).join(" ") || undefined, onHoverChange, isDisabled: disabled })}>
      {start !== undefined && <HeroInputGroup.Prefix>{start}</HeroInputGroup.Prefix>}
      <HeroInputGroup.Input ref={ref} {...inputProps} {...definedProps({ className: ["min-w-0", DISABLED_TEXT_CLASS, inputClassName].filter(Boolean).join(" ") })} />
      {end !== undefined && <HeroInputGroup.Suffix>{end}</HeroInputGroup.Suffix>}
    </HeroInputGroup>
  );
}

/** The frame of a `TextArea` in its default variant, as a field on a pane's own background takes, filling its width:
 * for a multi-line editor of another kind drawn as a text area (the composer's). */
export const textAreaFrameClassName = textAreaVariants({ variant: "primary", fullWidth: true });

/** HeroUI's text area, the multi-line input of a `TextField`; Enter adds a line rather than submitting. `ref` holds the
 * element, for a caller that handles its keys or pastes on the element itself; `resizable` false keeps the user from
 * dragging its size. Unless the caller sets its `height`, it grows with its text from its `rows` up to `maxRows` lines,
 * then scrolls; a height the user drags it to holds while it is taller than the text. A `masked` area holds a hidden
 * secret's mask, which its field's owner puts in its value in place of the secret (`maskText`), so that neither the
 * screen nor assistive technology is given the secret: it keeps what is written from being copied, cut or dragged out,
 * refuses undo, redo and yank, and asks the browser for no assistance (`noAssist`). */
export function TextArea({ ref, rows, height, maxRows = TEXT_AREA_MAX_ROWS, placeholder, dir, required, resizable = true, code, noAssist, masked = false, noHistory = false, landing, suggestions, ...data }: DataAttributes & {
  ref?: React.Ref<HTMLTextAreaElement>;
  rows?: number;
  /** The area's height in px, in place of `rows`, for an area whose size the caller sets; it then does not grow. */
  height?: number;
  /** The most lines the area grows to show before it scrolls. */
  maxRows?: number;
  placeholder?: string;
  dir?: "auto" | "ltr";
  required?: boolean;
  resizable?: boolean;
  /** Sets the text in the monospace face, for code. */
  code?: boolean;
  /** Asks the browser for no spell check, correction, capitalisation or autofill, for text that is none of prose (a key). */
  noAssist?: boolean;
  /** Holds a hidden secret's mask (`maskText`) as its value: no copy, cut, drag, undo, redo or yank, and no browser
   * assistance. */
  masked?: boolean;
  /** Refuses the browser's undo, redo and yank, as `masked` does, also while the area shows its text: for a secret
   * field, whose history holds edits made while it was masked. */
  noHistory?: boolean;
  /** Makes the area where F6 lands in its region (`data-region-landing`), which no other control of the region then is. */
  landing?: boolean;
  /** For an area that offers suggestions for what is being typed in a list of their own while it keeps focus: the area
   * says so (`aria-autocomplete="list"`), names the list, whose id is `list`, while it shows (`expanded`; then
   * `aria-controls`), and `active`, the id of the suggestion the keys have moved to, is its active descendant while it
   * shows. It stays a multi-line text box: ARIA in HTML allows a `textarea` no role, so it is no combo box and carries
   * no `aria-expanded`. */
  suggestions?: { list: string; expanded: boolean; active?: string };
}): React.ReactElement {
  const locked = useFieldLocked();
  const own = useRef<HTMLTextAreaElement>(null);
  // Read so the area renders, and fits its text again, as the field's value changes, typed or set from outside (a paste
  // button).
  useSlottedContext(TextAreaContext);
  useTextAreaFit(own, height === undefined, maxRows);
  // A masked area's undo and redo, and the yank of text killed from it, would put back mask characters, which an owner
  // applying edits to its secret would take as typed; once shown, its history still holds those edits, which no longer
  // match its text. React has no `beforeinput` with its input type, so it is the element's own.
  useEffect(() => {
    const area = own.current;
    if (!(masked || noHistory) || !area) return;
    const refuse = (event: InputEvent) => {
      if (event.inputType.startsWith("history") || event.inputType === "insertFromYank") event.preventDefault();
    };
    area.addEventListener("beforeinput", refuse);
    return () => area.removeEventListener("beforeinput", refuse);
  }, [masked, noHistory]);
  const classes = [DISABLED_TEXT_CLASS, locked || !resizable ? "resize-none" : "", code ? "font-mono placeholder:font-sans" : "", locked ? LOCKED_FIELD_CLASS : ""].filter(Boolean).join(" ");
  const keep = (event: React.SyntheticEvent) => event.preventDefault();
  // A correction or substitution would edit a masked area's mask, and so the secret its owner applies the edit to.
  const assistOff = noAssist || masked;
  return (
    <HeroTextArea
      ref={mergeRefs(ref, own)}
      {...openingFocus(useFieldAutoFocus())}
      {...data}
      {...definedProps({
        rows,
        style: height === undefined ? undefined : { height },
        placeholder,
        dir,
        "aria-required": required || undefined,
        spellCheck: assistOff ? false : undefined,
        autoComplete: assistOff ? "off" : undefined,
        autoCorrect: assistOff ? "off" : undefined,
        autoCapitalize: assistOff ? "off" : undefined,
        onCopy: masked ? keep : undefined,
        onCut: masked ? keep : undefined,
        onDragStart: masked ? keep : undefined,
        "data-region-landing": landing || undefined,
        "aria-autocomplete": suggestions === undefined ? undefined : ("list" as const),
        "aria-controls": suggestions?.expanded ? suggestions.list : undefined,
        "aria-activedescendant": suggestions?.expanded ? suggestions.active : undefined,
        className: classes || undefined,
      })}
    />
  );
}

/** HeroUI's search field: a search icon, the input, and at its end `trailing` (a status mark, kept apart from the
 * field's own clear behaviour) and `clearButton`, a layer `Button` that becomes the field's clear action and is
 * seated at the end of the field. The field clears itself on Escape and calls `onSubmit` on Enter. `inputRef` holds
 * its input, and `controls` names what the search filters (`aria-controls`). `value` and `onChange` are left out
 * where a parent's context supplies them. With `invalid` it is marked invalid (`aria-invalid` and the danger outline), for
 * a query refused where it is searched; the message goes in `error` (a `FieldErrorMessage`), under the whole field,
 * which the field names in its description. */
export function SearchField({ inputRef, placeholder, controls, onSubmit, trailing, clearButton, error, value, onChange, onBlur, label, describedBy, disabled, invalid, readOnly, autoFocus, variant, fullWidth, className }: Omit<TextFieldBaseProps, "children" | "value" | "onChange"> & {
  invalid?: boolean;
  /** Takes no edit while still focusable, as a `TextField`'s, which on a touch device raises no on-screen keyboard. */
  readOnly?: boolean;
  value?: string;
  onChange?: (value: string) => void;
  inputRef?: React.Ref<HTMLInputElement>;
  placeholder?: string;
  controls?: string;
  onSubmit?: () => void;
  trailing?: React.ReactNode;
  clearButton?: React.ReactElement;
  /** What is wrong with the field, under it (a `FieldErrorMessage`): the field names it in its description. */
  error?: React.ReactNode;
}): React.ReactElement {
  return (
    <HeroSearchField
      value={value}
      onChange={onChange}
      onBlur={onBlur && (() => onBlur())}
      onSubmit={onSubmit && (() => onSubmit())}
      aria-label={label}
      aria-describedby={describedBy}
      aria-controls={controls}
      isDisabled={useDisabled(disabled)}
      isInvalid={invalid}
      validationBehavior="aria"
      isReadOnly={readOnly}
      autoFocus={autoFocus}
      variant={variant}
      fullWidth={fullWidth}
      className={className}
    >
      <HeroSearchField.Group>
        <HeroSearchField.SearchIcon />
        <HeroSearchField.Input ref={inputRef} className={`min-w-0 ${DISABLED_TEXT_CLASS}`} {...definedProps({ placeholder })} {...openingFocus(autoFocus)} />
        {trailing !== undefined && <OutsideFieldParts>{trailing}</OutsideFieldParts>}
        {clearButton && <FieldClearContext.Provider value={SEARCH_CLEAR}>{clearButton}</FieldClearContext.Provider>}
      </HeroSearchField.Group>
      {error}
    </HeroSearchField>
  );
}

/** The slot of HeroUI's search field that clears it, the mark HeroUI's styles find its clear button by, and how the
 * button sits at the end of the field's group. */
const SEARCH_CLEAR = { slot: "clear", "data-slot": "search-field-clear-button", className: "me-2 shrink-0" };
