import { useSyncExternalStore } from "react";

import type { Page } from "../protocol";
import type { Daemon } from "../store";
import { sameValue } from "../values/sameValue";
import { defaultValue, defaultValues, inputsOf, type FormValues, type InputComponent } from "./page/formModel";

/** What the user has entered into a session's pages, by page id. */
type SessionDrafts = Readonly<Record<string, FormValues>>;
const EMPTY: SessionDrafts = {};

interface SessionEdits {
  values: SessionDrafts;
  // Just the field definitions survive a snapshot with the edits, not the page's images and charts.
  fields: ReadonlyMap<string, ReadonlyMap<string, InputComponent>>;
}

interface DraftStore {
  sessions: Map<string, SessionEdits>;
  listeners: Set<() => void>;
}

const held = new WeakMap<Daemon["store"], DraftStore>();

function fieldsOf(page: Page): Map<string, InputComponent> {
  return new Map(inputsOf(page.content).map((input) => [input.name, input]));
}

/** A field's name follows it across moves, but any change to the field itself ends the edit. */
function reconcile(edits: SessionEdits, pages: readonly Page[], listed: boolean, deleted: ReadonlySet<string> | undefined): SessionEdits {
  const values: Record<string, FormValues> = { ...edits.values };
  const fields = new Map(edits.fields);
  const byId = new Map(pages.map((page) => [page.id, page]));
  for (const [id, previous] of Object.entries(edits.values)) {
    const page = byId.get(id);
    // A broadcast can be the first page back after a snapshot, with the listing still to come.
    if (!page && !listed && !deleted?.has(id)) continue;
    const inputs = page && fieldsOf(page);
    if (!inputs || inputs.size === 0) {
      delete values[id];
      fields.delete(id);
      continue;
    }
    const before = edits.fields.get(id);
    fields.set(id, inputs);
    const updated = Object.fromEntries([...inputs].map(([name, input]) => [
      name, sameValue(before?.get(name), input) ? previous[name] : defaultValue(input),
    ]));
    if (!sameValue(previous, updated)) values[id] = updated;
  }
  return { values: sameValue(edits.values, values) ? edits.values : values, fields };
}

function storeOf(store: Daemon["store"]): DraftStore {
  const existing = held.get(store);
  if (existing) return existing;
  const drafts: DraftStore = { sessions: new Map(), listeners: new Set() };
  held.set(store, drafts);
  // Observe every revision, even with the panel closed: removing a field and then adding it back loses its draft.
  store.subscribe((state, before) => {
    if (state.pages === before.pages && state.sessions === before.sessions && state.deletedPages === before.deletedPages) return;
    let changed = false;
    for (const [id, edits] of drafts.sessions) {
      const pages = state.pages.get(id);
      if (!state.sessions.has(id) && !pages) drafts.sessions.delete(id);
      else if (pages !== before.pages.get(id) || state.deletedPages.get(id) !== before.deletedPages.get(id)) {
        const next = reconcile(edits, pages ?? [], state.listedPages.has(id), state.deletedPages.get(id));
        if (Object.keys(next.values).length === 0) drafts.sessions.delete(id);
        else drafts.sessions.set(id, next);
      }
      if (drafts.sessions.get(id)?.values !== edits.values) changed = true;
    }
    if (changed) for (const listener of drafts.listeners) listener();
  });
  return drafts;
}

/** The drafts held for `session`'s pages, none if nothing has been entered. */
export function heldDrafts(store: Daemon["store"], session: string): SessionDrafts {
  return held.get(store)?.sessions.get(session)?.values ?? EMPTY;
}

export function usePageDrafts(store: Daemon["store"], session: string): SessionDrafts {
  return useSyncExternalStore(
    (listener) => {
      const { listeners } = storeOf(store);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => heldDrafts(store, session),
  );
}

export function holdDrafts(store: Daemon["store"], session: string, values: SessionDrafts): void {
  const drafts = storeOf(store);
  if (Object.keys(values).length === 0) drafts.sessions.delete(session);
  else {
    const previous = drafts.sessions.get(session);
    const fields = new Map(previous?.fields);
    for (const id of fields.keys()) if (!values[id]) fields.delete(id);
    for (const page of store.getState().pages.get(session) ?? []) {
      if (values[page.id] && !fields.has(page.id)) fields.set(page.id, fieldsOf(page));
    }
    drafts.sessions.set(session, { values, fields });
  }
  for (const listener of drafts.listeners) listener();
}

export function updatePageDraft(store: Daemon["store"], page: Page, update: (held: FormValues) => FormValues): void {
  const session = page.session_id;
  const values = heldDrafts(store, session);
  const current = store.getState().pages.get(session)?.find((item) => item.id === page.id);
  if (!current || (current.content_revision ?? 0) !== (page.content_revision ?? 0)) return;
  holdDrafts(store, session, { ...values, [page.id]: update(values[page.id] ?? defaultValues(page.content)) });
}
