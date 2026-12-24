// The input components of a page, each drawn with the application's own form controls. They read the page's form
// (`PageFormContext.tsx`) for the value, what is wrong with it and whether it may be edited, and write the value back; a
// field that may not be edited is read-only where its control has that state, and disabled where it does not (a
// select, a slider), and drawn as a value to read (`locked`). Every view also draws disabled outright when the form says
// so (`disabled`), which is not the locked look.
import React, { useId } from "react";

import { FieldErrorMessage } from "../components/form/FieldErrorMessage";
import { LabelledGroup } from "../components/form/LabelledGroup";
import { OptionSelect } from "../components/form/OptionSelect";
import { DescriptionMarkdown, InlineMarkdown } from "../components/text/TextMarkdown";
import { StatusBadge } from "../components/status/StatusBadge";
import { withoutMarks } from "../format/textMarkdown";
import { useCurrentLanguage, useT } from "../i18n/react";
import { Checkbox, DatePicker, DatePickerInput, Input, Label, Radio, RadioGroup, RadioNested, Slider, Switch, TextArea, TextField, TimeField, TimeInput } from "../primitives";
import type { Component, FieldOption } from "../protocol";
import { usePageForm } from "./PageFormContext";
import { FieldDescription, FieldDescriptionText } from "./FieldDescription";
import { issueText } from "./issueText";
import { changeSelection, type InputComponent, type InputType } from "./formModel";

type Of<K extends InputComponent["type"]> = Extract<Component, { type: K }>;

/** The element a field sits in, which is what a failed submit finds the field by to move focus to it. */
function Field({ component, children }: { component: InputComponent; children: React.ReactNode }): React.ReactElement {
  return <div data-page-field={component.name}>{children}</div>;
}

const ALIGN = "align-match-parent";

/** The message under a field, for the field to hold: its error while it is invalid. */
export function useIssueText(component: InputComponent): string | undefined {
  const t = useT();
  const language = useCurrentLanguage();
  const issue = usePageForm().issues.get(component.name);
  return issue && issueText(t, language, issue);
}

export function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A single-line field: text, or a number typed as text. */
function LineField({ component, inputMode }: {
  component: Of<"text" | "number">;
  inputMode?: "decimal";
}): React.ReactElement {
  const form = usePageForm();
  const error = useIssueText(component);
  // A locked field shows its value, or nothing: there is no prompt to fill it in.
  const placeholder = !form.locked && component.type === "text" && component.placeholder !== undefined ? withoutMarks(component.placeholder) : undefined;
  return (
    <Field component={component}>
      <TextField
        fullWidth
        value={textValue(form.values[component.name])}
        onChange={(value) => form.setValue(component.name, value)}
        readOnly={form.locked}
        locked={form.locked}
        disabled={form.disabled}
        invalid={error !== undefined}
        inputMode={inputMode}
        onBlur={() => form.checkPattern(component.name)}
      >
        <Label dir="auto" className={ALIGN}><InlineMarkdown text={component.label} /></Label>
        <Input data-1p-ignore required={component.required} dir={component.type === "text" ? "auto" : undefined} placeholder={placeholder} />
        {component.description && <FieldDescription text={component.description} />}
        <FieldErrorMessage>{error}</FieldErrorMessage>
      </TextField>
    </Field>
  );
}

/** A date, a time or a date and time, entered in the application's own segmented fields (a date and a date and time with
 * a calendar to pick the day) and held as the text the system's controls hold: `YYYY-MM-DD`, `HH:MM` or
 * `YYYY-MM-DDTHH:MM`, and empty while the field is empty or only partly filled. */
function TemporalField({ component }: { component: Of<"date" | "time" | "datetime"> }): React.ReactElement {
  const form = usePageForm();
  const error = useIssueText(component);
  const value = textValue(form.values[component.name]) || null;
  // React Aria draws an empty value's segments as their placeholders (`mm/dd/yyyy`, `––:––`): a locked field shows its
  // value or nothing, so an empty one is drawn as an empty locked text field is.
  if (form.locked && value === null) {
    return (
      <Field component={component}>
        <TextField fullWidth value="" onChange={() => {}} readOnly locked>
          <Label dir="auto" className={ALIGN}><InlineMarkdown text={component.label} /></Label>
          <Input data-1p-ignore required={component.required} />
          {component.description && <FieldDescription text={component.description} />}
        </TextField>
      </Field>
    );
  }
  const common = {
    fullWidth: true,
    value,
    onChange: (next: string | null) => form.setValue(component.name, next ?? ""),
    readOnly: form.locked,
    locked: form.locked,
    disabled: form.disabled,
    invalid: error !== undefined,
    required: component.required,
  };
  const parts = (input: React.ReactNode) => (
    <>
      <Label dir="auto" className={ALIGN}><InlineMarkdown text={component.label} /></Label>
      {input}
      {component.description && <FieldDescription text={component.description} />}
      <FieldErrorMessage>{error}</FieldErrorMessage>
    </>
  );
  return (
    <Field component={component}>
      {component.type === "time"
        ? <TimeField {...common}>{parts(<TimeInput />)}</TimeField>
        : <DatePicker {...common} granularity={component.type === "date" ? "day" : "minute"} min={component.min} max={component.max}>{parts(<DatePickerInput />)}</DatePicker>}
    </Field>
  );
}

export function TextFieldView({ component }: { component: Of<"text"> }): React.ReactElement {
  return <LineField component={component} />;
}

export function NumberFieldView({ component }: { component: Of<"number"> }): React.ReactElement {
  return <LineField component={component} inputMode="decimal" />;
}

export function DateFieldView({ component }: { component: Of<"date"> }): React.ReactElement {
  return <TemporalField component={component} />;
}

export function TimeFieldView({ component }: { component: Of<"time"> }): React.ReactElement {
  return <TemporalField component={component} />;
}

export function DatetimeFieldView({ component }: { component: Of<"datetime"> }): React.ReactElement {
  return <TemporalField component={component} />;
}

export function TextareaFieldView({ component }: { component: Of<"textarea"> }): React.ReactElement {
  const t = useT();
  const form = usePageForm();
  // Only a stored page draws it, always locked: the Questions card writes its answers in `QuestionAnswerField`.
  return (
    <Field component={component}>
      <TextField fullWidth value={textValue(form.values[component.name])} onChange={() => {}} readOnly locked>
        <Label dir="auto" className={ALIGN}>
          {form.answerNames.has(component.name)
            ? <>{t("report.yourAnswer")}<span className="sr-only" dir="auto"> {withoutMarks(component.label)}</span></>
            : <InlineMarkdown text={component.label} />}
        </Label>
        <TextArea rows={component.rows ?? 4} required={component.required} dir="auto" />
        {component.description && <FieldDescription text={component.description} />}
      </TextField>
    </Field>
  );
}

function OptionLabel({ option }: { option: FieldOption }): React.ReactElement {
  const t = useT();
  if (option.other) return <span className="select-text [overflow-wrap:anywhere]">{t("report.otherOption")}</span>;
  const label = <span dir="auto" className="select-text align-match-parent [overflow-wrap:anywhere]"><InlineMarkdown text={option.label ?? option.value} /></span>;
  if (!option.recommended) return label;
  // The badge runs on from the label's last word, as one more word would. An inline block moves to the next line whole,
  // and wraps only where it is wider than the line. The space before it carries the gap, so that a badge that starts a
  // line stands at its very start.
  return (
    <span className="block">
      {label}<span className="[word-spacing:0.25rem]"> </span>
      <StatusBadge color="accent" overflow="wrap" className="inline-block max-w-full align-top">{t("report.recommended")}</StatusBadge>
    </span>
  );
}

/** An option's description at the body size, not a hint's: it is what the user reads to choose, and can run to several
 * lines. The label above it stands out by its weight and colour. */
function optionDescription(option: FieldOption): React.ReactNode {
  return option.description ? <span dir="auto" className="block text-sm select-text align-match-parent [overflow-wrap:anywhere]"><DescriptionMarkdown text={option.description} pressable /></span> : undefined;
}

/** A choice that is a question of its own, drawn under a heading of the page's: the heading (`labelledBy`) names the
 * group and the page's description of it (`describedBy`) describes it, so the field draws neither its label nor its
 * description. */
export interface ChoiceHeading {
  labelledBy: string;
  describedBy?: string;
}

/** `heading` as `ChoiceHeading` says. */
export function RadioFieldView({ component, heading }: { component: Of<"radio">; heading?: ChoiceHeading }): React.ReactElement {
  const form = usePageForm();
  const error = useIssueText(component);
  return (
    <Field component={component}>
      <RadioGroup
        {...(heading ? { labelledBy: heading.labelledBy, describedBy: heading.describedBy } : { label: <InlineMarkdown text={component.label} /> })}
        labelDir="auto"
        labelClassName={ALIGN}
        value={textValue(form.values[component.name])}
        onChange={(value) => form.setValue(component.name, value)}
        readOnly={form.locked}
        disabled={form.disabled}
        invalid={error !== undefined}
        required={component.required}
      >
        {!heading && component.description && (
          <RadioNested><FieldDescription text={component.description} /></RadioNested>
        )}
        {component.options.map((option) => (
          <Radio key={option.value} value={option.value} description={optionDescription(option)}>
            <OptionLabel option={option} />
          </Radio>
        ))}
        <FieldErrorMessage>{error}</FieldErrorMessage>
      </RadioGroup>
    </Field>
  );
}

export function SelectFieldView({ component }: { component: Of<"select"> }): React.ReactElement {
  const t = useT();
  const form = usePageForm();
  const error = useIssueText(component);
  const value = textValue(form.values[component.name]);
  return (
    <Field component={component}>
      <OptionSelect
        label={withoutMarks(component.label)}
        labelContent={<InlineMarkdown text={component.label} />}
        options={component.options.map((option) => {
          const label = option.label ?? option.value;
          return { value: option.value, label: withoutMarks(label), labelContent: <InlineMarkdown text={label} /> };
        })}
        value={value === "" ? null : value}
        onChange={(next: string | null) => form.setValue(component.name, next ?? "")}
        variant="primary"
        placeholder={form.locked ? "" : component.placeholder === undefined ? t("report.selectPlaceholder") : withoutMarks(component.placeholder)}
        description={component.description && <FieldDescriptionText text={component.description} />}
        errorMessage={error}
        isDisabled={form.locked || form.disabled}
        locked={form.locked}
        textDir="auto"
      />
    </Field>
  );
}

/** `heading` as for `RadioFieldView`. */
export function CheckboxesFieldView({ component, heading }: { component: Of<"checkboxes">; heading?: ChoiceHeading }): React.ReactElement {
  const form = usePageForm();
  const error = useIssueText(component);
  const errorId = useId();
  const held = form.values[component.name];
  const chosen = Array.isArray(held) ? held : [];
  return (
    <Field component={component}>
      <LabelledGroup {...(heading ? { labelledBy: heading.labelledBy, describedBy: heading.describedBy } : { label: <InlineMarkdown text={component.label} />, description: component.description && <FieldDescriptionText text={component.description} /> })} descriptionPlacement="before" dir="auto" errorMessage={error} errorId={errorId}>
        {/* Spaced as HeroUI spaces the radios of a vertical `RadioGroup` (`mt-4`), so both kinds of choice read alike: 16px
            between the options, and above the first one under the field's own label, 6px of it the group's gap. */}
        <div className={heading ? "flex flex-col gap-4" : "flex flex-col gap-4 pt-2.5"}>
          {component.options.map((option) => (
            <Checkbox
              key={option.value}
              selected={chosen.includes(option.value)}
              description={optionDescription(option)}
              readOnly={form.locked}
              disabled={form.disabled}
              describedBy={error ? errorId : undefined}
              onSelectedChange={(selected) => form.setValue(component.name, changeSelection(component.options, chosen, option, selected))}
            >
              <OptionLabel option={option} />
            </Checkbox>
          ))}
        </div>
      </LabelledGroup>
    </Field>
  );
}

export function ToggleFieldView({ component }: { component: Of<"toggle"> }): React.ReactElement {
  const form = usePageForm();
  const descriptionId = useId();
  return (
    <Field component={component}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label dir="auto" className={ALIGN}><InlineMarkdown text={component.label} /></Label>
          {component.description && <FieldDescription id={descriptionId} text={component.description} />}
        </div>
        <Switch
          label={withoutMarks(component.label)}
          describedBy={component.description ? descriptionId : undefined}
          selected={form.values[component.name] === true}
          onSelectedChange={(selected) => form.setValue(component.name, selected)}
          unavailable={form.locked || form.disabled}
        />
      </div>
    </Field>
  );
}

export function SliderFieldView({ component }: { component: Of<"slider"> }): React.ReactElement {
  const form = usePageForm();
  const descriptionId = useId();
  const held = form.values[component.name];
  return (
    <Field component={component}>
      <div className="flex flex-col gap-1">
        <Slider
          label={<InlineMarkdown text={component.label} />}
          labelDir="auto"
          value={typeof held === "number" ? held : component.min}
          onChange={(value) => form.setValue(component.name, value)}
          min={component.min}
          max={component.max}
          step={component.step}
          describedBy={component.description ? descriptionId : undefined}
          disabled={form.locked || form.disabled}
          locked={form.locked}
        />
        {component.description && <FieldDescription id={descriptionId} text={component.description} />}
      </div>
    </Field>
  );
}

/** The view of every kind of input component. */
export const FIELD_VIEWS: { [K in InputType]: React.ComponentType<{ component: Of<K> }> } = {
  text: TextFieldView,
  textarea: TextareaFieldView,
  number: NumberFieldView,
  date: DateFieldView,
  time: TimeFieldView,
  datetime: DatetimeFieldView,
  radio: RadioFieldView,
  select: SelectFieldView,
  checkboxes: CheckboxesFieldView,
  toggle: ToggleFieldView,
  slider: SliderFieldView,
};

/** One input through its kind's view, or nothing while its `visible_when` is not met. */
export function FieldView({ component }: { component: InputComponent }): React.ReactElement | null {
  const form = usePageForm();
  if (!form.isShown(component)) return null;
  const View = FIELD_VIEWS[component.type] as React.ComponentType<{ component: InputComponent }>;
  return <View component={component} />;
}
