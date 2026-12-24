import { ArrowDown, ArrowUp, GripVertical, Paperclip, Pencil, Send, Share, X } from "lucide-react";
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
import { codeRecord } from "../errors/codes";
import { sessionAgentLabel } from "../sessions/sessionLabel";
import { transferTargets } from "../sessions/order";
import { useCurrentLanguage, useT } from "../i18n/react";
import { Button } from "../primitives";
import type { QueuedMessageFailure, QueuedMode } from "../protocol";
import { useDaemonStore } from "../store";
import type { ShownQueuedMessage } from "../store/boxWaits";
import type { ComposerContext } from "./composerActions";
import { readsEverySegment } from "./draftSegments";
import { moveQueued, sendQueuedNow, setQueuedMode, transferQueued, withdrawQueued } from "./composerActions";
import { messageAttachmentCount, queuedMode } from "./messageQueue";
import { SEND_MODE_ICONS } from "./sendModeIcons";
import { QueuedMessageExcerpt } from "./QueuedMessageExcerpt";
import { queueFailureLine } from "./queueRefusals";
import { beginRowDrag } from "./rowDrag";
import { inWriteOrder, movedPlace } from "./writeOrder";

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
 * A session's composer queue, in the order its messages are written; each message with its text, attachments, mode and
 * state, and what can be done with it: sent now, withdrawn, transferred to another session's queue, dragged by its handle to another place (the
 * menu's Move earlier and Move later for every input), given another mode, and edited where `onEdit` is given (a window
 * with the composer on), which `editing` marks. The order shown is the daemon's: a drop shows the new order only until
 * the daemon's queue changes, or its move is refused. Focus on a message that leaves goes to the message now in its
 * place, else the one before it, landing on its actions menu button (never on Send now, where a repeated Enter would send it).
 */
export function QueuedMessageList({ session, messages, context, editing, editedMode, onEditedMode, onEdit, label }: {
  session: string;
  messages: readonly ShownQueuedMessage[];
  context: ComposerContext;
  editing?: string;
  /** The mode the message being edited is to wait in once its edit ends, which its menu shows and changes through
   * `onEditedMode` in place of the daemon's: while it is edited the message is held back as manual. */
  editedMode?: QueuedMode;
  onEditedMode?: (mode: QueuedMode) => void;
  onEdit?: (message: ShownQueuedMessage) => void;
  /** The list's accessible name. */
  label: string;
}): React.ReactElement {
  const listRef = useListMotion<HTMLUListElement>();
  const [elements] = useState(() => new Map<string, HTMLElement>());
  // The order a drop asked for, shown until the queue the daemon sends changes (or the move is refused).
  const [dropped, setDropped] = useState<{ order: string[]; from: readonly ShownQueuedMessage[] } | null>(null);
  const entries = inWriteOrder(messages);
  // The rows that can take another place: a message that waits on the input box is delivery's already.
  const movable = entries.filter((message) => !message.wait);
  const ordered = dropped && dropped.from === messages
    ? dropped.order.flatMap((id) => movable.filter((message) => message.id === id))
    : movable;
  const shown = [...entries.filter((message) => message.wait), ...ordered];
  const ids = ordered.map((message) => message.id);
  // With one row that can take another place there is none to take, and no row has a handle.
  const handles = ids.length > 1;
  // The place in the daemon's queue that `id` takes `by` rows from where it stands among `ids`.
  const placeBeside = (id: string, by: number) => movedPlace(messages, id, ids[ids.indexOf(id) + by]);
  // Where the message that last held focus stood, which the one taking its place is found by once it has gone.
  const focused = useRef({ id: "", at: 0 });
  const handoff = useHandoffAfterRemoval(() => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-queued]") ?? [])].filter((row) => row.isConnected && !row.hasAttribute("inert"));
    // A row whose Send now alone went is still there, wherever its new state has put it.
    const still = rows.findIndex((row) => row.dataset.queued === focused.current.id);
    const at = still >= 0 ? still : Math.min(focused.current.at, rows.length - 1);
    return rows[at]?.querySelector<HTMLElement>("[data-row-actions] button[aria-haspopup]") ?? null;
  });
  const dragStart = useStableHandler((id: string, event: PointerEvent) => {
    beginRowDrag({
      id,
      ids,
      elements,
      event,
      onDrop: (order, to, moved) => {
        const place = movedPlace(messages, moved, ids[to]);
        if (place === undefined) return;
        const row = elements.get(moved);
        if (row) releaseListMotion(row);
        setDropped({ order, from: messages });
        void moveQueued(context, session, moved, place).then((taken) => {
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
          onFocus={() => { focused.current = { id: message.id, at: index }; }}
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
            earlier={placeBeside(message.id, -1)}
            later={placeBeside(message.id, 1)}
            onDragStart={handles ? dragStart : undefined}
            sendNowGone={handoff(`[data-queued="${CSS.escape(message.id)}"] [data-send-now]`)}
          />
        </li>
      ))}
    </ul>
  );
}

function QueuedMessageRow({ session, message, context, editing, editedMode, onEditedMode, onEdit, earlier, later, onDragStart, sendNowGone }: {
  session: string;
  message: ShownQueuedMessage;
  context: ComposerContext;
  editing: boolean;
  editedMode?: QueuedMode;
  onEditedMode?: (mode: QueuedMode) => void;
  onEdit?: (message: ShownQueuedMessage) => void;
  /** The places Move earlier and Move later take it to; none where it has nowhere to go. */
  earlier: number | undefined;
  later: number | undefined;
  onDragStart?: (id: string, event: PointerEvent) => void;
  /** Hands focus on where Send now goes while its row stays; it goes right before the button. */
  sendNowGone: React.ReactElement;
}): React.ReactElement {
  const t = useT();
  const popoverOwner = useContext(PopoverOwnerContext);
  const sending = message.state === "sending";
  // One that waits on the input box has its Send now in the banner over the terminal (`WaitingMessageEntry`).
  const waits = message.wait !== undefined && message.wait.reason !== "sending";
  // While the message is edited its menu shows and records the mode it is to wait in afterwards, sending nothing: the
  // daemon holds it as manual until the edit ends.
  const mode = editing && editedMode ? editedMode : queuedMode(message);
  const ModeIcon = SEND_MODE_ICONS[mode];
  const pickMode = (picked: QueuedMode) => (editing && onEditedMode ? onEditedMode(picked) : void setQueuedMode(context, session, message.id, picked));
  const attachments = messageAttachmentCount(message);
  // The sessions it can be transferred to are read as the menu opens, so one started or archived since is not stale.
  const transferEntry = (): ActionMenuEntry => {
    // Not while the message is being edited, as Send now is not: what would go is not what the editor holds.
    if (sending || editing) return { label: t("queue.transfer"), icon: Share, disabled: true, onClick: () => {} };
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
    { label: t("composer.mode.when_idle"), icon: SEND_MODE_ICONS.when_idle, selected: mode === "when_idle", disabled: sending, onClick: () => pickMode("when_idle") },
    { label: t("composer.mode.manual"), icon: SEND_MODE_ICONS.manual, selected: mode === "manual", disabled: sending, onClick: () => pickMode("manual") },
    "separator",
    transferEntry(),
    "separator",
    { label: t("queue.moveEarlier"), icon: ArrowUp, disabled: sending || earlier === undefined, onClick: () => earlier !== undefined && void moveQueued(context, session, message.id, earlier) },
    { label: t("queue.moveLater"), icon: ArrowDown, disabled: sending || later === undefined, onClick: () => later !== undefined && void moveQueued(context, session, message.id, later) },
    "separator",
    // The daemon can still accept a withdrawal during part of delivery.
    { label: t("queue.withdraw"), icon: X, destructive: true, onClick: () => void withdrawQueued(context, session, message.id) },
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
        <QueuedMessageExcerpt message={message} controls />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-app-muted">
          {/* The mode says when delivery takes the message, which it has where the message waits on the input box. */}
          {waits && <StatusBadge variant="soft" color="warning">{t("queue.wait")}</StatusBadge>}
          {!message.wait && (
            <StatusBadge variant="soft" className="inline-flex items-center gap-1">
              <ModeIcon className="size-3.5" />
              {t(`composer.mode.${mode}`)}
            </StatusBadge>
          )}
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
      <div data-row-actions="" className="flex shrink-0 items-center gap-1">
        {/* The actions menu's trigger look (`ICON_TRIGGER_CLASS`), so the row's icon buttons read as one set. */}
        {/* Not while the message is being edited: what would go is not what the editor holds. While it is handed over it
            is pending, whose spinner tells that it is being sent and which, unlike disabling it, keeps the focus it
            holds; while it waits on the input box it has none. */}
        {!waits && sendNowGone}
        {!waits && <Button data-send-now="" variant="ghost" className={ICON_TRIGGER_CLASS} label={t("queue.sendNow")} tooltip={t("queue.sendNow")} pending={sending} disabled={editing} onPress={() => void sendQueuedNow(context, session, message.id)}>
          <Send className="size-4" />
        </Button>}
        <ActionMenu label={t("queue.actions")} items={items} popoverOwner={popoverOwner} />
      </div>
    </div>
  );
}
