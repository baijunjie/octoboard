import React from "react";

import { BadgedControl, Button, type ButtonPress } from "../primitives";

/** The hover and pressed fills of a control on the window chrome (the rail's avatars and buttons, the top bar's
 * buttons and panel toggles), from the chrome's two tints (`styles/surfaces.css`), translucent so they read on the native
 * material as well as on the browser's opaque chrome colour: `--chrome-hover` under the pointer, and while pressed
 * `--chrome-active`, the tint a current item also takes. Every button of the top bar and the rail takes its fills from here or
 * `CHROME_CURRENT_FILLS`, so they cannot drift apart (the breadcrumb's marks take the chrome's hover tint through `.chrome-fills` instead). HeroUI's button takes its fills from these custom properties, and its hover rule comes
 * after its pressed one, so a pointer press would keep the hover fill; while pressed the hover fill is the pressed one
 * too, so a press shows the pressed fill whichever input made it. */
export const CHROME_BUTTON_FILLS =
  "[--button-bg-hover:var(--chrome-hover)] [--button-bg-pressed:var(--chrome-active)] active:[--button-bg-hover:var(--chrome-active)] ui-pressed:[--button-bg-hover:var(--chrome-active)]";

/** The fills of the rail's current page button (Scheduled tasks, Remote devices), and of a toggle whose panel is
 * open, as the current workspace's avatar is (`Rail.tsx`): its resting fill is also what it keeps under the pointer and while pressed, so pointing at it never
 * makes it paler. */
export const CHROME_CURRENT_FILLS =
  "[--button-bg:var(--chrome-active)] [--button-bg-hover:var(--chrome-active)] [--button-bg-pressed:var(--chrome-active)]";

/** A press on any of the window chrome's controls (the top bar's, the rail's) must leave keyboard
 * focus on the terminal, so every one of them is built from this. Its `tooltip` is its tooltip;
 * a control on the rail opens it toward the content (`tooltipPlacement`). */
export function ChromeButton({
  id,
  label,
  onPress,
  children,
  badge,
  isDisabled,
  onMouseHoverChange,
  expanded,
  controls,
  popupId,
  regionId,
  paneToggle,
  selected,
  current,
  onBlur,
  buttonRef,
  noTooltip,
  tooltipPlacement,
  className = "",
}: {
  id?: string;
  label: string;
  /** Called with the press, so a caller can tell a keyboard activation from a pointer's. */
  onPress: (event: ButtonPress) => void;
  children: React.ReactNode;
  badge?: React.ReactNode;
  isDisabled?: boolean;
  /** For a button that shows or hides a region: whether the region is shown, as `aria-expanded`;
   * `controls` is the region's id, which `data-pane-toggle` carries too: `aria-controls` is for
   * assistive technology and may not survive the component library, so code that must recognise the
   * toggle in the DOM (`usePanePeekPointer`) matches `data-pane-toggle`. */
  expanded?: boolean;
  controls?: string;
  /** For a button that opens a floating panel: the panel's id, as `aria-controls`. Unlike `controls`
   * it does not mark the button as a pane toggle. */
  popupId?: string;
  /** For a button that shows or hides one part of a pane: the part's id, as `aria-controls`, given
   * only while the part is in the document. Unlike `controls` it does not mark a pane toggle. */
  regionId?: string;
  /** For a button that floats a pane in while the pointer is on it: the pane's id (`PANE_ID`), as
   * `data-pane-toggle`, so the pane's pointer watch counts the button as part of it. */
  paneToggle?: string;
  /** The button shows something that is on, such as a panel that is open: it keeps the fills of a
   * pressed button. */
  selected?: boolean;
  /** The button is the current item of a set (the rail's Scheduled tasks or Remote devices while its page shows):
   * `aria-current`, drawn with `CHROME_CURRENT_FILLS`. */
  current?: boolean;
  onBlur?: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  /** The button has no tooltip, for one that shows what it says some other way (hovering it floats its
   * panel in); `label` is still its accessible name. */
  noTooltip?: boolean;
  /** Called as a mouse pointer enters or leaves the button; touch and pen are ignored. */
  onMouseHoverChange?: (hovered: boolean) => void;
  tooltipPlacement?: "end";
  /** Layout classes for the button, beside its fills. */
  className?: string;
}): React.ReactElement {
  const control = (
    <Button
      tooltip={noTooltip ? "" : label}
      tooltipPlacement={tooltipPlacement}
      id={id}
      ref={buttonRef}
      iconOnly
      disabled={isDisabled}
      size="sm"
      variant="ghost"
      label={label}
      expanded={expanded}
      controls={controls ?? regionId ?? popupId}
      current={current}
      data-pane-toggle={paneToggle ?? controls}
      focusOnPress={false}
      onBlur={onBlur}
      className={`shrink-0 ${selected || current ? CHROME_CURRENT_FILLS : CHROME_BUTTON_FILLS} ${className}`}
      onPress={onPress}
      onMouseHoverChange={onMouseHoverChange}
    >
      {children}
    </Button>
  );
  return <BadgedControl badge={badge}>{control}</BadgedControl>;
}
