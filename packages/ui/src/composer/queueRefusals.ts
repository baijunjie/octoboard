import { useEffect, useState } from "react";

import { useAttendedDelivery } from "../components/announce/useAttendedDelivery";
import { READ_TIME_MS } from "../components/announce/StatusAnnouncer";
import { daemonMessage, daemonRecoveryLine, type RecordNames } from "../errors/daemonMessage";
import type { MessageParams } from "../errors/codedError";
import type { Translate } from "../i18n/catalog";
import { codeRecord } from "../errors/codes";
import type { Language } from "../i18n/languages";
import { useCurrentLanguage, useT } from "../i18n/react";
import { useDaemonStore } from "../store";

/** A failure of a queued message as its row carries it: the daemon's code, params and English text. */
export type QueueFailure = { code: string; params: MessageParams; message: string };

type RowRemedyKey = "queue.failureRemedy.sendAgain" | "queue.failureRemedy.notTaken" | "queue.failureRemedy.checkFirst";

/** The row's own step for a failure that carries the message's text for an alert to hand back (`detailLabel` in
 * `codes.ts`): its alert's remedy points at that copy shown below the alert, or at the input box as where to send the
 * message from, and on a row would invite a second copy of it. The row's wording says the message is back on this row
 * to send again from the queue, and, where it may still be in the input box, to take it out there first. */
const ROW_REMEDY: Readonly<Partial<Record<string, RowRemedyKey>>> = {
  message_not_delivered: "queue.failureRemedy.sendAgain",
  message_given_back_unsent: "queue.failureRemedy.sendAgain",
  message_dropped_at_cancel: "queue.failureRemedy.sendAgain",
  message_cleared_after_cancel: "queue.failureRemedy.sendAgain",
  message_maybe_dropped_at_cancel: "queue.failureRemedy.checkFirst",
  // "If so": its summary has just said the message may still be in the input box.
  message_not_taken: "queue.failureRemedy.notTaken",
};

/** The step a queued message's row gives after its reason, in `language`: the row's own (`ROW_REMEDY`) for a failure
 * carrying the message's text, none for another such failure, and otherwise the code's own remedy line where it has one
 * (`daemonRecoveryLine`), which for these codes speaks of the session or of the input box alone, or already of the queue
 * (`message_left_in_part.queued`). `undefined` where it gives none. */
function rowRemedy(language: Language, failure: QueueFailure, records: RecordNames, t: Translate): string | undefined {
  if (!codeRecord(failure.code)?.detailLabel) return daemonRecoveryLine(language, failure.code, failure.params, records);
  const remedy = ROW_REMEDY[failure.code];
  if (remedy === undefined) return undefined;
  // Part of a message cleared at a cancel may still be in the box, as with one only partly written.
  if (failure.code === "message_cleared_after_cancel" && failure.params.cleared === "part") return t("daemon.message_left_in_part.queued.recovery");
  return t(remedy);
}

/** Why a queued message came back, in `language`, as its row's mark says it: the summary, without the message's own
 * text a failure carries for an alert to hand back (`detailLabel` in `codes.ts`), since the row shows the message, and
 * the row's step after it (`rowRemedy`). The row is where the user learns of the message, so its line carries what to
 * do before sending it again. */
export function queueFailureLine(language: Language, failure: QueueFailure, records: RecordNames, t: Translate): string {
  const params = codeRecord(failure.code)?.detailLabel ? withoutDetail(failure.params) : failure.params;
  const summary = daemonMessage(language, failure.code, params, failure.message, records, true) || failure.message;
  const remedy = rowRemedy(language, { ...failure, params }, records, t);
  return remedy ? `${summary}${t("common.sentenceSeparator")}${remedy}` : summary;
}

function withoutDetail(params: MessageParams): MessageParams {
  const { detail: _detail, ...rest } = params;
  return rest;
}

type Listener = (session: string, failure: QueueFailure) => void;

const listeners = new Set<Listener>();

/** Tells the session's queue announcer that a Send now of one of its messages was refused with the message back on its
 * row (`queue: "back"`), which raises no alert (`sendQueuedNow`). */
export function tellSendNowRefused(session: string, failure: QueueFailure): void {
  for (const listener of listeners) listener(session, failure);
}

/** Calls `listener` for each refusal `tellSendNowRefused` tells, until the returned function is called. */
export function onSendNowRefused(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

let refusals = 0;

/**
 * The sentence for the session's queue announcer once a Send now of one of its messages was refused with the message
 * back on its row (`tellSendNowRefused`): the reason the row's mark gives, said once for each refusal, politely and
 * after the wait of a focus move in attended time (`useAttendedDelivery`). Held while `deferred`, as the queue's other
 * announcements are, and let go once read, so the queue's own sentences can follow. `pending` says a refusal is told and
 * not yet let go: the mark it put on its row is said by it, not again by the queue's own announcement of a first mark.
 */
export function useSendNowRefusalSaid(session: string, deferred: boolean): { said: string | undefined; pending: boolean } {
  const t = useT();
  const language = useCurrentLanguage();
  const [refusal, setRefusal] = useState<{ key: string; failure: QueueFailure }>();
  useEffect(() => {
    const stop = onSendNowRefused((refused, failure) => {
      if (refused !== session) return;
      refusals += 1;
      setRefusal({ key: `${session}:${refusals}`, failure });
    });
    return () => {
      stop();
      setRefusal(undefined);
    };
  }, [session]);
  const sentence = useDaemonStore((s) => (refusal ? queueFailureLine(language, refusal.failure, s, t) : ""));
  const said = useAttendedDelivery(deferred ? undefined : refusal?.key, sentence);
  useEffect(() => {
    if (said === undefined) return;
    const timer = setTimeout(() => setRefusal(undefined), READ_TIME_MS);
    return () => clearTimeout(timer);
  }, [said]);
  return { said, pending: refusal !== undefined };
}
