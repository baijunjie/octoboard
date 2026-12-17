import { raiseError } from "../components/alerts/raiseError";
import { BROWSE_SLOTS, droppedImageLane } from "../browse/budget";
import { ActionableError } from "../errors/actionableError";
import { CODE } from "../errors/codes";
import { droppedFilesParams } from "../errors/droppedFileEntries";
import { basename, join, split, type PathStyle } from "../format/hostPath";
import { isolate } from "../i18n/isolate";
import type { Translate } from "../i18n/catalog";
import type { RequestSender } from "../requests";
import { isSavedAsIs, MAX_PASTED_IMAGE_BYTES, pastedImageFile, savedImageTypeOfName } from "../terminal/pastedImage";
import type { DroppedFile } from "../terminal/fileDrag";
import { uploadFiles, type UploadContext } from "../terminal/droppedFiles";
import { bytesOf } from "../viewer/download/downloadFile";
import type { ComposerAttachment } from "./composerDrafts";
import type { MessageSegment } from "../protocol";
import { expandSegments, placedAttachmentIds, segmentsOfText, wireSegments, type PlacedPath } from "./draftSegments";
import type { DraftSlot } from "./draftSlot";

// The attachment pipeline of a rich text draft: picking, pasting and dropping files into it, wherever the draft is held
// (`DraftSlot`), and what a draft's message carries of them.

let attachmentCount = 0;

export function nextAttachmentId(): string {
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

/** A rich text draft: its text, each chip as its marker, and the files those chips stand for. */
export interface RichDraft {
  text: string;
  attachments: readonly ComposerAttachment[];
}

/** How many images `draft`'s message would carry. */
export function draftImageCount(draft: RichDraft): number {
  return placedAttachments(draft).filter((attachment) => attachment.image).length;
}

/** `draft`'s message as the protocol carries it: its text (by default trimmed as `messageText` does), its mentions and
 * each placed attachment an image or a file by its path, in the order they stand. */
export function segmentsOfDraft(draft: RichDraft, text: string = messageText(draft.text)): MessageSegment[] {
  return wireSegments(segmentsOfText(text), placedAttachments(draft));
}

/** Whether `draft` holds anything to send: a placed attachment, or a text that is more than blanks. */
export function draftHasContent(draft: RichDraft): boolean {
  return placedAttachments(draft).length > 0 || messageText(expandSegments(segmentsOfText(draft.text))) !== "";
}

/** Why the message of `drafts`, taken together, cannot be sent yet: a placed file is still being sent to the daemon
 * (`attaching`), or the message would carry more images than it takes (`tooManyImages`). None where it can. */
export function draftsHeldBack(drafts: readonly RichDraft[]): "attaching" | "tooManyImages" | undefined {
  if (drafts.some((draft) => placedAttachments(draft).some((attachment) => attachment.path === undefined))) return "attaching";
  return drafts.reduce((count, draft) => count + draftImageCount(draft), 0) > MAX_MESSAGE_IMAGES ? "tooManyImages" : undefined;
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
 * daemon runs on the same computer) to `slot`'s draft. An image the daemon saves as it is, for a session whose
 * agent takes images, shows at once waiting for its path, as a picked one does, while it is read through the daemon and
 * saved as an image of the message (`attachFiles`); where it could not be read, its tag becomes a file attached by its
 * own path. Any other file is attached by its own path as a file the message names, with nothing uploaded. */
export function attachLocalPaths(slot: DraftSlot, paths: readonly string[], style: PathStyle, latest: UploadContext): void {
  if (paths.length === 0) return;
  attachHostPaths(slot, paths.map((path) => ({ path, kind: savedImageTypeOfName(basename(path, style)) ? "image" : "file" })), style, latest, "drop");
}

/** The editor inserts the tokens itself, interleaved with the copied text and mentions. Each pasted image needs its
 * own saved path even within one session: queuing a message moves the file and refuses duplicate paths. */
export function attachCopiedPaths(slot: DraftSlot, paths: readonly PlacedPath[], style: PathStyle, latest: UploadContext, home: string | null | undefined): ComposerAttachment[] {
  return attachHostPaths(slot, paths, style, latest, "paste", home);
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

function attachHostPaths(slot: DraftSlot, paths: readonly PlacedPath[], style: PathStyle, latest: UploadContext, source: "drop" | "paste", home?: string | null): ComposerAttachment[] {
  const { request, takesImages, t } = latest();
  const { session } = slot;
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
  if (source === "drop") slot.place(attachments);
  else slot.add(attachments);
  if (reading.length === 0) return attachments;
  void (async () => {
    const placed = new Map<DroppedFile, ComposerAttachment>();
    const failed = new Set<string>();
    for (const { path, attachment } of reading) {
      const allowed = source === "drop" || savedImagePath(path, style, home);
      const image = await readHostImage(allowed ? path : undefined, style, request);
      if (!slot.holds(attachment.id)) continue;
      if (image) placed.set({ file: image, folder: false }, attachment);
      else if (source === "paste") failed.add(attachment.id);
      else slot.change((list) => list.map((one) => (one.id === attachment.id ? { ...one, image: false, path } : one)));
    }
    if (failed.size > 0) {
      slot.remove(failed);
      reportUnreadableImages(t, session, attachments.filter((one) => failed.has(one.id)));
    }
    if (placed.size > 0) sendPlaced(slot, [...placed.keys()], latest, placed);
  })();
  return attachments;
}

/** Adds the image `read` finds on the platform's clipboard to `slot`'s draft, for a paste that carried no file (a
 * desktop webview gives none for a copied image). Its tag shows at once, waiting for its path, and is sent as
 * `attachFiles` sends a pasted image; a clipboard holding no image takes the tag back, and one that could not be read
 * raises the clipboard paste alert, as a failed paste in a terminal does. */
export function attachClipboardImage(slot: DraftSlot, read: () => Promise<Blob | undefined>, latest: UploadContext): void {
  const { t, takesImages } = latest();
  const { session } = slot;
  const attachment: ComposerAttachment = { id: nextAttachmentId(), name: "image.png", image: takesImages(session) };
  slot.place([attachment]);
  const drop = () => slot.remove(new Set([attachment.id]));
  void new Promise<Blob | undefined>((resolve) => resolve(read())).then(
    (blob) => {
      if (!blob || !slot.holds(attachment.id)) return drop();
      const file = pastedImageFile(blob);
      slot.change((list) => list.map((one) => (one.id === attachment.id ? { ...one, name: file.name, image: takesImages(session) && isSavedAsIs(file) } : one)));
      const dropped: DroppedFile = { file, folder: false };
      sendPlaced(slot, [dropped], latest, new Map([[dropped, attachment]]));
    },
    (cause: unknown) => {
      drop();
      raiseError(new ActionableError(t("terminal.pasteFailed"), "clipboardPaste", { cause }), { title: t("terminal.pasteFailedTitle"), session });
    },
  );
}

/** Adds files the page read (picked, pasted or dropped) to `slot`'s draft, sending each to the daemon as a pasted
 * or dropped file goes (`uploadFiles`): an image the agent takes as one is saved as an image of the message, anything
 * else attached as a file. Each shows at once, waiting for its path; one refused or cancelled leaves again, its failure
 * told as a drop's is. One removed meanwhile stops the files after it. */
export function attachFiles(slot: DraftSlot, files: DroppedFile[], latest: UploadContext): void {
  if (files.length === 0) return;
  const { takesImages } = latest();
  const takes = takesImages(slot.session);
  const placed = new Map(files.map((dropped) => [dropped, { id: nextAttachmentId(), name: dropped.file.name, image: takes && isSavedAsIs(dropped.file) }] as const));
  slot.place([...placed.values()]);
  sendPlaced(slot, files, latest, placed);
}

/** Sends `files`, each already in `slot`'s draft as the attachment `placed` maps it to (still waiting for its path), and
 * fills in each path as it arrives; what does not arrive leaves the draft. */
function sendPlaced(slot: DraftSlot, files: DroppedFile[], latest: UploadContext, placed: Map<DroppedFile, ComposerAttachment>): void {
  const ids = new Set([...placed.values()].map((attachment) => attachment.id));
  const stillWanted = () => [...ids].some((id) => slot.holds(id));
  void uploadFiles(files, slot.session, latest, {
    wanted: stillWanted,
    onUploaded: ({ file, path, image }) => {
      const id = placed.get(file)?.id;
      slot.change((list) => list.map((attachment) => (attachment.id === id ? { ...attachment, path, image } : attachment)));
    },
  }).finally(() => {
    // What did not arrive (refused, cancelled, or no longer wanted) leaves the draft, its token with it.
    slot.removeWaiting(ids);
  });
}
