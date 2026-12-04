// The file viewer's own model of what it shows. Callers build it from daemon replies; nothing in
// it names a rendering library's types, so the renderer behind `CodeSurface` can be replaced
// without touching the daemon contract or the callers.
import type { ReactNode } from "react";

import type { HostPath } from "../components/host/useHostPathActions";
import type { ErrorPresentation } from "../errors/errorPresentation";
import type { PlainMessageKey } from "../i18n/catalog";
import type { FileContent, LineStats } from "../protocol";
import type { MessageParams } from "../errors/codedError";
import { joinedPatch, saysNothingChanged } from "./code/patch";
import type { StatusKey } from "./statusMarks";

/** Whether a file of this name is Markdown, by its extension. */
export function isMarkdownName(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}

/**
 * A file body classified for display. `text` is shown as code; `image` through an image element,
 * from a `data:` URL (the window's Content Security Policy admits images from `data:` only);
 * `binary` is anything else, shown as an explicit "cannot be displayed" presentation, and `tooLarge` is a file the
 * daemon would not read for its size, shown as an explicit "too large to display" one.
 */
export type ViewerBody =
  | { kind: "text"; text: string; size: number }
  | {
    kind: "image";
    mediaType: string;
    url: string;
    size: number;
    /** An SVG's own text: its source view, and what is shown when the image cannot be decoded. */
    text?: string;
  }
  | { kind: "binary"; size: number }
  /** A live file past what a read delivers, never read: `size` is what the daemon said of it, `null` when it did not
   * say. */
  | { kind: "tooLarge"; size: number | null };

/** One side of a change, mirroring the daemon's `ChangeSide` (see "Changes and comparisons" in
 * `apps/daemon/PROTOCOL.md`). `path` is a wire path relative to the project; `body` is present
 * only for a `file` side whose content was read, and `lines` is the number of lines the side holds
 * where the daemon counted them. `null` is a side the daemon did not count (see "Changes and comparisons" in
 * `apps/daemon/PROTOCOL.md`); `undefined` is a side that came from the listing and was never read. */
export type ViewerChangeSide =
  | { state: "present"; path: string; kind: "file" | "symlink" | "submodule"; body?: ViewerBody; lines?: number | null }
  | { state: "absent" }
  | { state: "out_of_scope"; repositoryPath: string };

/** A change between two sides, as the daemon's diff reply identifies it. `patch` is that one
 * change's unified patch as `git` writes it, which every text change is drawn from; a change
 * without one has no diff to show, apart from a side shown alone (an untracked file, a side whose
 * other one lies outside the project). `unavailable` says why the change could not be read, its
 * sides then being what the listing named, with no bodies. */
export interface ViewerChange {
  old: ViewerChangeSide;
  new: ViewerChangeSide;
  patch?: string;
  unavailable?: ErrorPresentation;
  /** Reads both sides' whole text, for showing the lines the patch collapses. Present only where
   * those lines can be offered at all: a change whose sides both exist as files. Called on the
   * first expansion and not again for the same patch; it rejects with a `ChangeBodiesError`. */
  loadBodies?: () => Promise<ChangeBodies>;
}

/** The whole text of both sides of a change, as the patch was made from them. */
export interface ChangeBodies {
  old: string;
  new: string;
  /** The new side as a whole file, classified as a file read for itself is (`bodyFromFileContent`), for showing a
   * change with no lines to draw: its text alone would show a binary file's bytes as characters. Absent where only the
   * text was had, which is then shown as text. */
  whole?: ViewerBody;
}

/**
 * Why a change's bodies were not delivered:
 *
 * - `unavailable`: they cannot be shown, whatever is tried again — a body past the daemon's limit,
 *   a side that is no file, a side read from the worktree at a path with a clean filter in effect,
 *   or a change with no patch to expand. The viewer then keeps the collapsed lines as they are and says so
 *   (`viewer.expand.unavailable`).
 * - `changed`: the change moved on after its patch was read, so the bodies would not match it.
 * - `failed`: the read failed; `wording` says why in the application's own words, where it has words for
 *   it (absent for a failure classified unexpected, which the viewer then says as its generic sentence),
 *   `detail` is the raw text the failure carried (what the system said), `failure` is the coded failure
 *   behind `wording`, passed only where the catalog words the failure (`isWordedFailure`), which sets its names as chips, `wordingKey` the
 *   catalog key of the viewer's own sentence `wording` is, where it is one, and asking again is fine.
 *   `changeBodiesFailure` builds it from a read's failure.
 * - `superseded`: the read was given up for a newer one, and nothing is said.
 */
export class ChangeBodiesError extends Error {
  constructor(
    readonly reason: "unavailable" | "changed" | "failed" | "superseded",
    readonly wording?: string,
    readonly detail?: string,
    readonly failure?: { code: string; params: MessageParams },
    readonly wordingKey?: PlainMessageKey,
  ) {
    super(wording ?? reason);
  }
}

/** What a mark says of a failed read of a change's bodies: `message`, why in the application's own words, which only a
 * `ChangeBodiesError` that has words for it carries (any other failure's text is raw, so the caller says the generic
 * sentence instead), `messageKey`, the catalog key of the viewer's own sentence `message` is, where it is one (the
 * wording is fixed in the language of the moment it failed, so the key, not the text, tells which sentence it is),
 * `detail`, the raw text its popover shows, and `failure`, the coded failure to set `message`'s names as chips. */
export interface BodiesFailure {
  message?: string;
  messageKey?: PlainMessageKey;
  detail?: string;
  failure?: { code: string; params: MessageParams };
}

export function bodiesFailure(error: unknown): BodiesFailure {
  if (error instanceof ChangeBodiesError) return { message: error.wording, messageKey: error.wordingKey, detail: error.detail, failure: error.failure };
  return { detail: error instanceof Error ? error.message : String(error) };
}

export type ViewerContent =
  | { state: "loading" }
  | { state: "error"; message: ErrorPresentation }
  /** Nothing has been read yet and the connection to the daemon is lost; it is read again once the
   * connection is back. Not a failure of the file or change itself. */
  | { state: "disconnected"; what: "file" | "change" }
  | { state: "file"; body: ViewerBody }
  | { state: "change"; change: ViewerChange }
  /** A path in conflict, which is no two-sided change: the file on disk with its conflict markers, or
   * why it cannot be read. `conflict` is the kind of conflict in the caller's wording, which the title
   * says on its status chip. */
  | { state: "conflict"; conflict: string; body?: ViewerBody; message?: ErrorPresentation };

/**
 * What the viewer shows. `key` is the subject's identity — the caller composes it from the
 * project, the source and the path (a path alone is not an identity) — and a new key is a new
 * subject: what was shown for the previous one is dropped. `path` is the wire path the title
 * names; `source` is the caller's own wording of where the content came from, with any name in
 * it isolated from the text around it. `sourceText` is the same wording as plain text (names
 * isolated with U+2068/U+2069), for where only a string fits, such as a tooltip. `stage` names the
 * stage a change is in (staged or not) where that is part of what it is, shown as a tag of its own
 * apart from the source. `status` is how the change is marked, known before its content is read
 * and kept when that fails; without it a change's own sides give it one (an untracked file's absent
 * old side would read as added, so a caller that lists it as untracked says so here).
 */
export interface ViewerSubject {
  key: string;
  path: string;
  /** Present when the subject is a live file of a project or one of its worktrees; the header then
   * offers File manager and Default application on it. A committed file has none. */
  host?: HostPath;
  /** Present when the subject is a file a terminal's path link names outside every project directory: `path` is then
   * the path as the terminal wrote it, in the daemon host's own spelling and not a project-relative wire path, and
   * the header offers File manager and Default application on it by the path link rules, with `project` the session's
   * for the daemon to resolve it by. */
  linkHost?: { project?: string; path: string };
  /** The daemon's word that the system could launch the file rather than show it, for which the header offers no
   * Default application. */
  launchable?: boolean;
  source?: ReactNode;
  sourceText?: string;
  stage?: string;
  status?: StatusKey;
  /** Line counts from the change listing, absent when the change was not counted. */
  stats?: LineStats;
  content: ViewerContent;
}

/**
 * The image formats the viewer hands to an image element. The binary ones are those the daemon
 * recognises from a body's first bytes (`media_type`); SVG arrives as text and is recognised by its
 * name. AVIF decodes only where the system's WebKit does (macOS 13 and later), so a body that fails
 * to decode falls back to the unsupported presentation rather than a broken image.
 */
const IMAGE_MEDIA_TYPES_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
};

const IMAGE_MEDIA_TYPES = new Set(Object.values(IMAGE_MEDIA_TYPES_BY_EXTENSION));

/** The binary image type a file's name says it holds, for where its bytes have not been read; nothing for any other
 * name, an SVG's included, which is text. */
export function imageMediaTypeOfName(name: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1];
  return extension === undefined ? undefined : IMAGE_MEDIA_TYPES_BY_EXTENSION[extension.toLowerCase()];
}

/** The body of a live file the daemon refused to read for its size (`browseFailure`'s `tooLarge`). */
export function tooLargeBody(size: number | undefined): ViewerBody {
  return { kind: "tooLarge", size: size ?? null };
}

/** Classifies a body the daemon read for `path` (a wire path). A kind of a newer daemon is not text, so it reads as
 * binary. */
export function bodyFromFileContent(path: string, file: FileContent): ViewerBody {
  if (file.kind !== "text") {
    if (file.media_type && IMAGE_MEDIA_TYPES.has(file.media_type) && file.data !== null) {
      return { kind: "image", mediaType: file.media_type, url: `data:${file.media_type};base64,${file.data}`, size: file.size };
    }
    return { kind: "binary", size: file.size };
  }
  const text = file.text ?? "";
  if (/\.svg$/i.test(path)) {
    return {
      kind: "image",
      mediaType: "image/svg+xml",
      url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`,
      size: file.size,
      text,
    };
  }
  return { kind: "text", text, size: file.size };
}

/** A file's text the viewer already holds, classified as a body the daemon read is: an SVG is an image. */
export function textBody(path: string, text: string): ViewerBody {
  return bodyFromFileContent(path, { kind: "text", size: text.length, media_type: null, text, data: null });
}

/** How the viewer words a change: by which sides exist and whether their paths or kinds differ. */
export type ChangeStatus = "added" | "deleted" | "renamed" | "typeChanged" | "modified";

/** One side of a change as far as its wording goes: the viewer's and the protocol's sides alike. */
type StatusSide = { state: "present"; path: string; kind: string } | { state: "absent" } | { state: "out_of_scope" };

export function changeStatus(change: { old: StatusSide; new: StatusSide }): ChangeStatus {
  const { old: before, new: after } = change;
  if (before.state === "absent") return "added";
  if (after.state === "absent") return "deleted";
  if (before.state === "present" && after.state === "present") {
    if (before.kind !== after.kind) return "typeChanged";
    if (before.path !== after.path) return "renamed";
  }
  // A side outside the project's scope is a rename across its boundary.
  return before.state === "out_of_scope" || after.state === "out_of_scope" ? "renamed" : "modified";
}

/**
 * Which presentation a change gets:
 *
 * - `unreadable`: the change could not be read (`message` says why), or there is no patch to draw a
 *   diff from.
 * - `restricted`: one side lies outside the project. Only the permitted side is shown, as a file,
 *   with the restriction named; no patch is made up for it and the other side is not treated as
 *   empty, which is what an absent side means.
 * - `single`: one side alone, with no patch: new content (an untracked file) shown as a file, not
 *   compared with anything. A raster image alone is an `image` change instead, its absent side said.
 * - `notFile`: one side alone that is no file — a symbolic link, or a repository of its own — so
 *   there is no content to show, only what it is.
 * - `text`: a line diff, drawn from the patch; a type change's two sections are one diff of the
 *   old side against the new (see `joinedPatch`). `expandable` says whether its collapsed lines can
 *   be offered: a joined patch holds both sides whole, so it collapses none and its bodies are not
 *   for expanding.
 * - `identical`: an empty patch: the two sides hold the same now.
 * - `renamedUnchanged`: a rename that changed nothing else — a patch that is empty or only a
 *   rename's header, with no line, no binary line and no mode change: the two sides are the same
 *   under their two names. A rename that also changed the mode, or that `git` treats as binary
 *   without the daemon having read its bodies, keeps the wording of any change with no line to draw.
 * - `image`: the two images (or the one that exists) side by side.
 * - `binary`: a side is a non-image binary, or an image faces text; neither has a line diff.
 */
export type ChangePresentation =
  | { kind: "restricted"; hidden: "old" | "new"; repositoryPath: string; shown: ViewerChangeSide }
  | { kind: "single"; body: ViewerBody }
  | { kind: "notFile"; sideKind: "symlink" | "submodule" }
  | { kind: "text"; patch: string; expandable: boolean }
  | { kind: "identical" }
  | { kind: "renamedUnchanged" }
  | { kind: "image" }
  | { kind: "binary" }
  | { kind: "unreadable"; message?: ErrorPresentation };

/** An image the viewer has only as an image, with no text of its own to show instead (anything but an SVG). */
function isRasterImage(body: ViewerBody): boolean {
  return body.kind === "image" && body.text === undefined;
}

export function changePresentation(change: ViewerChange): ChangePresentation {
  const { old: before, new: after } = change;
  if (change.unavailable !== undefined) return { kind: "unreadable", message: change.unavailable };
  if (before.state === "out_of_scope") return { kind: "restricted", hidden: "old", repositoryPath: before.repositoryPath, shown: after };
  if (after.state === "out_of_scope") return { kind: "restricted", hidden: "new", repositoryPath: after.repositoryPath, shown: before };
  // One side alone with no patch is an untracked file.
  const alone = change.patch !== undefined ? undefined : before.state === "absent" ? after : after.state === "absent" ? before : undefined;
  // It is shown whole, as a file read for itself is, so an SVG offers its source and a binary file the stand-in that
  // opens it elsewhere. A raster image is the exception: it is shown as an image change, its absent side said as such.
  if (alone?.state === "present" && alone.body && !isRasterImage(alone.body)) return { kind: "single", body: alone.body };
  const bodies = [before, after].flatMap((side) => (side.state === "present" && side.body ? [side.body] : []));
  if (bodies.some((body) => body.kind === "image") && bodies.every((body) => body.kind === "image")) return { kind: "image" };
  // A binary side, or an image facing text, has no line diff to show.
  if (bodies.some((body) => body.kind !== "text")) return { kind: "binary" };
  if (change.patch === undefined) {
    if (alone?.state === "present" && alone.kind !== "file") return { kind: "notFile", sideKind: alone.kind };
    return { kind: "unreadable" };
  }
  // A rename says what it is whether the patch is empty (git compared its two versions and found
  // them equal) or holds a rename header and nothing else.
  if (changeStatus(change) === "renamed" && saysNothingChanged(change.patch)) return { kind: "renamedUnchanged" };
  if (change.patch === "") return { kind: "identical" };
  const patch = joinedPatch(change.patch);
  return { kind: "text", patch, expandable: patch === change.patch };
}
