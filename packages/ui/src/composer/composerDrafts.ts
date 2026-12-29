import { useSyncExternalStore } from "react";

import type { QueuedMessage, QueuedMessageBase, QueuedMode } from "../protocol";
import type { Daemon } from "../store";
import { quotedText } from "../terminal/quotedText";
import { tokenMarker } from "./draftSegments";
import type { DraftSlot } from "./draftSlot";

/** A file attached to the message being written, placed in its text by an attachment token (`draftSegments`). `path` is
 * where the daemon holds it (or, for a file dropped in the desktop application's own window, its own path on this
 * computer), absent while it is still being sent; `image` sends it as an image, for an agent that takes images, and
 * anything else as a file, by its path. An attachment whose token is no longer in the text (deleted, perhaps to be
 * brought back by an undo) is kept with the draft but not sent. */
export interface ComposerAttachment {
  id: string;
  name: string;
  image: boolean;
  /** Remove the separator inserted with a pending attachment if the upload fails. */
  addedSpace?: boolean;
  path?: string;
}

/** What the composer holds for one session: the text and attachments being written (the text holding each token, a
 * mention's or an attachment's chip, as its marker: `draftSegments`), and, while a queued message is being edited in it,
 * that message's id, with the new message that was being written before, which comes back once the edit ends, and
 * `restoreMode`, the mode the message waited in before the edit held it back as manual (`when_idle`, so the daemon does
 * not send it mid-edit), put back when the edit ends. */
export interface ComposerDraft {
  text: string;
  attachments: readonly ComposerAttachment[];
  editing?: {
    message: string;
    /** The original wire content, also identifying this edit if the same message is opened again. */
    base: QueuedMessageBase;
    /** A refusal may precede the broadcast that shows the replacement. */
    conflicted?: boolean;
    set: { text: string; attachments: readonly ComposerAttachment[] };
    restoreMode?: "when_idle";
  };
}

export const EMPTY_DRAFT: ComposerDraft = { text: "", attachments: [] };

/** A composer on screen for a session, which focus can be put in and text placed in at its caret. */
export interface ComposerEditor {
  focus: () => void;
  /** Puts `text` in place of the selection, as an edit of the user's, the caret after it. */
  place: (text: string) => void;
}

const IDLE = { sending: false, finished: 0 };

/** Once the edit ends, the save holds its mode until the reply, across any further edits of the same message. */
export interface SavingEdit {
  sent: ComposerDraft;
  /** The initial text and attachment ids on the most recent reopening during this save. */
  reopened?: ComposerDraft;
  endedMode?: QueuedMode;
}

interface DraftStore {
  receipts: WeakMap<QueuedMessage, QueuedMessageBase>;
  submissions: Map<string, typeof IDLE & { saving?: SavingEdit | undefined }>;
  drafts: Map<string, ComposerDraft>;
  /** Sessions whose edits ended because their messages changed elsewhere, the user not told yet
   * (`markEditKeptUntold`). Kept beside the drafts so a new edit, a save or a cancellation does not lose it. */
  editsKeptUntold: Set<string>;
  listeners: Set<() => void>;
  editors: Map<string, ComposerEditor>;
}

// Held per daemon store, so that another daemon (or a test's own) starts with none, and outside any component, so that
// the text survives switching sessions and the composer being turned off and on. Only what this window's user typed:
// it is not the queue, no other window sees it, and a reload loses it.
const held = new WeakMap<Daemon["store"], DraftStore>();

function storeOf(store: Daemon["store"]): DraftStore {
  let drafts = held.get(store);
  if (drafts === undefined) {
    drafts = { receipts: new WeakMap(), submissions: new Map(), drafts: new Map(), editsKeptUntold: new Set(), listeners: new Set(), editors: new Map() };
    held.set(store, drafts);
  }
  return drafts;
}

/** A reply can beat the queue broadcast. Only the old row still on screen needs the saved content, even if
 * the user closes and reopens the editor. A replacement row stands on its own. */
export function queuedContent(store: Daemon["store"], message: QueuedMessage): QueuedMessageBase {
  return held.get(store)?.receipts.get(message) ?? message;
}

export function rememberSavedContent(store: Daemon["store"], message: QueuedMessage, content: QueuedMessageBase): void {
  storeOf(store).receipts.set(message, content);
}

/** Sending and saving share one slot across remounts. A successful reply starts a new undo history even when a
 * different instance of the editor is now on screen. */
export async function submitComposerDraft(store: Daemon["store"], session: string, submit: () => Promise<boolean>, saving?: SavingEdit): Promise<boolean> {
  const drafts = storeOf(store);
  const previous = drafts.submissions.get(session) ?? IDLE;
  if (previous.sending) return false;
  const pending = { ...previous, sending: true, saving };
  drafts.submissions.set(session, pending);
  pruneAndTell(store, drafts);
  let done = false;
  try {
    done = await submit();
    return done;
  } finally {
    if (drafts.submissions.get(session) === pending) {
      drafts.submissions.set(session, done ? { sending: false, finished: previous.finished + 1 } : previous);
      pruneAndTell(store, drafts);
    }
  }
}

export function savingEdit(store: Daemon["store"], session: string): SavingEdit | undefined {
  return held.get(store)?.submissions.get(session)?.saving;
}

export function useComposerSubmission(store: Daemon["store"], session: string): typeof IDLE {
  return useSyncExternalStore(
    (listener) => {
      const drafts = storeOf(store);
      drafts.listeners.add(listener);
      return () => drafts.listeners.delete(listener);
    },
    () => held.get(store)?.submissions.get(session) ?? IDLE,
  );
}

/** The draft held for `session`, the empty one if nothing is. */
export function composerDraft(store: Daemon["store"], session: string): ComposerDraft {
  return held.get(store)?.drafts.get(session) ?? EMPTY_DRAFT;
}

/** Holds `draft` as `session`'s, dropping the drafts of sessions the store no longer has, and tells every composer. */
export function setComposerDraft(store: Daemon["store"], session: string, draft: ComposerDraft): void {
  const drafts = storeOf(store);
  if (drafts.drafts.get(session) === draft) return;
  if (draft.text === "" && draft.attachments.length === 0 && draft.editing === undefined) drafts.drafts.delete(session);
  else drafts.drafts.set(session, draft);
  pruneAndTell(store, drafts);
}

/** Drops what is held for sessions the store no longer has, and tells every composer of a change. */
function pruneAndTell(store: Daemon["store"], drafts: DraftStore): void {
  const known = store.getState().sessions;
  for (const [id, submission] of drafts.submissions) {
    if (!known.has(id) && !submission.sending) drafts.submissions.delete(id);
  }
  for (const id of drafts.drafts.keys()) {
    if (!known.has(id)) drafts.drafts.delete(id);
  }
  for (const id of drafts.editsKeptUntold) {
    if (!known.has(id)) drafts.editsKeptUntold.delete(id);
  }
  for (const listener of drafts.listeners) listener();
}

/** Records that `session`'s edit was kept as a new message after a change elsewhere, so its composer tells the user
 * once the window is attended. */
export function markEditKeptUntold(store: Daemon["store"], session: string): void {
  const drafts = storeOf(store);
  if (drafts.editsKeptUntold.has(session)) return;
  drafts.editsKeptUntold.add(session);
  pruneAndTell(store, drafts);
}

/** Records that the user has been told of `session`'s edit kept as a new message (`markEditKeptUntold`). */
export function markEditKeptTold(store: Daemon["store"], session: string): void {
  const drafts = held.get(store);
  if (!drafts?.editsKeptUntold.delete(session)) return;
  for (const listener of drafts.listeners) listener();
}

/** Whether `session`'s user is still to be told of an edit kept as a new message, re-rendering the caller on a change. */
export function useEditKeptUntold(store: Daemon["store"], session: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const drafts = storeOf(store);
      drafts.listeners.add(listener);
      return () => drafts.listeners.delete(listener);
    },
    () => held.get(store)?.editsKeptUntold.has(session) ?? false,
  );
}

/** Changes `session`'s draft by `change`, given the draft as it stands. */
export function updateComposerDraft(store: Daemon["store"], session: string, change: (draft: ComposerDraft) => ComposerDraft): void {
  setComposerDraft(store, session, change(composerDraft(store, session)));
}

/** `session`'s draft, re-rendering the caller whenever it changes. */
export function useComposerDraft(store: Daemon["store"], session: string | undefined): ComposerDraft {
  return useSyncExternalStore(
    (listener) => {
      const drafts = storeOf(store);
      drafts.listeners.add(listener);
      return () => drafts.listeners.delete(listener);
    },
    () => (session === undefined ? EMPTY_DRAFT : composerDraft(store, session)),
  );
}

/** Registers the composer on screen for `session`; returns the function that lets it go. */
export function registerComposerEditor(store: Daemon["store"], session: string, editor: ComposerEditor): () => void {
  const { editors } = storeOf(store);
  editors.set(session, editor);
  return () => {
    if (editors.get(session) === editor) editors.delete(session);
  };
}

/** `text` added to the end of `current`, on a line of its own where `current` has text that does not end a line. A
 * `current` of whitespace only counts as empty, since there is nothing to send in it: `text` replaces it. */
export function appendDraftLine(current: string, text: string): string {
  if (current.trim() === "") return text;
  if (current.endsWith("\n")) return current + text;
  return `${current}\n${text}`;
}

/** Puts `text` at the end of `session`'s composer, on a line of its own, without sending it: the entry point for what
 * writes into the composer from elsewhere (Quote, Add as context). It works whether or not the composer is mounted, and
 * the text is there when it next shows. Whether the composer is on at all is the caller's question
 * (`sessionComposerEnabled`), since with it off such text goes into the terminal's input instead. */
export function appendToComposer(store: Daemon["store"], session: string, text: string): void {
  updateComposerDraft(store, session, (draft) => ({ ...draft, text: appendDraftLine(draft.text, text) }));
}

/** Puts `text` at the end of `session`'s composer as a block quote (`quotedText`), on a line of its own, without sending
 * it: what Quote writes while the composer takes the input. Text that quotes to nothing writes nothing. */
export function quoteIntoComposer(store: Daemon["store"], session: string, text: string): void {
  const quoted = quotedText(text);
  if (quoted !== "") appendToComposer(store, session, quoted);
}

/** Puts `text` in `session`'s composer at its caret where it is on screen (one undo step of the user's, as a pick from
 * the mention list is), else at the end of its draft: where a pasted, dropped or attached file's token goes. */
export function placeInComposer(store: Daemon["store"], session: string, text: string): void {
  const editor = held.get(store)?.editors.get(session);
  if (editor) editor.place(text);
  else updateComposerDraft(store, session, (draft) => ({ ...draft, text: draft.text + text }));
}

/** Puts keyboard focus in `session`'s composer where it is on screen; returns whether it was. */
export function focusComposer(store: Daemon["store"], session: string): boolean {
  const editor = held.get(store)?.editors.get(session);
  editor?.focus();
  return editor !== undefined;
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

/** `text` with the tokens of the attachments `ids` taken out. */
export function withoutTokens(text: string, ids: ReadonlySet<string>, attachments: readonly ComposerAttachment[]): string {
  let left = text;
  for (const id of ids) {
    const marker = tokenMarker({ kind: "attachment", id });
    if (attachments.some((item) => item.id === id && item.addedSpace)) left = left.replaceAll(marker + " ", "");
    left = left.replaceAll(marker, "");
  }
  return left;
}

/** `draft` with the attachments `ids` and their tokens taken out, from the editor and from the message set aside by an
 * edit. */
function withoutAttachments(draft: ComposerDraft, ids: ReadonlySet<string>): ComposerDraft {
  const keep = (list: readonly ComposerAttachment[]) => list.filter((attachment) => !ids.has(attachment.id));
  return {
    ...draft,
    text: withoutTokens(draft.text, ids, draft.attachments),
    attachments: keep(draft.attachments),
    ...(draft.editing && { editing: { ...draft.editing, set: { text: withoutTokens(draft.editing.set.text, ids, draft.editing.set.attachments), attachments: keep(draft.editing.set.attachments) } } }),
  };
}

/** `session`'s composer draft as a slot for the attachment pipeline, the message set aside by an edit included. */
export function composerSlot(store: Daemon["store"], session: string): DraftSlot {
  const add = (attachments: readonly ComposerAttachment[]) => updateComposerDraft(store, session, (draft) => ({ ...draft, attachments: [...draft.attachments, ...attachments] }));
  const remove = (ids: ReadonlySet<string>) => updateComposerDraft(store, session, (draft) => withoutAttachments(draft, ids));
  return {
    session,
    holds: (id) => holdsAttachment(composerDraft(store, session), id),
    add,
    place: (attachments) => {
      add(attachments);
      placeInComposer(store, session, attachments.map((attachment) => tokenMarker({ kind: "attachment", id: attachment.id })).join(""));
    },
    change: (change) => updateComposerDraft(store, session, (draft) => mapAttachments(draft, change)),
    remove,
    removeWaiting: (ids) => updateComposerDraft(store, session, (draft) => {
      const all = [...draft.attachments, ...(draft.editing?.set.attachments ?? [])];
      const gone = new Set(all.filter((attachment) => ids.has(attachment.id) && attachment.path === undefined).map((attachment) => attachment.id));
      return gone.size === 0 ? draft : withoutAttachments(draft, gone);
    }),
  };
}
