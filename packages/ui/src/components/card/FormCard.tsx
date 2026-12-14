import React, { useId } from "react";

/** A card on the content panel, with a small heading above it, which the form's controls sit on: the panel's own
 * ground is too near the fields' to set them off, so they lie on the raised card surface, as controls on a surface do.
 * `title` is left out for a card that has its own words. `action` is a control that acts on the whole card (a small
 * button), at the trailing end of the heading's row, under the heading where the row is too narrow for both; it takes
 * a `title`. */
export function FormCard({ title, action, children }: { children: React.ReactNode } & (
  | { title?: undefined; action?: undefined }
  | { title: string; action?: React.ReactNode }
)): React.ReactElement {
  const id = useId();
  const heading = title && <h2 id={id} className="min-w-0 text-sm font-medium text-app-muted">{title}</h2>;
  return (
    <section aria-labelledby={title ? id : undefined} className="flex flex-col gap-2">
      {action ? (
        // The button is taller than the heading's line and padded inside its edges: negative margins keep the row as
        // tall as the line, and seat the button's label on the card's trailing edge (the heading's start once wrapped).
        // They match a `size="sm"` button at 768px and wider (it is taller below that).
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {heading}
          <div className="-mx-3 -my-1.5">{action}</div>
        </div>
      ) : heading}
      <div className="card-fills @container flex flex-col gap-5 rounded-lg border border-transparent bg-(--panel-row) p-4 shadow-(--panel-shadow)">{children}</div>
    </section>
  );
}
