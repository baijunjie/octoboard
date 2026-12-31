import { useEffect, useLayoutEffect, useRef } from "react";

import { useLatest } from "../hooks/useLatest";
import { CodedError } from "../../errors/codedError";
import { useOptionalPlatform } from "../../platform/react";
import { useOptionalDaemon, type Daemon } from "../../store";
import { randomToken } from "../../values/randomToken";
import { pressByScript } from "../../primitives";
import { choiceButtons, dialogSnapshot, type DialogLending } from "./dialogSnapshot";

/** How long a dialog's contents have to stand still before they are published. */
export const PUBLISH_DELAY_MS = 150;

/** A mounted modal. Only the one on top is lent: an answer cannot be acted on under another one. */
interface Layer {
  element: () => Element | null | undefined;
  stackChanged: () => void;
}

const layers = new Set<Layer>();

/** Whether no other mounted modal stands after `layer`'s in the document, where each is portalled as it opens. */
function onTop(layer: Layer): boolean {
  const own = layer.element();
  if (!own) return false;
  return [...layers].every((other) => {
    const element = other === layer ? undefined : other.element();
    return !element || !(own.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
}

/** The connections whose daemon is too old to take a dialog, by the snapshot each began with. */
const refused = new WeakMap<Daemon, number>();

/** Whether the daemon refused because it is too old to know the request, as `DaemonClient.addressed` tells it: any
 * other refusal is of that one dialog, and the next is still published. */
function isUnknownRequest(error: unknown): boolean {
  return error instanceof CodedError && error.code === "unreadable_request" && String(error.params.detail).startsWith("unknown variant ");
}

interface Subject {
  daemon: Daemon;
  client: string;
  element: Layer["element"];
  current: () => { lending: DialogLending; bodyId: string; busy: boolean; resetKey: string | undefined };
}

/** Keeps the daemon's copy of one dialog in step with it, and presses the button an answer names. Every failure is
 * dropped: lending a dialog never raises an alert or touches the dialog. */
function lend({ daemon, client, element, current }: Subject) {
  /** What the daemon holds, `key` being its contents as published and the subject they are about. */
  let published: { id: string; key: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observed: Element | undefined;

  const connected = () => {
    const { connectionState, snapshotEpoch } = daemon.store.getState();
    return connectionState === "open" && snapshotEpoch > 0 && refused.get(daemon) !== snapshotEpoch;
  };
  const read = () => {
    const dialog = element();
    const { lending, bodyId, busy, resetKey } = current();
    if (!dialog || busy || lending === "none" || !onTop(layer)) return undefined;
    const snapshot = dialogSnapshot(dialog, lending, bodyId);
    // The subject is not sent, but two that read the same are still two dialogs to answer.
    return snapshot && { snapshot, key: JSON.stringify([resetKey, snapshot]) };
  };
  const withdraw = () => {
    const held = published;
    published = undefined;
    if (held && connected()) void daemon.request({ type: "withdraw_client_dialog", dialog: held.id }).catch(() => {});
  };
  const sync = () => {
    clearTimeout(timer);
    observe();
    if (!connected()) return;
    const now = read();
    if (published?.key === now?.key) return;
    withdraw();
    if (!now) return;
    const { snapshot, key } = now;
    const id = randomToken();
    const epoch = daemon.store.getState().snapshotEpoch;
    published = { id, key };
    void daemon.request({ type: "publish_client_dialog", dialog: id, client, ...snapshot }).catch((error: unknown) => {
      if (isUnknownRequest(error)) refused.set(daemon, epoch);
    });
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(sync, PUBLISH_DELAY_MS);
  };
  const observer = new MutationObserver(schedule);
  // The dialog's element may not be in the page yet as the publisher is made.
  function observe() {
    const dialog = element();
    if (observed || !dialog || current().lending === "none") return;
    observed = dialog;
    observer.observe(dialog, { subtree: true, childList: true, characterData: true, attributes: true });
    dialog.addEventListener("change", schedule);
  }

  const answered = (dialog: string, choice: string) => {
    if (published?.id !== dialog) return;
    const { key } = published;
    // The answer took the daemon's entry: whatever comes of it, a dialog that stays open is published anew.
    published = undefined;
    schedule();
    const now = read();
    const shown = element();
    if (now?.key !== key || !shown) return;
    if (!now.snapshot.choices.some((offered) => offered.id === choice)) return;
    const button = choiceButtons(shown, now.snapshot.local_only ? "local" : "confirmable").find((entry) => entry.choice.id === choice)?.button;
    if (button) pressByScript(button);
  };

  const layer: Layer = { element, stackChanged: schedule };
  layers.add(layer);
  layers.forEach((other) => other.stackChanged());
  const unsubscribeAnswers = daemon.onClientDialogAnswered(answered);
  const unsubscribeStore = daemon.store.subscribe((state, previous) => {
    if (state.connectionState === previous.connectionState && state.snapshotEpoch === previous.snapshotEpoch) return;
    // The daemon's entries end with their connection; a snapshot on a standing one is republished over.
    if (state.connectionState !== "open") published = undefined;
    else if (state.snapshotEpoch !== previous.snapshotEpoch) withdraw();
    schedule();
  });

  return {
    sync,
    schedule,
    end: () => {
      clearTimeout(timer);
      observer.disconnect();
      observed?.removeEventListener("change", schedule);
      unsubscribeAnswers();
      unsubscribeStore();
      withdraw();
      layers.delete(layer);
      layers.forEach((other) => other.stackChanged());
    },
  };
}

/** A mounted modal that is never lent itself, and covers those under it. */
function cover(element: Layer["element"]): () => void {
  const layer: Layer = { element, stackChanged: () => {} };
  layers.add(layer);
  layers.forEach((other) => other.stackChanged());
  return () => {
    layers.delete(layer);
    layers.forEach((other) => other.stackChanged());
  };
}

/** Lends the modal `element` returns, as `lending` says, for as long as the caller is mounted. `bodyId` is the id of
 * the element holding its text, and while `busy` there is nothing to answer, so it is taken back. `resetKey` names the
 * subject a reused modal is about (`Dialog`'s). With no daemon above it, the modal only covers those under it. */
export function useLentDialog(element: Layer["element"], lending: DialogLending, bodyId = "", busy = false, resetKey?: string): void {
  const daemon = useOptionalDaemon();
  const client = useOptionalPlatform()?.kind === "tauri" ? "Desktop app" : "Browser";
  const current = useLatest({ lending, bodyId, busy, resetKey });
  const elementRef = useLatest(element);
  const lent = useRef<ReturnType<typeof lend> | undefined>(undefined);
  useEffect(() => {
    const own = () => elementRef.current();
    if (!daemon) return cover(own);
    const publisher = lend({ daemon, client, element: own, current: () => current.current });
    lent.current = publisher;
    return () => {
      lent.current = undefined;
      publisher.end();
    };
  }, [daemon, client]);
  useLayoutEffect(() => {
    if (busy) lent.current?.sync();
    else lent.current?.schedule();
  }, [lending, busy, resetKey]);
}
