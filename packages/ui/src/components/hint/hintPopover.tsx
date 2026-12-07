import React, { useEffect, useId, useRef, useState } from "react";

import { isImeKey } from "../../input/imeKey";
import { keepsEscape } from "../focus/keepsEscape";
import { useStableHandler } from "../hooks/useLatest";
import { type ButtonPress, FloatingPopover, type OverlayPlacement, Popover, PopoverDialog, TOOLTIP_OFFSET, TOOLTIP_PLACEMENT, tooltipSurfaceClassName } from "../../primitives";

/** How long the pointer rests on the trigger before the panel floats in. */
export const HOVER_OPEN_DELAY_MS = 250;
/** How long the pointer may be off both the trigger and the panel before the panel goes, so that
 * crossing the gap between them does not close it. */
export const HOVER_CLOSE_DELAY_MS = 150;
/** How often a hold (`holdsOpen`) is asked about while the grace waits on it, so that the panel is dealt with soon
 * after the surface it held goes. */
const HOLD_POLL_MS = 50;

/** Whether `target` is inside either of `elements`. */
function insideAny(target: EventTarget | null, ...elements: Array<Element | null>): boolean {
  return target instanceof Node && elements.some((element) => element?.contains(target));
}

/** Whether Escape aimed at `target` belongs to it rather than to a panel that holds no focus: what
 * keeps it from a floating pane (`keepsEscape`: a shell terminal, a text field with text in it), and
 * any terminal, the agent's too, whose program takes Escape as an interrupt. */
export function keepsEscapeFromPanel(target: Element | null): boolean {
  return keepsEscape(target) || target?.closest(".xterm") != null;
}

/**
 * A floating panel that a mouse resting on its trigger opens, without moving focus, and that stays
 * open while the pointer is on the trigger or the panel: the timers, the trigger's hover handlers,
 * the panel's pointer enter and leave, and the document's Escape and outside-press watch, which
 * react-aria's non-modal popover does not do itself.
 *
 * Only a mouse hovers (touch and pen never open it). `hovered` is whether the hover has opened the
 * panel; `pressed` is whether a press holds it open instead, in its own modal form, so that leaving
 * does not close it.
 *
 * The watch's Escape is the panel's only where focus is not in a target that keeps the key
 * (`keepsEscapeFromPanel`), and never while an input method is composing; `yieldsEscape` lets a
 * caller stand aside for more. The key the panel takes is consumed, so it neither reaches the
 * terminal nor closes a drawer.
 * An outside press is one beyond the trigger, the panel and what `isInside` adds. Both end in
 * `onDismiss`.
 *
 * While `holdsOpen` says a surface the panel opened is up (a popover portalled out of it), the grace
 * does not close the panel, however the pointer left: the browser fires the panel's pointer leave when
 * that surface goes modal, though the pointer did not move. The hold is asked again every `HOLD_POLL_MS`;
 * once the surface is gone the panel closes at once, unless the pointer is then resting on the panel or the
 * trigger.
 */
function useHoverPopover({
  pressed = false,
  isInside,
  yieldsEscape,
  holdsOpen,
  onDismiss,
}: {
  pressed?: boolean;
  isInside?: (target: EventTarget | null) => boolean;
  yieldsEscape?: (event: KeyboardEvent) => boolean;
  holdsOpen?: () => boolean;
  onDismiss: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const cancelTimers = () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
  };
  useEffect(() => cancelTimers, []);
  /** Shuts the hover-opened panel at once. */
  const close = useStableHandler(() => {
    cancelTimers();
    setHovered(false);
  });
  const dismiss = useStableHandler(onDismiss);
  const held = useStableHandler(() => holdsOpen?.() === true);
  /** Starts the grace that ends the hover, put off for as long as `holdsOpen` says so. */
  const startGrace = () => {
    clearTimeout(closeTimer.current);
    let wasHeld = false;
    const settle = () => {
      if (held()) {
        wasHeld = true;
        closeTimer.current = setTimeout(settle, HOLD_POLL_MS);
        return;
      }
      // The leave that started the grace may have been the page going inert under a pointer that never moved: once
      // the hold ends, a pointer still resting on the panel or the trigger keeps it open.
      if (wasHeld && (panel.current?.matches(":hover") || trigger.current?.matches(":hover"))) return;
      setHovered(false);
    };
    closeTimer.current = setTimeout(settle, HOVER_CLOSE_DELAY_MS);
  };
  const check = useStableHandler((event: KeyboardEvent | PointerEvent) => {
    if (event instanceof KeyboardEvent) {
      if (event.key !== "Escape" || isImeKey(event) || yieldsEscape?.(event)) return;
      if (keepsEscapeFromPanel(event.target instanceof Element ? event.target : null)) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return;
    }
    if (insideAny(event.target, trigger.current, panel.current) || isInside?.(event.target)) return;
    dismiss();
  });

  useEffect(() => {
    if (!hovered) return;
    document.addEventListener("pointerdown", check, true);
    document.addEventListener("keydown", check, true);
    return () => {
      document.removeEventListener("pointerdown", check, true);
      document.removeEventListener("keydown", check, true);
    };
  }, [hovered]);

  const onMouseHoverChange = (isHovered: boolean) => {
    cancelTimers();
    if (isHovered) {
      if (!hovered && !pressed) openTimer.current = setTimeout(() => setHovered(true), HOVER_OPEN_DELAY_MS);
    } else if (!pressed) {
      startGrace();
    }
  };

  return {
    hovered,
    trigger,
    panel,
    close,
    onMouseHoverChange,
    /** For the panel's element: the pointer inside it keeps it open. */
    panelProps: {
      onPointerEnter: (event: React.PointerEvent) => {
        if (event.pointerType === "mouse") clearTimeout(closeTimer.current);
      },
      onPointerLeave: (event: React.PointerEvent) => {
        if (event.pointerType !== "mouse" || pressed) return;
        startGrace();
      },
    },
  };
}

/** How the surface is open: `hover` is a mouse resting on the trigger (no focus moved, non-modal),
 * `press` is a tap, a pen, assistive technology or the keyboard (focus inside, modal). */
type HoverPopoverForm = "hover" | "press";

/** What the trigger is wired with: spread on a `Button` (`ref`, `focusOnPress`, `onPress`, `onMouseHoverChange`,
 * `expanded`; not `popupId`), or picked from for a wrapper that names them its own way. */
interface HoverPopoverTrigger {
  ref: React.RefObject<HTMLButtonElement | null>;
  /** Nothing a press does takes focus: a mouse click does nothing, and a tap must not pull focus off
   * the terminal or an editor. */
  focusOnPress: false;
  onPress: (press: ButtonPress) => void;
  onMouseHoverChange: (hovered: boolean) => void;
  expanded: boolean;
  /** The id of the surface's dialog. */
  popupId: string;
}

/**
 * A floating surface for interactive content, a body that holds a control or
 * text to select. A tooltip is `role="tooltip"`, described to its trigger, and can hold neither focus nor a
 * control, so this is a dialog popover drawn on the same surface (`tooltipSurfaceClassName`).
 *
 * Inputs: a mouse resting on the trigger opens it without moving focus (non-modal, `aria-modal="false"`,
 * `data-escape-topmost`); a mouse click opens nothing; a tap, a pen, assistive technology and the keyboard
 * open it with focus inside (modal), and such a press on a hover-opened surface turns it into that form.
 * After any close but the grace's own, a pointer still resting on the trigger does not open it again until
 * it has left and come back. No press takes focus on its own (`focusOnPress={false}`), so a tap does not pull focus off
 * the terminal or an editor before the surface decides where focus goes.
 *
 * The hover form is `aria-modal="false"` because the window's check for an open modal matches every dialog without
 * it, and would hold F6, window shortcuts, Back / Forward and floating panes while the surface is merely open. It is
 * focusable without being a tab stop (`tabIndex={-1}`), so a mouse press on its text leaves focus in it rather than on
 * the page, where a focus-containing dialog under it would take focus back a frame later and end the drag selecting
 * the text. Holding no focus, it leaves Escape to where focus is: not taken in a terminal, a text field holding text,
 * or while an input method composes. The press form is a modal popover, Escape and an outside press closing it.
 *
 * A surface that holds others (the rail's quota panel holds status marks) tags the popovers it opens with
 * `PopoverOwnerContext`: a press inside one is not outside the panel, the panel stays open while the pointer crosses
 * into it, Escape goes to the popover first where it would take it, and while one is open the hover form stays open
 * whatever the pointer does (a modal one makes the panel inert, and the browser then reports a pointer leave the user
 * never made), closing a short grace after it unless the pointer rests on the panel or its trigger. The dialog is named
 * by what the surface is, never by the text it holds.
 *
 * Props:
 * - `trigger` draws the trigger from the wiring it is handed.
 * - `children` is the body, given a function that closes the surface, the form it is open in and the id of
 *   its dialog.
 * - `label` names the dialog. It must not be the text the body holds, or a screen reader says it twice (the
 *   dialog's name, then its content): a body of one line is named by what the line is about instead.
 * - `placement` and `offset` default to the tooltip's; `contentClassName` and `bodyClassName` style the
 *   surface and its body; `contentProps` adds `data-*` attributes (a marker for what watches presses outside itself).
 * - `isInside`, `yieldsEscape` and `holdsOpen` are for a surface that holds others (see `useHoverPopover`).
 * - `clickOpens` is for a trigger that is a pressable control of its own (a status pill, not a mark): a mouse click
 *   opens the press form as a tap does, where otherwise a mouse click opens nothing.
 * - `onOpenChange` is told when it opens or closes, `onClosed` when it closes and whether it was the press form.
 *   `onClosed` comes before the surface has left the document, and the press form returns focus to its trigger only
 *   once it has: a caller that then moves focus elsewhere waits for the removal first.
 */
export function PopoverHint({
  trigger,
  label,
  placement,
  offset,
  contentClassName,
  bodyClassName,
  contentProps,
  isInside,
  yieldsEscape,
  holdsOpen,
  clickOpens = false,
  onOpenChange,
  onClosed,
  children,
}: {
  trigger: (wiring: HoverPopoverTrigger) => React.ReactElement;
  label: string;
  placement?: OverlayPlacement;
  offset?: number;
  contentClassName?: string;
  bodyClassName?: string;
  /** Extra attributes on the floating element (a marker for what watches presses outside itself). */
  contentProps?: Record<`data-${string}`, string>;
  isInside?: (target: EventTarget | null) => boolean;
  yieldsEscape?: (event: KeyboardEvent) => boolean;
  holdsOpen?: () => boolean;
  clickOpens?: boolean;
  onOpenChange?: (open: boolean) => void;
  onClosed?: (closed: { wasPressed: boolean; trigger: HTMLElement | null }) => void;
  children: (surface: { close: () => void; form: HoverPopoverForm; popupId: string }) => React.ReactNode;
}): React.ReactElement {
  const [pressed, setPressed] = useState(false);
  const popupId = useId();
  // Set by a close that is not the grace's own (Escape, an outside press, an action): the pointer may
  // still be resting on the trigger, where the hover would open it again. The hover is armed again once
  // a move of the pointer is seen outside the trigger and the surface.
  const rested = useRef(false);
  const hover = useHoverPopover({ pressed, isInside, yieldsEscape, holdsOpen, onDismiss: () => close() });
  const { trigger: triggerRef, panel } = hover;
  const mode: HoverPopoverForm | null = pressed ? "press" : hover.hovered ? "hover" : null;
  const open = mode !== null;
  // The form it is drawn in stays as it was through its exit: a swap to the press form then would mount
  // react-aria's dialog, which takes focus as it mounts.
  const [form, setForm] = useState<HoverPopoverForm>("press");
  if (mode && mode !== form) setForm(mode);

  const close = useStableHandler(() => {
    rested.current = true;
    hover.close();
    setPressed(false);
    onClosed?.({ wasPressed: pressed, trigger: triggerRef.current });
  });
  useEffect(() => onOpenChange?.(open), [open]);

  useEffect(() => {
    if (open || !rested.current) return;
    const onPointerMove = (event: PointerEvent) => {
      if (insideAny(event.target, triggerRef.current, panel.current)) return;
      rested.current = false;
      document.removeEventListener("pointermove", onPointerMove, true);
    };
    document.addEventListener("pointermove", onPointerMove, true);
    return () => document.removeEventListener("pointermove", onPointerMove, true);
  }, [open]);

  const onPress = (press: ButtonPress) => {
    // Where a pointer can hover, the surface is the hover's: a mouse click does nothing (and does not
    // cancel a pending hover-open), unless the trigger is a control a click is meant to open.
    if (press.pointerType === "mouse" && !clickOpens) return;
    if (pressed) {
      close();
      return;
    }
    // A press of another kind on a hover-opened surface turns it into the press-opened one.
    hover.close();
    setPressed(true);
  };
  const onMouseHoverChange = (hovered: boolean) => {
    if (hovered && rested.current) return;
    hover.onMouseHoverChange(hovered);
  };
  return (
    // The popover root only supplies the panel's styling and the trigger's popup attributes: the state is
    // held here, since the trigger's own press would toggle it where this opens by the kind of press.
    <Popover open={open} onOpenChange={() => {}}>
      {trigger({
        ref: triggerRef,
        focusOnPress: false,
        onPress,
        onMouseHoverChange,
        expanded: open,
        popupId,
      })}
      {/* Keyed by the form so that a turn from hover to press mounts the overlay afresh: its focus scope
          then records the trigger as the place to give focus back to, as for a press from scratch,
          rather than whatever held focus while the surface was hover-opened. */}
      <FloatingPopover
        key={form}
        open={open}
        nonModal={form === "hover"}
        anchor={triggerRef}
        placement={placement ?? TOOLTIP_PLACEMENT}
        offset={offset ?? TOOLTIP_OFFSET}
        {...contentProps}
        data-escape-topmost={mode === "hover" ? "" : undefined}
        onOpenChange={(isOpen) => {
          if (!isOpen) close();
        }}
        className={`${tooltipSurfaceClassName} ${contentClassName ?? ""}`}
      >
        {form === "hover" ? (
          // Focusable but no tab stop: a mouse press on the panel's text has to leave focus in the panel, or a
          // focus-containing dialog it floats over (react-aria's `FocusScope contain`) takes focus back a frame
          // later and the drag-selection collapses.
          <div ref={panel} id={popupId} role="dialog" tabIndex={-1} aria-label={label} aria-modal="false" className={`outline-none ${bodyClassName ?? ""}`} {...hover.panelProps}>
            {children({ close, form, popupId })}
          </div>
        ) : (
          <PopoverDialog id={popupId} label={label} className={`outline-none ${bodyClassName ?? ""}`}>
            {children({ close, form, popupId })}
          </PopoverDialog>
        )}
      </FloatingPopover>
    </Popover>
  );
}
