import { raiseError } from "../components/alerts/raiseError";
import { CodedError } from "../errors/codedError";
import { CODE } from "../errors/codes";
import { isBackInQueue } from "../errors/errorPresentation";
import { basename, type PathStyle } from "../format/hostPath";
import type { Translate } from "../i18n/catalog";
import type { MessageSegment, QueuedMessage, QueuedMode, SendMode } from "../protocol";
import type { RequestSender } from "../requests";
import type { Daemon } from "../store";
import { draftHasContent, draftsHeldBack, messageText, nextAttachmentId, placedAttachments, segmentsOfDraft } from "./attachments";
import { draftOfShown, expandSegments, segmentsOfMessage, segmentsOfText } from "./draftSegments";
import { composerDraft, markEditKeptUntold, setComposerDraft, updateComposerDraft, type ComposerAttachment, type ComposerDraft } from "./composerDrafts";
import { isLoneSlashCommand, queuedMode } from "./messageQueue";
import { tellSendNowRefused } from "./queueRefusals";

/** What the composer's actions need of the window: the daemon's store and requests, and the language to word a
 * failure in. */
export interface ComposerContext {
  store: Daemon["store"];
  request: RequestSender;
  t: Translate;
}

/** Whether `draft` holds anything to send, none of its placed attachments still being sent to the daemon, and no more
 * images than a message takes. */
export function canSendDraft(draft: ComposerDraft): boolean {
  return draftsHeldBack([draft]) === undefined && draftHasContent(draft);
}

/** The queued message `draft` stands for: its segments in order (text, mentions, and each placed attachment an image or
 * a file by its path), and whether it is a lone slash command, which goes as a command where the session's agent takes
 * slash commands (`slashCommands`) and as text otherwise. */
export function messageOfDraft(draft: ComposerDraft, slashCommands: boolean): { segments: MessageSegment[]; command: boolean } {
  const trimmed = messageText(draft.text);
  const command = slashCommands && placedAttachments(draft).length === 0 && isLoneSlashCommand(expandSegments(segmentsOfText(trimmed)));
  return { segments: segmentsOfDraft(draft, command ? trimmed.trim() : trimmed), command };
}

/** The text left once `sent` has gone out of `current`: none where it is unchanged; what was added after it where it
 * only grew while the message was out (the field is read-only then, so only Quote and Add as context write into it, and
 * they append), less the one line break that set the addition apart; all of it where it was changed otherwise. */
function textLeftAfter(current: string, sent: string): string {
  if (current === sent) return "";
  if (!current.startsWith(sent)) return current;
  const added = current.slice(sent.length);
  return added.startsWith("\n") ? added.slice(1) : added;
}

/** What `current` holds once the message sent from `sent` has been taken: the text added since, and the attachments
 * added since; what was typed or attached while the message was out is never dropped, and what went is never sent
 * twice. */
function leftAfterSending(current: { text: string; attachments: readonly ComposerAttachment[] }, sent: ComposerDraft): { text: string; attachments: readonly ComposerAttachment[] } {
  const sentIds = new Set(sent.attachments.map((attachment) => attachment.id));
  return {
    text: textLeftAfter(current.text, sent.text),
    attachments: current.attachments.filter((attachment) => !sentIds.has(attachment.id)),
  };
}

/** The mode a message is sent in while the session's agent has `status` (`agentStatus`), given the `mode` chosen: a session waiting for the user
 * refuses a message sent now (the daemon puts it back with a failure), so one sent now queues for when the agent is
 * idle, which it is once the user has answered. The mode the user chose is left as it is. */
export function sendModeForStatus(mode: SendMode | undefined, status: string): SendMode | undefined {
  return status === "waiting_user" && mode === "now" ? "when_idle" : mode;
}

/** Puts the message `session`'s draft holds on its queue in `mode` (sent at once for `now`; with none, the daemon's
 * default for the session), and takes what was sent out of the draft once the daemon has taken it; resolves to whether
 * it did. A refusal keeps the draft, so nothing typed is lost, and raises its alert. */
export async function sendDraft({ store, request, t }: ComposerContext, session: string, mode: SendMode | undefined, slashCommands: boolean): Promise<boolean> {
  const draft = composerDraft(store, session);
  if (!canSendDraft(draft) || draft.editing) return false;
  const { segments, command } = messageOfDraft(draft, slashCommands);
  try {
    await request({
      type: "create_queued_message",
      session,
      segments,
      ...(command && { command }),
      ...(mode !== undefined && { mode }),
    });
  } catch (error) {
    raiseError(error, { title: t("composer.sendFailedTitle"), session });
    return false;
  }
  // Only what was sent leaves: what was typed or attached while the message was out stays (in the message set aside,
  // where an edit began meanwhile).
  updateComposerDraft(store, session, (current) => (current.editing
    ? { ...current, editing: { ...current.editing, set: leftAfterSending(current.editing.set, draft) } }
    : { ...current, ...leftAfterSending(current, draft) }));
  return true;
}

/** Starts editing the queued `message` in `session`'s composer: its text, with its mentions back as chips and its images
 * and files as attachments where they stood, takes the editor's place, and the new message being written there is kept aside until the edit ends. A
 * message waiting to go once the agent is idle is held back as manual while it is edited, so the daemon does not send it
 * half-changed; its mode comes back when the edit ends (`endEdit`, `saveEdit`). */
export function editQueuedMessage(context: ComposerContext, session: string, message: QueuedMessage, style: PathStyle): void {
  const { store } = context;
  const current = composerDraft(store, session);
  const set = current.editing?.set ?? { text: current.text, attachments: current.attachments };
  // Another message whose edit this one replaces gets its mode back first.
  restoreMode(context, session, current);
  const attachment = (path: string, image: boolean): ComposerAttachment => ({ id: nextAttachmentId(), name: basename(path, style), image, path });
  const holdBack = queuedMode(message) === "when_idle";
  setComposerDraft(store, session, {
    ...draftOfShown(segmentsOfMessage(message), attachment),
    editing: { message: message.id, set, ...(holdBack && { restoreMode: "when_idle" as const }) },
  });
  if (holdBack) void setQueuedMode(context, session, message.id, "manual", { ignoreGone: true });
}

/** Puts back the mode the message `draft` is editing is to wait in once the edit ends: the one it waited in before the
 * edit held it back, or the one chosen for it during the edit (`chooseEditedMode`); nothing for one that stays manual. */
function restoreMode(context: ComposerContext, session: string, draft: ComposerDraft): void {
  if (draft.editing?.restoreMode) void setQueuedMode(context, session, draft.editing.message, draft.editing.restoreMode, { ignoreGone: true });
}

/** The mode the message being edited waits in once its edit ends, as `chooseEditedMode` records it: manual unless chosen
 * (or held back from) When idle. */
export function editedModeOf(editing: { restoreMode?: "when_idle" }): QueuedMode {
  return editing.restoreMode ?? "manual";
}

/** Records `mode` as the one the message being edited in `session`'s composer waits in once the edit ends, sending
 * nothing now: the message stays held back as manual while it is edited, so the daemon does not send the old text, and
 * the end of the edit applies the choice. */
export function chooseEditedMode(store: Daemon["store"], session: string, mode: QueuedMode): void {
  updateComposerDraft(store, session, (draft) => {
    if (!draft.editing) return draft;
    const editing = { ...draft.editing };
    if (mode === "when_idle") editing.restoreMode = "when_idle";
    else delete editing.restoreMode;
    return { ...draft, editing };
  });
}

/** The ids of the sessions whose composer has a queued message being edited. */
export function sessionsEditing(store: Daemon["store"]): string[] {
  return [...store.getState().sessions.keys()].filter((session) => composerDraft(store, session).editing !== undefined);
}

/** Ends the edit under way in `session`'s composer, bringing back the new message that was being written before it and
 * the edited message's mode. */
export function endEdit(context: ComposerContext, session: string): void {
  const draft = composerDraft(context.store, session);
  if (!draft.editing) return;
  restoreMode(context, session, draft);
  setComposerDraft(context.store, session, { text: draft.editing.set.text, attachments: draft.editing.set.attachments });
}

/** Leaves the edit of a queued message that has left the queue (sent, withdrawn or dropped meanwhile), or that now holds
 * a segment this client cannot read, which a save would drop: what the editor holds stays, as a new message the user can
 * still send, and the message set aside before the edit is dropped only where it held nothing. */
export function keepEditAsNew(store: Daemon["store"], session: string): void {
  updateComposerDraft(store, session, (draft) => {
    if (!draft.editing) return draft;
    const { set } = draft.editing;
    const text = set.text === "" ? draft.text : `${set.text}${set.text.endsWith("\n") ? "" : "\n"}${draft.text}`;
    return { text, attachments: [...set.attachments, ...draft.attachments] };
  });
}

/** Leaves the edit of a queued message another client or a newer daemon changed to hold a segment this client cannot
 * read, which a save would drop: the message, still queued, gets back the mode the edit held back, what the editor
 * holds stays as a new message (`keepEditAsNew`), and the user is still to be told (`markEditKeptUntold`). */
export function keepUnreadableEditAsNew(context: ComposerContext, session: string): void {
  const draft = composerDraft(context.store, session);
  if (!draft.editing) return;
  restoreMode(context, session, draft);
  keepEditAsNew(context.store, session);
  markEditKeptUntold(context.store, session);
}

/** Saves the edit under way in `session`'s composer to its queued message, and ends the edit once the daemon has taken it, putting back the message's mode where the edit held it back; resolves
 * to whether it did. What was typed or attached while the save was out stays in the editor, after the message set aside
 * before the edit. A refusal keeps the edit and raises its alert. */
export async function saveEdit(context: ComposerContext, session: string, slashCommands: boolean): Promise<boolean> {
  const { store, request, t } = context;
  const draft = composerDraft(store, session);
  if (!draft.editing || !canSendDraft(draft)) return false;
  const { segments, command } = messageOfDraft(draft, slashCommands);
  try {
    await request({ type: "update_queued_message", session, message: draft.editing.message, segments, command });
  } catch (error) {
    raiseError(error, { title: t("queue.changeFailedTitle"), session });
    return false;
  }
  const current = composerDraft(store, session);
  if (current.editing?.message !== draft.editing.message) return true;
  restoreMode(context, session, current);
  const { set } = current.editing;
  const left = leftAfterSending(current, draft);
  const joined = left.text === "" ? set.text : set.text === "" ? left.text : `${set.text}${set.text.endsWith("\n") ? "" : "\n"}${left.text}`;
  setComposerDraft(store, session, { text: joined, attachments: [...set.attachments, ...left.attachments] });
  return true;
}

/** Sets `session`'s default send mode, which the composer's selector shows. */
export function setSendMode({ request, t }: ComposerContext, session: string, mode: SendMode): Promise<void> {
  return request({ type: "set_session_send_mode", session, mode }).then(
    () => {},
    (error: unknown) => raiseError(error, { title: t("composer.modeFailedTitle"), session }),
  );
}

/** Sends the queued `message` now, whatever its mode. A refusal that put the message back in the queue marked with it
 * (`queue: "back"`) is shown on its row alone, as one delivery reports later is. */
export function sendQueuedNow({ request, t }: ComposerContext, session: string, message: string): Promise<void> {
  return request({ type: "send_queued_message", session, message }).then(
    () => {},
    (error: unknown) => {
      // A refusal that put the message back on its row marked (`queue: "back"`) raises no alert: the row's mark carries
      // it, and the queue's announcer says it once. A user-accepted exception to `docs/standards/ui.md`, "Where an error
      // is shown", item 1 (an error the user's own action causes opens the error alert): the user chose to have a
      // queued message's failures shown only on its row.
      if (error instanceof CodedError && isBackInQueue(error.params)) {
        tellSendNowRefused(session, { code: error.code, params: error.params, message: error.message });
        return;
      }
      raiseError(error, { title: t("composer.sendFailedTitle"), session });
    },
  );
}

/** Takes the queued `message` off the queue. */
export function withdrawQueued({ request, t }: ComposerContext, session: string, message: string): Promise<void> {
  return request({ type: "withdraw_queued_message", session, message }).then(
    () => {},
    (error: unknown) => raiseError(error, { title: t("queue.withdrawFailedTitle"), session }),
  );
}

/** The refusals of a transfer that concern the target's queue, whose alert names the target, whatever `session` its params carry. */
const TARGET_REFUSALS: ReadonlySet<string> = new Set([CODE.limit_exceeded, CODE.provider_unsupported]);

/** Moves the queued `message` of `session` to the end of the queue of the session `to`. A refusal about the target (its
 * archived state, its full queue, its agent not taking the message) names the target in the alert, any other the source. */
export function transferQueued({ request, t }: ComposerContext, session: string, message: string, to: string): Promise<void> {
  return request({ type: "transfer_queued_message", session, message, to }).then(
    () => {},
    (error: unknown) => {
      const aboutTarget = error instanceof CodedError && (TARGET_REFUSALS.has(error.code) || error.params.session === to);
      raiseError(error, { title: t("queue.transferFailedTitle"), session: aboutTarget ? to : session });
    },
  );
}

/** Sets the mode the queued `message` waits in. With `ignoreGone`, for an edit holding a message back or putting its mode
 * back, a message the daemon has sent or dropped meanwhile (the agent went idle just as the edit began) has no mode left
 * to change, so that refusal is not told; any other is. */
export function setQueuedMode({ request, t }: ComposerContext, session: string, message: string, mode: QueuedMode, { ignoreGone = false }: { ignoreGone?: boolean } = {}): Promise<void> {
  return request({ type: "set_queued_message_mode", session, message, mode }).then(
    () => {},
    (error: unknown) => {
      if (ignoreGone && error instanceof CodedError && error.code === CODE.queued_message_not_found) return;
      raiseError(error, { title: t("queue.changeFailedTitle"), session });
    },
  );
}

/** Moves the queued `message` to `position` among the others; resolves to whether the daemon took the move (a refusal
 * raises its alert). */
export function moveQueued({ request, t }: ComposerContext, session: string, message: string, position: number): Promise<boolean> {
  return request({ type: "move_queued_message", session, message, position }).then(
    () => true,
    (error: unknown) => {
      raiseError(error, { title: t("queue.changeFailedTitle"), session });
      return false;
    },
  );
}
