import React, { useId, useState } from "react";

import { useT } from "../../i18n/react";
import { usePopoverOwnerProps } from "../hint/popoverOwner";
import { MarkBody } from "../status/MarkBody";
import { AlertButton } from "./AlertButton";
import { CodeToneContext } from "../../i18n/codeTone";
import { Popover, PopoverContent } from "../../primitives";

/** Marks the popover of a Details button, so that a panel it is shown from can tell it is part of that panel: it is
 * portalled out of it (`PopoverOwnerContext` names the panel). */
export const DETAILS_POPOVER = "[data-details-popover]";

/** The Details button of a compact Alert and the popover it opens: a dialog the button names, that Escape
 * closes and gives focus back from. It holds the further explanation in the application's own words, then
 * the raw text that was not written for the reader; the sentence saying what happened and the main remedy
 * are never behind it. The button takes the Alert's status colour (`AlertButton`), and the popover's text
 * keeps the muted small style of the Alert it belongs to. It is as wide as its text asks, up to 24rem and never wider
 * than the window less the popover's 12px of collision padding on each side, and where the window is too short for it
 * the content scrolls (`MarkBody`) above the `actions`, the controls of a recovery, which are given a function that
 * closes the popover. */
export function DetailsButton({ id, actions, children }: { id?: string; actions?: (close: () => void) => React.ReactNode; children: React.ReactNode }): React.ReactElement {
  const t = useT();
  const label = t("error.details");
  const owner = usePopoverOwnerProps();
  const popupId = useId();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <AlertButton id={id} kind="details" size="sm">{label}</AlertButton>
      <PopoverContent
        placement="bottom end"
        label={label}
        id={popupId}
        className="control-fills flex max-w-[min(24rem,calc(100vw-1.5rem))] flex-col"
        dialogClassName="flex min-h-0 flex-col gap-2 p-3 text-sm text-app-muted [overflow-wrap:anywhere]"
        data-details-popover=""
        {...owner}
      >
        {/* The popover is not on the Alert's fill, so its chips leave the Alert's tone and take their own. */}
        <CodeToneContext.Provider value={undefined}>
          <MarkBody popupId={popupId}>{children}</MarkBody>
          {actions && <div className="flex shrink-0 justify-end">{actions(() => setOpen(false))}</div>}
        </CodeToneContext.Provider>
      </PopoverContent>
    </Popover>
  );
}
