import React, { useId } from "react";

import { StickyHeading } from "../../components/scroll/StickyHeading";
import { FadeOverflow } from "../../components/text/FadeOverflow";

/** A group of rows in the Skills and plugins section, under the Settings group heading (`StickyHeading`, which pins to
 * the section's scroller as a `SettingsGroup`'s does): its title with how many rows it holds, and the rows (`ListItem`s)
 * as a list named by that heading. `motionKey` names the group for the list motion of the lists around it. */
export function ListGroup({ title, count, motionKey, children }: { title: string; count: number; motionKey: string; children: React.ReactNode }): React.ReactElement {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-list-motion={motionKey}>
      <StickyHeading variant="group" id={headingId}>
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex min-w-0"><FadeOverflow as="span" dir="auto" className="min-w-0" titleWhenClipped={title}>{title}</FadeOverflow></span>
          <span className="shrink-0 text-app-muted">{count}</span>
        </span>
      </StickyHeading>
      <div role="list" aria-labelledby={headingId}>{children}</div>
    </section>
  );
}

/** A row of a `ListGroup`'s list, named for the list motion by `motionKey`, divided from the next by a hairline that the
 * last one leaves out. What it holds (a `SettingRow`, a `PressableListRow`'s press area) draws no divider of its own. */
export function ListItem({ motionKey, children }: { motionKey: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div role="listitem" data-list-motion={motionKey} className="hairline-b [&:not(:has(~[data-list-motion]))]:border-b-0">
      {children}
    </div>
  );
}
