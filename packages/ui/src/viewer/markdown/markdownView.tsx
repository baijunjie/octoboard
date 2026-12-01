import { CodeXml, FileText } from "lucide-react";
import React from "react";

import { useT } from "../../i18n/react";
import { CLIENT_SETTING_SCOPE, createPersistedPreference } from "../../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../../preferences/preferenceKeys";
import { SlotToggle } from "../slotToggle";

export type MarkdownView = "document" | "source";

/** How a Markdown file opens: the user's last choice in the viewer's toggle, kept across files and
 * restarts. The document until they choose. */
export const markdownView = createPersistedPreference<MarkdownView>(
  PREFERENCE_KEYS.markdownView,
  (raw) => (raw === "source" ? "source" : "document"),
  (value) => (value === "source" ? value : null),
  CLIENT_SETTING_SCOPE,
);

/** The choice between a Markdown file's source and its rendered document, moved into the header's
 * Markdown view slot (`ControlsSlot`). It is drawn by whatever draws the file, so it exists only
 * while a Markdown file is on screen in a form that has both views. Source is the pressed state. */
export function MarkdownViewToggle({
  view,
  onViewChange,
}: {
  view: MarkdownView;
  onViewChange: (view: MarkdownView) => void;
}): React.ReactElement {
  const t = useT();
  const source = view === "source";
  return (
    <SlotToggle
      slot="markdownView"
      label={t(source ? "viewer.markdown.document" : "viewer.markdown.source")}
      isSelected={source}
      onChange={(selected) => onViewChange(selected ? "source" : "document")}
    >
      {source ? <CodeXml className="size-4" /> : <FileText className="size-4" />}
    </SlotToggle>
  );
}
