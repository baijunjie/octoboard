import React from "react";

import { ProgressBar, ProgressBarTrack } from "../primitives";
import { useCurrentLanguage } from "../i18n/react";
import type { UpdateProgress } from "../platform";
import { downloadFraction } from "./downloadFraction";

/** The Version row's text while an update downloads: the sentence, which carries `sentenceId`, and under it the download's
 * progress bar, named by that sentence, with its percent where the size is known (indeterminate otherwise). Shared by the
 * application's own row and the remote daemon's. */
export function UpdateDownloadProgress({ sentenceId, sentence, progress }: { sentenceId: string; sentence: React.ReactNode; progress: UpdateProgress | undefined }): React.ReactElement {
  const language = useCurrentLanguage();
  const fraction = downloadFraction(progress);
  const percentText = fraction === undefined ? undefined : new Intl.NumberFormat(language, { style: "percent" }).format(fraction);
  return (
    <>
      <span id={sentenceId} className="block">{sentence}</span>
      <ProgressBar className="flex h-[1lh] w-64 max-w-full items-center gap-2" labelledBy={sentenceId} value={fraction === undefined ? undefined : fraction * 100} indeterminate={fraction === undefined} valueLabel={percentText}>
        <ProgressBarTrack className="min-w-8 flex-1" />
        {percentText && <span className="shrink-0 tabular-nums">{percentText}</span>}
      </ProgressBar>
    </>
  );
}
