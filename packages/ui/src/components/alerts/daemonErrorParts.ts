import { ActionableError } from "../../errors/actionableError";
import { leftBranchItems, type LeftBranchItem } from "../../errors/branchCleanupItems";
import { droppedFileEntries, type DroppedFileEntry } from "../../errors/droppedFileEntries";
import { CodedError, nestedFailureParams, type MessageParams } from "../../errors/codedError";
import { codeRecord, messageKey } from "../../errors/codes";
import { furtherKey, hasRichMessage, hasTrustDiagnostic, messageCode } from "../../errors/daemonMessage";
import { isWordedFailure, hasShellTimeoutDetails, uncataloguedSummaryKey, unwordedReason } from "../../errors/errorPresentation";
import { sharingFailureCause, sharingFailureItems, sharingRawReason, sharingReasonKey, type SharingFailureItem } from "../../errors/sharingFailure";
import type { SharingCause } from "../../protocol";
import { isUncataloguedFailure } from "../../errors/uncataloguedFailure";
import { isMessageKey, type MessageKey, type PlainMessageKey } from "../../i18n/catalog";

type Failure = { code: string; params: MessageParams; message: string };

/** What a structured daemon failure has to show, part by part, worked out without rendering. `DaemonErrorMessage`
 * builds its parts from these descriptors and `errorPartPresence` answers whether a part is there from the same ones, so
 * the two cannot disagree. Only a `worded` failure (the catalog words it, with every chip it needs) has the descriptors
 * below `worded`. */
export type DaemonErrorParts = {
  /** The application has no message of its own for the failure (see `isUncataloguedFailure`). */
  uncatalogued: boolean;
  /** The failure is the shell-environment timeout with its command, which has a layout of its own. */
  shellTimeout: boolean;
  /** The catalog words the failure (see `isWordedFailure`): its sentence, with its params as chips, a recovery line or
   * a detail block. False for a failure shown from its `message` (a code missing a param its sentence shows, or one the
   * application has no words for, see `isUncataloguedFailure`). */
  worded: boolean;
  /** An `ActionableError`'s `detail`, raw text of its own whatever the catalog says of its code. */
  actionableDetail?: string;
  /** The entries of a failure to remove branches or worktrees. */
  left?: LeftBranchItem[];
  /** The files of a drop that were refused, which a failure listing them names. */
  droppedFiles?: DroppedFileEntry[];
  /** The failure's further explanation in the application's own words. */
  further?: MessageKey;
  /** For a sharing failure, its entries, the raw text that says why the change failed as a whole, its cause as a whole,
   * and whether that cause has a line of its own to show. */
  sharing?: { items?: SharingFailureItem[]; raw?: string; cause: SharingCause; hasReasonLine: boolean };
  /** Verbatim diagnostic output the failure carries. */
  diagnostic?: string;
  /** The diagnostic says why it failed in its last lines (`detailFromEnd`), so it opens there. */
  diagnosticFromEnd: boolean;
  /** Text the user wrote that the failure carries (`detailLabel`), and the key of the label it is shown under. */
  ownText?: { label: MessageKey; text: string };
  /** A cause the application has no words for: its raw text, and the generic sentence that stands for it. */
  unworded?: { raw: string; summary: PlainMessageKey };
  /** The catalog key of the failure's recovery sentence. */
  recovery?: MessageKey;
  /** The failure that a `launch_failed` or a failed automatic switch carries under its own code, as a failure of its
   * own, when the application words it. */
  nested?: Failure;
  /** The remedy of the nested failure is the failure's own, a launch failure having none of its own. */
  nestedRemedy: boolean;
};

/** The structured cause a `launch_failed` or a failed automatic switch carries under its own code, as a failure of its own. */
function nestedFailure(error: { code: string; params: MessageParams }): Failure | undefined {
  const { reason_code: reason } = error.params;
  if (!codeRecord(error.code)?.nested || !reason || reason === error.code) return undefined;
  const nested = { code: reason, params: nestedFailureParams(reason, error.params), message: error.params.reason ?? "" };
  return isWordedFailure(nested) || hasShellTimeoutDetails(nested) ? nested : undefined;
}

/** Works out the descriptors of `error` (see `DaemonErrorParts`) from the catalog and the failure's params alone. */
export function daemonErrorParts(error: Failure): DaemonErrorParts {
  const uncatalogued = isUncataloguedFailure(error);
  const shellTimeout = hasShellTimeoutDetails(error);
  const worded = !shellTimeout && isWordedFailure(error) && hasRichMessage(error.code, error.params);
  const actionableDetail = error instanceof ActionableError && error.detail ? error.detail : undefined;
  if (!worded) return { uncatalogued, shellTimeout, worded, actionableDetail, diagnosticFromEnd: false, nestedRemedy: false };
  const record = codeRecord(error.code);
  const reason = sharingRawReason(error);
  const unwordedRaw = unwordedReason(error.code, error.params);
  const recovery = `${messageKey(messageCode(error.code, error.params))}.recovery`;
  const diagnostic = !reason && (record?.detailBlock || hasTrustDiagnostic(error.code, error.params)) && error.params.detail ? error.params.detail : undefined;
  // The variant's own label where the catalog gives one, else the code's.
  const variantLabel = `${messageKey(messageCode(error.code, error.params))}.detailLabel`;
  const ownLabel = isMessageKey(variantLabel) ? variantLabel : `${messageKey(error.code)}.detailLabel`;
  const ownText = record?.detailLabel && error.params.detail && isMessageKey(ownLabel) ? { label: ownLabel, text: error.params.detail } : undefined;
  return {
    uncatalogued,
    shellTimeout,
    worded,
    actionableDetail,
    left: leftBranchItems(error.code, error.params),
    droppedFiles: droppedFileEntries(error.code, error.params),
    further: furtherKey(error.code, error.params),
    sharing: reason && sharingParts(error.params, reason.raw, sharingFailureItems(error.code, error.params)),
    diagnostic,
    diagnosticFromEnd: record?.detailFromEnd ?? false,
    ownText,
    unworded: unwordedRaw === undefined ? undefined : { raw: unwordedRaw, summary: record?.nested ? uncataloguedSummaryKey(new CodedError(unwordedRaw, error.params.reason_code ?? error.code, error.params)) : "daemon.trust_reason.unexpected" },
    recovery: record?.recoveryLine && isMessageKey(recovery) ? recovery : undefined,
    nested: nestedFailure(error),
    nestedRemedy: record?.nested === "failureAndRemedy",
  };
}

/** The parts of a sharing failure: its cause as a whole is read once, so the reason line and whether there is one agree. */
function sharingParts(params: MessageParams, raw: string | undefined, items: SharingFailureItem[] | undefined): NonNullable<DaemonErrorParts["sharing"]> {
  const cause = sharingFailureCause(params);
  return { items, raw, cause, hasReasonLine: sharingReasonKey(cause) !== undefined };
}
