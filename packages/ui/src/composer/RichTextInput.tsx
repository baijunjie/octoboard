import { Paperclip } from "lucide-react";
import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { skillMentionOf, takesMessageImages } from "../agents/providers";
import { AFTER_FOCUS_MOVE_DELAY_MS, StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { useLatest } from "../components/hooks/useLatest";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { daemonIdentity } from "../platform";
import { usePlatform } from "../platform/react";
import { Button, liveAnnouncerProps } from "../primitives";
import type { Session } from "../protocol";
import { sessionChoiceTitle } from "../sessions/sessionLabel";
import { describeBinding, matches } from "../shortcuts/binding";
import { OPEN_ATTACHMENT_BINDING } from "../shortcuts/commands";
import { useDaemon, useProviders } from "../store";
import type { DroppedFile } from "../terminal/fileDrag";
import type { UploadContext } from "../terminal/droppedFiles";
import { watchFileDrops } from "../terminal/watchFileDrops";
import type { ViewedFile } from "../viewer/viewedFile";
import { attachClipboardImage, attachCopiedPaths, attachFiles, attachLocalPaths } from "./attachments";
import type { ComposerAttachment } from "./composerDrafts";
import { type ComposerToken, type MentionChip, tokenAtCaret, tokenMarker } from "./draftSegments";
import type { DraftSlot } from "./draftSlot";
import { ComposerEditor, type ComposerEditorHandle } from "./editor/ComposerEditor";
import { ComposerToolbar } from "./ComposerToolbar";
import { MentionList, mentionOptionId } from "./MentionPicker";
import { useComposerMention } from "./useComposerMention";

/** This window's part of where a rich text input's chips hold (`clipboardOrigin`): the page's origin, which differs
 * between tabs on different daemons, and the daemon of a remote window (the local one's has no identity). Constant for
 * the window, so read once. Windows that reach the same daemon from different origins (the desktop application's window
 * and a browser tab, or `localhost` and `127.0.0.1`) do not share chips either: a paste between them comes in as its
 * plain text, the safe direction, as no paste ever places an attachment whose path does not hold. */
const WINDOW_ORIGIN = [window.location.origin, daemonIdentity() ?? null] as const;

/** Where the attachments' paths and the mentions of a draft written for `session` hold, for its chips' clipboard: this
 * window's daemon (`WINDOW_ORIGIN`) and the host the session runs on. */
function clipboardOrigin(session: Session): string {
  return JSON.stringify([...WINDOW_ORIGIN, session.host_id]);
}

/** Picked files and pasted images add separators. A copied sequence of chips already carries its own text. */
function attachmentSlot(slot: DraftSlot, editor: ComposerEditorHandle | null, readOnly: boolean, source: "pick" | "paste"): DraftSlot {
  if (!editor) return slot;
  return {
    ...slot,
    place: (attachments) => {
      const spaced = (attachment: ComposerAttachment) => source === "pick" || attachment.image;
      if (!attachments.some(spaced)) return slot.place(attachments);
      const reuseSpace = !readOnly && editor.value().charAt(editor.selection().to) === " " && spaced(attachments[attachments.length - 1]!);
      const placed = attachments.map((attachment, index) =>
        spaced(attachment) && (index < attachments.length - 1 || !reuseSpace) ? { ...attachment, addedSpace: true } : attachment);
      slot.add(placed);
      const text = placed.map(({ id, addedSpace }) => tokenMarker({ kind: "attachment", id }) + (addedSpace ? " " : "")).join("");
      editor.place(text, reuseSpace);
    },
  };
}

/** The room the mention list needs above the input to stand there: its tallest height and the gap. */
const LIST_ROOM_PX = 264;

/** Where a mention list stands in the window when it is drawn outside the input's box: above the input where there is room
 * for it, else below it, as wide as the input. */
function floatingPlace(box: DOMRect): React.CSSProperties {
  const above = box.top >= LIST_ROOM_PX || box.top >= window.innerHeight - box.bottom;
  return above
    ? { left: box.left, width: box.width, bottom: window.innerHeight - box.top + 4 }
    : { left: box.left, width: box.width, top: box.bottom + 4 };
}

/** What the owner of a `RichTextInput` does to it from outside. */
export interface RichTextInputHandle {
  /** Puts focus in the text. */
  focus: () => void;
  /** Puts `text` in place of the selection (at the end while the input is read-only). */
  place: (text: string) => void;
  /** The Attach button. */
  attachButton: () => HTMLButtonElement | null;
}

/**
 * The rich text input of the composer and of the Questions card's written answers: the editor (`ComposerEditor`: the
 * Markdown typed is rendered, a picked file, directory or session shows as a chip, an attached image or file shows as a
 * chip where it was placed), the `@` and skill mention picker, and the Attach button with its file picker. Files are
 * attached by the button, by pasting and by dropping them on the input (or on `dropRoot`), each placed at the caret: in
 * the desktop application's own window a dropped file is given by its own path (an image where the agent takes images is
 * read and sent as one), elsewhere it is sent to the daemon, an image as one where the agent takes images. The caret
 * next to a chip, an attachment still being sent and the key that opens an attachment in the file viewer are said to a
 * screen reader. Where the text and its attachments are held is the owner's: `draft` is what the input shows, `slot` what
 * the attachments it adds go through (`attachments.ts`), and `onTextChange` an edit of the user's. The owner's own keys
 * (the composer's send key) go through `onKeyDown`, taken after the picker's and the attachment's.
 */
export function RichTextInput({
  ref,
  session,
  slot,
  draft,
  onTextChange,
  label,
  labelledBy,
  describedBy,
  required,
  invalid,
  placeholder,
  height,
  maxHeight,
  historyKey,
  readOnly = false,
  disabled = false,
  landing,
  onKeyDown,
  onViewFile,
  field,
  dropRoot,
  floatingList = false,
  controls,
}: {
  ref?: React.Ref<RichTextInputHandle>;
  /** The session whose agent and host the mentions and the attachments are for. */
  session: Session;
  slot: DraftSlot;
  draft: { text: string; attachments: readonly ComposerAttachment[] };
  onTextChange: (text: string) => void;
  /** The accessible name, for an input with no visible label. */
  label?: string;
  /** The id of the visible label that names the input, in place of `label`. */
  labelledBy?: string;
  describedBy?: string;
  required?: boolean;
  invalid?: boolean;
  placeholder?: string;
  /** The editor's height in px, frame included; with `maxHeight`, its smallest height. */
  height: number;
  /** Makes the editor grow with its text from `height` up to this height in px, frame included, never below `height`
   * (`ComposerEditor`'s `maxHeight`); with none, it keeps `height`. */
  maxHeight?: number;
  /** What is being written, a text with an undo history of its own (`ComposerEditor`'s `historyKey`). */
  historyKey: string;
  /** Takes no edit while the owner is sending what it holds; its text may still grow at its end. */
  readOnly?: boolean;
  /** Takes no edit, leaves the tab order, and attaches nothing. */
  disabled?: boolean;
  /** Makes the editor where F6 lands in its region. */
  landing?: boolean;
  /** A key pressed in the editor, after the picker's and the attachment's: true takes it. */
  onKeyDown?: (event: KeyboardEvent) => boolean;
  /** Shows a file in the window's file viewer, focus going back to `returnFocus`'s element as it closes; an attachment
   * opens there. With none, an attachment does not open. */
  onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void;
  /** Holds the element the text is typed in, which takes focus, for an owner that moves focus to it. */
  field?: React.RefObject<HTMLElement | null>;
  /** The element that takes dropped files, where it is more than the input itself (the composer's whole region); it
   * takes none while it is inert. */
  dropRoot?: React.RefObject<HTMLElement | null>;
  /** Draws the mention list over the window, beside the input, instead of in its box, for an input inside a scroller that
   * would clip the list: above the input where there is room for it, else below. */
  floatingList?: boolean;
  /** Draws the end of the row of controls, beside Attach, given whether the row is too narrow for its buttons' labels
   * and shows them as icons (`ComposerToolbar`). */
  controls?: (compact: boolean) => React.ReactNode;
}): React.ReactElement {
  const t = useT();
  const { store, request } = useDaemon();
  const platform = usePlatform();
  const { host, fileDrop } = platform;
  const { style } = useHostPaths();
  const providers = useProviders();
  const takesImages = takesMessageImages(providers, session.agent);
  const editorRef = useRef<ComposerEditorHandle>(null);
  const ownField = useRef<HTMLElement>(null);
  const fieldRef = field ?? ownField;
  const attachRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const ownRoot = useRef<HTMLDivElement>(null);
  const blocked = readOnly || disabled;
  const [listPlace, setListPlace] = useState<React.CSSProperties | undefined>();
  const uploads: UploadContext = () => ({ t, request, attachmentLimits: store.getState().attachmentLimits, takesImages: () => takesImages });
  const mention = useComposerMention({
    session,
    skillMention: skillMentionOf(providers, session.agent),
    fieldRef: editorRef,
    sending: blocked,
    apply: (text, caret) => editorRef.current?.edit(text, caret),
  });
  const latest = useLatest({ slot, draft, uploads, style, onKeyDown, clipboard: platform.clipboard, desktop: platform.kind === "tauri", disabled });

  // A list drawn over the window follows the input while it shows, as the page scrolls, the window changes or the input
  // grows with its text (`maxHeight`), which would otherwise leave a list below it over its last line.
  const listShown = floatingList && mention.pickerOpen;
  useLayoutEffect(() => {
    const box = ownRoot.current;
    if (!listShown || !box) {
      setListPlace(undefined);
      return;
    }
    const measure = () => setListPlace(floatingPlace(box.getBoundingClientRect()));
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(box);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [listShown]);

  useImperativeHandle(ref, () => ({
    focus: () => editorRef.current?.focus(),
    place: (text) => editorRef.current?.place(text),
    attachButton: () => attachRef.current,
  }), []);

  // The token whose chip the caret sits next to, with nothing selected.
  const tokenNextToCaret = (): ComposerToken | undefined => {
    const editor = editorRef.current;
    if (!editor) return undefined;
    const { from, to } = editor.selection();
    return from === to ? tokenAtCaret(editor.value(), from) : undefined;
  };
  const attachmentNextToCaret = (): string | undefined => {
    const token = tokenNextToCaret();
    return token?.kind === "attachment" ? token.id : undefined;
  };
  // That token as it is said, none while the editor has no focus. Where the caret came to it with focus coming to the
  // editor, it is said once that focus move has been (`AFTER_FOCUS_MOVE_DELAY_MS`), which would otherwise replace it; a
  // newer one replaces one still waiting. A token is one object per marker, so the same chip compares equal. A mention's
  // name is taken as the caret reaches its chip, so a session renamed while the caret rests there is not said again.
  const [caretChip, setCaretChip] = useState<{ token: ComposerToken; mentionName?: string } | undefined>();
  const caretChipRef = useRef<ComposerToken | undefined>(undefined);
  const focusedAt = useRef<number | undefined>(undefined);
  const caretChipPending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(caretChipPending.current), []);
  // `now` is the clock as the selection changed, read in the editor's handler.
  const syncCaretChip = (now: number) => {
    const focused = editorRef.current?.hasFocus() ?? false;
    if (!focused) focusedAt.current = undefined;
    else if (focusedAt.current === undefined) focusedAt.current = now;
    const next = focused ? tokenNextToCaret() : undefined;
    clearTimeout(caretChipPending.current);
    if (next === caretChipRef.current) return;
    const show = () => {
      caretChipRef.current = next;
      setCaretChip(next && { token: next, ...(next.kind === "mention" && { mentionName: mentionName(next) }) });
    };
    const wait = next === undefined || focusedAt.current === undefined ? 0 : focusedAt.current + AFTER_FOCUS_MOVE_DELAY_MS - now;
    if (wait > 0) caretChipPending.current = setTimeout(show, wait);
    else show();
  };
  // A mention's chip by its name; a session's by the session's title while the session is known, as the chip shows it.
  const mentionName = (mention: MentionChip): string => {
    const named = mention.mention === "session" ? store.getState().sessions.get(mention.content) : undefined;
    return named ? sessionChoiceTitle(t, named) : mention.label;
  };
  const caretToken = caretChip?.token;
  const caretAttachment = caretToken?.kind === "attachment" ? draft.attachments.find((attachment) => attachment.id === caretToken.id) : undefined;
  // Said as the caret reaches a chip, which a screen reader does not read out from the editor's text: its name, and for
  // an attachment the key that opens it once it can be opened.
  const caretChipSaid =
    caretChip?.mentionName !== undefined
      ? caretChip.mentionName
      : caretAttachment === undefined
        ? undefined
        : caretAttachment.path === undefined
          ? t("composer.attaching", { name: isolate(caretAttachment.name) })
          : onViewFile
            ? t("composer.attachmentAtCaret", { name: isolate(caretAttachment.name), shortcut: describeBinding(OPEN_ATTACHMENT_BINDING, t, host) })
            : caretAttachment.name;

  // An attachment opens in the file viewer, read from the daemon's host by its path as a terminal's path link is; focus
  // comes back to the editor as the viewer closes.
  const viewAttachment = (path: string) => {
    const returnFocus = () => {
      const target = fieldRef.current;
      target?.focus();
      return target !== null;
    };
    onViewFile?.({ link: path, ...(session.project_id !== null && { project: session.project_id }) }, returnFocus);
  };

  // Keys taken before the editor's own: the picker's, the one that opens the chip at the caret, then the owner's.
  const keyDown = (event: KeyboardEvent): boolean => {
    if (mention.onKey(event)) {
      event.preventDefault();
      return true;
    }
    if (matches(OPEN_ATTACHMENT_BINDING, event, host)) {
      // Taken whether or not a chip opens, so the browser's own use of the key does not act from the editor.
      event.preventDefault();
      const id = attachmentNextToCaret();
      const path = latest.current.draft.attachments.find((attachment) => attachment.id === id)?.path;
      if (path !== undefined) viewAttachment(path);
      return true;
    }
    return latest.current.onKeyDown?.(event) ?? false;
  };
  // A paste of files attaches them; one with text is left to the editor.
  const paste = (event: ClipboardEvent): boolean => {
    const { slot: current, uploads: upload, clipboard, desktop, disabled: off } = latest.current;
    if (off) return false;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) {
      // The desktop webview gives a copied image (a screenshot) no file on the paste, so the platform's clipboard is
      // read for it, as the terminal's paste does; only for a session whose agent takes images, and not in a browser,
      // where reading the clipboard asks for permission. A paste with text is left to the editor.
      if (!clipboard?.readImage || !desktop || !upload().takesImages(current.session) || event.clipboardData?.getData("text/plain")) return false;
      event.preventDefault();
      attachClipboardImage(attachmentSlot(current, editorRef.current, readOnly, "paste"), () => clipboard.readImage!(), upload);
      return true;
    }
    event.preventDefault();
    attachFiles(attachmentSlot(current, editorRef.current, readOnly, "paste"), files.map((file): DroppedFile => ({ file, folder: false })), upload);
    return true;
  };

  // Files dropped on the input: by their own paths where the platform reports them, else as the page's drop.
  useEffect(() => {
    const root = dropRoot?.current ?? ownRoot.current;
    if (!root) return;
    return watchFileDrops(root, fileDrop, {
      // Not while the input is inert (behind the archive view), as the terminal takes nothing under its cover.
      accepting: () => !latest.current.disabled && root.closest("[inert]") === null,
      paths: (paths) => attachLocalPaths(latest.current.slot, paths, latest.current.style, latest.current.uploads),
      files: (files) => attachFiles(latest.current.slot, files, latest.current.uploads),
    });
  }, []);

  const pick = (files: FileList | null) => {
    const picked = Array.from(files ?? []).map((file): DroppedFile => ({ file, folder: false }));
    attachFiles(attachmentSlot(slot, editorRef.current, readOnly, "pick"), picked, uploads);
    if (pickerRef.current) pickerRef.current.value = "";
  };

  return (
    <>
      <div {...liveAnnouncerProps()} className="contents">
        <StatusAnnouncer text={caretChipSaid} firstWriteDelayMs={0} clearAfterRead />
      </div>
      <div ref={ownRoot} className="relative">
        {mention.pickerOpen && !floatingList && <MentionList id={mention.listId} options={mention.options} source={mention.source} active={mention.activeIndex} onActive={mention.setActive} onPick={mention.pick} />}
        {listShown && listPlace && createPortal(<MentionList id={mention.listId} options={mention.options} source={mention.source} active={mention.activeIndex} onActive={mention.setActive} onPick={mention.pick} floating={listPlace} />, document.body)}
        <ComposerEditor
          ref={editorRef}
          contentRef={fieldRef}
          value={draft.text}
          historyKey={historyKey}
          attachments={draft.attachments}
          {...(onViewFile && { onOpenAttachment: (attachment: { path: string }) => viewAttachment(attachment.path) })}
          onAttachPaths={(paths) => attachCopiedPaths(slot, paths, style, uploads, store.getState().homeDir)}
          clipboardOrigin={clipboardOrigin(session)}
          onChange={onTextChange}
          onSelectionChange={() => {
            mention.sync();
            syncCaretChip(Date.now());
          }}
          onKeyDown={keyDown}
          onPaste={paste}
          onBlur={mention.close}
          readOnly={readOnly}
          disabled={disabled}
          {...(label !== undefined && { label })}
          {...(labelledBy !== undefined && { labelledBy })}
          {...(describedBy !== undefined && { describedBy })}
          {...(required !== undefined && { required })}
          {...(invalid !== undefined && { invalid })}
          {...(placeholder !== undefined && { placeholder })}
          height={height}
          {...(maxHeight !== undefined && { maxHeight })}
          {...(landing !== undefined && { landing })}
          suggestions={{
            list: mention.listId,
            expanded: mention.pickerOpen,
            active: mention.options.length > 0 ? mentionOptionId(mention.listId, mention.activeIndex) : undefined,
          }}
        />
      </div>
      <ComposerToolbar>
        {(compact) => (
          <>
            <Button ref={attachRef} size="sm" variant="tertiary" iconOnly={compact} disabled={disabled} label={t("composer.attach")} tooltip={compact ? t("composer.attach") : undefined} onPress={() => pickerRef.current?.click()}>
              <Paperclip className="size-4" />
              {!compact && t("composer.attach")}
            </Button>
            <input ref={pickerRef} type="file" multiple hidden disabled={disabled} tabIndex={-1} aria-hidden onChange={(event) => pick(event.target.files)} />
            {/* Trailing controls can still wrap when the pane is too narrow to fit even the icons beside Attach. */}
            {controls?.(compact)}
          </>
        )}
      </ComposerToolbar>
    </>
  );
}
