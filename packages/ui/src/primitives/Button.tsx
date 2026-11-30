import { Button as HeroButton } from "@heroui/react";
import { Button as AriaButton } from "react-aria-components";
import { buttonVariants } from "@heroui/styles";
import React, { useEffect, useId } from "react";

import { useDisabled } from "./busy";
import { useFieldClear } from "./Field";
import { openingFocus, useObjectRef } from "./focus";
import { Spinner } from "./Spinner";
import type { DataAttributes } from "./props";
import { type ControlTooltipPlacement, Tooltip, useOwnTooltipGuard } from "./Tooltip";
import { UNAVAILABLE_BUTTON_CLASS, useUnavailable } from "./unavailable";

/** HeroUI's button variants, by HeroUI's own names. */
export type ButtonVariant = "primary" | "secondary" | "tertiary" | "outline" | "ghost" | "danger" | "danger-soft";

/** HeroUI's button sizes, and `xs`: the project's extra-small size for compact actions
 * (`docs/conventions/ui-accessibility.md`, "Pointer target size"), 24px high, a 24px square when icon-only, with 12px
 * text and 14px icons (`.app-button--xs`, `Button.css`). */
export type ButtonSize = "xs" | "sm" | "md" | "lg";

/** A press of a button: what pressed it, so a caller can tell a keyboard activation from a pointer's. */
export interface ButtonPress {
  pointerType: "mouse" | "pen" | "touch" | "keyboard" | "virtual";
  /** The modifier keys held during the press, for a button that does something else with one held. */
  metaKey: boolean;
  ctrlKey: boolean;
}

/** Focus leaving a button: where it went, `null` when it went nowhere (the button turning disabled under focus, the
 * window losing focus). */
export interface ButtonBlur {
  movedTo: EventTarget | null;
}

/** The class names that draw an element as a button of `variant` and `size`, for an element that is not a button but
 * looks like one (a link, a disclosure's trigger). */
export function buttonClassName({ variant, size }: { variant?: ButtonVariant; size?: ButtonSize } = {}): string {
  const look = buttonVariants({ variant, size: size === "xs" ? "sm" : size });
  return size === "xs" ? `${look} ${XS_CLASS}` : look;
}

/** The extra-small size on top of HeroUI's small one; the unlayered `.app-button--xs` rules extend HeroUI's scale. */
const XS_CLASS = "app-button--xs";

/** On a container: its small icon-only buttons keep HeroUI's 32px desktop size at every width, where HeroUI grows them to
 * 36px below its `md` breakpoint, for a column of controls that must stay one size (the rail). `Button.css`. */
export const FIXED_SMALL_ICON_BUTTONS_CLASS = "app-buttons--fixed-sm-icon";

/** What a plain button and a toggle button share: its name and description, and how it takes focus. */
export interface ButtonBaseProps extends DataAttributes {
  id?: string;
  /** The accessible name, for a button whose content does not give one (an icon-only button). */
  label?: string;
  /** The ids of the elements that name it, in place of `label`. */
  labelledBy?: string;
  /** The ids of the elements that describe it; `""` keeps a tooltip that repeats the name from describing it. */
  describedBy?: string;
  /** For a button that shows or hides something: whether it is shown, as `aria-expanded`. */
  expanded?: boolean;
  /** The id of what the button shows, hides or opens, as `aria-controls`. */
  controls?: string;
  size?: ButtonSize;
  /** Draws the button as a square holding only an icon; `label` names it. */
  iconOnly?: boolean;
  disabled?: boolean;
  /** Whether a press moves focus to the button; `false` leaves focus where it was (on the terminal, an editor). */
  focusOnPress?: boolean;
  /** Whether Tab reaches the button; `false` keeps it out of the tab order (a control another keyboard walk reaches). */
  tabStop?: boolean;
  /** Focuses the button as it mounts, and marks it as where its dialog's opening focus goes (`openingFocus`). */
  autoFocus?: boolean;
  /** Called as a mouse pointer enters or leaves the button; touch and pen are ignored. */
  onMouseHoverChange?: (hovered: boolean) => void;
  onFocus?: () => void;
  onBlur?: (blur: ButtonBlur) => void;
  ref?: React.Ref<HTMLButtonElement>;
  className?: string;
  children?: React.ReactNode;
}

/** The press of a button as the project's `ButtonPress`. */
function toButtonPress(event: { pointerType: ButtonPress["pointerType"]; metaKey: boolean; ctrlKey: boolean }): ButtonPress {
  return { pointerType: event.pointerType, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
}

/** The props of a button's element that `ButtonBaseProps` maps onto, shared by both buttons. */
export function baseButtonProps({
  label, labelledBy, describedBy, expanded, controls, disabled, focusOnPress, tabStop, autoFocus,
  onMouseHoverChange, onFocus, onBlur, iconOnly, ...rest
}: Omit<ButtonBaseProps, "size" | "className" | "children">) {
  return {
    ...rest,
    ...openingFocus(autoFocus),
    "aria-label": label,
    "aria-labelledby": labelledBy,
    "aria-describedby": describedBy,
    "aria-expanded": expanded,
    "aria-controls": controls,
    isDisabled: disabled,
    isIconOnly: iconOnly,
    // Passed only when the caller turns them off: a field's own button (`SearchField`'s clear button) is taken out of the
    // tab order and kept from taking focus through the button context, which an explicit `false` would override.
    preventFocusOnPress: focusOnPress === false || undefined,
    excludeFromTabOrder: tabStop === false || undefined,
    autoFocus,
    onHoverStart: onMouseHoverChange && ((event: { pointerType: string }) => event.pointerType === "mouse" && onMouseHoverChange(true)),
    onHoverEnd: onMouseHoverChange && ((event: { pointerType: string }) => event.pointerType === "mouse" && onMouseHoverChange(false)),
    onFocus: onFocus && (() => onFocus()),
    onBlur: onBlur && ((event: { relatedTarget: EventTarget | null }) => onBlur({ movedTo: event.relatedTarget })),
  };
}

/** The shape of a button beside a field (`besideField` on `Button` and `ToggleButton`), the `field-control` utility in
 * `style.css`: the field's height (`--field-control-size`) and corners, square when icon-only. One class for every
 * kind of button, so an icon button, a toggle and a text button beside a field never differ in height or shape. */
export const FIELD_CONTROL_CLASS = "field-control";

/** HeroUI's button, in its `variant` (`primary` by default) and `size` (HeroUI's `md` by default, or the project's
 * `xs`). While `pending`, a decorative indicator (a spinner by default) covers the hidden content, which keeps its
 * layout space and accessible name, and the button reports itself busy (`aria-busy`). In a busy `Modal` it is disabled,
 * unless it is `pending`: the pending button is the one control left, and takes the focus the others give up (see
 * `busy.ts`). */
export function Button(props: ButtonBaseProps & {
  variant?: ButtonVariant;
  /** Stands beside a field in one row (`FieldRow`): icon or text, as tall as the field at every width and with the
   * field's corners (`FIELD_CONTROL_CLASS`); an icon-only one is square, a text one keeps its own width. Its `variant`
   * stays the caller's. */
  besideField?: boolean;
  /** `submit` submits the form around it. */
  type?: "button" | "submit";
  /** Shows the pending indicator over the hidden content without changing the button's width, unavailable and busy,
   * while what it started, or the same action begun some other way, runs. */
  pending?: boolean;
  /** A decorative indicator to show while pending, in place of the default spinner. */
  pendingIndicator?: React.ReactNode;
  /** Whether a pending button is dimmed; false keeps its normal opacity while presses remain blocked. */
  dimWhilePending?: boolean;
  /** Why the button cannot act now, which makes it unavailable rather than disabled (see "Buttons" in
   * `docs/conventions/ui-standard.md`): it stays focusable, reads as `aria-disabled` and in HeroUI's disabled style
   * with neither hover fill nor press shrink, and has the reason as its description, from a visually hidden copy inside
   * it, in place of `describedBy`; its name stays the action. A press (click, Enter or Space) does nothing and never
   * reaches `onPress`. The reason is also the button's tooltip, which replaces `tooltip`, and on touch a tap opens it in
   * a popover (see `Tooltip`). `true` is unavailable with no reason, `""` is available (see `./unavailable`). */
  unavailable?: React.ReactNode;
  /** The button's own tooltip while it is available, which the reason replaces while it is unavailable. The button
   * always carries its tooltip itself, so the caller wraps it in no `Tooltip`, and one with no text (`undefined`, `""`)
   * is held back with the button staying in its place. A tooltip that repeats `label` does not describe the button. */
  tooltip?: React.ReactNode;
  /** Where the tooltip opens relative to the button; see `Tooltip`. */
  tooltipPlacement?: ControlTooltipPlacement;
  /** The tooltip opens on keyboard focus only, not on hover. */
  tooltipFocusOnly?: boolean;
  /** A press does not close the tooltip, for a button whose tooltip answers the press. */
  tooltipKeepOpenOnPress?: boolean;
  /** Told when the tooltip opens or closes. */
  onTooltipOpenChange?: (isOpen: boolean) => void;
  /** Marks the button as the current item of a set (`aria-current`). */
  current?: boolean;
  /** Overrides whether the button says it opens a popup (`aria-haspopup`), for a trigger whose press does not always
   * open one. */
  hasPopup?: boolean;
  onPress?: (press: ButtonPress) => void;
}): React.ReactElement {
  const { variant, size, besideField = false, type = "button", pending, pendingIndicator, dimWhilePending = true, unavailable, tooltip, tooltipPlacement, tooltipFocusOnly, tooltipKeepOpenOnPress, onTooltipOpenChange, current, hasPopup, onPress, className, children, ref: forwarded, ...rest } = props;
  // Placed as a field's clear button (`SearchField`, `SelectClearButton`), it takes what makes it the field's.
  const { className: placement, ...fieldClear } = useFieldClear() ?? {};
  const disabled = useDisabled(rest.disabled, pending);
  const ref = useObjectRef(forwarded);
  // React Aria's button drops `aria-busy` from props and exposes a pending button only as disabled.
  useEffect(() => {
    if (!pending) return;
    const element = ref.current;
    element?.setAttribute("aria-busy", "true");
    return () => element?.removeAttribute("aria-busy");
  }, [pending, ref]);
  const indicator = pending && (pendingIndicator ?? <Spinner color="current" size={size === "lg" ? "md" : size === "xs" ? "xs" : "sm"} />);
  const contentId = useId();
  const why = useUnavailable(unavailable);
  useOwnTooltipGuard("Button");
  const text = why.reason ?? tooltip;
  // A tooltip that only repeats the name would be heard twice, as the name and then as the description.
  const describedBy = why.id ?? (rest.describedBy === undefined && why.reason === undefined && tooltip === rest.label ? "" : rest.describedBy);
  const classes = [besideField && FIELD_CONTROL_CLASS, pending && "app-button--pending", size === "xs" && XS_CLASS, pending && !dimWhilePending && "[--disabled-opacity:1]", why.frozen && UNAVAILABLE_BUTTON_CLASS, className, placement].filter(Boolean).join(" ");
  const button = (
    <HeroButton
      {...baseButtonProps({ ...rest, disabled, labelledBy: rest.labelledBy ?? (pending && !rest.label ? contentId : undefined), describedBy })}
      ref={ref}
      {...fieldClear}
      // An unavailable submit button must not submit the form on a native click either.
      type={why.frozen ? "button" : type}
      variant={variant}
      size={size === "xs" ? "sm" : size}
      data-size={size}
      isPending={pending}
      aria-disabled={why.frozen || undefined}
      aria-current={current ? "true" : undefined}
      aria-haspopup={hasPopup}
      onPress={onPress && ((event) => !why.frozen && onPress(toButtonPress(event)))}
      className={classes || undefined}
    >
      {why.element}
      <span id={contentId} className="app-button__content">{children}</span>
      {indicator && <span className="app-button__indicator" aria-hidden="true">{indicator}</span>}
    </HeroButton>
  );
  return (
    <Tooltip content={text} placement={tooltipPlacement} label={rest.label} focusOnly={tooltipFocusOnly} keepOpenOnPress={tooltipKeepOpenOnPress} onOpenChange={onTooltipOpenChange} touchPopover={why.reason !== undefined}>
      {button}
    </Tooltip>
  );
}

export type ButtonProps = React.ComponentProps<typeof Button>;

/** A button the project draws itself, with none of HeroUI's look: for a control that is a whole band or row (a section
 * heading that folds its section) rather than a button among others. It sets `data-focus-visible`, `data-pressed` and
 * `data-hovered` on its element as React Aria does, for the caller's classes to draw those states. */
export function BareButton({ onPress, className, ...rest }: Omit<ButtonBaseProps, "iconOnly" | "size"> & {
  iconOnly?: never;
  size?: never;
  onPress?: (press: ButtonPress) => void;
}): React.ReactElement {
  const disabled = useDisabled(rest.disabled);
  return (
    <AriaButton
      {...baseButtonProps({ ...rest, disabled })}
      onPress={onPress && ((event) => onPress(toButtonPress(event)))}
      className={className}
    />
  );
}
