import React from "react";

import { useT } from "../../i18n/react";
import { FileNotice } from "../notices";

/** What an SVG whose image cannot be decoded shows instead: a notice saying so over `source`, its text drawn as
 * code. The image fails only once it has been fetched and decoded, long after the dialog was drawn, so the fall back
 * to its text, like the mark it brings, is spoken as well as shown. */
export function SvgTextFallback({ source }: { source: React.ReactNode }): React.ReactElement {
  const t = useT();
  return (
    <>
      <FileNotice tone="failed" sentence={t("viewer.image.asText")} speak />
      {source}
    </>
  );
}
