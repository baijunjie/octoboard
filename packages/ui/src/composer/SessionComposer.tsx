import { ChevronDown, Paperclip } from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";

import { skillMentionOf, takesMessageImages, takesSlashCommands } from "../agents/providers";
import { useFocusLeavingWhenDisabled } from "../components/dialog/dialogHooks";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { handFocusOff } from "../components/focus/handFocusOff";
import { ResizeSeparator } from "../components/panel/ResizeSeparator";
import { HeadedTooltip } from "../components/hint/HeadedTooltip";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { useLatest } from "../components/hooks/useLatest";
import { AFTER_FOCUS_MOVE_DELAY_MS, StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { interactionIsTouch } from "../input/lastInput";
import { daemonIdentity } from "../platform";
import { usePlatform } from "../platform/react";
import { useAnnouncedOnRise } from "../terminal/useAnnouncedOnRise";
import { useAttendedDelivery } from "../components/announce/useAttendedDelivery";
import { Button, Label, liveAnnouncerProps, Menu, MenuChoices, MenuItem, MenuItemCheck, MenuList, MenuPopover } from "../primitives";
import type { QueuedMode, SendMode, Session } from "../protocol";
import { sessionChoiceTitle } from "../sessions/sessionLabel";
import { hasNoProcess } from "../sessions/sessionStatus";
import { describeBinding, matches } from "../shortcuts/binding";
import { OPEN_ATTACHMENT_BINDING } from "../shortcuts/commands";
import { BindingKbd } from "../shortcuts/ShortcutKbd";
import { useDaemon, useProviders } from "../store";
import type { DroppedFile } from "../terminal/fileDrag";
import type { UploadContext } from "../terminal/droppedFiles";
import { FILE_DROP_TARGET_CLASS, watchFileDrops } from "../terminal/watchFileDrops";
import type { ViewedFile } from "../viewer/viewedFile";
import {
  attachClipboardImage,
  attachCopiedPaths,
  attachFiles,
  attachLocalPaths,
  canSendDraft,
  chooseEditedMode,
  editedModeOf,
  draftImageCount,
  MAX_MESSAGE_IMAGES,
  endEdit,
  keepEditAsNew,
  keepUnreadableEditAsNew,
  saveEdit,
  sendDraft,
  sendModeForStatus,
  setSendMode,
  type ComposerContext,
} from "./composerActions";
import { type ComposerToken, type MentionChip, readsEverySegment, tokenAtCaret } from "./draftSegments";
import { markEditKeptTold, registerComposerEditor, updateComposerDraft, useComposerDraft, useEditKeptUntold } from "./composerDrafts";
import { useComposerHeight } from "./composerHeight";
import { composerOffered, sendsMessage } from "./composerInput";
import { ComposerEditor, type ComposerEditorHandle } from "./editor/ComposerEditor";
import { MentionList, mentionOptionId } from "./MentionPicker";
import { composerSendKey, SEND_KEY_BINDINGS, sessionComposerEnabled } from "./composerSetting";
import { COMPOSER_QUEUE_CONTROLS, SessionQueueButton } from "./SessionQueueButton";
import { SEND_MODES, sendModeOf, useMessageQueue, useQueueOffered } from "./messageQueue";
import { useComposerMention } from "./useComposerMention";

// A queued message waits for the agent to be idle or for manual sending, so the editing menu omits Send now.
const EDITED_MODE_OPTIONS: readonly QueuedMode[] = ["when_idle", "manual"];

/** This window's part of where a composer's chips hold (`clipboardOrigin`): the page's origin, which differs between tabs
 * on different daemons, and the daemon of a remote window (the local one's has no identity). Constant for the window,
 * so read once. Windows that reach the same daemon from different origins (the desktop application's window and a
 * browser tab, or `localhost` and `127.0.0.1`) do not share chips either: a paste between them comes in as its plain
 * text, the safe direction, as no paste ever places an attachment whose path does not hold. */
const WINDOW_ORIGIN = [window.location.origin, daemonIdentity() ?? null] as const;

/** Where the attachments' paths and the mentions of `session`'s composer hold, for its chips' clipboard: this window's
 * daemon (`WINDOW_ORIGIN`) and the host the session runs on. */
function clipboardOrigin(session: Session): string {
  return JSON.stringify([...WINDOW_ORIGIN, session.host_id]);
}

/**
 * The message composer below the selected session's terminal (while `sessionComposerEnabled` is on): the session's
 * multi-line editor (`ComposerEditor`: a picked file, directory or session shows as a chip, Markdown is rendered as it
 * is typed, an attached image or file shows as a chip where it was placed), whose top edge is a handle that resizes
 * it, and its controls. The send key the user chose (`composerSendKey`) sends: Enter (Shift Enter starting a new line),
 * or ⌘ Enter (Ctrl Enter elsewhere) with Enter starting a new line; ⌘ Enter sends either way, and a key an input method
 * is composing with never sends. The mode selector shows and sets the session's default send mode (`Session.send_mode`);
 * the send button sends the message by it, at once or onto the queue, a Send now being queued When idle while the
 * session waits for the user's answer. A lone slash command goes as a command. Files are attached by the button, by
 * pasting and by dropping them on the composer, each placed at the caret: in the desktop application's own window a dropped file is given by its
 * own path (an image where the agent takes images is read and sent as one), elsewhere it is sent to the daemon, an image
 * as one where the agent takes images. The text being written
 * is this window's alone, kept per session as the user moves between sessions (`composerDrafts`). The toolbar opens
 * the queue list, and the editor holds the queued message being edited, setting aside the new draft until the edit ends.
 * The terminal still takes typing: the composer adds a place to write.
 */
export function SessionComposer({ session, onViewFile, exposed = true }: {
  session: Session;
  /** False while the composer is out of reach (inert behind the archive view or a panel over the agent area, or hidden
   * behind a page): a sentence it announces is held until it is exposed again. */
  exposed?: boolean;
  /** Shows a file in the window's file viewer (`useLinkedFile`'s `viewLinkedFile`), focus going back to `returnFocus`'s
   * element as it closes; an attachment opens there. */
  onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void;
}): React.ReactElement {
  const t = useT();
  const daemon = useDaemon();
  const { store, request, showNotice } = daemon;
  const context: ComposerContext = { store, request, t };
  const platform = usePlatform();
  const { host, fileDrop } = platform;
  const { style } = useHostPaths();
  const providers = useProviders();
  const sessionId = session.id;
  const draft = useComposerDraft(store, sessionId);
  const messages = useMessageQueue(sessionId);
  const mode = sendModeOf(session.send_mode);
  // Sent by this mode: the chosen one, but queued rather than sent now while the session waits for the user's answer.
  const sendMode = sendModeForStatus(mode, session.status);
  const sendKey = composerSendKey.useValue();
  const editorHeight = useComposerHeight();
  const takesImages = takesMessageImages(providers, session.agent);
  const slashCommands = takesSlashCommands(providers, session.agent);
  const editing = draft.editing;
  const [sending, setSending] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeValueId = useId();
  const rootRef = useRef<HTMLElement>(null);
  // The editor, and the element its text is typed in, which takes focus.
  const editorRef = useRef<ComposerEditorHandle>(null);
  const fieldRef = useRef<HTMLElement>(null);
  const attachRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const uploads: UploadContext = () => ({ t, request, attachmentLimits: store.getState().attachmentLimits, takesImages: () => takesImages });
  // The `@` or skill mention being typed and its picker; a picked option replaces it as an edit of the user's (undone
  // in one step), the caret going after it.
  const mention = useComposerMention({
    session,
    skillMention: skillMentionOf(providers, session.agent),
    fieldRef: editorRef,
    sending,
    apply: (text, caret) => editorRef.current?.edit(text, caret),
  });
  const latest = useLatest({ sendKey, context, slashCommands, draft, mode: sendMode, sending, uploads, style, sessionId, clipboard: platform.clipboard, desktop: platform.kind === "tauri" });
  const handOffQueue = useHandoffAfterRemoval(() => interactionIsTouch() ? attachRef.current : fieldRef.current);

  // A message being edited that left the queue (sent, withdrawn, dropped) leaves the editor as a new message; so does one
  // another client or a newer daemon changed to hold a segment this client cannot read, which a save would drop. That
  // one is still queued: it gets back the mode the edit held back, and the user is told, as nothing they did ended the
  // edit. Not while a save is out: its reply ends the edit itself, taking out what it sent, whichever of the reply and
  // the broadcast comes first (`saveEdit`); a refused save leaves the edit to end here.
  const edited = editing === undefined ? undefined : messages.find((message) => message.id === editing.message);
  const editedUnreadable = edited !== undefined && !readsEverySegment(edited);
  const editEnds = editing !== undefined && (edited === undefined || editedUnreadable);
  useEffect(() => {
    if (!editEnds || sending) return;
    if (!editedUnreadable) {
      keepEditAsNew(store, sessionId);
      return;
    }
    keepUnreadableEditAsNew(context, sessionId);
  }, [editEnds, sending, sessionId]);
  // The change usually comes from another window the user is in, so the notice waits for this window to be attended,
  // the wait of a focus move after each return (`useAttendedDelivery`): a toast shown meanwhile would time out unseen,
  // and one shown with the focus move would be cut off. It is held per session beside the drafts, so it is told only
  // here, even after a switch away and back, the composer going and coming back, or a new edit started meanwhile. A
  // toast, whose own alert role has it announced: nothing else says it, so it is read once.
  const editKeptUntold = useEditKeptUntold(store, sessionId);
  const editKeptSaid = useAttendedDelivery(editKeptUntold ? sessionId : undefined, t("composer.editKeptAsNew"));
  useEffect(() => {
    if (editKeptSaid === undefined) return;
    markEditKeptTold(store, sessionId);
    showNotice(editKeptSaid);
  }, [editKeptSaid]);

  // Messages sent or saved here: the text left after each is written with a history of its own (the editor's
  // `historyKey`), so an undo never brings back a piece of what went.
  const [finished, setFinished] = useState(0);

  // Read through `latest`: the field's key listener is set up once, and would otherwise word a failure in the language the
  // window had then.
  const submit = async () => {
    const { context: current, slashCommands: commands, draft: now, mode: chosen, sending: busy, sessionId: id } = latest.current;
    if (busy || !canSendDraft(now)) return;
    setSending(true);
    const done = now.editing ? await saveEdit(current, id, commands) : await sendDraft(current, id, chosen, commands);
    if (done) setFinished((count) => count + 1);
    setSending(false);
  };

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
    const session = mention.mention === "session" ? store.getState().sessions.get(mention.content) : undefined;
    return session ? sessionChoiceTitle(t, session) : mention.label;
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

  // Keys taken before the editor's own: the picker's, the one that opens the chip at the caret, then the send key.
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
    if (!sendsMessage(event, latest.current.sendKey, host)) return false;
    // Where Enter sends, one that cannot (nothing written, or a send under way) does nothing, as in a chat, rather
    // than starting a new line.
    event.preventDefault();
    void submit();
    return true;
  };
  // A paste of files attaches them; one with text is left to the editor.
  const paste = (event: ClipboardEvent): boolean => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) {
      // The desktop webview gives a copied image (a screenshot) no file on the paste, so the platform's clipboard is
      // read for it, as the terminal's paste does; only for a session whose agent takes images, and not in a browser,
      // where reading the clipboard asks for permission. A paste with text is left to the editor.
      const { clipboard, desktop, uploads: upload, sessionId: id } = latest.current;
      if (!clipboard?.readImage || !desktop || !upload().takesImages(id) || event.clipboardData?.getData("text/plain")) return false;
      event.preventDefault();
      attachClipboardImage(store, id, () => clipboard.readImage!(), upload);
      return true;
    }
    event.preventDefault();
    attachFiles(store, latest.current.sessionId, files.map((file): DroppedFile => ({ file, folder: false })), latest.current.uploads);
    return true;
  };

  // Files dropped on the composer: by their own paths where the platform reports them, else as the page's drop.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return watchFileDrops(root, fileDrop, {
      // Not while the composer is inert (behind the archive view), as the terminal takes nothing under its cover.
      accepting: () => root.closest("[inert]") === null,
      paths: (paths) => attachLocalPaths(store, latest.current.sessionId, paths, latest.current.style, latest.current.uploads),
      files: (files) => attachFiles(store, latest.current.sessionId, files, latest.current.uploads),
    });
  }, []);

  // The editor on screen is where focus goes for this session's composer (`focusComposer`).
  useEffect(() => registerComposerEditor(store, sessionId, {
    focus: () => editorRef.current?.focus(),
    place: (text) => editorRef.current?.place(text),
  }), [sessionId]);

  const selectedMode = editing ? editedModeOf(editing) : mode;
  const modeChoices: readonly SendMode[] = editing ? EDITED_MODE_OPTIONS : SEND_MODES;
  const modeLabel = t("composer.mode.label");
  const modeValue = selectedMode === undefined ? modeLabel : t(`composer.mode.${selectedMode}`);
  // A mode this client does not know is the daemon's to apply: the message goes with none, and its button says Send.
  const queues = sendMode === "when_idle" || sendMode === "manual";
  const sendLabel = editing ? t("composer.save") : t(queues ? "composer.queue" : "composer.send");
  const tooManyImages = draftImageCount(draft) > MAX_MESSAGE_IMAGES;
  const sendDisabled = !canSendDraft(draft) && !tooManyImages;
  // Sent, saved or emptied, the button disables while it may hold focus, which goes to the editor.
  useFocusLeavingWhenDisabled(sendRef, sendDisabled, fieldRef, () => rootRef.current);
  const changeMode = (id: string) => {
    const value = modeChoices.find((choice) => choice === id);
    if (value === undefined || value === selectedMode) return;
    if (editing) {
      if (value !== "now") chooseEditedMode(store, sessionId, value);
    } else {
      void setSendMode(context, sessionId, value);
    }
  };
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
  const waiting = session.status === "waiting_user";
  // What the Send button explains: a wait for the user's answer (that the message goes out after it only where it is
  // queued When idle, which a Manual one is not), or a session that is not running.
  const sendNote = waiting ? t(sendMode === "when_idle" ? "composer.waitingUser.send" : "composer.waitingUser") : hasNoProcess(session.status) ? t("composer.noProcess") : undefined;
  const waitingSaid = useAnnouncedOnRise(sessionId, waiting, t("composer.waitingUser"), !exposed);
  const pick = (files: FileList | null) => {
    const picked = Array.from(files ?? []).map((file): DroppedFile => ({ file, folder: false }));
    attachFiles(store, sessionId, picked, uploads);
    if (pickerRef.current) pickerRef.current.value = "";
  };

  const sendLabelWithKey = <span className="inline-flex items-center gap-2">{sendLabel}<BindingKbd binding={SEND_KEY_BINDINGS[sendKey].send} /></span>;
  const sendTooltip = !editing && sendNote !== undefined
    ? <div className="max-w-64"><HeadedTooltip heading={sendLabelWithKey} emphasized={false}><span>{sendNote}</span></HeadedTooltip></div>
    : sendLabelWithKey;

  return (
    <section
      ref={rootRef}
      data-region="composer"
      aria-label={t("composer.region")}
      className={`groove-t relative flex min-h-0 flex-1 flex-col bg-panel ${FILE_DROP_TARGET_CLASS}`}
    >
      {/* The handle on the composer's top edge: dragging it up grows the editor, as the keys do (Up grows, Down shrinks). Its box is centred on the
          border's lower edge and, as a flex column, centres the line in it, so the line covers the border. */}
      <ResizeSeparator
        orientation="horizontal"
        value={editorHeight.height}
        min={editorHeight.min}
        max={editorHeight.max}
        label={t("composer.resize")}
        grow={-1}
        onChange={(next, options) => editorHeight.setHeight(next, { persist: options?.commit !== false })}
        onCommit={editorHeight.persist}
        onReset={editorHeight.reset}
        className="absolute inset-x-0 -top-1 z-10 flex h-2 flex-col"
      />
      <div className="flex flex-col gap-2 px-(--pane-inset) py-2">
        {/* The agent turning to wait on the user is said once as it happens under the open composer, after an attended
            wait and held while the composer is out of reach; a session opened already waiting is not announced apart
            from it, and nothing is said once the session changes (the terminal's own bar says one that is not
            running). A live announcer, as the terminal's attended regions are: the write may come with an unrelated modal
            open. It takes no layout box, so it adds no gap to the column. */}
        <div {...liveAnnouncerProps()} className="contents">
          <StatusAnnouncer text={waitingSaid} clearAfterRead />
          <StatusAnnouncer text={caretChipSaid} firstWriteDelayMs={0} clearAfterRead />
        </div>
        <div className="relative">
          {mention.pickerOpen && <MentionList id={mention.listId} options={mention.options} source={mention.source} active={mention.activeIndex} onActive={mention.setActive} onPick={mention.pick} />}
          <ComposerEditor
            ref={editorRef}
            contentRef={fieldRef}
            value={draft.text}
            historyKey={`${editing ? `${sessionId} ${editing.message}` : sessionId} ${finished}`}
            attachments={draft.attachments}
            {...(onViewFile && { onOpenAttachment: (attachment: { path: string }) => viewAttachment(attachment.path) })}
            onAttachPaths={(paths) => attachCopiedPaths(store, sessionId, paths, style, takesImages)}
            clipboardOrigin={clipboardOrigin(session)}
            onChange={(text) => updateComposerDraft(store, sessionId, (current) => ({ ...current, text }))}
            onSelectionChange={() => {
              mention.sync();
              syncCaretChip(Date.now());
            }}
            onKeyDown={keyDown}
            onPaste={paste}
            onBlur={mention.close}
            readOnly={sending}
            label={editing ? t("composer.editLabel") : t("composer.label")}
            placeholder={t("composer.placeholder")}
            height={editorHeight.height}
            landing
            suggestions={{
              list: mention.listId,
              expanded: mention.pickerOpen,
              active: mention.options.length > 0 ? mentionOptionId(mention.listId, mention.activeIndex) : undefined,
            }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button ref={attachRef} size="sm" variant="tertiary" iconOnly label={t("composer.attach")} tooltip={t("composer.attach")} onPress={() => pickerRef.current?.click()}>
            <Paperclip className="size-4" />
          </Button>
          <input ref={pickerRef} type="file" multiple hidden tabIndex={-1} aria-hidden onChange={(event) => pick(event.target.files)} />
          {/* Trailing controls can wrap when the pane is too narrow to fit them beside Attach. */}
          <div className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
            {messages.length > 0 && (
              <div data-composer-queue="">
                {handOffQueue(COMPOSER_QUEUE_CONTROLS)}
                <SessionQueueButton session={sessionId} messages={messages} inComposer />
              </div>
            )}
            <div className="flex shrink-0 items-center gap-2">
              {/* The current mode is a text button in the toolbar. ActionMenu sizes its trigger for an icon. */}
              <Menu open={modeMenuOpen} onOpenChange={setModeMenuOpen}>
                <Button
                  size="sm"
                  variant="tertiary"
                  labelledBy={selectedMode === undefined ? modeValueId : `${modeValueId} ${modeValueId}-purpose`}
                >
                  <span id={modeValueId}>{modeValue}</span>
                  {selectedMode !== undefined && <span id={`${modeValueId}-purpose`} className="sr-only">{modeLabel}</span>}
                  <ChevronDown className="text-app-muted" />
                </Button>
                <MenuPopover className="min-w-40">
                  <MenuList onAction={changeMode}>
                    <MenuChoices selected={selectedMode === undefined ? [] : [selectedMode]}>
                      {modeChoices.map((value) => {
                        const label = t(`composer.mode.${value}`);
                        return <MenuItem key={value} id={value} textValue={label}><Label>{label}</Label><MenuItemCheck /></MenuItem>;
                      })}
                    </MenuChoices>
                  </MenuList>
                </MenuPopover>
              </Menu>
              {editing && (
                <Button
                  ref={cancelRef}
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    // The button goes with the edit: focus goes to the editor first.
                    handFocusOff(cancelRef.current, fieldRef.current, true);
                    endEdit(context, sessionId);
                  }}
                >
                  {t("common.cancel")}
                </Button>
              )}
              <Button
                ref={sendRef}
                size="sm"
                pending={sending}
                disabled={sendDisabled}
                unavailable={tooManyImages ? t("composer.tooManyImages", { count: MAX_MESSAGE_IMAGES }) : undefined}
                tooltip={sendTooltip}
                onPress={() => void submit()}
              >
                {sendLabel}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Whether the composer shows below `session`'s terminal: it is on in this window, the daemon keeps a queue, and the
 * session is one a message can be written to (selected and not archived). */
export function useComposerShown(session: Session | undefined): boolean {
  const enabled = sessionComposerEnabled.useValue();
  const offered = useQueueOffered();
  return composerOffered(enabled, offered, session);
}
