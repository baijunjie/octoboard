import { raiseError } from "../components/alerts/raiseError";
import { BROWSE_SLOTS, droppedImageLane } from "../browse/budget";
import { ActionableError } from "../errors/actionableError";
import { CodedError } from "../errors/codedError";
import { CODE } from "../errors/codes";
import { droppedFilesParams } from "../errors/droppedFileEntries";
import { basename, join, split, type PathStyle } from "../format/hostPath";
import { isolate } from "../i18n/isolate";
import type { Translate } from "../i18n/catalog";
import type { MessageSegment, QueuedMessage, QueuedMode, SendMode } from "../protocol";
import type { RequestSender } from "../requests";
import type { Daemon } from "../store";
import { isSavedAsIs, MAX_PASTED_IMAGE_BYTES, pastedImageFile, savedImageTypeOfName } from "../terminal/pastedImage";
import type { DroppedFile } from "../terminal/fileDrag";
import { uploadFiles, type UploadContext } from "../terminal/droppedFiles";
import { bytesOf } from "../viewer/download/downloadFile";
import { draftOfShown, expandSegments, placedAttachmentIds, segmentsOfMessage, segmentsOfText, tokenMarker, wireSegments, type PlacedPath } from "./draftSegments";
import { composerDraft, markEditKeptUntold, placeInComposer, setComposerDraft, updateComposerDraft, type ComposerAttachment, type ComposerDraft } from "./composerDrafts";
import { isLoneSlashCommand, queuedMode } from "./messageQueue";

/** What the composer's actions need of the window: the daemon's store and requests, and the language to word a
 * failure in. */
export interface ComposerContext {
  store: Daemon["store"];
  request: RequestSender;
  t: Translate;
}

let attachmentCount = 0;

function nextAttachmentId(): string {
  attachmentCount += 1;
  return `attachment-${attachmentCount}`;
}

/** The text a draft's message carries: leading blank lines and trailing whitespace dropped, indentation kept. Its tokens'
 * markers (`draftSegments`) are neither, so this trims a draft's text as it trims what it sends. */
export function messageText(text: string): string {
  return text.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
}

/** The most images one message carries: the daemon refuses more (`MAX_IMAGES` in
 * `apps/daemon/src/coordinator/messages.rs`), and the composer holds a message with more back from being sent. */
export const MAX_MESSAGE_IMAGES = 10;

/** The attachments `draft`'s message carries: those whose token is in its text, in the order they stand there. One whose
 * token was deleted stays with the draft, for an undo to bring back, but is not sent. */
export function placedAttachments(draft: { text: string; attachments: readonly ComposerAttachment[] }): ComposerAttachment[] {
  const byId = new Map(draft.attachments.map((attachment) => [attachment.id, attachment]));
  return placedAttachmentIds(draft.text).flatMap((id) => {
    const attachment = byId.get(id);
    return attachment ? [attachment] : [];
  });
}

/** How many images `draft`'s message would carry. */
export function draftImageCount(draft: ComposerDraft): number {
  return placedAttachments(draft).filter((attachment) => attachment.image).length;
}

/** Whether `draft` holds anything to send, none of its placed attachments still being sent to the daemon, and no more
 * images than a message takes. */
export function canSendDraft(draft: ComposerDraft): boolean {
  const placed = placedAttachments(draft);
  if (placed.some((attachment) => attachment.path === undefined)) return false;
  if (placed.filter((attachment) => attachment.image).length > MAX_MESSAGE_IMAGES) return false;
  return placed.length > 0 || messageText(expandSegments(segmentsOfText(draft.text))) !== "";
}

/** The queued message `draft` stands for: its segments in order (text, mentions, and each placed attachment an image or
 * a file by its path), and whether it is a lone slash command, which goes as a command where the session's agent takes
 * slash commands (`slashCommands`) and as text otherwise. */
export function messageOfDraft(draft: ComposerDraft, slashCommands: boolean): { segments: MessageSegment[]; command: boolean } {
  const placed = placedAttachments(draft);
  const trimmed = messageText(draft.text);
  const command = slashCommands && placed.length === 0 && isLoneSlashCommand(expandSegments(segmentsOfText(trimmed)));
  return { segments: wireSegments(segmentsOfText(command ? trimmed.trim() : trimmed), placed), command };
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

/** The mode a message is sent in while the session has `status`, given the `mode` chosen: a session waiting for the user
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

/** The image at `path` on the daemon host as a file the page can send, read through the daemon
 * (`read_file_range`, in parts as the daemon answers, one read at a time in the window's lane for it); `undefined` where it is not one the daemon saves as an image
 * (by its extension and size) or could not be read. */
async function readHostImage(path: string | undefined, style: PathStyle, request: RequestSender): Promise<File | undefined> {
  if (!path) return undefined;
  const name = basename(path, style);
  const type = savedImageTypeOfName(name);
  if (type === undefined) return undefined;
  try {
    const file = { kind: "path_link" as const, path };
    const read = (offset: number, length: number, version?: string) =>
      droppedImageLane.send(() => request({ type: "read_file_range", file, offset, length, ...(version !== undefined && { version }), slot: BROWSE_SLOTS.droppedImage }));
    const first = await read(0, 0);
    if (first.size === 0 || first.size > MAX_PASTED_IMAGE_BYTES) return undefined;
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let received = 0; received < first.size;) {
      const reply = await read(received, first.size - received, first.version);
      const bytes = bytesOf(reply.data);
      if (bytes.length === 0) return undefined;
      parts.push(bytes);
      received += bytes.length;
    }
    return new File(parts, name, { type });
  } catch {
    return undefined;
  }
}

/** Adds files the platform gave as absolute paths on this computer (a drop in the desktop application's own window, whose
 * daemon runs on the same computer) to `session`'s composer. An image the daemon saves as it is, for a session whose
 * agent takes images, shows at once waiting for its path, as a picked one does, while it is read through the daemon and
 * saved as an image of the message (`attachFiles`); where it could not be read, its tag becomes a file attached by its
 * own path. Any other file is attached by its own path as a file the message names, with nothing uploaded. */
export function attachLocalPaths(store: Daemon["store"], session: string, paths: readonly string[], style: PathStyle, latest: UploadContext): void {
  if (paths.length === 0) return;
  attachHostPaths(store, session, paths.map((path) => ({ path, kind: savedImageTypeOfName(basename(path, style)) ? "image" : "file" })), style, latest, "drop");
}

/** The editor inserts the tokens itself, interleaved with the copied text and mentions. Each pasted image needs its
 * own saved path even within one session: queuing a message moves the file and refuses duplicate paths. */
export function attachCopiedPaths(store: Daemon["store"], session: string, paths: readonly PlacedPath[], style: PathStyle, latest: UploadContext): ComposerAttachment[] {
  return attachHostPaths(store, session, paths, style, latest, "paste");
}

/** Clipboard data can come from outside the editor. Only read paths shaped like the daemon's saved images. */
function savedImagePath(path: string, style: PathStyle, home: string | null | undefined): boolean {
  if (!home) return false;
  const { names } = split(path, style);
  const directory = names.at(-4);
  const session = names.at(-3);
  const name = names.at(-1);
  if (directory !== "run" && directory !== "composer") return false;
  if (!session || !/^[\w-]+$/.test(session) || !name || !/^paste-\d+(?:-\d+)*\.[a-z]+$/i.test(name)) return false;
  return path === join(home, `.octoboard/${directory}/${session}/pasted/${name}`, style);
}

function reportUnreadableImages(t: Translate, session: string, attachments: ComposerAttachment[]): void {
  const entries = attachments.map(({ name }) => ({ name, code: CODE.dropped_file_unreadable, params: { name }, message: t("daemon.dropped_file_unreadable", { name: isolate(name) }) }));
  if (entries.length === 1) {
    const entry = entries[0]!;
    raiseError(new ActionableError(entry.message, "fileRead", { code: entry.code, params: entry.params }), { title: t("terminal.pasteImageFailedTitle"), session });
  } else {
    raiseError(new ActionableError(t("daemon.dropped_files_refused"), "none", { code: CODE.dropped_files_refused, params: droppedFilesParams(entries) }), { title: t("terminal.dropFilesFailedTitle"), session });
  }
}

function attachHostPaths(store: Daemon["store"], session: string, paths: readonly PlacedPath[], style: PathStyle, latest: UploadContext, source: "drop" | "paste"): ComposerAttachment[] {
  const { request, takesImages, t } = latest();
  const takes = takesImages(session);
  const reading: Array<{ path: string; attachment: ComposerAttachment }> = [];
  const attachments = paths.map(({ path, kind }): ComposerAttachment => {
    const name = basename(path, style);
    if (takes && kind === "image") {
      const attachment = { id: nextAttachmentId(), name, image: true };
      reading.push({ path, attachment });
      return attachment;
    }
    return { id: nextAttachmentId(), name, image: false, path };
  });
  if (source === "drop") place(store, session, attachments);
  else updateComposerDraft(store, session, (draft) => ({ ...draft, attachments: [...draft.attachments, ...attachments] }));
  if (reading.length === 0) return attachments;
  void (async () => {
    const placed = new Map<DroppedFile, ComposerAttachment>();
    const failed = new Set<string>();
    for (const { path, attachment } of reading) {
      const allowed = source === "drop" || savedImagePath(path, style, store.getState().homeDir);
      const image = await readHostImage(allowed ? path : undefined, style, request);
      if (!holdsAttachment(composerDraft(store, session), attachment.id)) continue;
      if (image) placed.set({ file: image, folder: false }, attachment);
      else if (source === "paste") failed.add(attachment.id);
      else updateComposerDraft(store, session, (draft) => mapAttachments(draft, (list) => list.map((one) => (one.id === attachment.id ? { ...one, image: false, path } : one))));
    }
    if (failed.size > 0) {
      updateComposerDraft(store, session, (draft) => withoutAttachments(draft, failed));
      reportUnreadableImages(t, session, attachments.filter((one) => failed.has(one.id)));
    }
    if (placed.size > 0) sendPlaced(store, session, [...placed.keys()], latest, placed);
  })();
  return attachments;
}

/** Adds the image `read` finds on the platform's clipboard to `session`'s composer, for a paste that carried no file (a
 * desktop webview gives none for a copied image). Its tag shows at once, waiting for its path, and is sent as
 * `attachFiles` sends a pasted image; a clipboard holding no image takes the tag back, and one that could not be read
 * raises the clipboard paste alert, as a failed paste in a terminal does. */
export function attachClipboardImage(store: Daemon["store"], session: string, read: () => Promise<Blob | undefined>, latest: UploadContext): void {
  const { t, takesImages } = latest();
  const attachment: ComposerAttachment = { id: nextAttachmentId(), name: "image.png", image: takesImages(session) };
  place(store, session, [attachment]);
  const drop = () => updateComposerDraft(store, session, (draft) => withoutAttachments(draft, new Set([attachment.id])));
  void new Promise<Blob | undefined>((resolve) => resolve(read())).then(
    (blob) => {
      if (!blob || !holdsAttachment(composerDraft(store, session), attachment.id)) return drop();
      const file = pastedImageFile(blob);
      updateComposerDraft(store, session, (draft) => mapAttachments(draft, (list) => list.map((one) => (one.id === attachment.id ? { ...one, name: file.name, image: takesImages(session) && isSavedAsIs(file) } : one))));
      const dropped: DroppedFile = { file, folder: false };
      sendPlaced(store, session, [dropped], latest, new Map([[dropped, attachment]]));
    },
    (cause: unknown) => {
      drop();
      raiseError(new ActionableError(t("terminal.pasteFailed"), "clipboardPaste", { cause }), { title: t("terminal.pasteFailedTitle"), session });
    },
  );
}

/** Adds files the page read (picked, pasted or dropped) to `session`'s composer, sending each to the daemon as a pasted
 * or dropped file goes (`uploadFiles`): an image the agent takes as one is saved as an image of the message, anything
 * else attached as a file. Each shows at once, waiting for its path; one refused or cancelled leaves again, its failure
 * told as a drop's is. One removed meanwhile stops the files after it. */
export function attachFiles(store: Daemon["store"], session: string, files: DroppedFile[], latest: UploadContext): void {
  if (files.length === 0) return;
  const { takesImages } = latest();
  const takes = takesImages(session);
  const placed = new Map(files.map((dropped) => [dropped, { id: nextAttachmentId(), name: dropped.file.name, image: takes && isSavedAsIs(dropped.file) }] as const));
  place(store, session, [...placed.values()]);
  sendPlaced(store, session, files, latest, placed);
}

/** Sends `files`, each already in `session`'s composer as the attachment `placed` maps it to (still waiting for its
 * path), and fills in each path as it arrives; what does not arrive leaves the composer. */
function sendPlaced(store: Daemon["store"], session: string, files: DroppedFile[], latest: UploadContext, placed: Map<DroppedFile, ComposerAttachment>): void {
  const ids = new Set([...placed.values()].map((attachment) => attachment.id));
  const stillWanted = () => [...ids].some((id) => holdsAttachment(composerDraft(store, session), id));
  void uploadFiles(files, session, latest, {
    wanted: stillWanted,
    onUploaded: ({ file, path, image }) => {
      const id = placed.get(file)?.id;
      updateComposerDraft(store, session, (draft) => mapAttachments(draft, (list) => list.map((attachment) => (attachment.id === id ? { ...attachment, path, image } : attachment))));
    },
  }).finally(() => {
    // What did not arrive (refused, cancelled, or no longer wanted) leaves the composer, its token with it.
    updateComposerDraft(store, session, (draft) => {
      const all = [...draft.attachments, ...(draft.editing?.set.attachments ?? [])];
      const gone = new Set(all.filter((attachment) => ids.has(attachment.id) && attachment.path === undefined).map((attachment) => attachment.id));
      return gone.size === 0 ? draft : withoutAttachments(draft, gone);
    });
  });
}

/** `draft` with `change` applied to its attachments and, while a queued message is being edited, to those of the message
 * set aside: an attachment still on its way when the edit began is among the latter, and still has to be resolved. The
 * same draft where `change` leaves every list as it was. */
function mapAttachments(draft: ComposerDraft, change: (list: readonly ComposerAttachment[]) => readonly ComposerAttachment[]): ComposerDraft {
  const attachments = change(draft.attachments);
  const set = draft.editing && change(draft.editing.set.attachments);
  if (attachments === draft.attachments && (!draft.editing || set === draft.editing.set.attachments)) return draft;
  return { ...draft, attachments, ...(draft.editing && set && { editing: { ...draft.editing, set: { ...draft.editing.set, attachments: set } } }) };
}

/** Whether `draft` holds the attachment `id`, in the editor or in the message set aside by an edit. */
function holdsAttachment(draft: ComposerDraft, id: string): boolean {
  return draft.attachments.some((attachment) => attachment.id === id) || (draft.editing?.set.attachments.some((attachment) => attachment.id === id) ?? false);
}

/** Adds `attachments` to `session`'s composer and places their tokens at its caret, one after another. */
function place(store: Daemon["store"], session: string, attachments: readonly ComposerAttachment[]): void {
  updateComposerDraft(store, session, (draft) => ({ ...draft, attachments: [...draft.attachments, ...attachments] }));
  placeInComposer(store, session, attachments.map((attachment) => tokenMarker({ kind: "attachment", id: attachment.id })).join(""));
}

/** `text` with the tokens of the attachments `ids` taken out. */
function withoutTokens(text: string, ids: ReadonlySet<string>): string {
  let left = text;
  for (const id of ids) left = left.replaceAll(tokenMarker({ kind: "attachment", id }), "");
  return left;
}

/** `draft` with the attachments `ids` and their tokens taken out, from the editor and from the message set aside by an
 * edit. */
function withoutAttachments(draft: ComposerDraft, ids: ReadonlySet<string>): ComposerDraft {
  const keep = (list: readonly ComposerAttachment[]) => list.filter((attachment) => !ids.has(attachment.id));
  return {
    ...draft,
    text: withoutTokens(draft.text, ids),
    attachments: keep(draft.attachments),
    ...(draft.editing && { editing: { ...draft.editing, set: { text: withoutTokens(draft.editing.set.text, ids), attachments: keep(draft.editing.set.attachments) } } }),
  };
}

/** Sets `session`'s default send mode, which the composer's selector shows. */
export function setSendMode({ request, t }: ComposerContext, session: string, mode: SendMode): Promise<void> {
  return request({ type: "set_session_send_mode", session, mode }).then(
    () => {},
    (error: unknown) => raiseError(error, { title: t("composer.modeFailedTitle"), session }),
  );
}

/** Sends the queued `message` now, whatever its mode. */
export function sendQueuedNow({ request, t }: ComposerContext, session: string, message: string): Promise<void> {
  return request({ type: "send_queued_message", session, message }).then(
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
