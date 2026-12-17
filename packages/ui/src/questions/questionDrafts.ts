import { useSyncExternalStore } from "react";

import type { ComposerAttachment } from "../composer/composerDrafts";
import { withoutTokens } from "../composer/composerDrafts";
import { tokenMarker } from "../composer/draftSegments";
import type { DraftSlot } from "../composer/draftSlot";
import type { Daemon } from "../store";
import type { FormValues } from "../report/page/formModel";

/** What the user has entered into a question set, which question they were on, and how its submission stands. `values` is
 * `undefined` while nothing has been entered, which the form's defaults stand for; a written field's value is the
 * editor's text, each chip as its marker (`draftSegments`), and `attachments` are those chips' files by the field's
 * name. `phase` is `sending` while a
 * `submit_question_set` is out and `sent` once the daemon took the set (or may have), so that closing the Questions panel and
 * opening it again mid-send shows the form still locked, as the Report panel shows a page. */
export interface QuestionDraft {
  values: FormValues | undefined;
  attachments: Readonly<Record<string, readonly ComposerAttachment[]>>;
  index: number;
  phase: "editing" | "sending" | "sent";
}

const START: QuestionDraft = { values: undefined, attachments: {}, index: 0, phase: "editing" };

interface DraftStore {
  sets: Map<string, QuestionDraft>;
  listeners: Set<() => void>;
}

const held = new WeakMap<Daemon["store"], DraftStore>();

function storeOf(store: Daemon["store"]): DraftStore {
  const existing = held.get(store);
  if (existing) return existing;
  const drafts: DraftStore = { sets: new Map(), listeners: new Set() };
  held.set(store, drafts);
  // Observed even with the panel closed or away from the session: a draft lives as long as some record names its set,
  // so one that was answered, replaced or withdrawn, or whose session is gone, is dropped.
  store.subscribe((state, before) => {
    if (state.sessions === before.sessions || drafts.sets.size === 0) return;
    const pending = new Set([...state.sessions.values()].flatMap((session) => (session.pending_question_set ? [session.pending_question_set.id] : [])));
    let changed = false;
    for (const id of drafts.sets.keys()) {
      if (pending.has(id)) continue;
      drafts.sets.delete(id);
      changed = true;
    }
    if (changed) for (const listener of drafts.listeners) listener();
  });
  return drafts;
}

/** The draft of set `id`, `START` while nothing has been entered. */
export function heldQuestionDraft(store: Daemon["store"], id: string): QuestionDraft {
  return held.get(store)?.sets.get(id) ?? START;
}

export function useQuestionDraft(store: Daemon["store"], id: string): QuestionDraft {
  return useSyncExternalStore(
    (listener) => {
      const { listeners } = storeOf(store);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => heldQuestionDraft(store, id),
  );
}

/** Replaces the draft of set `id` with what `update` makes of it. */
export function updateQuestionDraft(store: Daemon["store"], id: string, update: (held: QuestionDraft) => QuestionDraft): void {
  const drafts = storeOf(store);
  drafts.sets.set(id, update(heldQuestionDraft(store, id)));
  for (const listener of drafts.listeners) listener();
}

/** Sets the phase of set `id`'s submission, unless no record names the set any more (its answers were taken and the draft
 * went with it), which a request that outlived the Questions panel could otherwise bring back. */
export function setQuestionPhase(store: Daemon["store"], id: string, phase: QuestionDraft["phase"]): void {
  const named = [...store.getState().sessions.values()].some((session) => session.pending_question_set?.id === id);
  if (named) updateQuestionDraft(store, id, (held) => ({ ...held, phase }));
}

/** The editor on screen for each written field of the sets, by set and field: where a file attached to the field places its
 * chip. A question that is not shown has none. */
const editors = new WeakMap<Daemon["store"], Map<string, { place: (text: string) => void }>>();

const editorKey = (id: string, field: string) => JSON.stringify([id, field]);

/** Makes `editor` the one on screen for `field` of set `id`, until the returned function is called. */
export function registerQuestionEditor(store: Daemon["store"], id: string, field: string, editor: { place: (text: string) => void }): () => void {
  let registered = editors.get(store);
  if (!registered) editors.set(store, (registered = new Map()));
  const key = editorKey(id, field);
  registered.set(key, editor);
  return () => {
    if (registered.get(key) === editor) registered.delete(key);
  };
}

/** Moves what the user wrote in a question's note or written answer (`fields`) to the one that is now `active`: one editor
 * serves both, so what was written while the other was shown, its text and its files, goes with the editor and is sent as
 * the active field's. With none active (nothing chosen yet) nothing moves; `values` are the draft's values with the
 * change of selection applied. */
export function carryWritten(held: QuestionDraft, values: FormValues, fields: { note?: string; answer?: string }, active: string | undefined): QuestionDraft {
  const other = active === undefined ? undefined : active === fields.note ? fields.answer : fields.note;
  if (active === undefined || other === undefined) return { ...held, values };
  const textOf = (name: string) => (typeof values[name] === "string" ? values[name] : "");
  const moved = held.attachments[other] ?? [];
  if (textOf(other) === "" && moved.length === 0) return { ...held, values };
  return {
    ...held,
    values: { ...values, [active]: `${textOf(active)}${textOf(other)}`, [other]: "" },
    attachments: { ...held.attachments, [active]: [...(held.attachments[active] ?? []), ...moved], [other]: [] },
  };
}

/** The draft of `field` of set `id` of `session` as a slot for the attachment pipeline (`composer/attachments.ts`), a
 * question's `siblings` (its other written field, which the same editor serves) held with it: a file stays its own
 * wherever the editor's content has moved to. Its changes reach only a draft that holds the attachment they are about, so
 * a file that arrives once the set is gone (its draft dropped) is given up, and nothing brings the draft back. A file
 * that arrives for a question that is not shown fills in its path; one added while no editor is on screen for the field
 * has its chip placed at the end of the field's text (`values` are the form's, which the draft stands for while nothing
 * has been entered), where it shows once the question does. */
export function questionSlot(store: Daemon["store"], id: string, field: string, session: string, values: () => FormValues, siblings: readonly string[] = []): DraftSlot {
  const all = [field, ...siblings];
  const heldAttachments = () => all.flatMap((name) => heldQuestionDraft(store, id).attachments[name] ?? []);
  const add = (attachments: readonly ComposerAttachment[]) =>
    updateQuestionDraft(store, id, (held) => ({ ...held, attachments: { ...held.attachments, [field]: [...(held.attachments[field] ?? []), ...attachments] } }));
  const change = (change: (list: readonly ComposerAttachment[]) => readonly ComposerAttachment[]) =>
    updateQuestionDraft(store, id, (held) => ({
      ...held,
      attachments: { ...held.attachments, ...Object.fromEntries(all.filter((name) => (held.attachments[name] ?? []).length > 0).map((name) => [name, change(held.attachments[name]!)])) },
    }));
  const remove = (ids: ReadonlySet<string>) => {
    if (!heldAttachments().some((attachment) => ids.has(attachment.id))) return;
    updateQuestionDraft(store, id, (held) => {
      const next: Record<string, string> = {};
      for (const name of all) {
        const text = held.values?.[name];
        if (typeof text === "string") next[name] = withoutTokens(text, ids);
      }
      return {
        ...held,
        ...(held.values && { values: { ...held.values, ...next } }),
        attachments: { ...held.attachments, ...Object.fromEntries(all.map((name) => [name, (held.attachments[name] ?? []).filter((attachment) => !ids.has(attachment.id))])) },
      };
    });
  };
  return {
    session,
    holds: (attachment) => heldAttachments().some((one) => one.id === attachment),
    add,
    place: (attachments) => {
      add(attachments);
      const markers = attachments.map((attachment) => tokenMarker({ kind: "attachment", id: attachment.id })).join("");
      const editor = editors.get(store)?.get(editorKey(id, field));
      if (editor) {
        editor.place(markers);
        return;
      }
      updateQuestionDraft(store, id, (held) => {
        const base = held.values ?? values();
        const text = base[field];
        return { ...held, values: { ...base, [field]: `${typeof text === "string" ? text : ""}${markers}` } };
      });
    },
    change: (apply) => {
      if (heldAttachments().length > 0) change(apply);
    },
    remove,
    removeWaiting: (ids) => remove(new Set(heldAttachments().filter((attachment) => ids.has(attachment.id) && attachment.path === undefined).map((attachment) => attachment.id))),
  };
}
