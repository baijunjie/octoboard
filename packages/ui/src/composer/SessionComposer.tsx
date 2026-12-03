import { ChevronDown, File, Image, Paperclip } from "lucide-react";
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { skillMentionOf, takesMessageImages, takesSlashCommands } from "../agents/providers";
import { useFocusLeavingWhenDisabled } from "../components/dialog/dialogHooks";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { handFocusOff } from "../components/focus/handFocusOff";
import { ResizeSeparator } from "../components/panel/ResizeSeparator";
import { HeadedTooltip } from "../components/hint/HeadedTooltip";
import { FadedScroller } from "../components/scroll/scrollFade";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { useLatest } from "../components/hooks/useLatest";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useT } from "../i18n/react";
import { interactionIsTouch } from "../input/lastInput";
import { usePlatform } from "../platform/react";
import { useAnnouncedOnRise } from "../terminal/useAnnouncedOnRise";
import { Button, Label, liveAnnouncerProps, Menu, MenuChoices, MenuItem, MenuItemCheck, MenuList, MenuPopover, Spinner, Tag, TagGroup, TagList, TagRemoveButton, TextArea, TextField, Tooltip } from "../primitives";
import type { QueuedMode, SendMode, Session } from "../protocol";
import { hasNoProcess } from "../sessions/sessionStatus";
import { BindingKbd } from "../shortcuts/ShortcutKbd";
import { useDaemon, useProviders } from "../store";
import type { DroppedFile } from "../terminal/fileDrag";
import type { UploadContext } from "../terminal/droppedFiles";
import { FILE_DROP_TARGET_CLASS, watchFileDrops } from "../terminal/watchFileDrops";
import type { ViewedFile } from "../viewer/viewedFile";
import {
  attachClipboardImage,
  attachFiles,
  attachLocalPaths,
  canSendDraft,
  chooseEditedMode,
  editedModeOf,
  draftImageCount,
  MAX_MESSAGE_IMAGES,
  endEdit,
  keepEditAsNew,
  removeAttachment,
  saveEdit,
  sendDraft,
  sendModeForStatus,
  setSendMode,
  type ComposerContext,
} from "./composerActions";
import { registerComposerEditor, updateComposerDraft, useComposerDraft } from "./composerDrafts";
import { useComposerHeight } from "./composerHeight";
import { composerOffered, sendsMessage } from "./composerInput";
import { MentionList, mentionOptionId } from "./MentionPicker";
import { composerSendKey, SEND_KEY_BINDINGS, sessionComposerEnabled } from "./composerSetting";
import { COMPOSER_QUEUE_CONTROLS, SessionQueueButton } from "./SessionQueueButton";
import { SEND_MODES, sendModeOf, useMessageQueue, useQueueOffered } from "./messageQueue";
import { useComposerMention } from "./useComposerMention";
import { useStackedAttachments } from "./useStackedAttachments";

// A queued message waits for the agent to be idle or for manual sending, so the editing menu omits Send now.
const EDITED_MODE_OPTIONS: readonly QueuedMode[] = ["when_idle", "manual"];

/**
 * The message composer below the selected session's terminal (while `sessionComposerEnabled` is on): the session's
 * multi-line editor, whose top edge is a handle that resizes it, the files attached to the message in the toolbar under
 * it, and its controls. The send key the user chose (`composerSendKey`) sends: Enter (Shift Enter starting a new line),
 * or ⌘ Enter (Ctrl Enter elsewhere) with Enter starting a new line; ⌘ Enter sends either way, and a key an input method
 * is composing with never sends. The mode selector shows and sets the session's default send mode (`Session.send_mode`);
 * the send button sends the message by it, at once or onto the queue, a Send now being queued When idle while the
 * session waits for the user's answer. A lone slash command goes as a command. Files are attached by the button, by
 * pasting and by dropping them on the composer: in the desktop application's own window a dropped file is given by its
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
  const { store, request } = daemon;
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
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Where the caret goes once text inserted at it is in the editor.
  const caretAfter = useRef<number | null>(null);
  const uploads: UploadContext = () => ({ t, request, attachmentLimits: store.getState().attachmentLimits, takesImages: () => takesImages });
  // The `@` or skill mention being typed and its picker; a picked option replaces it, the caret going after it.
  const mention = useComposerMention({
    session,
    skillMention: skillMentionOf(providers, session.agent),
    fieldRef,
    sending,
    apply: (text, caret) => {
      caretAfter.current = caret;
      updateComposerDraft(store, sessionId, (current) => ({ ...current, text }));
    },
  });
  const latest = useLatest({ sendKey, context, slashCommands, draft, mode: sendMode, sending, uploads, style, sessionId, clipboard: platform.clipboard, desktop: platform.kind === "tauri" });
  const tagsRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const stacked = useStackedAttachments(toolbarRef, draft.attachments.length > 0);
  const handOffQueue = useHandoffAfterRemoval(() => interactionIsTouch() ? attachRef.current : fieldRef.current);

  // A message being edited that left the queue (sent, withdrawn, dropped) leaves the editor as a new message.
  const editedGone = editing !== undefined && !messages.some((message) => message.id === editing.message);
  useEffect(() => {
    if (editedGone) keepEditAsNew(store, sessionId);
  }, [editedGone, sessionId]);

  // Read through `latest`: the field's key listener is set up once, and would otherwise word a failure in the language the
  // window had then.
  const submit = async () => {
    const { context: current, slashCommands: commands, draft: now, mode: chosen, sending: busy, sessionId: id } = latest.current;
    if (busy || !canSendDraft(now)) return;
    setSending(true);
    if (now.editing) await saveEdit(current, id, commands);
    else await sendDraft(current, id, chosen, commands);
    setSending(false);
  };

  // Keys and pastes are taken on the text area itself, which react-aria's handling would otherwise stop.
  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    const keydown = (event: KeyboardEvent) => {
      if (mention.onKey(event)) {
        event.preventDefault();
        return;
      }
      if (!sendsMessage(event, latest.current.sendKey, host)) return;
      // Where Enter sends, one that cannot (nothing written, or a send under way) does nothing, as in a chat, rather
      // than starting a new line.
      event.preventDefault();
      void submit();
    };
    const paste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0) {
        // The desktop webview gives a copied image (a screenshot) no file on the paste, so the platform's clipboard is
        // read for it, as the terminal's paste does; only for a session whose agent takes images, and not in a browser,
        // where reading the clipboard asks for permission. A paste with text is left to the field.
        const { clipboard, desktop, uploads: upload, sessionId: id } = latest.current;
        if (!clipboard?.readImage || !desktop || !upload().takesImages(id) || event.clipboardData?.getData("text/plain")) return;
        event.preventDefault();
        attachClipboardImage(store, id, () => clipboard.readImage!(), upload);
        return;
      }
      event.preventDefault();
      attachFiles(store, latest.current.sessionId, files.map((file): DroppedFile => ({ file, folder: false })), latest.current.uploads);
    };
    const { sync, close } = mention;
    field.addEventListener("keydown", keydown);
    field.addEventListener("paste", paste);
    // Moves of the caret alone; an edit is taken in `onChange`.
    for (const type of ["keyup", "mouseup", "focus"]) field.addEventListener(type, sync);
    field.addEventListener("blur", close);
    return () => {
      field.removeEventListener("keydown", keydown);
      field.removeEventListener("paste", paste);
      for (const type of ["keyup", "mouseup", "focus"]) field.removeEventListener(type, sync);
      field.removeEventListener("blur", close);
    };
  }, []);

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
  useEffect(() => registerComposerEditor(store, sessionId, { focus: () => fieldRef.current?.focus() }), [sessionId]);
  useLayoutEffect(() => {
    const caret = caretAfter.current;
    if (caret === null) return;
    caretAfter.current = null;
    fieldRef.current?.setSelectionRange(caret, caret);
  }, [draft.text]);

  const selectedMode = editing ? editedModeOf(editing) : mode;
  const modeChoices: readonly SendMode[] = editing ? EDITED_MODE_OPTIONS : SEND_MODES;
  const modeLabel = t("composer.mode.label");
  const modeValue = selectedMode === undefined ? modeLabel : t(`composer.mode.${selectedMode}`);
  // A mode this client does not know is the daemon's to apply: the message goes with none, and its button says Send.
  const queues = sendMode === "when_idle" || sendMode === "manual";
  const sendLabel = editing ? t("composer.save") : t(queues ? "composer.queue" : "composer.send");
  const tooManyImages = draftImageCount(draft) > MAX_MESSAGE_IMAGES;
  const sendDisabled = !canSendDraft(draft) && !tooManyImages;
  // Sent, saved or emptied, the button disables while it may hold focus, which goes to the text area.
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
  const removeAttachments = (ids: string[]) => {
    // The last tag going takes the group with it, and focus with the group: it goes to the text area.
    if (draft.attachments.every((attachment) => ids.includes(attachment.id))) handFocusOff(tagsRef.current, fieldRef.current, true);
    for (const id of ids) removeAttachment(store, sessionId, id);
  };
  // An attachment opens in the file viewer, read from the daemon's host by its path as a terminal's path link is; focus
  // comes back to its tag as the viewer closes, or to the text area where the tag has gone meanwhile.
  const viewAttachment = (path: string, tag: string) => {
    const returnFocus = () => {
      const target = rootRef.current?.querySelector<HTMLElement>(`[data-attachment="${CSS.escape(tag)}"]`) ?? fieldRef.current;
      target?.focus();
      return target !== null && target !== undefined;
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
        </div>
        <div className="relative">
          {mention.pickerOpen && <MentionList id={mention.listId} options={mention.options} source={mention.source} active={mention.activeIndex} onActive={mention.setActive} onPick={mention.pick} />}
          {/* The sunken (secondary) variant of the text area is the user's choice, an exception to the
              UI standard's default variant for a field on a pane background ("Fields and choices"): the default reads as
              a raised white field against the pane. */}
          <TextField
            fullWidth
            variant="secondary"
            value={draft.text}
            onChange={(text) => {
              updateComposerDraft(store, sessionId, (current) => ({ ...current, text }));
              mention.sync();
            }}
            readOnly={sending}
            label={editing ? t("composer.editLabel") : t("composer.label")}
          >
            <TextArea
              ref={fieldRef}
              landing
              height={editorHeight.height}
              resizable={false}
              dir="auto"
              placeholder={t("composer.placeholder")}
              suggestions={{
                list: mention.listId,
                expanded: mention.pickerOpen,
                active: mention.options.length > 0 ? mentionOptionId(mention.listId, mention.activeIndex) : undefined,
              }}
            />
          </TextField>
        </div>
        <div ref={toolbarRef} className="flex flex-wrap items-center gap-2">
          <Button ref={attachRef} size="sm" variant="tertiary" iconOnly label={t("composer.attach")} tooltip={t("composer.attach")} onPress={() => pickerRef.current?.click()}>
            <Paperclip className="size-4" />
          </Button>
          <input ref={pickerRef} type="file" multiple hidden tabIndex={-1} aria-hidden onChange={(event) => pick(event.target.files)} />
          {draft.attachments.length > 0 && (
            // One tab stop: the arrow keys move between the files, Enter (or a press) opens one in the file viewer, Delete or
            // Backspace (or its remove button) takes it off. One scrolling row between Attach and the send controls, which
            // never shrink, or on a line of its own above them where it would get too narrow (`useStackedAttachments`); the
            // focused tag scrolls into view clear of the fade. The padding, taken back by the negative margin, leaves
            // room for the tag's focus ring, which the scroller would otherwise clip.
            <FadedScroller orientation="horizontal" data-attachments="" className={`-m-1 p-1 ${stacked ? "order-first w-[calc(100%+0.5rem)]" : "min-w-0 flex-1"}`}>
              <TagGroup label={t("composer.attachments")} size="md" onRemove={removeAttachments}>
                <TagList ref={tagsRef} className="flex w-max gap-1.5">
                  {draft.attachments.map((attachment) => {
                    const path = attachment.path;
                    const opens = path !== undefined && onViewFile !== undefined;
                    const AttachmentIcon = attachment.image ? Image : File;
                    const description = [attachment.image && t("composer.image"), opens && t("composer.attachmentOpens")].filter(Boolean).join(" ");
                    return (
                      <Tag
                        key={attachment.id}
                        id={attachment.id}
                        textValue={attachment.name}
                        data-attachment={attachment.id}
                        // The user chose outlined pills for attachments in place of the default filled tags.
                        // A tag still being sent has no action yet, so it takes neither the pointer nor the hover tint.
                        className={`max-w-48 rounded-full border border-separator bg-transparent ps-2 pe-1.5 font-normal ${opens ? "hover:bg-default ui-hovered:bg-default" : "cursor-default hover:bg-transparent ui-hovered:bg-transparent"}`}
                        onAction={opens ? () => viewAttachment(path, attachment.id) : undefined}
                        description={description || undefined}
                      >
                        {path === undefined ? <Spinner size="xs" label={t("composer.attaching", { name: attachment.name })} /> : <AttachmentIcon aria-hidden className="size-3.5 shrink-0 text-muted" />}
                        <FadeOverflow as="span" dir="auto" titleWhenClipped={attachment.name} className="min-w-0">{attachment.name}</FadeOverflow>
                        <Tooltip content={t("composer.removeAttachmentTooltip")}>
                          <TagRemoveButton label={t("composer.removeAttachmentTooltip")} describedBy="" />
                        </Tooltip>
                      </Tag>
                    );
                  })}
                </TagList>
              </TagGroup>
            </FadedScroller>
          )}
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
                    // The button goes with the edit: focus goes to the text area first.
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
