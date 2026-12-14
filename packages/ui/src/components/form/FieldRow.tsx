import type React from "react";

/** One row of a field and what stands beside it: another field, an icon button or a text button. The row centres them
 * on one line and spaces them `--field-row-gap` (8px) apart, the gap the app puts between controls in a row, so a
 * button never sits closer to its field than the next field would. The field grows and may shrink (the caller gives it
 * `min-w-0 flex-1`); a button beside it, icon or text, is a standard button at the default size (never `sm`/`xs` or a row's
 * 24px `IconToggle`), which is the field's height at every width and square when icon-only. `className` places and sizes the row in its parent.
 * `align="start"` puts them level with the top, for a field that is taller than a line (a text area) with a button beside it.
 *
 * `labelled` is for a select whose label stands beside it (`OptionSelect`'s `besideLabel`), which draws its label and
 * trigger as two cells of its parent's grid: the row becomes that grid, the label's column sized to the label and the
 * trigger's taking the rest, and what follows the select takes a column of its own, sized to it, at the same gap. See
 * "Pointer target size" in `docs/conventions/ui-accessibility.md`. */
export function FieldRow({ labelled = false, align = "center", className, children }: { labelled?: boolean; align?: "center" | "start"; className?: string; children: React.ReactNode }): React.ReactElement {
  const layout = labelled ? "grid grid-cols-[auto_minmax(0,1fr)] grid-flow-col" : "flex";
  return <div className={`${layout} min-w-0 ${align === "start" ? "items-start" : "items-center"} gap-(--field-row-gap) ${className ?? ""}`}>{children}</div>;
}
