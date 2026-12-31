import React, { useId } from "react";

import { useT } from "../../i18n/react";
import { TextDisclosure } from "../disclosure/TextDisclosure";
import { DiagnosticLabelContext } from "./DiagnosticBlock";

/** The "Error details" disclosure around details a caller laid out itself, which stand flush under the trigger
 * (`TextDisclosure`'s `code`): code blocks (`DiagnosticBlock`s, each possibly under a heading of its own), or a raw part
 * that sets itself in (a sharing failure's list, `SharingDetails`, indented by its own margin). A `DiagnosticBlock`
 * among them with no `labelledBy` of its own is labelled by the trigger. `label` names it otherwise (an item's Details),
 * and `indented` sets what it holds in under the label, for details that are sentences with code blocks among them
 * rather than code blocks alone. */
export function DetailsDisclosure({ label, indented = false, children }: { label?: string; indented?: boolean; children: React.ReactNode }): React.ReactElement {
  const t = useT();
  const triggerId = useId();
  return (
    // Raw error text is left out of what a dialog lends; an item's own details are part of what it asks.
    <div className="min-w-0 max-w-full" data-dialog-omit={label === undefined || undefined}>
      <TextDisclosure code={!indented} id={triggerId} label={label ?? t("error.diagnostics")} contentClassName="flex min-w-0 max-w-full flex-col gap-3">
        <DiagnosticLabelContext.Provider value={triggerId}>{children}</DiagnosticLabelContext.Provider>
      </TextDisclosure>
    </div>
  );
}
