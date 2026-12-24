import { AppWindow, CircleHelp, MessageSquare, User } from "lucide-react";
import React from "react";

import { InlineReference } from "../i18n/InlineReference";
import { isolate } from "../i18n/isolate";
import { Message, useCurrentLanguage, useT } from "../i18n/react";
import { Button, type ButtonPress } from "../primitives";
import type { HeldMessage } from "../protocol";
import { sessionChoiceTitle } from "../sessions/sessionLabel";
import { useDaemon, useDaemonStore } from "../store";
import type { ShownWait } from "../store/boxWaits";
import { sendHeldNow, sendQueuedNow } from "./composerActions";
import { segmentsOfMessage } from "./draftSegments";
import { SegmentsText } from "./SegmentsText";
import type { WaitingMessage } from "./writeOrder";

/** Whether Send now can end `wait`: for a reason this window knows, and not once it is ended. */
const endsNow = ({ reason }: ShownWait) => reason === "text" || reason === "unreadable" || reason === "behind";

/** Who wrote a waiting message, as a line with an icon. */
function Sender({ source }: { source: HeldMessage["source"] }): React.ReactElement {
  const t = useT();
  const title = useDaemonStore((s) => {
    const named = source.kind === "session" ? s.sessions.get(source.session) : undefined;
    return named ? sessionChoiceTitle(t, named) : undefined;
  });
  const Icon = source.kind === "session" ? MessageSquare : source.kind === "user" ? User : source.kind === "octoboard" ? AppWindow : CircleHelp;
  return (
    <p className="flex items-start gap-1.5 text-foreground">
      {/* As tall as a line, so that the icon stays beside the first one where the name takes several. */}
      <span aria-hidden className="flex h-lh shrink-0 items-center"><Icon className="size-3.5" /></span>
      <span className="min-w-0">
        {source.kind === "user" ? t("queue.from.user")
          : source.kind === "octoboard" ? t("queue.from.app")
            // A kind a newer daemon added names no sender.
            : source.kind !== "session" ? t("queue.from.unknown")
              : title === undefined ? t("queue.from.session")
                : <Message id="queue.from" params={{ source: <InlineReference dir="auto" wrap>{title}</InlineReference> }} />}
      </span>
    </p>
  );
}

/** What a waiting message waits for, what to do about it and when it goes in at the latest; for one behind another, that
 * alone. Nothing for one on its way in, for a reason a newer daemon added, or for one the message before which has just
 * gone in, until delivery looks at the box again. */
function useWaitText(wait: ShownWait): string | undefined {
  const t = useT();
  const language = useCurrentLanguage();
  if (wait.reason === "behind") return wait.place > 0 ? t("queue.wait.behind") : undefined;
  if (wait.sends_by === undefined || (wait.reason !== "text" && wait.reason !== "unreadable")) return undefined;
  // To the second, as the wait is half a minute.
  const time = isolate(new Intl.DateTimeFormat(language, { timeStyle: "medium" }).format(wait.sends_by));
  return t(wait.reason === "text" ? "queue.wait.text" : "queue.wait.unreadable", { time });
}

/** A message that waits on the session's input box, as an entry of the banner's list over its terminal: who wrote it, the
 * whole message with its line breaks, its wait, and Send now, which ends that wait and those of the messages before it
 * (`sendsOthers` says there are any), as they are written in their order. The button is busy once the wait is ended, and
 * is not offered for a reason this window does not know. */
export function WaitingMessageEntry({ session, waiting, sendsOthers, takesPress, sendNowGone }: {
  session: string;
  waiting: WaitingMessage;
  sendsOthers: boolean;
  /** Asked at each press of Send now, with what pressed it: whether it may be meant for this message. */
  takesPress: (pointerType: ButtonPress["pointerType"]) => boolean;
  /** Hands focus on where Send now goes; it goes right before the button. */
  sendNowGone: React.ReactElement;
}): React.ReactElement {
  const t = useT();
  const { store, request } = useDaemon();
  const { list, id, message, wait } = waiting;
  const waitText = useWaitText(wait);
  const segments = list === "held" ? [{ kind: "text" as const, text: message.text }] : segmentsOfMessage(message);
  const context = { store, request, t };
  const ends = endsNow(wait);
  return (
    <>
      <Sender source={list === "held" ? message.source : { kind: "user" }} />
      {segments.length > 0
        ? <p dir="auto" className={`align-match-parent break-words whitespace-pre-wrap text-foreground ${list === "queued" && message.command ? "font-mono" : ""}`}><SegmentsText segments={segments} /></p>
        : <p className="text-foreground">{t("queue.editUnreadable.reason")}</p>}
      {waitText !== undefined && <p>{waitText}</p>}
      {ends && sendsOthers && <p>{t("queue.wait.sendsBefore")}</p>}
      {(ends || wait.reason === "sending") && (
        <div className="flex justify-end pt-1">
          {sendNowGone}
          <Button data-send-now="" size="xs" variant="secondary" pending={!ends} onPress={({ pointerType }) => { if (takesPress(pointerType)) void (list === "held" ? sendHeldNow : sendQueuedNow)(context, session, id); }}>{t("queue.sendNow")}</Button>
        </div>
      )}
    </>
  );
}
