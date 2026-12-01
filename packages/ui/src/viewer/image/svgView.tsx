import { CodeXml, Image as ImageIcon } from "lucide-react";
import React from "react";

import { useT } from "../../i18n/react";
import { CLIENT_SETTING_SCOPE, createPersistedPreference } from "../../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../../preferences/preferenceKeys";
import { SlotToggle } from "../slotToggle";

export type SvgView = "image" | "source";

/** How an SVG opens: the user's last choice in the viewer's toggle, kept across files and restarts.
 * The image until they choose. */
export const svgView = createPersistedPreference<SvgView>(
  PREFERENCE_KEYS.svgView,
  (raw) => (raw === "source" ? "source" : "image"),
  (value) => (value === "source" ? value : null),
  CLIENT_SETTING_SCOPE,
);

/** The choice between an SVG's drawn image and its source, moved into the header's source view slot
 * (`ControlsSlot`). It is drawn by whatever draws the file, so it exists only while an SVG is on
 * screen in a form that has both views. Source is the pressed state. */
export function SvgViewToggle({
  view,
  onViewChange,
}: {
  view: SvgView;
  onViewChange: (view: SvgView) => void;
}): React.ReactElement {
  const t = useT();
  const source = view === "source";
  return (
    <SlotToggle
      slot="sourceView"
      label={t(source ? "viewer.image.showImage" : "viewer.image.showSource")}
      isSelected={source}
      onChange={(selected) => onViewChange(selected ? "source" : "image")}
    >
      {source ? <CodeXml className="size-4" /> : <ImageIcon className="size-4" />}
    </SlotToggle>
  );
}
