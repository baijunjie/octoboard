import React, { useId } from "react";

import { CodeToneContext } from "../../i18n/codeTone";
import { Description, disabledGroupProps, GroupFieldError, Label } from "../../primitives";

/** A label over a group of controls that read as one field, visible unless `hideLabel`, named for assistive technology
 * as the group, with an optional `description` that the group is described by and an optional `help` tip at
 * the end of the label's line, beside the label rather than inside it so it is not part of the group's accessible name.
 * HeroUI's `Fieldset` is not used: its legend is drawn a size up from `Label` and flush against what follows it, and a
 * native `<fieldset>` lays its legend out by rules of its own rather than as a flex item, so matching the labels of the
 * fields beside it would take an override on the root and on the legend alike — more than the `div`, `Label` and
 * `Description` this assembles. A label outside the controls is not dimmed with them, so `isDisabled` marks
 * the group `div` for it (`disabledGroupProps`). With `errorMessage` the group is
 * the field the message is about: it is drawn under the controls as a `FieldError` is, with the `errorId` its controls
 * point to as their description, so it is heard where focus lands and once: the group itself is not described by it,
 * and loses its description while the message shows, as HeroUI hides a field's description while it is invalid. */
export function LabelledGroup({
  label,
  labelledBy,
  describedBy,
  hideLabel,
  help,
  description,
  descriptionPlacement = "after",
  dir,
  isDisabled,
  errorMessage,
  errorId,
  children,
}: ({
  label: Exclude<React.ReactNode, null | undefined | boolean>;
  labelledBy?: undefined;
} | {
  /** The id of what names the group elsewhere on the page (a heading), in place of a `label` of its own, which it then
   * draws none of. */
  labelledBy: string;
  label?: undefined;
}) & {
  /** The id of what describes the group elsewhere on the page, besides its own `description`. */
  describedBy?: string;
  /** Leaves the label off the screen, for a group that what holds it already names (a tab); it still names the
   * group. */
  hideLabel?: boolean;
  help?: React.ReactNode;
  description?: React.ReactNode;
  descriptionPlacement?: "before" | "after";
  /** `auto` where the label and the description are a page's or a user's text, so that they take the direction of
   * their own text and align with the interface. A description that is an element sets its own. */
  dir?: "auto";
  isDisabled?: boolean;
  errorMessage?: React.ReactNode;
  /** The id the message carries, for the controls it describes. */
  errorId?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const labelId = useId();
  const descriptionId = useId();
  const textClass = dir === undefined ? undefined : "align-match-parent";
  const descriptionNode = description && !errorMessage
    ? <Description block id={descriptionId} {...(typeof description === "string" && { dir, className: textClass })}>{description}</Description>
    : null;
  return (
    <div
      role="group"
      aria-labelledby={labelledBy ?? labelId}
      aria-describedby={[describedBy, description && !errorMessage ? descriptionId : undefined].filter(Boolean).join(" ") || undefined}
      {...disabledGroupProps(isDisabled)}
      className="flex flex-col gap-1.5"
    >
      {labelledBy !== undefined ? null : help ? (
        <div className="flex items-center gap-2">
          <Label id={labelId} dir={dir} className={hideLabel ? "sr-only" : textClass}>{label}</Label>
          {help}
        </div>
      ) : (
        <Label id={labelId} dir={dir} className={hideLabel ? "sr-only" : textClass}>{label}</Label>
      )}
      {descriptionPlacement === "before" && descriptionNode}
      {children}
      {descriptionPlacement === "after" && descriptionNode}
      {errorMessage && (
        // A group is no field to hold a `FieldError`; announced as a field's is.
        <GroupFieldError id={errorId}>
          <CodeToneContext.Provider value="danger"><span role="alert">{errorMessage}</span></CodeToneContext.Provider>
        </GroupFieldError>
      )}
    </div>
  );
}
