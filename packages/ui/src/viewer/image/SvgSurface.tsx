import React, { useState } from "react";

import { CodeSurface } from "../code/CodeSurface";
import type { LineRange } from "../code/lineMarks";
import { useViewChoice } from "../useViewChoice";
import { svgView, SvgViewToggle } from "./svgView";
import { SvgTextFallback } from "./SvgTextFallback";
import { ZoomableImage } from "./ZoomableImage";

/**
 * An SVG shown as a whole file, as its zoomable image or as its source by the user's choice (`svgView`), which the
 * header's toggle changes. The image is the default; opened at a line, the source opens at it (`useViewChoice`). One
 * whose image cannot be decoded falls back to its source with a notice saying so, and without the toggle, since only
 * the source remains. Keyed by its subject by the caller, so a failure is never carried over to the next file.
 */
export function SvgSurface({
  resetKey,
  name,
  url,
  text,
  theme,
  line,
  marks,
}: {
  resetKey: string;
  name: string;
  url: string;
  text: string;
  theme: "light" | "dark";
  /** A line to show: the image has none, so the source opens at it. */
  line?: number;
  /** Ranges of `line`'s text the source marks. */
  marks?: readonly LineRange[];
}): React.ReactElement {
  const [failed, setFailed] = useState(false);
  const [view, choose] = useViewChoice(svgView, resetKey, line, "source");
  const source = <CodeSurface resetKey={resetKey} name={name} text={text} theme={theme} line={line} marks={marks} />;
  if (failed) {
    return <SvgTextFallback source={source} />;
  }
  return (
    <>
      <SvgViewToggle view={view} onViewChange={choose} />
      {view === "source" ? source : <ZoomableImage url={url} name={name} onError={() => setFailed(true)} />}
    </>
  );
}
