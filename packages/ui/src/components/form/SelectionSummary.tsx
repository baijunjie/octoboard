import React from "react";

import { useT } from "../../i18n/react";
import { Button } from "../../primitives";
import { FlatCard } from "../card/FlatCard";

/**
 * What a list of checkboxes shows above it: the toggle that chooses all of them or none (`allChosen` says which it
 * will do, `onToggle` does it), then how many are chosen of `total`. It is a fragment for a header row of the caller's
 * (a flex row with `gap-2`). The toggle comes first, its label over the boxes it acts on (in a `heading` row, the button's own inset taken
 * back; elsewhere the row has no room for that, its focus ring being clipped at the start edge); the count is the bare fraction on screen, drawn left to right as a count is, and the full plural sentence to a
 * screen reader. `heading` makes the count the heading of the `FlatCard` the row is the header of; without it the count
 * is plain text. `toggleRef` is the toggle, for a caller that moves focus onto it. `hideToggle` leaves it out (nothing
 * shown to act on).
 */
export function SelectionSummary({ allChosen, selected, total, onToggle, heading = false, hideToggle = false, toggleRef }: {
  allChosen: boolean;
  selected: number;
  total: number;
  onToggle: () => void;
  heading?: boolean;
  hideToggle?: boolean;
  toggleRef?: React.Ref<HTMLButtonElement>;
}): React.ReactElement {
  const t = useT();
  const count = (
    <>
      <span aria-hidden="true" dir="ltr">{t("common.selectedFraction", { count: selected, total })}</span>
      <span className="sr-only">{t("common.selectedOf", { count: selected, total })}</span>
    </>
  );
  return (
    <>
      {!hideToggle && (
        <span className={heading ? "flex shrink-0 -ms-2" : "flex shrink-0"}>
          <Button ref={toggleRef} size="xs" variant="ghost" onPress={onToggle}>
            {t(allChosen ? "common.deselectAll" : "common.selectAll")}
          </Button>
        </span>
      )}
      {heading
        ? <FlatCard.Heading quiet className="shrink-0 tabular-nums">{count}</FlatCard.Heading>
        : <span className="shrink-0 text-sm tabular-nums">{count}</span>}
    </>
  );
}
