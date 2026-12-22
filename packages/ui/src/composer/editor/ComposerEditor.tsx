import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { Annotation, Compartment, EditorState, Prec, Transaction } from "@codemirror/state";
import { drawSelection, EditorView, keymap, type Command, type KeyBinding, placeholder as placeholderText, ViewPlugin } from "@codemirror/view";
import React, { useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { useLatest } from "../../components/hooks/useLatest";
import { FADE_SIZE, useForeignScrollFade } from "../../components/scroll/scrollFade";
import { isImeKey } from "../../input/imeKey";
import { useT } from "../../i18n/react";
import { textAreaFrameClassName } from "../../primitives";
import { AttachmentChipView } from "../AttachmentChipView";
import type { PlacedAttachment, PlacedPath } from "../draftSegments";
import { MentionChipView } from "../MentionChipView";
import { ChipHost, chips, copyWithChips, pasteWithChips } from "./chips";
import { deleteMarkup, indentListItems, newLine, outdentListItems } from "./listEditing";
import { liveMarkdown, taskLabels } from "./liveMarkdown";

/** What the composer reads of and does to its editor. */
export interface ComposerEditorHandle {
  /** The text as it stands, each chip as its marker (`draftSegments`). */
  value: () => string;
  /** Where the selection starts and ends, in the text `value` reads. */
  selection: () => { from: number; to: number };
  hasFocus: () => boolean;
  focus: () => void;
  /** Replaces the text by `text` as an edit of the user's (one step to undo), the caret going to `caret`. */
  edit: (text: string, caret: number) => void;
  /** Puts `text` in place of the selection as an edit of the user's (one step to undo), the caret after it; at the end
   * while the editor is read-only (a message being sent, whose text may only grow at its end meanwhile). A pasted
   * image can advance the caret past an existing space without replacing it or crossing a line break. */
  place: (text: string, advanceOverSpace?: boolean) => void;
}

/** Marks a change that brings the editor to the value it was given, which is not echoed back as an edit. */
const fromValue = Annotation.define<boolean>();

/** Whether the key being handled is an input method's (`isImeKey`), set as each key comes in. */
let imeKeyDown = false;

/** `bindings` acting on no key an input method is composing with, which stays the method's, unprevented. */
function unlessComposing(bindings: readonly KeyBinding[]): KeyBinding[] {
  const guarded = (command: Command | undefined): Command | undefined => command && ((view) => !imeKeyDown && command(view));
  // Nor is such a key prevented where the command does not run.
  return bindings.map((binding) => ({ ...binding, run: guarded(binding.run), shift: guarded(binding.shift), preventDefault: false }));
}

/** The change that turns `from` into `to`: the part between their common start and end replaced. */
function changeBetween(from: string, to: string): { from: number; to: number; insert: string } {
  let start = 0;
  const max = Math.min(from.length, to.length);
  while (start < max && from[start] === to[start]) start++;
  let end = 0;
  while (end < max - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

const NO_ATTACHMENTS: readonly PlacedAttachment[] = [];

/** CodeMirror scrolls the caret into view itself, with a margin of its own, and ignores the scroller's scroll padding
 * that keeps what is scrolled to clear of the fade: the fade's edges are told it as covered, as much of each as still
 * leaves a line's room between the two at a small height. They cover the scroller alone (`elt`), and only while it has
 * something to scroll: CodeMirror carries a covered margin out to every scroller around one that cannot scroll, which
 * would move the page for a draft that fits. */
const fadeCoveredMargins = EditorView.coveredMargins.of((view) => {
  const scroller = view.scrollDOM;
  if (scroller.scrollHeight <= scroller.clientHeight) return null;
  const margin = Math.max(0, Math.min(FADE_SIZE, (scroller.clientHeight - view.defaultLineHeight) / 2));
  const top = scroller.getBoundingClientRect().top;
  return { top: top + margin, bottom: top + scroller.clientHeight - margin, elt: scroller };
});

/** CodeMirror finds the line a press lands on from the line heights it last measured. Within the editor it measures
 * them again on its own updates, on a scroll and on a resize of its scroller, the last ignored within 75ms of an update.
 * A rewrap outside those (a width change right after an edit, a chip widening while the scroller is at its full height)
 * leaves the heights stale, and every press lands a line or more off until the next scroll or edit. A change of the
 * content's size has it measure again. */
const measureOnContentResize = ViewPlugin.fromClass(
  class {
    private readonly observer: ResizeObserver;
    constructor(view: EditorView) {
      this.observer = new ResizeObserver(() => view.requestMeasure());
      this.observer.observe(view.contentDOM);
    }
    destroy() {
      this.observer.disconnect();
    }
  },
);

/** An attachment token's chip, from the attachment it names; nothing for one the draft no longer holds. */
function PlacedChip({ id, attachments, onOpen }: { id: string; attachments: readonly PlacedAttachment[]; onOpen?: (attachment: PlacedAttachment & { path: string }) => void }): React.ReactElement | null {
  const attachment = attachments.find((one) => one.id === id);
  if (!attachment) return null;
  const { path } = attachment;
  return <AttachmentChipView name={attachment.name} image={attachment.image} {...(path !== undefined && { path })} {...(onOpen && path !== undefined && { onOpen: () => onOpen({ ...attachment, path }) })} />;
}

export interface ComposerEditorProps {
  ref?: React.Ref<ComposerEditorHandle>;
  /** The element the editor's text is typed in, which takes focus. */
  contentRef?: React.RefObject<HTMLElement | null>;
  /** The text, each chip as its marker (`draftSegments`). */
  value: string;
  /** What is being written, a text with an undo history of its own: a change of it starts a fresh history. */
  historyKey?: string;
  /** The draft's attachments, which its attachment chips show. */
  attachments?: readonly PlacedAttachment[];
  /** Opens an attachment whose chip was pressed, once the daemon holds it; with none, a press only places the caret. */
  onOpenAttachment?: (attachment: PlacedAttachment & { path: string }) => void;
  /** Adds the images and files a paste of chips copied out of a composer brings (by their paths) to the draft's
   * attachments, answering with them in order; with none, a paste brings only their text and mentions. */
  onAttachPaths?: (paths: readonly PlacedPath[]) => readonly PlacedAttachment[];
  /** Where the paths and mentions of the chips this editor copies hold (a daemon and the host the draft's files are on),
   * written with a copy; a paste of chips copied under another is taken as its plain text. */
  clipboardOrigin?: string;
  /** An edit of the user's, with the text as it now reads. */
  onChange: (text: string) => void;
  /** The text or the selection changed, or focus came or went. */
  onSelectionChange?: () => void;
  /** A key pressed in the editor, before the editor's own keys: true takes it, the editor doing nothing with it. */
  onKeyDown?: (event: KeyboardEvent) => boolean;
  /** A paste, before the editor's own: true takes it. */
  onPaste?: (event: ClipboardEvent) => boolean;
  onBlur?: () => void;
  readOnly?: boolean;
  /** Takes no edit and leaves the tab order, drawn as a disabled text area is (`aria-disabled`). */
  disabled?: boolean;
  /** The accessible name, for an editor with no visible label; one of `label` and `labelledBy` is given. */
  label?: string;
  /** The id of the visible label that names the editor, in place of `label`. */
  labelledBy?: string;
  /** The ids of the elements that describe the editor. */
  describedBy?: string;
  /** Marks the editor as one a value is required of (`aria-required`). */
  required?: boolean;
  /** Marks the editor as holding an invalid value (`aria-invalid`, the frame's danger outline). */
  invalid?: boolean;
  placeholder?: string;
  /** The editor's height in px, frame included; with `maxHeight`, its smallest height. */
  height: number;
  /** Makes the editor grow with its text from `height` up to this height in px, frame included, scrolling past it; one
   * below `height` leaves it at `height`. With none, the editor keeps `height` and scrolls once its text passes it. */
  maxHeight?: number;
  /** Makes the editor where F6 lands in its region (`data-region-landing`). */
  landing?: boolean;
  /** For an editor that offers suggestions in a list of its own while it keeps focus: it says so
   * (`aria-autocomplete="list"`), names the list (`list`) while it shows (`expanded`), and `active`, the suggestion the
   * keys have moved to, is its active descendant while it shows; as `TextArea`'s `suggestions`. */
  suggestions?: { list: string; expanded: boolean; active?: string };
}

/**
 * The composer's multi-line editor: CodeMirror, chosen for its handling of input-method composition, its undo history
 * and its atomic inline widgets. It shows a draft's text with each token as a chip (`MentionChipView`,
 * `AttachmentChipView`) that the caret, deletion, selection, copy and undo take as one unit, and renders the Markdown
 * typed (`liveMarkdown`). Enter starts a new line unless `onKeyDown` takes it, continuing a Markdown list item or quote
 * (`listEditing`); Tab and Shift Tab move a list item a level in and out (`listEditing`), and elsewhere move focus; a
 * key an input method is composing with stays the method's. Drawn in a bordered text area's frame
 * (`composerEditor.css`).
 */
export function ComposerEditor({ ref, contentRef, value, attachments = NO_ATTACHMENTS, historyKey, onOpenAttachment, onAttachPaths, clipboardOrigin, onChange, onSelectionChange, onKeyDown, onPaste, onBlur, readOnly = false, disabled = false, label, labelledBy, describedBy, required = false, invalid = false, placeholder, height, maxHeight, landing, suggestions }: ComposerEditorProps): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [chipHost] = useState(() => new ChipHost());
  const t = useT();
  const [compartments] = useState(() => ({ readOnly: new Compartment(), placeholder: new Compartment(), attributes: new Compartment(), history: new Compartment(), labels: new Compartment(), selection: new Compartment() }));
  const labels = () => taskLabels.of({ task: t("composer.task.open"), done: t("composer.task.done") });
  const [focused, setFocused] = useState(false);
  // CodeMirror's scroller, which scrolls once the text passes the editor's height, given the fade that says so.
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  useForeignScrollFade(scroller, { className: "overflow-y-auto" });
  const latest = useLatest({ onChange, onSelectionChange, onKeyDown, onPaste, onBlur, attachments, onAttachPaths, clipboardOrigin });
  const shown = useSyncExternalStore(chipHost.subscribe, chipHost.current);

  const attributes = (): Record<string, string> => {
    // In the tab order as a text area is (a content-editable element is anyway in a browser; said for every engine).
    const values: Record<string, string> = { tabindex: disabled ? "-1" : "0" };
    if (label !== undefined) values["aria-label"] = label;
    if (labelledBy) values["aria-labelledby"] = labelledBy;
    if (describedBy) values["aria-describedby"] = describedBy;
    if (required) values["aria-required"] = "true";
    if (invalid) values["aria-invalid"] = "true";
    if (disabled) values["aria-disabled"] = "true";
    if (landing) values["data-region-landing"] = "true";
    if (readOnly || disabled) values["aria-readonly"] = "true";
    if (suggestions) {
      values["aria-autocomplete"] = "list";
      if (suggestions.expanded) {
        values["aria-controls"] = suggestions.list;
        if (suggestions.active) values["aria-activedescendant"] = suggestions.active;
      }
    }
    return values;
  };

  useLayoutEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: value,
        extensions: [
          Prec.highest(EditorView.domEventHandlers({
            keydown: (event) => {
              imeKeyDown = isImeKey(event);
              return latest.current.onKeyDown?.(event) ?? false;
            },
            paste: (event, current) => latest.current.onPaste?.(event) || pasteWithChips(event, current, latest.current.onAttachPaths, latest.current.clipboardOrigin),
            // Focus coming and going is told as it happens, not when the editor next measures.
            focus: () => {
              setFocused(true);
              latest.current.onSelectionChange?.();
              return false;
            },
            blur: () => {
              setFocused(false);
              latest.current.onSelectionChange?.();
              latest.current.onBlur?.();
              return false;
            },
            copy: (event, current) => copyWithChips(event, current, false, latest.current.attachments, latest.current.clipboardOrigin),
            cut: (event, current) => copyWithChips(event, current, true, latest.current.attachments, latest.current.clipboardOrigin),
          })),
          // Enter and Shift Enter start a new line (`newLine`), whichever of them the send key leaves to the editor;
          // a Backspace right after a list item's, a quote's or a heading's marks takes them away (`deleteMarkup`).
          // Tab and Shift Tab in a list item move it a level in and out (`listEditing`); elsewhere they move focus on,
          // as in a text area, and after Escape they do so in a list item too (CodeMirror's tab focus mode), so the
          // editor never holds focus.
          keymap.of(unlessComposing([{ key: "Enter", run: newLine, shift: newLine }, { key: "Backspace", run: deleteMarkup }, { key: "Tab", run: indentListItems, shift: outdentListItems }, ...historyKeymap, ...defaultKeymap])),
          compartments.history.of(history()),
          // The caret and selection drawn by the editor, not the browser: WebKit draws a caret beside an inline box (a
          // chip, or the image CodeMirror puts beside it) as tall as the whole line, where the editor's is as tall as
          // the text, wherever it stands.
          compartments.selection.of(drawSelection()),
          EditorView.lineWrapping,
          fadeCoveredMargins,
          measureOnContentResize,
          EditorView.perLineTextDirection.of(true),
          liveMarkdown(),
          compartments.labels.of(labels()),
          chips(chipHost),
          compartments.readOnly.of(EditorState.readOnly.of(readOnly || disabled)),
          compartments.placeholder.of(placeholder ? placeholderText(placeholder) : []),
          compartments.attributes.of(EditorView.contentAttributes.of(attributes())),
          EditorView.updateListener.of((update) => {
            const edited = update.docChanged && update.transactions.some((transaction) => !transaction.annotation(fromValue));
            if (edited) latest.current.onChange(update.state.doc.toString());
            if (update.docChanged || update.selectionSet) latest.current.onSelectionChange?.();
          }),
        ],
      }),
    });
    viewRef.current = view;
    setScroller(view.scrollDOM);
    if (contentRef) contentRef.current = view.contentDOM;
    return () => {
      view.destroy();
      viewRef.current = null;
      setScroller(null);
      if (contentRef) contentRef.current = null;
    };
  }, []);

  // The value given, brought into the editor where it differs (a send that emptied it, an edit that loaded a queued
  // message, a Quote appended, an attachment refused): kept out of the undo history, which holds the user's own edits.
  // A caret at the end of the text stays at its end, so what the user types next follows what was appended (a Quote
  // ends on a line of its own for that), and is scrolled into view, as a long quote would leave it below the editor's
  // height; CodeMirror's mapping would leave it before text inserted where it stands.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    const main = view.state.selection.main;
    const atEnd = main.empty && main.head === current.length;
    view.dispatch({
      changes: changeBetween(current, value),
      selection: atEnd ? { anchor: value.length } : undefined,
      scrollIntoView: atEnd,
      annotations: [fromValue.of(true), Transaction.addToHistory.of(false)],
    });
  }, [value]);

  // A portal can widen a chip without an editor update, as when the saved path replaces a pasted image's temporary
  // name. Refresh the drawing layer when attachments change or chips are added. During composition CodeMirror
  // can rebuild the widget after the caret on every dispatch. Depending on its DOM identity would dispatch again
  // on each rebuild, even though the chip count and attachments are unchanged.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view && shown.length > 0) view.dispatch({ effects: compartments.selection.reconfigure(drawSelection()) });
  }, [attachments, shown.length, compartments.selection]);

  // Another text to write (another session's draft, a queued message's edit begun or ended, the text left once a
  // message is sent or saved) starts with a history of its own, so an undo never brings back what was written in the
  // one before: the history is taken out and put back.
  const historyFor = useRef(historyKey);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || historyFor.current === historyKey) return;
    historyFor.current = historyKey;
    view.dispatch({ effects: compartments.history.reconfigure([]) });
    view.dispatch({ effects: compartments.history.reconfigure(history()) });
  }, [historyKey]);

  useLayoutEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        compartments.readOnly.reconfigure(EditorState.readOnly.of(readOnly || disabled)),
        compartments.placeholder.reconfigure(placeholder ? placeholderText(placeholder) : []),
        compartments.attributes.reconfigure(EditorView.contentAttributes.of(attributes())),
        compartments.labels.reconfigure(labels()),
      ],
    });
  }, [readOnly, disabled, placeholder, label, labelledBy, describedBy, required, invalid, landing, suggestions?.list, suggestions?.expanded, suggestions?.active, t]);

  useImperativeHandle(ref, () => ({
    value: () => viewRef.current?.state.doc.toString() ?? "",
    selection: () => {
      const main = viewRef.current?.state.selection.main;
      return { from: main?.from ?? 0, to: main?.to ?? 0 };
    },
    hasFocus: () => viewRef.current?.hasFocus ?? false,
    focus: () => viewRef.current?.focus(),
    edit: (text, caret) => {
      const view = viewRef.current;
      if (!view) return;
      const current = view.state.doc.toString();
      view.dispatch({ changes: changeBetween(current, text), selection: { anchor: caret }, userEvent: "input.complete", scrollIntoView: true });
    },
    place: (text, advanceOverSpace) => {
      const view = viewRef.current;
      if (!view) return;
      if (view.state.readOnly) {
        const end = view.state.doc.length;
        view.dispatch({ changes: { from: end, insert: text }, userEvent: "input.paste" });
      } else if (advanceOverSpace && view.state.sliceDoc(view.state.selection.main.to, view.state.selection.main.to + 1) === " ") {
        const { from, to } = view.state.selection.main;
        view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length + 1 }, userEvent: "input.paste", scrollIntoView: true });
      } else {
        view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
      }
    },
  }), []);

  return (
    <div
      ref={hostRef}
      style={maxHeight === undefined ? { height } : { minHeight: height, maxHeight: Math.max(height, maxHeight) }}
      data-grow={maxHeight === undefined ? undefined : "true"}
      data-focused={focused || undefined}
      data-invalid={invalid ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      // A text area's frame, the editor inside it (`composerEditor.css` sets the field's colours).
      className={`composer-editor ${textAreaFrameClassName} flex flex-col`}
      onMouseDown={(event) => {
        // A press on the frame's padding puts the caret in the text, as a text area's does.
        if (event.target !== hostRef.current) return;
        event.preventDefault();
        viewRef.current?.focus();
      }}
    >
      {shown.map(([element, { token, key }]) => createPortal(token.kind === "mention" ? <MentionChipView chip={token} /> : <PlacedChip id={token.id} attachments={attachments} onOpen={onOpenAttachment} />, element, key))}
    </div>
  );
}
