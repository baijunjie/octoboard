import React from "react";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { display } from "../format/hostPath";
import { useT } from "../i18n/react";
import type { QueuedMessage } from "../protocol";
import { sessionChoiceTitle } from "../sessions/sessionLabel";
import { useDaemonStore } from "../store";
import { segmentsOfMessage } from "./draftSegments";
import { excerptAsShown, excerptSegments } from "./messageQueue";
import { SegmentsText } from "./SegmentsText";

/** A read-only queue row. Beside controls the line centres on their height. */
export function QueuedMessageExcerpt({ message, controls = false }: { message: QueuedMessage; controls?: boolean }): React.ReactElement | null {
  const t = useT();
  // Its text as its chips show it, for the tooltip of a clipped excerpt: a session by its title, a path as the window
  // shows the daemon's.
  const hostPaths = useHostPaths();
  const excerpt = useDaemonStore((state) =>
    excerptAsShown(segmentsOfMessage(message), {
      title: (chip) => {
        const named = state.sessions.get(chip.content);
        return named ? sessionChoiceTitle(t, named) : chip.label;
      },
      path: (path) => display(path, hostPaths),
    }),
  );
  if (!excerpt) return controls ? null : <span>{t("queue.editUnreadable.reason")}</span>;
  return (
    <div className={controls ? "flex min-h-(--row-control-size) items-center" : "flex min-w-0"}>
      <FadeOverflow dir="auto" titleWhenClipped={excerpt} className={`min-w-0 flex-1 text-sm ${message.command ? "font-mono" : ""}`}><SegmentsText segments={excerptSegments(segmentsOfMessage(message))} /></FadeOverflow>
    </div>
  );
}
