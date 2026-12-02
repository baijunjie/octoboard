import type React from "react";

import { TextDisclosure } from "../disclosure/TextDisclosure";

/** A disclosure, collapsed until asked, over what an option covers: a `TextDisclosure` whose trigger is a real button
 * with a name that stays put, its state carried by `aria-expanded` and the triangle, described by the option it
 * belongs to (`describedBy`). Its triangle starts at the edge of the column it is placed in, and the expanded content
 * aligns with its label. It is no heading and stays as the user left it while shown. */
export function OptionDetails({ describedBy, name, children }: {
  describedBy: string;
  name: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <TextDisclosure describedBy={describedBy} label={name}>
      {children}
    </TextDisclosure>
  );
}
