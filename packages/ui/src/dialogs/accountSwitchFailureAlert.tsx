import { useId } from "react";

import { DaemonErrorMessage, ShellTimeoutCommand } from "../components/alerts/DaemonErrorMessage";
import { DiagnosticBlock } from "../components/alerts/DiagnosticBlock";
import { RecoveryGuidance } from "../components/alerts/ErrorGuidance";
import { InlineReference } from "../i18n/InlineReference";
import { codeRecord, messageKey } from "../errors/codes";
import { messageCode } from "../errors/daemonMessage";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { CodedError } from "../errors/codedError";
import { isWordedFailure, hasShellTimeoutDetails } from "../errors/errorPresentation";
import { isUncataloguedFailure } from "../errors/uncataloguedFailure";
import { additionalRecovery, classifyError, type ErrorRecovery } from "../errors/errorRecovery";
import { errorText, rawFailureText } from "../errors/errorText";
import { isMessageKey } from "../i18n/catalog";
import { t } from "../i18n/language";
import { Message, useT } from "../i18n/react";
import type { Session } from "../protocol";
import { sessionDisplayTitle } from "../sessions/sessionLabel";

/** A session whose switch failed, and why. */
export interface SwitchFailure {
  session: Session;
  error: CodedError;
}

/** Whether the failure is unexpected and the application has no sentence of its own for it (see
 * `isUncataloguedFailure`): its row says only that, and its message goes to the details. */
function isUnexpectedWithoutSentence(error: SwitchFailure["error"]): boolean {
  return isUncataloguedFailure(error) && classifyError(error).kind === "unexpected";
}

/** What "Error details" holds for a failure, if anything: the diagnostic text the daemon keeps apart from the sentence,
 * a shell-environment failure's command, or the raw message of a failure the application has no sentence of its own
 * for, which its row never shows. A failure whose message is the sentence already shown has none. */
function rawDetails(error: SwitchFailure["error"]): ((labelledBy: string) => React.ReactNode) | undefined {
  if (hasShellTimeoutDetails(error)) return () => <ShellTimeoutCommand params={error.params} />;
  const text = rawFailureText(error);
  return text ? (labelledBy) => <DiagnosticBlock labelledBy={labelledBy}>{text}</DiagnosticBlock> : undefined;
}

/** Whether the failure has a remedy sentence of its own (`daemon.<code>.recovery`), which says more than its kind's; a
 * shell-environment failure has one too. */
function hasSpecificRecovery(error: SwitchFailure["error"]): boolean {
  return hasShellTimeoutDetails(error) || (!!codeRecord(error.code)?.recoveryLine && isMessageKey(`${messageKey(messageCode(error.code, error.params))}.recovery`) && isWordedFailure(error));
}

function SessionTitle({ session }: { session: Session }): React.ReactElement {
  const t = useT();
  return <>{sessionDisplayTitle(t, session)}</>;
}

/** The short reason in a failed session's row: the catalog's sentence, or for an unexpected failure with none that
 * says so, the raw text staying in the details. */
function Reason({ error }: { error: SwitchFailure["error"] }): React.ReactElement {
  const t = useT();
  if (error.code === "switch_did_not_come_up") return <p>{t("dialog.switchAccount.relaunchReason")}</p>;
  if (error.code === "session_did_not_stop") return <p>{t("dialog.switchAccount.stopReason")}</p>;
  return <p>{isUnexpectedWithoutSentence(error) ? t("dialog.switchAccount.unexpectedReason") : <DaemonErrorMessage error={error} part="summary" />}</p>;
}

function SessionDetails({ session, content }: { session: Session; content: (labelledBy: string) => React.ReactNode }): React.ReactElement {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 id={id} dir="auto" className="text-sm font-semibold"><SessionTitle session={session} /></h3>
      {content(id)}
    </div>
  );
}

/** One modal error alert for a batch: what failed and where to, said once, each failed session with only the short
 * reason, then each remedy once (a code's own for the failures that have one, else their kind's), and every session's
 * raw details together behind "Error details", which is left out when no session has any. An unexpected failure adds
 * the alert's own report paragraph. */
export function reportSwitchFailures(failures: SwitchFailure[], accountName: string): void {
  const count = failures.length;
  // A code's own remedy is said once for the code, and the failures without one share their kind's, once.
  const specific = new Map<string, CodedError>();
  const generic = new Set<ErrorRecovery>();
  // The failure a generic remedy is said for, which may word it for its provider (a batch switches to one account).
  // A provider's own remedy that names a param of the code is filled from this first failure alone.
  const remedied = new Map<ErrorRecovery, CodedError>();
  for (const { error } of failures) {
    const classification = classifyError(error);
    if (hasSpecificRecovery(error)) {
      if (!specific.has(error.code)) specific.set(error.code, error);
    } else if (classification.kind === "actionable" && classification.recovery !== "none") {
      generic.add(classification.recovery);
      if (!remedied.has(classification.recovery)) remedied.set(classification.recovery, error);
    }
    const also = additionalRecovery(error);
    if (also) generic.add(also);
  }
  // Saving an older item set aside comes before any other remedy: it is gone once its folder is cleared.
  const remedies = [...generic].sort((a, b) => Number(b === "notRestored") - Number(a === "notRestored"));
  const details = failures.flatMap(({ session, error }) => {
    const content = rawDetails(error);
    return content ? [{ session, content }] : [];
  });
  errorAlerts.report({
    // Plain text, which tells two batches to different accounts apart.
    message: [t("dialog.switchAccount.failed", { count, account: accountName }), ...failures.map(({ session, error }) => `${session.id}: ${errorText(error)}`)].join("\n"),
    title: <Message id="dialog.switchAccount.failedTitle" />,
    failures: failures.map(({ error }) => ({ error })),
    content: (
      <div className="flex min-w-0 flex-col gap-3 whitespace-normal">
        <p><Message id="dialog.switchAccount.failed" params={{ count, account: <InlineReference dir="auto" wrap>{accountName}</InlineReference> }} /></p>
        <p><Message id="dialog.switchAccount.failedIntro" params={{ count }} /></p>
        <ul className="flex flex-col gap-2">
          {failures.map(({ session, error }) => (
            <li key={session.id}>
              <p dir="auto" className="font-semibold"><SessionTitle session={session} /></p>
              <Reason error={error} />
            </li>
          ))}
        </ul>
        {[...specific].map(([code, error]) => <DaemonErrorMessage key={code} error={error} part="remedy" />)}
        {remedies.map((recovery) => <p key={recovery}><RecoveryGuidance recovery={recovery} error={remedied.get(recovery)} /></p>)}
      </div>
    ),
    details: details.length ? details.map(({ session, content }) => <SessionDetails key={session.id} session={session} content={content} />) : null,
  });
}
