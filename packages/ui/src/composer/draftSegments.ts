import type { MessageSegment } from "../protocol";
import { pastedPath } from "../terminal/pastedPath";

/**
 * The composer's draft model: a message is an ordered list of segments, text or a token held inside it. A mention token
 * is a chip in the editor, showing a short `label` (a file's or directory's name, a session's title) and standing for
 * the `content` it sends (the full project-relative path, quoted where it holds whitespace; only a session's id). An
 * attachment token is an image or a file placed in the text where it was pasted, dropped or attached: it names one of
 * the draft's attachments (`ComposerAttachment`) by its id, which holds its name, its kind and, once sent to the daemon,
 * its path, and it goes to the agent in its place among the text.
 */
export type MentionKind = "file" | "directory" | "session";

export interface MentionChip {
  kind: "mention";
  mention: MentionKind;
  label: string;
  content: string;
}

/** An attachment of the draft placed in its text, by its id among the draft's attachments. */
export interface AttachmentChip {
  kind: "attachment";
  id: string;
}

/** A token held inside a draft's text. */
export type ComposerToken = MentionChip | AttachmentChip;

/** What a draft's attachment token needs of its attachment: its kind, its name and, once the daemon holds it, its path. */
export interface PlacedAttachment {
  id: string;
  name: string;
  image: boolean;
  path?: string;
}

/** An image or a file a queued message carries in its place, by its path: shown, never edited, as a chip. */
export interface PlacedPath {
  kind: "image" | "file";
  path: string;
}

export interface TextSegment {
  kind: "text";
  text: string;
}

export type DraftSegment = TextSegment | ComposerToken;

/** A segment of a message shown read-only (a queued message, the history): its text, its mentions, its images and files. */
export type ShownSegment = TextSegment | MentionChip | PlacedPath;

/**
 * A draft is held as a string, the editor's own text, in which each token stands as its marker: `TOKEN_OPEN`, the
 * token's number, `TOKEN_CLOSE`. Every string operation of a plain-text draft (appending, comparing what was sent,
 * finding the mention being typed) works on it unchanged, and a token is never split, since the editor moves over and
 * deletes the marker as one unit. Tokens are numbered once per window by their content, so the same chip always reads
 * as the same marker; nothing outside this window ever sees a marker.
 */
export const TOKEN_OPEN = "\uFFF9";
export const TOKEN_CLOSE = "\uFFFB";

/** A token's marker anywhere in a string, its number captured. */
export const TOKEN_MARKER = new RegExp(`${TOKEN_OPEN}(\\d+)${TOKEN_CLOSE}`, "gu");

const tokens: ComposerToken[] = [];
const numbers = new Map<string, number>();

function keyOf(token: ComposerToken): string {
  return token.kind === "attachment" ? JSON.stringify([token.kind, token.id]) : JSON.stringify([token.kind, token.mention, token.label, token.content]);
}

/** The marker `token` stands as in a draft's text. */
export function tokenMarker(token: ComposerToken): string {
  const key = keyOf(token);
  let number = numbers.get(key);
  if (number === undefined) {
    number = tokens.length;
    tokens.push(token);
    numbers.set(key, number);
  }
  return `${TOKEN_OPEN}${number}${TOKEN_CLOSE}`;
}

/** The token numbered `number`; none for a number this window never gave out. */
export function tokenOfNumber(number: number): ComposerToken | undefined {
  return tokens[number];
}

/** `text`, a draft's, as its segments: each known marker a token, a marker this window never gave out dropped, the
 * text between them as text; none for empty text. */
export function segmentsOfText(text: string): DraftSegment[] {
  const segments: DraftSegment[] = [];
  let from = 0;
  const pushText = (piece: string) => {
    if (piece === "") return;
    const last = segments.at(-1);
    if (last?.kind === "text") segments[segments.length - 1] = { kind: "text", text: last.text + piece };
    else segments.push({ kind: "text", text: piece });
  };
  for (const match of text.matchAll(TOKEN_MARKER)) {
    pushText(text.slice(from, match.index));
    const token = tokenOfNumber(Number(match[1]));
    if (token) segments.push(token);
    from = match.index + match[0].length;
  }
  pushText(text.slice(from));
  return segments;
}

/** `segments` as a draft's text, each token as its marker. */
export function textOfSegments(segments: readonly DraftSegment[]): string {
  return segments.map((segment) => (segment.kind === "text" ? segment.text : tokenMarker(segment))).join("");
}

/** The attachment `id` among `attachments`. */
function attachmentOf(attachments: readonly PlacedAttachment[], id: string): PlacedAttachment | undefined {
  return attachments.find((attachment) => attachment.id === id);
}

/** What `segment` adds to the text a message is written as: text as it is, a mention its full content, an attachment of
 * `attachments` its path as it is pasted (`pastedPath`, as the daemon writes a file's; an image goes as an image, and a
 * copy of the text shows its path too), its name while it has none; nothing for an attachment `attachments` does not
 * hold. */
function sentOf(segment: DraftSegment, attachments: readonly PlacedAttachment[] = []): string {
  if (segment.kind === "text") return segment.text;
  if (segment.kind === "mention") return segment.content;
  const attachment = attachmentOf(attachments, segment.id);
  if (!attachment) return "";
  return attachment.path === undefined ? attachment.name : pastedPath(attachment.path);
}

/** The text a draft's `segments` send: each text as it is, each token replaced by what it sends (`sentOf`). */
export function expandSegments(segments: readonly DraftSegment[], attachments: readonly PlacedAttachment[] = []): string {
  return segments.map((segment) => sentOf(segment, attachments)).join("");
}

/** The text `text`, a draft's, sends: `expandSegments` of its segments. */
export function expandText(text: string, attachments: readonly PlacedAttachment[] = []): string {
  return expandSegments(segmentsOfText(text), attachments);
}

/** The ids of the attachments placed in `text`, a draft's, in their order. */
export function placedAttachmentIds(text: string): string[] {
  return segmentsOfText(text).flatMap((segment) => (segment.kind === "attachment" ? [segment.id] : []));
}

/** The token that ends at `caret` in `text`, a draft's, else the one that starts there: the chip the caret sits next
 * to. */
export function tokenAtCaret(text: string, caret: number): ComposerToken | undefined {
  const before = new RegExp(`${TOKEN_OPEN}(\\d+)${TOKEN_CLOSE}$`, "u").exec(text.slice(0, caret));
  const after = new RegExp(`^${TOKEN_OPEN}(\\d+)${TOKEN_CLOSE}`, "u").exec(text.slice(caret));
  for (const match of [before, after]) {
    const token = match ? tokenOfNumber(Number(match[1])) : undefined;
    if (token) return token;
  }
  return undefined;
}

/** `segments` as the protocol carries them (`MessageSegment`): each attachment of `attachments` an image or a file by
 * its path, one with no path yet, or not among `attachments`, left out. */
export function wireSegments(segments: readonly DraftSegment[], attachments: readonly PlacedAttachment[] = []): MessageSegment[] {
  return segments.flatMap((segment): MessageSegment[] => {
    if (segment.kind === "text") return [{ kind: "text", text: segment.text }];
    if (segment.kind === "mention") return [{ kind: "mention", mention: segment.mention, label: segment.label, content: segment.content }];
    const attachment = attachmentOf(attachments, segment.id);
    if (attachment?.path === undefined) return [];
    return [{ kind: attachment.image ? "image" : "file", path: attachment.path }];
  });
}

const isMentionKind = (value: unknown): value is MentionKind => value === "file" || value === "directory" || value === "session";

/**
 * The segments a queued message shows, in order: its texts, mentions, images and files. A segment of a kind this client
 * does not know (a newer daemon's or client's) is left out, as is one that is not whole.
 */
export function segmentsOfMessage(message: { segments: readonly MessageSegment[] }): ShownSegment[] {
  const shown: ShownSegment[] = [];
  for (const segment of message.segments) {
    // A segment's kind is read by hand: a newer peer may send one this client does not know.
    // Its fields are checked as well: segments also come from the clipboard, whatever wrote it.
    const kind = segment.kind as string;
    if (kind === "text" && "text" in segment && typeof segment.text === "string") shown.push({ kind: "text", text: segment.text });
    else if (kind === "mention" && "mention" in segment && isMentionKind(segment.mention) && typeof segment.label === "string" && typeof segment.content === "string") shown.push({ kind: "mention", mention: segment.mention, label: segment.label, content: segment.content });
    else if ((kind === "image" || kind === "file") && "path" in segment && typeof segment.path === "string") shown.push({ kind, path: segment.path });
  }
  return shown;
}

/** Whether this client reads every segment of `message` (`segmentsOfMessage` leaves none out): one holding a segment it
 * cannot read is not edited here, as a save would write the message back without it. */
export function readsEverySegment(message: { segments: readonly MessageSegment[] }): boolean {
  return segmentsOfMessage(message).length === message.segments.length;
}

/**
 * The draft that edits a queued message's `segments`: its text with each mention a chip and each image and file an
 * attachment placed where it stood, each attachment made by `attachment` (its id, its name from its path).
 */
export function draftOfShown(segments: readonly ShownSegment[], attachment: (path: string, image: boolean) => PlacedAttachment): { text: string; attachments: PlacedAttachment[] } {
  const attachments: PlacedAttachment[] = [];
  const draft = segments.map((segment): DraftSegment => {
    if (segment.kind === "text" || segment.kind === "mention") return segment;
    const placed = attachment(segment.path, segment.kind === "image");
    attachments.push(placed);
    return { kind: "attachment", id: placed.id };
  });
  return { text: textOfSegments(draft), attachments };
}

/**
 * `text` that may name sessions by their ids, as a message a chip sent does (the agent's records keep only what was
 * sent): each word that is the id of a session `titleOf` knows becomes a session chip with its title, the rest stays
 * text.
 */
export function sessionIdSegments(text: string, titleOf: (id: string) => string | undefined): Array<TextSegment | MentionChip> {
  const segments: Array<TextSegment | MentionChip> = [];
  let from = 0;
  for (const match of text.matchAll(/[\w-]+/gu)) {
    const title = titleOf(match[0]);
    if (title === undefined) continue;
    if (match.index > from) segments.push({ kind: "text", text: text.slice(from, match.index) });
    segments.push({ kind: "mention", mention: "session", label: title, content: match[0] });
    from = match.index + match[0].length;
  }
  if (from < text.length) segments.push({ kind: "text", text: text.slice(from) });
  return segments;
}
