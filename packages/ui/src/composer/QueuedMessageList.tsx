import { ArrowDown, ArrowUp, Clock, GripVertical, Hand, Paperclip, Pencil, Send, Share, X } from "lucide-react";
import React, { useContext, useRef, useState } from "react";

import { PopoverOwnerContext } from "../components/hint/popoverOwner";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { useStableHandler } from "../components/hooks/useLatest";
import { ICON_TRIGGER_CLASS } from "../components/controls/iconTrigger";
import { ActionMenu } from "../components/menus/ActionMenu";
import { sessionChoiceItem } from "../components/menus/sessionItem";
import { emptyMenuItem, type ActionMenuEntry } from "../components/menus/menuEntries";
import { releaseListMotion, useListMotion } from "../components/motion/useListMotion";
import { StatusBadge } from "../components/status/StatusBadge";
import { StatusMark } from "../components/status/StatusMark";
import { display } from "../format/hostPath";
import { codeRecord } from "../errors/codes";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { sessionAgentLabel, sessionChoiceTitle } from "../sessions/sessionLabel";
import { transferTargets } from "../sessions/order";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useCurrentLanguage, useT } from "../i18n/react";
import { Button } from "../primitives";
import type { QueuedMessage, QueuedMessageFailure, QueuedMode } from "../protocol";
import { useDaemonStore } from "../store";
import type { ComposerContext } from "./composerActions";
import { readsEverySegment, segmentsOfMessage } from "./draftSegments";
import { SegmentsText } from "./SegmentsText";
import { moveQueued, sendQueuedNow, setQueuedMode, transferQueued, withdrawQueued } from "./composerActions";
import { excerptAsShown, excerptSegments, messageAttachmentCount, queuedMode } from "./messageQueue";
import { queueFailureLine } from "./queueRefusals";
import { beginRowDrag } from "./rowDrag";

/** Why a queued message came back, in the user's language: the daemon's notice or refusal as a line of its own, with the
 * daemon's English text under it where that says more. Not for a failure that carries the message's own text for an
 * alert to hand back (`detailLabel` in `codes.ts`): its English text ends on that message, which the row itself shows. */
function FailureMark({ failure }: { failure: QueuedMessageFailure }): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const line = useDaemonStore((s) => queueFailureLine(language, failure, s, t));
  const detail = codeRecord(failure.code)?.detailLabel || failure.message === line ? undefined : failure.message;
  return <StatusMark inline label={t("queue.failureReason")} line={line} detail={detail} />;
}

/**
 * A session's composer queue, in queue order, each message with its text, attachments, mode and state, and what can be
 * done with it: sent now, withdrawn, transferred to another session's queue, dragged by its handle to another place (the
 * menu's Move earlier and Move later for every input), given another mode, and edited where `onEdit` is given (a window
 * with the composer on), which `editing` marks. The order shown is the daemon's: a drop shows the new order only until
 * the daemon's queue changes, or its move is refused. Focus on a message that leaves goes to the message now in its
 * place, else the one before it, landing on its Withdraw (never on Send now, where a repeated Enter would send it).
 */
export function QueuedMessageList({ session, messages, context, editing, editedMode, onEditedMode, onEdit, label }: {
  session: string;
  messages: readonly QueuedMessage[];
  context: ComposerContext;
  editing?: string;
  /** The mode the message being edited is to wait in once its edit ends, which its menu shows and changes through
   * `onEditedMode` in place of the daemon's: while it is edited the message is held back as manual. */
  editedMode?: QueuedMode;
  onEditedMode?: (mode: QueuedMode) => void;
  onEdit?: (message: QueuedMessage) => void;
  /** The list's accessible name. */
  label: string;
}): React.ReactElement {
  const listRef = useListMotion<HTMLUListElement>();
  const [elements] = useState(() => new Map<string, HTMLElement>());
  // The order a drop asked for, shown until the queue the daemon sends changes (or the move is refused).
  const [dropped, setDropped] = useState<{ order: string[]; from: readonly QueuedMessage[] } | null>(null);
  const shown = dropped && dropped.from === messages
    ? dropped.order.flatMap((id) => messages.filter((message) => message.id === id))
    : messages;
  const ids = shown.map((message) => message.id);
  // Where the message that last held focus stood, which the one taking its place is found by once it has gone.
  const focusedAt = useRef(0);
  const handoff = useHandoffAfterRemoval(() => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-queued]") ?? [])].filter((row) => row.isConnected && !row.hasAttribute("inert"));
    const row = rows[Math.min(focusedAt.current, rows.length - 1)];
    return row?.querySelector<HTMLElement>("[data-row-landing]") ?? null;
  });
  const dragStart = useStableHandler((id: string, event: PointerEvent) => {
    beginRowDrag({
      id,
      ids,
      elements,
      event,
      onDrop: (order, to, moved) => {
        const row = elements.get(moved);
        if (row) releaseListMotion(row);
        setDropped({ order, from: messages });
        void moveQueued(context, session, moved, to).then((taken) => {
          if (!taken) setDropped(null);
        });
      },
    });
  });
  return (
    <ul ref={listRef} aria-label={label} className="flex flex-col">
      {shown.map((message, index) => (
        <li
          key={message.id}
          data-list-motion={message.id}
          data-queued={message.id}
          ref={(element) => {
            if (element) elements.set(message.id, element);
            else elements.delete(message.id);
          }}
          // The row being dragged is lifted: opaque on the surface it sits on, shadowed, without its separator.
          className="hairline-b [&:not(:has(~[data-list-motion]))]:border-b-0 data-row-dragging:rounded-lg data-row-dragging:border-b-0 data-row-dragging:bg-overlay data-row-dragging:shadow-overlay"
          onFocus={() => { focusedAt.current = index; }}
        >
          {handoff(`[data-queued="${CSS.escape(message.id)}"]`)}
          <QueuedMessageRow
            session={session}
            message={message}
            context={context}
            editing={editing === message.id}
            editedMode={editedMode}
            onEditedMode={onEditedMode}
            onEdit={onEdit}
            index={index}
            count={shown.length}
            onDragStart={shown.length > 1 ? dragStart : undefined}
          />
        </li>
      ))}
    </ul>
  );
}

function QueuedMessageRow({ session, message, context, editing, editedMode, onEditedMode, onEdit, index, count, onDragStart }: {
  session: string;
  message: QueuedMessage;
  context: ComposerContext;
  editing: boolean;
  editedMode?: QueuedMode;
  onEditedMode?: (mode: QueuedMode) => void;
  onEdit?: (message: QueuedMessage) => void;
  index: number;
  count: number;
  onDragStart?: (id: string, event: PointerEvent) => void;
}): React.ReactElement {
  const t = useT();
  const popoverOwner = useContext(PopoverOwnerContext);
  const sending = message.state === "sending";
  // While the message is edited its menu shows and records the mode it is to wait in afterwards, sending nothing: the
  // daemon holds it as manual until the edit ends.
  const mode = editing && editedMode ? editedMode : queuedMode(message);
  const pickMode = (picked: QueuedMode) => (editing && onEditedMode ? onEditedMode(picked) : void setQueuedMode(context, session, message.id, picked));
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
  const attachments = messageAttachmentCount(message);
  // The sessions it can be transferred to are read as the menu opens, so one started or archived since is not stale.
  const transferEntry = (): ActionMenuEntry => {
    // Not while the message is being edited, as Send now is not: what would go is not what the editor holds.
    if (editing) return { label: t("queue.transfer"), icon: Share, disabled: true, onClick: () => {} };
    const { sessions, providers, settings } = context.store.getState();
    const source = sessions.get(session);
    const targets = source ? transferTargets(sessions.values(), source) : [];
    const entries: ActionMenuEntry[] = targets.map((target) => sessionChoiceItem(t, target, sessionAgentLabel(t, providers, target, settings.accounts, settings.default_account_names), () => void transferQueued(context, session, message.id, target.id)));
    if (entries.length === 0) entries.push(emptyMenuItem(t("queue.transferNone")));
    return { label: t("queue.transfer"), icon: Share, items: entries };
  };
  // A message holding a segment this client cannot read is not edited here: a save would write it back without it.
  const readable = readsEverySegment(message);
  const items = (): ActionMenuEntry[] => [
    ...(onEdit
      ? [{
        label: t("queue.edit"),
        icon: Pencil,
        disabled: sending || editing || !readable,
        ...(!readable && { description: t("queue.editUnreadable"), reason: { state: t("queue.editUnreadable.reason") } }),
        onClick: () => onEdit(message),
      }, "separator" as const]
      : []),
    { label: t("composer.mode.when_idle"), icon: Clock, selected: mode === "when_idle", disabled: sending, onClick: () => pickMode("when_idle") },
    { label: t("composer.mode.manual"), icon: Hand, selected: mode === "manual", disabled: sending, onClick: () => pickMode("manual") },
    "separator",
    transferEntry(),
    "separator",
    { label: t("queue.moveEarlier"), icon: ArrowUp, disabled: sending || index <= 0, onClick: () => void moveQueued(context, session, message.id, index - 1) },
    { label: t("queue.moveLater"), icon: ArrowDown, disabled: sending || index >= count - 1, onClick: () => void moveQueued(context, session, message.id, index + 1) },
  ];
  return (
    <div className="flex items-start gap-2 py-2 ps-1 pe-2">
      {onDragStart ? (
        // A handle for a mouse or pen; the menu's Move earlier and Move later are the way for every input. A message
        // being handed over is already held by delivery, so where it stands no longer matters: its handle is drawn
        // disabled and starts no drag.
        <span
          aria-hidden
          className={`flex h-(--row-control-size) w-6 shrink-0 items-center justify-center text-app-muted ${sending ? "opacity-(--disabled-opacity)" : "cursor-grab"}`}
          onPointerDown={sending ? undefined : (event) => onDragStart(message.id, event.nativeEvent)}
        >
          <GripVertical className="size-4" />
        </span>
      ) : (
        <span aria-hidden className="w-1 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        {/* The first line is as tall as the row's icon buttons, so it, the handle and the buttons share one centre line. */}
        {excerpt !== "" && (
          <div className="flex min-h-(--row-control-size) items-center">
            <FadeOverflow dir="auto" titleWhenClipped={excerpt} className={`min-w-0 flex-1 text-sm ${message.command ? "font-mono" : ""}`}><SegmentsText segments={excerptSegments(segmentsOfMessage(message))} /></FadeOverflow>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-app-muted">
          <StatusBadge variant="soft">{t(mode === "when_idle" ? "composer.mode.when_idle" : "composer.mode.manual")}</StatusBadge>
          {message.command && <StatusBadge>{t("queue.command")}</StatusBadge>}
          {attachments > 0 && (
            <span className="inline-flex items-center gap-1">
              <Paperclip className="size-3.5" />
              {t("queue.attachments", { count: attachments })}
            </span>
          )}
          {message.failure && (
            <span className="inline-flex items-center gap-1">
              <StatusBadge variant="soft" color="danger">{t(message.failure.kind === "refused" ? "queue.refused" : "queue.notDelivered")}</StatusBadge>
              <FailureMark failure={message.failure} />
            </span>
          )}
          {editing && <StatusBadge variant="soft" color="accent">{t("queue.editing")}</StatusBadge>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {/* The actions menu's trigger look (`ICON_TRIGGER_CLASS`), so the row's icon buttons read as one set. */}
        {/* Not while the message is being edited: what would go is not what the editor holds. While it is handed over it
            is pending, whose spinner tells that it is being sent and which, unlike disabling it, keeps the focus it
            holds. */}
        <Button variant="ghost" className={ICON_TRIGGER_CLASS} label={t("queue.sendNow")} tooltip={t("queue.sendNow")} pending={sending} disabled={editing} onPress={() => void sendQueuedNow(context, session, message.id)}>
          <Send className="size-4" />
        </Button>
        <Button data-row-landing="" variant="ghost" className={ICON_TRIGGER_CLASS} label={t("queue.withdraw")} tooltip={t("queue.withdraw")} onPress={() => void withdrawQueued(context, session, message.id)}>
          <X className="size-4" />
        </Button>
        {/* Every entry is unavailable while it is handed over, so the menu does not open then. A trigger disabled while it
            holds focus loses it in WebKit; the user accepted that rather than an automatic focus move here. */}
        <ActionMenu label={t("queue.actions")} items={items} disabled={sending} popoverOwner={popoverOwner} />
      </div>
    </div>
  );
}
