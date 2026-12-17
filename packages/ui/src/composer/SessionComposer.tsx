import { ChevronDown } from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";

import { takesSlashCommands } from "../agents/providers";
import { useFocusLeavingWhenDisabled } from "../components/dialog/dialogHooks";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { handFocusOff } from "../components/focus/handFocusOff";
import { ResizeSeparator } from "../components/panel/ResizeSeparator";
import { HeadedTooltip } from "../components/hint/HeadedTooltip";
import { useLatest } from "../components/hooks/useLatest";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { useT } from "../i18n/react";
import { interactionIsTouch } from "../input/lastInput";
import { usePlatform } from "../platform/react";
import { useAnnouncedOnRise } from "../terminal/useAnnouncedOnRise";
import { useAttendedDelivery } from "../components/announce/useAttendedDelivery";
import { Button, Label, liveAnnouncerProps, Menu, MenuChoices, MenuItem, MenuItemCheck, MenuList, MenuPopover } from "../primitives";
import type { QueuedMode, SendMode, Session } from "../protocol";
import { agentStatus, hasNoProcess } from "../sessions/sessionStatus";
import { BindingKbd } from "../shortcuts/ShortcutKbd";
import { useDaemon, useProviders } from "../store";
import { FILE_DROP_TARGET_CLASS } from "../terminal/watchFileDrops";
import type { ViewedFile } from "../viewer/viewedFile";
import { draftImageCount, MAX_MESSAGE_IMAGES } from "./attachments";
import {
  canSendDraft,
  chooseEditedMode,
  editedModeOf,
  endEdit,
  keepEditAsNew,
  keepUnreadableEditAsNew,
  saveEdit,
  sendDraft,
  sendModeForStatus,
  setSendMode,
  type ComposerContext,
} from "./composerActions";
import { readsEverySegment } from "./draftSegments";
import { composerSlot, markEditKeptTold, registerComposerEditor, updateComposerDraft, useComposerDraft, useEditKeptUntold } from "./composerDrafts";
import { useComposerHeight } from "./composerHeight";
import { composerOffered, sendsMessage } from "./composerInput";
import { RichTextInput, type RichTextInputHandle } from "./RichTextInput";
import { composerSendKey, SEND_KEY_BINDINGS, sessionComposerEnabled } from "./composerSetting";
import { COMPOSER_QUEUE_CONTROLS, SessionQueueButton } from "./SessionQueueButton";
import { SEND_MODES, sendModeOf, useMessageQueue, useQueueOffered } from "./messageQueue";

// A queued message waits for the agent to be idle or for manual sending, so the editing menu omits Send now.
const EDITED_MODE_OPTIONS: readonly QueuedMode[] = ["when_idle", "manual"];

/**
 * The message composer below the selected session's terminal (while `sessionComposerEnabled` is on): the session's
 * rich text input (`RichTextInput`, around `ComposerEditor`: a picked file, directory or session shows as a chip, Markdown is rendered as it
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
  const { host } = usePlatform();
  const providers = useProviders();
  const sessionId = session.id;
  const draft = useComposerDraft(store, sessionId);
  const messages = useMessageQueue(sessionId);
  const mode = sendModeOf(session.send_mode);
  // Sent by this mode: the chosen one, but queued rather than sent now while the session waits for the user's answer.
  const sendMode = sendModeForStatus(mode, agentStatus(session));
  const sendKey = composerSendKey.useValue();
  const editorHeight = useComposerHeight();
  const slashCommands = takesSlashCommands(providers, session.agent);
  const editing = draft.editing;
  const [sending, setSending] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeValueId = useId();
  const rootRef = useRef<HTMLElement>(null);
  // The input, and the element its text is typed in, which takes focus.
  const inputRef = useRef<RichTextInputHandle>(null);
  const fieldRef = useRef<HTMLElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const latest = useLatest({ sendKey, context, slashCommands, draft, mode: sendMode, sending, sessionId });
  const handOffQueue = useHandoffAfterRemoval(() => interactionIsTouch() ? inputRef.current?.attachButton() ?? null : fieldRef.current);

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

  // The send key, taken after the picker's and the one that opens an attachment.
  const keyDown = (event: KeyboardEvent): boolean => {
    if (!sendsMessage(event, latest.current.sendKey, host)) return false;
    // Where Enter sends, one that cannot (nothing written, or a send under way) does nothing, as in a chat, rather
    // than starting a new line.
    event.preventDefault();
    void submit();
    return true;
  };

  // The editor on screen is where focus goes for this session's composer (`focusComposer`).
  useEffect(() => registerComposerEditor(store, sessionId, {
    focus: () => inputRef.current?.focus(),
    place: (text) => inputRef.current?.place(text),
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
  // The agent waits for the user (a prompt of its own); questions pending in the Questions panel do not stop it from taking a message.
  const waiting = agentStatus(session) === "waiting_user";
  // What the Send button explains: a wait for the user's answer (that the message goes out after it only where it is
  // queued When idle, which a Manual one is not), or a session that is not running.
  const sendNote = waiting ? t(sendMode === "when_idle" ? "composer.waitingUser.send" : "composer.waitingUser") : hasNoProcess(session.status) ? t("composer.noProcess") : undefined;
  const waitingSaid = useAnnouncedOnRise(sessionId, waiting, t("composer.waitingUser"), !exposed);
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
        <RichTextInput
          ref={inputRef}
          session={session}
          slot={composerSlot(store, sessionId)}
          draft={draft}
          onTextChange={(text) => updateComposerDraft(store, sessionId, (current) => ({ ...current, text }))}
          historyKey={`${editing ? `${sessionId} ${editing.message}` : sessionId} ${finished}`}
          readOnly={sending}
          label={editing ? t("composer.editLabel") : t("composer.label")}
          placeholder={t("composer.placeholder")}
          height={editorHeight.height}
          landing
          onKeyDown={keyDown}
          {...(onViewFile && { onViewFile })}
          field={fieldRef}
          dropRoot={rootRef}
          controls={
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
          }
        />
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
