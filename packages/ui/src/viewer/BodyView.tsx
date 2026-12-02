import React, { useContext } from "react";

import { useT } from "../i18n/react";
import { CodeSurface } from "./code/CodeSurface";
import type { LineRange } from "./code/lineMarks";
import { isMarkdownName, type ViewerBody } from "./content";
import { ImageSurface } from "./image/ImageSurface";
import { SvgSurface } from "./image/SvgSurface";
import { SvgTextFallback } from "./image/SvgTextFallback";
import { MarkdownSurface } from "./markdown/MarkdownSurface";
import { StandInActionContext } from "./standInAction";
import { Unsupported } from "./viewerStates";

/** One file body, whichever kind it is. A Markdown file's text is offered as a document, and an SVG's
 * source as a view beside its image, when `asDocument` says so: a whole file shown alone, not a side of
 * a comparison or a conflict body, whose markers are what it is looked at for. `liveFile` says the body
 * is a file on the daemon's disk the viewer shows as a subject of its own: where it cannot be displayed,
 * or is too large, its stand-in offers what the viewer provides to open it elsewhere
 * (`StandInActionContext`). */
export function BodyView({
  resetKey,
  name,
  body,
  theme,
  asDocument = false,
  liveFile = false,
  line,
  marks,
}: {
  resetKey: string;
  name: string;
  body: ViewerBody;
  theme: "light" | "dark";
  asDocument?: boolean;
  liveFile?: boolean;
  /** A line of a text file to scroll to and mark, and ranges of its text to mark. */
  line?: number;
  marks?: readonly LineRange[];
}): React.ReactElement {
  const t = useT();
  const offered = useContext(StandInActionContext);
  const action = liveFile ? offered : undefined;
  switch (body.kind) {
    case "text":
      if (asDocument && isMarkdownName(name)) return <MarkdownSurface resetKey={resetKey} name={name} text={body.text} theme={theme} line={line} marks={marks} />;
      return <CodeSurface resetKey={resetKey} name={name} text={body.text} theme={theme} line={line} marks={marks} />;
    case "image":
      if (asDocument && body.text !== undefined) {
        return <SvgSurface key={resetKey} resetKey={resetKey} name={name} url={body.url} text={body.text} theme={theme} line={line} marks={marks} />;
      }
      return (
        <ImageSurface key={resetKey} name={name} url={body.url} remedy={t("viewer.image.failed.remedy")}
          fallback={body.text === undefined ? undefined : (
            <SvgTextFallback source={<CodeSurface resetKey={body.url} name={name} text={body.text} theme={theme} />} />
          )}
        />
      );
    case "binary":
      return <Unsupported message={t("viewer.binary")} sizes={[body.size]} action={action} name={name} />;
    case "tooLarge":
      return <Unsupported message={t("viewer.tooLarge")} sizes={[body.size]} action={action} name={name} />;
  }
}
