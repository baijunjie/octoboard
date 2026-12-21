import React from "react";

import { Label } from "../../primitives";

/** The rows of a `LabelledGroup` whose controls each carry a name of their own. Every name sits over its
 * control at any width and the rows sit side by side in equal columns above the tablet boundary, one under
 * another below it: a control then has its column's full width, for values too long to share a row with a
 * name. With `stacked` they sit one under another at every width, for more rows than fit side by side. */
export function GroupRows({ children, stacked }: { children: React.ReactNode; stacked?: boolean }): React.ReactElement {
  return <div className={`grid grid-cols-[minmax(0,1fr)] gap-3 ${stacked ? "" : "tablet:grid-flow-col tablet:gap-x-6 tablet:grid-cols-none tablet:auto-cols-fr"}`}>{children}</div>;
}

/** One row of `GroupRows`. `label` is only the visible name: the control is named for assistive
 * technology by its own label, so this is hidden from it rather than read twice. `help` stays outside
 * the hidden name so an interactive help tip remains reachable. A sublabel under a shared field name
 * uses regular text, while independent fields use the same label as standalone controls. */
export function GroupRow({ label, sublabel, help, children }: { label: React.ReactNode; sublabel?: boolean; help?: React.ReactNode; children: React.ReactNode }): React.ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2 text-sm"><span aria-hidden="true">{sublabel ? label : <Label>{label}</Label>}</span>{help}</div>
      {children}
    </div>
  );
}
