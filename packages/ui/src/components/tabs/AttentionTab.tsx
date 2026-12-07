import { TriangleAlert } from "lucide-react";
import React, { useRef, useState } from "react";

import { useT } from "../../i18n/react";
import { Tab, Tooltip, useKeyboardModality } from "../../primitives";

/**
 * A text tab whose panel may need attention (a warning or a failure). One that does is named so, `label` and that it needs
 * attention in one message, and a tooltip beside the tab says it, an anchored `Tooltip` placed against the tab itself, since
 * the tab is the control and nothing can be nested in it, so the glyph after the label is decorative. It opens while the
 * pointer is on the tab and while the tab has keyboard focus (by react-aria's input modality, not `:focus-visible`, so a
 * press with the mouse that focuses the tab does not). The tab's accessible name already says it needs attention, so the
 * tooltip is not linked to the tab. The rest of the props are the `Tab`'s.
 */
export function AttentionTab({ label, attention, ...tab }: { label: string; attention: boolean } & Omit<React.ComponentProps<typeof Tab>, "label" | "children" | "ref" | "onHoverChange" | "onFocus" | "onBlur">): React.ReactElement {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const isFocusVisible = useKeyboardModality();
  return (
    <Tab
      {...tab}
      ref={ref}
      label={attention ? t("configuration.import.tab.attention", { tab: label }) : undefined}
      onHoverChange={setHovered}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      {label}
      {attention && (
        <>
          <TriangleAlert className="size-3.5 shrink-0 text-warning-soft-foreground" />
          <Tooltip trigger="anchored" content={t("configuration.import.tab.attentionTip")} anchor={ref} placement="end" hovered={hovered || (focused && isFocusVisible)} immediate={focused} />
        </>
      )}
    </Tab>
  );
}
