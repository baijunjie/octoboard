import { ChevronDown } from "lucide-react";
import React, { useEffect, useRef } from "react";

import { ringForAutomaticFocus } from "../../input/lastInput";
import { Button } from "../../primitives";
import { afterFrames } from "../focus/afterFrames";
import { isInView } from "../focus/menuFocus";
import { PopoverHint } from "../hint/hintPopover";
import { usePopoverOwnerProps } from "../hint/popoverOwner";
import { DotStatusBadge } from "./DotStatusBadge";
import { MarkBody } from "./MarkBody";
import { NO_TINT_CLASS } from "./noTintClass";
import type { StatusBadgeColor } from "./StatusBadge";

/** The frames the popover's own focus restore (one after it has left the document) takes before the pill is focused. */
const POPOVER_RESTORE_FRAMES = 2;

/**
 * A state as a pill with a disclosure chevron that opens its details in a popover (`PopoverHint`), for a row whose status
 * has more to say than its word (what is not set, why, since when) and, in `actions`, what to do about it. Unlike a
 * `StatusMark`, which is a glyph and stays a quiet note, the pill is a control: a resting mouse opens the popover, and a
 * click, a tap, assistive technology or the keyboard open it with focus inside. `label` names the button (the state, and
 * what it is the state of), `popoverLabel` the popover, and `children` is the details, given what closes the popover.
 * `actions` stand under the details, past a groove, each button of the one size the popover's buttons share (`sm`),
 * and are given `close` and `openDialog`: an action that opens a dialog goes through `openDialog(open)`, which closes the
 * popover, lets it give focus back, puts focus on the pill and only then calls `open`, so the dialog's own return of focus
 * on close lands on the pill and not on whatever the page falls back to once the popover is gone.
 */
export function StatusPill({ label, popoverLabel, color, words, children, actions }: {
  label: string;
  popoverLabel: string;
  color: StatusBadgeColor;
  words: string;
  children: React.ReactNode;
  actions?: (close: () => void, openDialog: (open: () => void) => void) => React.ReactNode;
}): React.ReactElement {
  const owner = usePopoverOwnerProps();
  const pill = useRef<HTMLElement | null>(null);
  const pending = useRef<(() => void) | null>(null);
  // A dialog never opens for a row that went away while the popover was handing focus back.
  useEffect(() => () => pending.current?.(), []);
  return (
    <PopoverHint
      label={popoverLabel}
      clickOpens
      contentClassName="flex flex-col"
      bodyClassName="flex min-h-0 flex-col gap-2"
      contentProps={{ "data-status-mark-popover": "", ...owner }}
      onClosed={({ trigger }) => { pill.current = trigger; }}
      trigger={({ expanded: _, popupId: __, ...wiring }) => (
        <Button
          {...wiring}
          // On a `BadgeRow`'s line of badges alone, the negative margin takes back the padding, which would make that line
          // taller than its badges.
          data-status-mark=""
          variant="ghost"
          label={label}
          className={`${NO_TINT_CLASS} -mx-1 h-auto min-h-0 w-auto min-w-0 shrink-0 rounded-full px-1 py-0.5 data-under-name:-my-0.5 align-baseline text-[length:inherit] leading-[inherit] font-normal whitespace-nowrap`}
        >
          <DotStatusBadge color={color} separated={false}>
            {words}
            <ChevronDown className="m-0 size-3 shrink-0" />
          </DotStatusBadge>
        </Button>
      )}
    >
      {({ close, popupId }) => (
        <>
          <MarkBody popupId={popupId}>{children}</MarkBody>
          {actions && (
            // A groove across the popover's full width, through its `p-2` padding, sets the actions apart from the details, as
            // on the other floating surfaces with a shadow.
            <div className="groove-t -mx-2 mt-1 flex shrink-0 flex-wrap justify-end gap-2 px-2 pt-2">
              {actions(close, (open) => {
                close();
                pending.current?.();
                pending.current = afterFrames(POPOVER_RESTORE_FRAMES, () => {
                  pending.current = null;
                  const trigger = pill.current;
                  if (trigger?.isConnected && isInView(trigger)) {
                    ringForAutomaticFocus();
                    trigger.focus({ preventScroll: true });
                  }
                  open();
                });
              })}
            </div>
          )}
        </>
      )}
    </PopoverHint>
  );
}
