import React from "react";

import { CodedError, type MessageParams } from "../../errors/codedError";
import { isWordedFailure, hasShellTimeoutDetails, isStructuredFailure, type ErrorPresentation } from "../../errors/errorPresentation";
import { classifyError, isProviderRemedy } from "../../errors/errorRecovery";
import { isUncataloguedFailure } from "../../errors/uncataloguedFailure";
import { errorText } from "../../errors/errorText";
import { isolate } from "../../i18n/isolate";
import { DaemonErrorMessage, type DaemonErrorPart } from "./DaemonErrorMessage";
import { hasErrorDetails, hasErrorRemedy, hasOwnText, hasRawDetails } from "./errorPartPresence";
import { RecoveryGuidance } from "./ErrorGuidance";

/** The details of a failure for an alert's Details popover or an empty-state failure's details surface
 * (further explanation, then raw text), or nothing when there is neither. */
export function errorDetails(error: ErrorPresentation): React.ReactNode {
  return typeof error !== "string" && hasErrorDetails(error) ? <DaemonErrorMessage error={error} part="details" /> : undefined;
}

/** The raw text of a failure for a disclosure of its own (the error alert dialog's "Error details"), or nothing
 * when it has none. A toast has no Details, so it holds none of this. */
export function rawErrorDetails(error: ErrorPresentation): React.ReactNode {
  return typeof error !== "string" && hasRawDetails(error) ? <DaemonErrorMessage error={error} part="raw" /> : undefined;
}

/** The text the user wrote that a failure carries (`detailLabel` in `codes.ts`), under its label, for a surface that
 * shows it apart from the failure's message (the error alert dialog), or nothing when it carries none. */
export function ownTextOf(error: ErrorPresentation): React.ReactNode {
  return typeof error !== "string" && hasOwnText(error) ? <DaemonErrorMessage error={error} part="own" /> : undefined;
}

/** The one main thing to do about a failure, in the application's own words, shown in the alert's
 * description and never behind Details, or nothing when the failure has none. A Git that could not be found has its
 * remedy from its classification (`classifyError`), its code's record carrying no remedy line of its own, so the
 * remedy reads the same wherever that failure is shown; so does a provider code's own remedy
 * (`provider.<id>.<code>.remedy`, the record's `recovery`), drawn with the code's params. */
export function errorRemedy(error: ErrorPresentation): React.ReactNode {
  if (typeof error === "string") return undefined;
  if (hasErrorRemedy(error)) return <DaemonErrorMessage error={error} part="remedy" />;
  const classification = classifyError(error);
  if (classification.kind !== "actionable") return undefined;
  const { recovery } = classification;
  return recovery === "installGit" || recovery === "installGitNoRetry" || isProviderRemedy(recovery)
    ? <RecoveryGuidance recovery={recovery} error={error} />
    : undefined;
}

/** The popover body of a failure mark, which is itself the details surface: the sentence (`summary`, or
 * the failure's own), the main remedy under it, then the details (further explanation, raw text last). */
export function FailureBody({ error, summary }: { error: ErrorPresentation; summary?: React.ReactNode }): React.ReactElement {
  const remedy = errorRemedy(error);
  return (
    <>
      <p>{summary ?? <DaemonErrorMessage error={error} part="summary" />}</p>
      {remedy && <p>{remedy}</p>}
      {errorDetails(error)}
    </>
  );
}

/** `FailureBody` for a failure worded as `text` in the current language (see `codedMessageNode`). */
export function CodedFailureBody({ failure, text }: { failure: { code: string; params: MessageParams }; text: string }): React.ReactElement {
  return <FailureBody error={new CodedError(text, failure.code, failure.params)} summary={codedMessageNode(failure, text, "summary")} />;
}

/** A failure worded as `text` (in the current language), as a node: where its message sets some params
 * as code they are set as code, anywhere else it is the text itself. A failure the application has no
 * words for is its generic sentence, and `text`, which is then the raw message, goes to the `details`. */
export function codedMessageNode(failure: { code: string; params: MessageParams }, text: string, part?: DaemonErrorPart): React.ReactNode {
  const error = new CodedError(text, failure.code, failure.params);
  if (part === "details") return errorDetails(error) ?? null;
  if (part === "remedy") return errorRemedy(error) ?? null;
  if (isUncataloguedFailure(failure)) return <DaemonErrorMessage error={error} part={part} />;
  return isWordedFailure(failure) || (part && hasShellTimeoutDetails(failure)) ? <DaemonErrorMessage error={error} part={part} /> : text;
}

/** A failure as a param of a sentence: the structured message where it has one, otherwise its text
 * isolated, as any value put inside a sentence is. */
export function failureParam(error: ErrorPresentation): React.ReactNode {
  return typeof error !== "string" && isStructuredFailure(error) ? <DaemonErrorMessage error={error} showTitle={false} part="summary" /> : isolate(errorText(error));
}
