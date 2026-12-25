import { CodedError, type MessageParams } from "./codedError";
import { lacksSummary, hasTrustDiagnostic, referenceNameParams, runningSessionIds, hasWordedParams, messageCode, withUiParams } from "./daemonMessage";
import { unusableAccounts } from "./unusableAccounts";
import { leftBranchItems } from "./branchCleanupItems";
import { droppedFileEntries } from "./droppedFileEntries";
import { classifyError, namedSystemCause, type ErrorRecovery } from "./errorRecovery";
import { globalParam, isMessageKey, type PlainMessageKey } from "../i18n/catalog";
import { CODE, codeRecord, messageFacets } from "./codes";
import { isUncataloguedFailure } from "./uncataloguedFailure";

/** Daemon codes and parameters remain available for rendering and recovery classification. */
export type ErrorPresentation = string | CodedError;

export function hasShellTimeoutDetails(error: { code: string; params: MessageParams }): boolean {
  return error.code === CODE.shell_environment_timeout && ["shell", "command", "timeout"].every((name) => !!error.params[name]);
}

/** The sentence an uncatalogued failure opens with: a cause the system's text names (a full disk, a denied access, a
 * failed connection) says so, any other failure the application can tell the user how to act on says only that the
 * operation did not complete, and only a failure classified unexpected is "Something unexpected went wrong." */
export function uncataloguedSummaryKey(error: { code: string; params: MessageParams; message: string }): PlainMessageKey {
  const classification = classifyError(error);
  if (classification.kind === "unexpected") return "error.unexpected.summary";
  return systemFailureKey(classification.recovery);
}

function systemFailureKey(recovery: ErrorRecovery): PlainMessageKey {
  switch (recovery) {
    case "diskSpace": return "error.systemFailure.diskSpace";
    case "access": return "error.systemFailure.access";
    case "connection": return "error.systemFailure.connection";
    default: return "error.systemFailure.other";
  }
}

/** The sentence for the cause the system's text names in a failure that states only its cause, which follows the
 * failure's own sentence (see `namedSystemCause`); undefined where the text names none. */
export function systemCauseKey(error: unknown): PlainMessageKey | undefined {
  const recovery = namedSystemCause(error);
  return recovery && systemFailureKey(recovery);
}

/** Whether the application words `error` itself (from the catalog, the shell timeout's layout or the generic sentence
 * of an uncatalogued failure), rather than showing the plain text of its message. */
export function isStructuredFailure(error: { code: string; params: MessageParams }): boolean {
  return isWordedFailure(error) || hasShellTimeoutDetails(error) || isUncataloguedFailure(error);
}

/** The raw text of a cause the application has no words for, which the failure's sentence says only as a generic
 * reason: a `launch_failed` or failed automatic switch whose own failure is uncatalogued (see `isUncataloguedFailure`), or a trust failure whose
 * `reason_code` has no `daemon.trust_reason.<code>`, whose `reason` is then the daemon's English account. Undefined
 * where the cause is worded. */
export function unwordedReason(code: string, params: MessageParams): string | undefined {
  if (codeRecord(code)?.nested) {
    const reason = params.reason_code;
    return reason && reason !== code && isUncataloguedFailure({ code: reason, params }) ? params.reason ?? "" : undefined;
  }
  if (code !== CODE.trust_answer_failed && code !== CODE.trust_not_carried_over) return undefined;
  return params.reason && !isMessageKey(`daemon.trust_reason.${params.reason_code}`) ? params.reason : undefined;
}

/** Whether the application words `error` from the catalog, in the user's language, in place of the daemon's English
 * text: the catalog has its sentence and every placeholder of it is filled (see `hasWordedParams`), whether the
 * sentence names any param or none. Never a failure the application has no words for (`isUncataloguedFailure`), nor one
 * missing a param its sentence shows. A code with no opening sentence (`noSummary`) always is, having no message to
 * show, so it stays structured with no `detail` too. */
export function isWordedFailure(error: { code: string; params: MessageParams }): boolean {
  if (isUncataloguedFailure(error)) return false;
  if (lacksSummary(error.code)) return true;
  if (error.code === CODE.shell_environment_timeout) return !hasShellTimeoutDetails(error) && !!error.params.detail;
  if (error.code === CODE.session_has_running_sessions) return !!runningSessionIds(error.params);
  if (error.code === CODE.no_usable_account) return !!unusableAccounts(error.params);
  if (leftBranchItems(error.code, error.params) || droppedFileEntries(error.code, error.params)) return true;
  const params = withUiParams(error.code, error.params);
  const code = messageCode(error.code, params);
  const references = referenceNameParams(error.code, params);
  const facets = messageFacets(code);
  const names = [...(facets?.codeParams ?? []), ...(facets?.nameParams ?? []), ...references.filter((name) => globalParam(name) === undefined)];
  if (!names.every((name) => !!params[name])) return false;
  return hasWordedParams(error.code, params);
}

/** Whether a daemon notice or refusal is about a message back in its session's composer queue (`queue: "back"`): that
 * message's row carries it as its failure, and is where a window shows it, rather than an alert. */
export function isBackInQueue(params: Readonly<Record<string, string>> | null | undefined): boolean {
  return params?.queue === "back";
}

/** Whether a daemon notice or refusal is one to acknowledge rather than a failure (`acknowledgedNotice` in `codes.ts`),
 * which its code's record says of the code or of the variant it is worded under. */
export function isAcknowledgedNotice(code: string, params: MessageParams): boolean {
  const record = codeRecord(code);
  if (record?.acknowledgedNotice) return true;
  const variants = record?.variants;
  return variants !== undefined && Object.entries(variants).some(([variant, facets]) => facets.acknowledgedNotice && messageCode(code, params) === `${code}.${variant}`);
}

/** How a session notice is shown: one to acknowledge (`isAcknowledgedNotice`) in the shared alert in the warning tone,
 * a failure (`failureNotice` in `codes.ts`) in the same alert as an error, anything else as a toast. A trust entry not
 * carried over is a notice, Grok Build only asking again the next time, unless it carries what the system said (a
 * `store_io_failed` detail, or a reason the catalog has no words for), which only an error alert keeps, behind its
 * "Error details". */
export function noticeKind(code: string, params: MessageParams): "error" | "acknowledged" | "notice" {
  if (isAcknowledgedNotice(code, params)) return "acknowledged";
  if (codeRecord(code)?.failureNotice) return "error";
  if (code === CODE.trust_not_carried_over && (hasTrustDiagnostic(code, params) || unwordedReason(code, params) !== undefined)) return "error";
  return "notice";
}

/** A launch failure retains the nested cause code and params even when it has no special markup.
 * Other notices retain their own code at their caller. */
export function noticeErrorPresentation(code: string, params: MessageParams, message: string): CodedError | undefined {
  if (code !== CODE.launch_failed) return undefined;
  return new CodedError(message, params.reason_code ?? "", params);
}

export function errorPresentation(error: unknown): CodedError {
  if (error instanceof CodedError) return error;
  const foreign = error && typeof error === "object" ? error as { message?: unknown; stack?: unknown } : undefined;
  const message = error instanceof Error ? error.message || error.name : typeof foreign?.message === "string" ? foreign.message : String(error);
  const failure = new CodedError(message, CODE.unexpected_error, {});
  failure.cause = error;
  // The failure's stack is the one it came with, never the stack of this wrapping, which says nothing about it.
  failure.stack = typeof foreign?.stack === "string" ? foreign.stack : undefined;
  return failure;
}
