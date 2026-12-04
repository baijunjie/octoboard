import React from "react";

import { useHostPathsOrEmpty } from "../components/hooks/useHostPaths";
import { basename } from "../format/hostPath";
import { AttachmentChipView } from "./AttachmentChipView";
import type { ShownSegment } from "./draftSegments";
import { MentionChipView } from "./MentionChipView";

/** A message's segments shown as the composer's editor shows them, read-only: its text as it is, each mention, image and
 * file as its chip where it stands. */
export function SegmentsText({ segments }: { segments: readonly ShownSegment[] }): React.ReactElement {
  const { style } = useHostPathsOrEmpty();
  return (
    <>
      {segments.map((segment, index) => {
        if (segment.kind === "text") return <React.Fragment key={index}>{segment.text}</React.Fragment>;
        if (segment.kind === "mention") return <MentionChipView key={index} chip={segment} />;
        return <AttachmentChipView key={index} name={basename(segment.path, style)} image={segment.kind === "image"} path={segment.path} />;
      })}
    </>
  );
}
