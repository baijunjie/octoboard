import type { EditorState, Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, MatchDecorator, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";

import type { MessageSegment } from "../../protocol";
import { draftOfShown, expandText, segmentsOfMessage, segmentsOfText, TOKEN_MARKER, TOKEN_OPEN, tokenOfNumber, type ComposerToken, type PlacedAttachment, type PlacedPath, type ShownSegment } from "../draftSegments";

/** The chips on screen, each the element its widget drew and the token it shows, which the editor portals the chip's
 * React rendering into. */
export class ChipHost {
  private chips = new Map<HTMLElement, { token: ComposerToken; key: string }>();
  private listeners = new Set<() => void>();
  private snapshot: ReadonlyArray<[HTMLElement, { token: ComposerToken; key: string }]> = [];
  private count = 0;

  mount(element: HTMLElement, token: ComposerToken): void {
    this.count += 1;
    this.chips.set(element, { token, key: `chip-${this.count}` });
    this.changed();
  }

  unmount(element: HTMLElement): void {
    if (this.chips.delete(element)) this.changed();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  current = (): ReadonlyArray<[HTMLElement, { token: ComposerToken; key: string }]> => this.snapshot;

  private changed(): void {
    this.snapshot = [...this.chips];
    for (const listener of this.listeners) listener();
  }
}

/** A chip in the text. Like every widget in this editor it reports its caret geometry (`coordsAt`), and a new widget
 * gets a case in `pnpm gallery:caret`, since a widget beside text has repeatedly made WebKit draw a taller caret. */
class ChipWidget extends WidgetType {
  constructor(readonly number: number, readonly token: ComposerToken, readonly host: ChipHost) {
    super();
  }

  override eq(other: ChipWidget): boolean {
    return other.number === this.number;
  }

  override toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = "cm-chip";
    this.host.mount(element, this.token);
    return element;
  }

  override destroy(element: HTMLElement): void {
    this.host.unmount(element);
  }

  // The caret beside a chip stands at the chip's own edge, not past the margin setting it off, as tall as the text (the
  // widget's line box, `.cm-chip` being inline).
  override coordsAt(element: HTMLElement, position: number): { left: number; right: number; top: number; bottom: number } | null {
    const chip = element.firstElementChild?.getBoundingClientRect();
    const line = element.getClientRects()[0];
    if (!chip || !line) return null;
    const x = position === 0 ? chip.left : chip.right;
    return { left: x, right: x, top: line.top, bottom: line.bottom };
  }

  // A press on a chip places the caret beside it, as on a character.
  override ignoreEvent(): boolean {
    return false;
  }
}

/** Each token's marker drawn as its chip (its React rendering portalled in by `host`'s holder), and taken as one unit by
 * the caret, deletion and selection; a marker this window never gave out is hidden. */
export function chips(host: ChipHost): Extension {
  const decorator = new MatchDecorator({
    regexp: new RegExp(TOKEN_MARKER),
    decoration: (match) => {
      const number = Number(match[1]);
      const token = tokenOfNumber(number);
      return Decoration.replace(token ? { widget: new ChipWidget(number, token, host) } : {});
    },
  });
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorator.createDeco(view);
      }
      update(update: ViewUpdate) {
        this.decorations = decorator.updateDeco(update, this.decorations);
      }
    },
    {
      decorations: (value) => value.decorations,
      provide: (self) => EditorView.atomicRanges.of((view) => view.plugin(self)?.decorations ?? Decoration.none),
    },
  );
}

/** The clipboard type a copy out of the editor carries its chips in: `{ "segments": [...], "origin": "..." }`, the
 * copied text as the segments a queued message is written as (text, mentions, images and files by their paths), and
 * where those paths and mentions hold (the editor's `clipboardOrigin`). It names no marker, whose numbers are this
 * window's own, so a paste in another window, after a reload or in another session reads the same chips; the plain text
 * it carries besides has every chip expanded, and is what a paste where the origin differs takes. */
export const COMPOSER_CLIPBOARD_TYPE = "application/x-octoboard-composer";

/** The selected text, each range on a line of its own. */
function selectedText(state: EditorState): string {
  return state.selection.ranges.filter((range) => !range.empty).map((range) => state.sliceDoc(range.from, range.to)).join("\n");
}

/** `text`, a draft's, as the clipboard carries it: each mention as it is, each attachment of `attachments` an image or a
 * file by its path, one still on its way (no path yet) left out. */
export function clipboardSegments(text: string, attachments: readonly PlacedAttachment[]): ShownSegment[] {
  return segmentsOfText(text).flatMap((segment): ShownSegment[] => {
    if (segment.kind !== "attachment") return [segment];
    const attachment = attachments.find((one) => one.id === segment.id);
    return attachment?.path === undefined ? [] : [{ kind: attachment.image ? "image" : "file", path: attachment.path }];
  });
}

/** The segments a clipboard's `COMPOSER_CLIPBOARD_TYPE` data holds, none where it is not such data or was copied where
 * its paths and mentions do not hold: its `origin` other than `origin`. */
export function readClipboardSegments(data: string, origin: string | undefined): ShownSegment[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const copiedAt = "origin" in parsed && typeof parsed.origin === "string" ? parsed.origin : undefined;
  if (copiedAt !== origin) return [];
  const segments = "segments" in parsed ? parsed.segments : undefined;
  if (!Array.isArray(segments)) return [];
  return segmentsOfMessage({ segments: segments.filter((segment): segment is MessageSegment => typeof segment === "object" && segment !== null) });
}

/** A copy or cut of a selection that holds a chip: the plain text with each chip expanded, and its segments under
 * `COMPOSER_CLIPBOARD_TYPE`. Anything else is the editor's own. */
export function copyWithChips(event: ClipboardEvent, view: EditorView, cut: boolean, attachments: readonly PlacedAttachment[], origin: string | undefined): boolean {
  const text = selectedText(view.state);
  if (!text.includes(TOKEN_OPEN) || !event.clipboardData) return false;
  event.preventDefault();
  event.clipboardData.setData("text/plain", expandText(text, attachments));
  event.clipboardData.setData(COMPOSER_CLIPBOARD_TYPE, JSON.stringify({ segments: clipboardSegments(text, attachments), ...(origin !== undefined && { origin }) }));
  if (cut && !view.state.readOnly) view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut", scrollIntoView: true });
  return true;
}

/** A paste of chips copied out of a composer (`COMPOSER_CLIPBOARD_TYPE`): its text and mentions put in place of the
 * selection, and its images and files placed as the draft's attachments `attach` makes of them, in order (left out
 * without it). Anything else is the editor's own. */
export function pasteWithChips(event: ClipboardEvent, view: EditorView, attach: ((paths: readonly PlacedPath[]) => readonly PlacedAttachment[]) | undefined, origin: string | undefined): boolean {
  const data = event.clipboardData?.getData(COMPOSER_CLIPBOARD_TYPE);
  if (!data || view.state.readOnly) return false;
  const all = readClipboardSegments(data, origin);
  // Data this client cannot read, or copied where its paths and mentions do not hold, is left to the editor, which
  // pastes the plain text.
  if (all.length === 0) return false;
  const shown = attach ? all : all.filter((segment) => segment.kind === "text" || segment.kind === "mention");
  const paths = shown.filter((segment): segment is PlacedPath => segment.kind === "image" || segment.kind === "file");
  const placed = paths.length > 0 && attach ? attach(paths) : [];
  let next = 0;
  const { text } = draftOfShown(shown, () => placed[next++]!);
  event.preventDefault();
  view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
  return true;
}
