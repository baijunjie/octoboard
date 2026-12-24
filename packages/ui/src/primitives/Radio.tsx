import { Label as HeroLabel, Radio as HeroRadio, RadioGroup as HeroRadioGroup } from "@heroui/react";
import React from "react";

import { useDisabled } from "./busy";
import { Description, type FieldVariant } from "./Field";

/** HeroUI's radio group: its `Radio`s, one of them chosen at a time, keyed by their `value`s, under `label`, which
 * `hideLabel` leaves off the screen while it still names the group. HeroUI gives every radio in a vertical group a top
 * margin, the spacing between radios; the first one's only becomes a gap when the label is screen-reader-only, as it
 * stays the preceding sibling, so the group cancels it then, and when the group draws no label (`labelledBy`), where
 * it would push the first radio away from what precedes the group. */
export function RadioGroup({ label, labelledBy, describedBy, labelDir, labelClassName, hideLabel, value, onChange, readOnly, disabled, invalid, required, variant, className, children }: ({
  label: Exclude<React.ReactNode, null | undefined | boolean>;
  labelledBy?: undefined;
} | {
  /** The id of what names the group elsewhere on the page (a heading), in place of a `label` of its own, which it then
   * draws none of. */
  labelledBy: string;
  label?: undefined;
}) & {
  /** The id of what describes the group elsewhere on the page. */
  describedBy?: string;
  /** `auto` for a label that is a page's or a user's text, not the app's. */
  labelDir?: "auto";
  labelClassName?: string;
  hideLabel?: boolean;
  /** `""` for none chosen, which the group takes as `null`: react-aria makes a radio tabbable only when the group's
   * value is `null` (nothing chosen) or its own, so `""` would leave every radio out of the tab order. */
  value: string;
  onChange: (value: string) => void;
  /** Shows the choice and takes no change, yet keeps the group focusable. */
  readOnly?: boolean;
  /** Disables the group and its radios: dimmed and out of the tab order. */
  disabled?: boolean;
  /** Marks the group invalid, which shows the `FieldError` among its children. */
  invalid?: boolean;
  /** Says the group needs a choice (`aria-required`). HeroUI draws a required mark after the group's label and its
   * options' labels; the application draws none (report page fields draw no
   * required mark, by the user's decision), so the group hides those marks. */
  required?: boolean;
  variant?: FieldVariant;
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <HeroRadioGroup aria-labelledby={labelledBy} aria-describedby={describedBy} variant={variant} value={value === "" ? null : value} onChange={onChange} isReadOnly={readOnly} isInvalid={invalid} isRequired={required} validationBehavior="aria" isDisabled={useDisabled(disabled)} className={[className, required && "[&_.label]:after:content-none", hideLabel && "[&>[data-slot=label]+*]:!mt-0", labelledBy !== undefined && "[&>[data-slot=radio]:first-child]:!mt-0"].filter(Boolean).join(" ") || undefined}>
      {labelledBy === undefined && <HeroLabel dir={labelDir} className={hideLabel ? "sr-only" : labelClassName}>{label}</HeroLabel>}
      {children}
    </HeroRadioGroup>
  );
}

/** One choice of a `RadioGroup`, keyed `value`: its circle and `children` as its label, with `description` under it,
 * describing it. */
export function Radio({ value, description, dir, children }: {
  value: string;
  description?: React.ReactNode;
  /** `auto` for a choice that is a page's or a user's text. */
  dir?: "auto";
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <HeroRadio value={value}>
      <HeroRadio.Content>
        <HeroRadio.Control>
          <HeroRadio.Indicator />
        </HeroRadio.Control>
        <HeroLabel dir={dir}>{children}</HeroLabel>
      </HeroRadio.Content>
      {description !== undefined && <Description dir={dir}>{description}</Description>}
    </HeroRadio>
  );
}

/** Content that stands inside a `RadioGroup` and has controls of its own: the options that narrow one choice, under it, or
 * the group's description, whose table scrolls by the arrow keys. The group moves its choice on arrow keys pressed anywhere inside it, so they stop here and keep to the
 * content's own controls. `className` lays it out. */
export function RadioNested({ className, children }: { className?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div
      className={className}
      onKeyDown={(e) => {
        if (e.key.startsWith("Arrow")) e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}
