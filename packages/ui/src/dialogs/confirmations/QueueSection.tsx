import { Paperclip } from "lucide-react";
import React from "react";
import { useShallow } from "zustand/react/shallow";

import { useListMotion } from "../../components/motion/useListMotion";
import { messageAttachmentCount } from "../../composer/messageQueue";
import { QueuedMessageExcerpt } from "../../composer/QueuedMessageExcerpt";
import { useT } from "../../i18n/react";
import type { QueuedMessage, Session } from "../../protocol";
import { useDaemonStore } from "../../store";
import { ConfirmSection } from "./ConfirmSection";

export function useQueuedMessages(session: Session, withIt: Session[] = []): QueuedMessage[] {
  return useDaemonStore(useShallow(({ messageQueues }) =>
    [session, ...withIt].flatMap(({ id }) => messageQueues?.get(id) ?? [])));
}

export function QueueSection({ messages, divided }: { messages: QueuedMessage[]; divided: boolean }): React.ReactElement {
  const t = useT();
  const list = useListMotion<HTMLUListElement>();
  return (
    <ConfirmSection heading={t("queue.label")} shown={messages.length > 0} divided={divided}>
      <p>{t("dialog.session.discardQueued", { count: messages.length })}</p>
      {/* The messages are the user's own unsent text: a dialog lends their count alone. */}
      <ul ref={list} className="relative flex min-w-0 list-disc flex-col gap-1 ps-5" data-dialog-omit>
        {messages.map((message) => {
          const attachments = messageAttachmentCount(message);
          return (
            <li key={message.id} data-list-motion={message.id} className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <div className="min-w-0 flex-1"><QueuedMessageExcerpt message={message} /></div>
                {attachments > 0 && (
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs text-app-muted">
                    <Paperclip className="size-3.5" />
                    {t("queue.attachments", { count: attachments })}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </ConfirmSection>
  );
}
