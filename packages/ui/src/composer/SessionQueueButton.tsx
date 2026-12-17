import React, { useContext, useEffect, useRef, useState } from "react";

import { afterFrames } from "../components/focus/afterFrames";
import { ownedBy, PopoverOwnerContext } from "../components/hint/popoverOwner";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { FadedScroller } from "../components/scroll/scrollFade";
import { StatusBadge } from "../components/status/StatusBadge";
import { joinPhrases } from "../i18n/joinPhrases";
import { useCurrentLanguage, useT } from "../i18n/react";
import { Button, Popover, PopoverContent } from "../primitives";
import type { QueuedMessage } from "../protocol";
import { useDaemon } from "../store";
import { chooseEditedMode, editedModeOf, editQueuedMessage } from "./composerActions";
import { focusComposer, useComposerDraft } from "./composerDrafts";
import { failedCount } from "./messageQueue";
import { QueuedMessageList } from "./QueuedMessageList";

const COMPOSER_QUEUE_POPOVER_OWNER = "composer-queue";
export const COMPOSER_QUEUE_POPOVERS = ownedBy(COMPOSER_QUEUE_POPOVER_OWNER);
export const COMPOSER_QUEUE_CONTROLS = `[data-composer-queue], ${COMPOSER_QUEUE_POPOVERS}`;

/** How many queued messages did not go, as a warning badge: after the queue's count in the composer toolbar's button
 * and in the terminal's queue line. Its words are in the trigger's accessible name too. */
export function FailedBadge({ failed }: { failed: number }): React.ReactElement {
  const t = useT();
  return <StatusBadge variant="soft" color="warning" separated={false} aria-hidden="true">{t("queue.failedCount", { count: failed })}</StatusBadge>;
}

/** The queue list's trigger, in the composer toolbar or in the terminal's notice line. With a message back marked Not
 * delivered or Refused, the toolbar's button ends with a warning badge counting them, and either trigger's accessible
 * name says how many. */
export function SessionQueueButton({ session, messages, anchor, inComposer = false }: {
  session: string;
  messages: readonly QueuedMessage[];
  anchor?: React.RefObject<HTMLElement | null>;
  inComposer?: boolean;
}): React.ReactElement {
  const t = useT();
  const { store, request } = useDaemon();
  const inheritedOwner = useContext(PopoverOwnerContext);
  const owner = inComposer ? COMPOSER_QUEUE_POPOVER_OWNER : inheritedOwner;
  const { style } = useHostPaths();
  const editing = useComposerDraft(store, session).editing;
  const [open, setOpen] = useState(false);
  const cancelFocus = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancelFocus.current?.(), []);
  const language = useCurrentLanguage();
  const count = messages.length;
  const failed = failedCount(messages);
  const text = inComposer ? t("queue.count", { count }) : t("queue.view");
  const name = inComposer ? text : t("queue.view.label", { count });
  const label = failed > 0 ? joinPhrases(language, [name, t("queue.failedCount", { count: failed })]) : name;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Button
        size={inComposer ? "sm" : "xs"}
        variant="secondary"
        focusOnPress={inComposer}
        label={label}
      >
        {text}
        {inComposer && failed > 0 && <FailedBadge failed={failed} />}
      </Button>
      <PopoverContent
        anchor={anchor}
        placement={inComposer ? "top end" : "bottom"}
        label={t("queue.label")}
        className={inComposer
          ? "control-fills w-[min(40rem,calc(100vw-1.5rem))]"
          : "control-fills w-[min(40rem,calc(var(--trigger-width)-1.5rem))]"}
        dialogClassName="p-1"
        data-popover-owner={owner}
      >
        <PopoverOwnerContext.Provider value={owner}>
          <FadedScroller className="max-h-[min(24rem,60vh)]">
            <QueuedMessageList
              session={session}
              messages={messages}
              context={{ store, request, t }}
              editing={editing?.message}
              editedMode={editing ? editedModeOf(editing) : undefined}
              onEditedMode={(picked) => chooseEditedMode(store, session, picked)}
              onEdit={inComposer ? (message) => {
                editQueuedMessage({ store, request, t }, session, message, style);
                setOpen(false);
                // The popover hands focus back to its button in the frame after it closes.
                cancelFocus.current?.();
                cancelFocus.current = afterFrames(2, () => focusComposer(store, session));
              } : undefined}
              label={t("queue.label")}
            />
          </FadedScroller>
        </PopoverOwnerContext.Provider>
      </PopoverContent>
    </Popover>
  );
}
