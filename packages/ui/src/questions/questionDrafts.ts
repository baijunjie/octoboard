import { useSyncExternalStore } from "react";

import type { ComposerAttachment } from "../composer/composerDrafts";
import { withoutTokens } from "../composer/composerDrafts";
import { tokenMarker } from "../composer/draftSegments";
import type { DraftSlot } from "../composer/draftSlot";
import type { QuestionSet } from "../protocol";
import type { Daemon, State } from "../store";
import type { FormValues } from "../forms/formModel";
import { carryDraft } from "./carryOver";

/** What the user has entered into a question set, which question they were on, and how its submission stands. `values` is
 * `undefined` while nothing has been entered, which the form's defaults stand for; a written field's value is the
 * editor's text, each chip as its marker (`draftSegments`), and `attachments` are those chips' files by the field's
 * name. `phase` is `sending` while a
 * `submit_question_set` is out and `sent` once the daemon took the set (or may have), so that collapsing the Questions card, or leaving the session, and
 * coming back mid-send shows the form still locked, as the Report panel shows a page. */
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
  /** What the user entered into a set that a pending one replaced (`PendingQuestionSet.supersedes`), by the new set's id,
   * with the replaced set as the store held it, until the new set arrives to take it (`carryQuestionDraft`). */
  carries: Map<string, { draft: QuestionDraft; previous: QuestionSet | undefined }>;
}

const held = new WeakMap<Daemon["store"], DraftStore>();

function storeOf(store: Daemon["store"]): DraftStore {
  const existing = held.get(store);
  if (existing) return existing;
  const drafts: DraftStore = { sets: new Map(), listeners: new Set(), carries: new Map() };
  held.set(store, drafts);
  // Observed even with the panel closed or away from the session: a draft lives as long as some record names its set,
  // so one that was answered, replaced or withdrawn, or whose session is gone, is dropped. A set that a pending one
  // replaces is still named, by that one, so that the carry (`carryQuestionDraft`) finds its draft whichever of the
  // subscribers sees the change first.
  store.subscribe((state, before) => {
    if (drafts.carries.size > 0 && state.questionSets !== before.questionSets) takeCarries(drafts, state);
    if (state.sessions === before.sessions || (drafts.sets.size === 0 && drafts.carries.size === 0)) return;
    const pending = new Set<string>();
    const named = new Set<string>();
    for (const session of state.sessions.values()) {
      const record = session.pending_question_set;
      if (!record) continue;
      pending.add(record.id);
      named.add(record.id);
      if (record.supersedes) named.add(record.supersedes);
    }
    for (const id of drafts.carries.keys()) if (!pending.has(id)) drafts.carries.delete(id);
    let changed = false;
    for (const id of drafts.sets.keys()) {
      if (named.has(id)) continue;
      drafts.sets.delete(id);
      changed = true;
    }
    if (changed) for (const listener of drafts.listeners) listener();
  });
  return drafts;
}

/** Has set `to`, which replaced set `from` (`PendingQuestionSet.supersedes`), take what the user entered into `from` once
 * its content arrives (`carryDraft`), and drops `from`'s draft. `previous` is the replaced set as the store held it, which
 * the carry needs to tell the kind of each field and the question that was shown. Where `from` has no draft but is itself
 * carrying one (it was replaced before its own content arrived), that one is carried on. Nothing is carried over what `to`
 * already holds, or where no draft was ever held for the store. */
export function carryQuestionDraft(store: Daemon["store"], from: string, to: string, previous: QuestionSet | undefined): void {
  const drafts = held.get(store);
  if (!drafts || drafts.sets.has(to)) return;
  const draft = drafts.sets.get(from);
  const carry = draft ? { draft, previous: previous?.id === from ? previous : undefined } : drafts.carries.get(from);
  drafts.sets.delete(from);
  drafts.carries.delete(from);
  if (!carry) return;
  drafts.carries.set(to, carry);
  for (const listener of drafts.listeners) listener();
}

/** Gives each replacing set that has arrived the draft carried over to it. */
function takeCarries(drafts: DraftStore, state: State): void {
  let changed = false;
  for (const set of state.questionSets.values()) {
    const carry = drafts.carries.get(set.id);
    if (!carry) continue;
    drafts.carries.delete(set.id);
    if (!drafts.sets.has(set.id)) drafts.sets.set(set.id, carryDraft(carry.draft, carry.previous, set));
    changed = true;
  }
  if (changed) for (const listener of drafts.listeners) listener();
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
 * went with it), which a request that outlived the Questions card could otherwise bring back. */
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
        if (typeof text === "string") next[name] = withoutTokens(text, ids, held.attachments[name] ?? []);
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
