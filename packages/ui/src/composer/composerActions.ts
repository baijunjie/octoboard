import { raiseError } from "../components/alerts/raiseError";
import { CodedError } from "../errors/codedError";
import { CODE } from "../errors/codes";
import { isBackInQueue } from "../errors/errorPresentation";
import { basename, type PathStyle } from "../format/hostPath";
import type { Translate } from "../i18n/catalog";
import type { MessageSegment, QueuedMessage, QueuedMessageBase, QueuedMode, SendMode } from "../protocol";
import type { RequestSender } from "../requests";
import type { Daemon } from "../store";
import { sameValue } from "../values/sameValue";
import { draftHasContent, draftsHeldBack, messageText, nextAttachmentId, placedAttachments, segmentsOfDraft } from "./attachments";
import { draftOfShown, expandSegments, readsEverySegment, segmentsOfMessage, segmentsOfText } from "./draftSegments";
import { composerDraft, markEditKeptUntold, queuedContent, rememberSavedContent, savingEdit, setComposerDraft, submitComposerDraft, updateComposerDraft, type ComposerAttachment, type ComposerDraft, type SavingEdit } from "./composerDrafts";
import { isLoneSlashCommand, queuedMode } from "./messageQueue";
import { tellSendNowRefused } from "./queueRefusals";

/** What the composer's actions need of the window: the daemon's store and requests, and the language to word a
 * failure in. */
export interface ComposerContext {
  store: Daemon["store"];
  request: RequestSender;
  t: Translate;
}

/** Whether `draft` holds anything to send, none of its placed attachments still being sent to the daemon. */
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
  return submitComposerDraft(store, session, async () => {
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
  });
}

/** Starts editing the queued `message` in `session`'s composer: its text, with its mentions back as chips and its images
 * and files as attachments where they stood, takes the editor's place, and the new message being written there is kept aside until the edit ends. A
 * message waiting to go once the agent is idle is held back as manual while it is edited, so the daemon does not send it
 * half-changed; its mode comes back when the edit ends (`endEdit`, `saveEdit`). */
export function editQueuedMessage(context: ComposerContext, session: string, message: QueuedMessage, style: PathStyle): void {
  const { store } = context;
  endEdit(context, session);
  const saving = savingEdit(store, session);
  const set = composerDraft(store, session);
  const attachment = (path: string, image: boolean): ComposerAttachment => ({ id: nextAttachmentId(), name: basename(path, style), image, path });
  const { segments, command } = queuedContent(store, message);
  const mode = queuedMode(message);
  const opened = draftOfShown(segmentsOfMessage({ segments }), attachment);
  const pending = saving?.sent.editing?.message === message.id ? saving : undefined;
  if (pending) pending.reopened = opened;
  const restore = (pending?.endedMode ?? mode) === "when_idle";
  setComposerDraft(store, session, {
    ...opened,
    editing: { message: message.id, base: { segments, command }, set, ...(restore && { restoreMode: "when_idle" as const }) },
  });
  if (mode === "when_idle") void setQueuedMode(context, session, message.id, "manual", { ignoreGone: true });
}

function heldSaveMode(store: Daemon["store"], session: string, message: string): QueuedMode | undefined {
  const saving = savingEdit(store, session);
  return saving?.sent.editing?.message === message ? saving.endedMode : undefined;
}

/** Only release a hold for the content the user edited or successfully saved. */
function restoreMode(context: ComposerContext, session: string, message: string, mode: QueuedMode, base: QueuedMessageBase): void {
  if (mode === "when_idle") void setQueuedMode(context, session, message, mode, { ignoreGone: true, base });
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
  const editing = draft.editing;
  if (!editing) return;
  const saving = savingEdit(context.store, session);
  if (saving?.sent.editing?.message === editing.message) {
    // Reopening the same message inherits the hold and can change its mode, but only the original edit sent content.
    saving.endedMode = editedModeOf(editing);
    // Quote and Add as context can still append to the read-only editor, including after it reopens.
    const additions = leftAfterSending(draft, saving.reopened ?? saving.sent);
    setComposerDraft(context.store, session, joinedDraft(editing.set, additions));
    return;
  }
  // Turning the composer off ends edits even in sessions whose editor never saw the broadcast.
  if (keepKnownChange(context, session, editing)) return;
  restoreMode(context, session, editing.message, editedModeOf(editing), editing.base);
  setComposerDraft(context.store, session, editing.set);
}

/** Keeps the edit after the message set aside when the queued message disappeared or changed elsewhere. */
export function keepEditAsNew(store: Daemon["store"], session: string): void {
  updateComposerDraft(store, session, (draft) => {
    if (!draft.editing) return draft;
    const { set } = draft.editing;
    const text = set.text === "" ? draft.text : `${set.text}${set.text.endsWith("\n") ? "" : "\n"}${draft.text}`;
    return { text, attachments: [...set.attachments, ...draft.attachments] };
  });
}

function matchesBase(base: QueuedMessageBase, message: QueuedMessageBase): boolean {
  return base.command === message.command && sameValue(base.segments, message.segments);
}

/** Ends only the edit that observed this change. A readable replacement keeps the other client's current mode:
 * restoring When idle could send their new content. Unsupported content retains the usual release of the edit's hold. */
export function keepChangedEditAsNew(context: ComposerContext, session: string, base: QueuedMessageBase, message: QueuedMessage): boolean {
  const draft = composerDraft(context.store, session);
  if (draft.editing?.base !== base) return false;
  const readable = readsEverySegment(message);
  if (readable && matchesBase(base, queuedContent(context.store, message))) return false;
  if (!readable && draft.editing.restoreMode && !draft.editing.conflicted && heldSaveMode(context.store, session, message.id) === undefined) {
    void setQueuedMode(context, session, message.id, draft.editing.restoreMode, { ignoreGone: true });
  }
  keepEditAsNew(context.store, session);
  markEditKeptUntold(context.store, session);
  return true;
}

function queuedMessage(store: Daemon["store"], session: string, id: string): QueuedMessage | undefined {
  return store.getState().messageQueues?.get(session)?.find((message) => message.id === id);
}

/** A broadcast can reach the store before the editor has reacted to it. */
function keepKnownChange(context: ComposerContext, session: string, editing: NonNullable<ComposerDraft["editing"]>): boolean {
  if (editing.conflicted) {
    keepEditAsNew(context.store, session);
    markEditKeptUntold(context.store, session);
    return true;
  }
  const queued = queuedMessage(context.store, session, editing.message);
  return queued !== undefined && keepChangedEditAsNew(context, session, editing.base, queued);
}

function joinedText(first: string, second: string): string {
  return second === "" ? first : first === "" ? second : `${first}${first.endsWith("\n") ? "" : "\n"}${second}`;
}

function joinedDraft(first: ComposerDraft, second: ComposerDraft): ComposerDraft {
  return { text: joinedText(first.text, second.text), attachments: [...first.attachments, ...second.attachments] };
}

/** The user left this edit while saving. Recover the refused message in the new draft, even when a different edit
 * has since set that draft aside. Keep any additions and upload results received since leaving the edit. */
function recoverEndedEdit(store: Daemon["store"], session: string, sent: ComposerDraft, before: string): void {
  updateComposerDraft(store, session, (current) => {
    const set = current.editing?.set ?? current;
    const text = set.text.startsWith(before)
      ? joinedText(joinedText(before, sent.text), textLeftAfter(set.text, before))
      : joinedText(set.text, sent.text);
    const recovered = { text, attachments: [...set.attachments, ...sent.attachments] };
    if (!current.editing) return recovered;
    const editing = { ...current.editing, set: recovered };
    // A reopened edit must not release the replacement on behalf of the refused save.
    if (editing.message === sent.editing?.message) delete editing.restoreMode;
    return { ...current, editing };
  });
  markEditKeptUntold(store, session);
}

/** Saves the edit under way in `session`'s composer to its queued message, and ends the edit once the daemon has taken it, putting back the message's mode where the edit held it back; resolves
 * to whether it did. What was typed or attached while the save was out stays in the editor, after the message set aside
 * before the edit. A refusal keeps the edit and raises its alert. */
export async function saveEdit(context: ComposerContext, session: string, slashCommands: boolean): Promise<boolean> {
  const { store, request, t } = context;
  const draft = composerDraft(store, session);
  const editing = draft.editing;
  if (!editing || savingEdit(store, session) || keepKnownChange(context, session, editing) || !canSendDraft(draft)) return false;
  const content = messageOfDraft(draft, slashCommands);
  const saving: SavingEdit = { sent: draft };
  return submitComposerDraft(store, session, async () => {
    let saved = content;
    try {
      const reply = await request({ type: "update_queued_message", session, message: editing.message, base: editing.base, ...content });
      if (reply.type === "queued_message_updated") saved = reply.content;
    } catch (error) {
      const queued = queuedMessage(store, session, editing.message);
      const conflict = error instanceof CodedError && error.code === CODE.write_conflict;
      if (conflict || (saving.endedMode && queued && !matchesBase(editing.base, queuedContent(store, queued)))) {
        if (saving.endedMode) recoverEndedEdit(store, session, draft, editing.set.text);
        else updateComposerDraft(store, session, (current) => current.editing?.base === editing.base
          ? { ...current, editing: { ...current.editing, conflicted: true } }
          : current);
      } else if (saving.endedMode && composerDraft(store, session).editing?.message !== editing.message) {
        restoreMode(context, session, editing.message, saving.endedMode, editing.base);
      }
      raiseError(error, { title: t("queue.changeFailedTitle"), session });
      return false;
    }
    const current = composerDraft(store, session);
    const queued = queuedMessage(store, session, editing.message);
    const shown = queued && queuedContent(store, queued);
    const replaced = shown && !matchesBase(editing.base, shown) && !matchesBase(saved, shown);
    if (queued && !replaced) rememberSavedContent(store, queued, saved);
    if (saving.endedMode) {
      if (current.editing?.message === editing.message) {
        const reopened = { ...current.editing };
        if (replaced) delete reopened.restoreMode;
        else if (matchesBase(editing.base, reopened.base)) reopened.base = saved;
        setComposerDraft(store, session, { ...current, editing: reopened });
      } else if (!replaced) restoreMode(context, session, editing.message, saving.endedMode, saved);
      return true;
    }
    if (current.editing?.base !== editing.base) return true;
    if (!replaced) restoreMode(context, session, editing.message, editedModeOf(current.editing), saved);
    setComposerDraft(store, session, joinedDraft(current.editing.set, leftAfterSending(current, draft)));
    return true;
  }, saving);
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

/** Ends the wait on `session`'s input box of the held `message` (`HeldMessage`) and of those before it, so they are sent
 * without waiting any longer, in their order. */
export function sendHeldNow({ request, t }: ComposerContext, session: string, message: string): Promise<void> {
  return request({ type: "send_waiting_message", session, message }).then(
    () => {},
    (error: unknown) => raiseError(error, { title: t("composer.sendFailedTitle"), session }),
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
 * to change, so that refusal is not told. A conditional release also stops quietly if the content changed. */
export function setQueuedMode({ request, t }: ComposerContext, session: string, message: string, mode: QueuedMode, { ignoreGone = false, base }: { ignoreGone?: boolean; base?: QueuedMessageBase } = {}): Promise<void> {
  return request({ type: "set_queued_message_mode", session, message, mode, ...(base && { base }) }).then(
    () => {},
    (error: unknown) => {
      if (ignoreGone && error instanceof CodedError && error.code === CODE.queued_message_not_found) return;
      if (base && error instanceof CodedError && error.code === CODE.write_conflict) return;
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
