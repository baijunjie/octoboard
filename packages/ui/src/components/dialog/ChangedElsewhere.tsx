import React from "react";

import { Button } from "../../primitives";
import { StatusAnnouncer } from "../announce/StatusAnnouncer";

/** The line a form dialog shows when the record it edits changed elsewhere while the user was editing (`changed`): what
 * happened, announced, and Reload, which drops the edits for the current record. The dialog keeps the edits and holds
 * Save while it shows. The announcer stays mounted for the dialog's life, so the text is spoken when it appears. Reload
 * removes the button focus was on, so the caller passes the `useHandoffAfterRemoval` function it owns as `handoffFrom`,
 * which the line calls for its own element. */
export function ChangedElsewhere({ changed, text, reloadLabel, onReload, handoffFrom }: {
  changed: boolean;
  text: string;
  reloadLabel: string;
  onReload: () => void;
  handoffFrom: (from: string) => React.ReactElement;
}): React.ReactElement {
  return (
    <>
      {changed && (
        <div data-changed-elsewhere className="flex items-center justify-between gap-4 text-sm">
          {handoffFrom("[data-changed-elsewhere]")}
          <p>{text}</p>
          <Button size="sm" variant="secondary" className="shrink-0" onPress={onReload}>{reloadLabel}</Button>
        </div>
      )}
      <StatusAnnouncer text={changed ? text : undefined} />
    </>
  );
}
