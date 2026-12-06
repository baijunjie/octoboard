import { FileSearch, FileX } from "lucide-react";
import type React from "react";

import { useT } from "../i18n/react";
import { ToggleButton, Tooltip } from "../primitives";

/** The toggle beside a field that includes the files Git ignores, or leaves them out: named and drawn for what pressing
 * it does next, so its name and icon swap with its state. A standard filled button at the default size, as tall as the
 * field; `.icon-toggle` keeps the selected state from taking a fill, since the icon tells it. Shared by the file filter
 * and Find in files. */
export function IncludeIgnoredToggle({ included, onChange }: { included: boolean; onChange: (included: boolean) => void }): React.ReactElement {
  const t = useT();
  const label = t(included ? "browser.filter.excludeIgnored" : "browser.filter.includeIgnored");
  return (
    <Tooltip content={label}>
      <ToggleButton iconOnly variant="default" className="icon-toggle" label={label} selected={included} onSelectedChange={onChange} focusOnPress={false}>
        {included ? <FileSearch className="size-4" /> : <FileX className="size-4" />}
      </ToggleButton>
    </Tooltip>
  );
}
