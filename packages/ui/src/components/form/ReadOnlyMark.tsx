import { LockKeyhole } from "lucide-react";
import React from "react";

import { useT } from "../../i18n/react";
import { OutsideFieldParts, Tooltip } from "../../primitives";

/** The field itself announces read-only. Its description adds why, without an extra tab stop. */
export function ReadOnlyMark({ reason, descriptionId }: { reason?: string; descriptionId: string }): React.ReactElement {
  const t = useT();
  return (
    <OutsideFieldParts>
      {reason && <span id={descriptionId} className="sr-only select-none">{reason}</span>}
      <Tooltip trigger="mark" phrasing content={reason || t("common.readOnly")} className="pointer-events-auto inline-flex size-6 shrink-0 cursor-help items-center justify-center text-app-muted">
        <LockKeyhole className="size-3.5" />
      </Tooltip>
    </OutsideFieldParts>
  );
}
