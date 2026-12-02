import React, { useState } from "react";

import { PaneFailure } from "../../components/alerts/PaneFailure";
import { useT } from "../../i18n/react";
import { ZoomableImage } from "./ZoomableImage";

/** The viewer's zoomable image and its decode failure. A file with source text can supply that as its fallback. */
export function ImageSurface({ url, name, fallback, remedy }: {
  url: string;
  name: string;
  fallback?: React.ReactElement;
  remedy?: string;
}): React.ReactElement {
  const t = useT();
  const [failed, setFailed] = useState(false);
  if (failed) {
    return fallback ?? (
      <PaneFailure announce title={t("viewer.image.failed")} summary={t("viewer.image.failed.summary")} remedy={remedy} />
    );
  }
  return <ZoomableImage url={url} name={name} onError={() => setFailed(true)} />;
}
