import React from "react";

import { BareButton } from "../../primitives";
import { ListItem } from "./ListGroup";

/**
 * A row of a `ListGroup` that is itself a button, for the lists of the Skills and plugins section (installed skills and
 * plugins, marketplaces): the first line is `name` (the button, named by `label`) with its `badges`, `below` is what
 * the row says under it in the muted text size, and `children` are its controls at its end, which stay separate controls
 * above the press area (a stretched `::after` of the name button covers the whole row). The row is a grid of the text and
 * the controls, and `extra` adds lines to it that share the controls' column. *
 * A click on any of the row's text outside the controls and the name button opens it as well, since a clipped description
 * (masked, so a layer above the press area) would otherwise swallow it.
 *
 * The row is its own stacking context (`isolate`), so the controls' `z-10` above the press area never outranks a sticky
 * group heading the row scrolls under.
 *
 * The press target, its hover fill and its keyboard focus ring are one rounded shape that grows past the text by the
 * row fill inset on both sides, so the text keeps the alignment of the group heading, and that sits inside the row's
 * vertical padding, clear of the dividers `ListItem` draws.
 */
export function PressableListRow({ motionKey, label, name, badges, below, extra, onPress, children }: {
  motionKey: string;
  label: string;
  name: string;
  badges?: React.ReactNode;
  below: React.ReactNode;
  /** Further lines on the row's own two-column grid, each a `col-span-2 grid grid-cols-subgrid` item whose second cell sits
   * in the controls' column, so a control there lines up with `children`. */
  extra?: React.ReactNode;
  onPress: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <ListItem motionKey={motionKey}>
      {/* A click on the row's text that no control took opens it too: a clipped description is masked (a stacking context
          painted above the stretched `::after`), so the press area alone would let it swallow the click. */}
      <div
        className="relative isolate -mx-(--row-fill-inset) my-1 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 rounded-md px-(--row-fill-inset) py-3 hover:bg-panel-hover tablet:gap-x-6"
        onClick={(event) => {
          if (event.defaultPrevented || (event.target as Element).closest("button, a, input, label, [role=switch], [role=button], [role=menuitem]")) return;
          onPress();
        }}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
            <BareButton
              label={label}
              className="min-w-0 rounded-md text-start break-words outline-none after:absolute after:inset-0 after:rounded-md after:content-[''] ui-keyboard-focus:after:ring-2 ui-keyboard-focus:after:ring-inset ui-keyboard-focus:after:ring-focus"
              onPress={onPress}
            >
              <span dir="auto">{name}</span>
            </BareButton>
            {badges}
          </div>
          <div className="text-sm text-app-muted">{below}</div>
        </div>
        <div className="relative z-10 flex shrink-0 items-center justify-end gap-1">{children}</div>
        {extra}
      </div>
    </ListItem>
  );
}
