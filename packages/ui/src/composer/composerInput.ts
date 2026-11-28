import { isImeKey } from "../input/imeKey";
import { isPrimaryModifier } from "../input/keys";
import { bindingOf } from "../shortcuts/binding";
import type { HostFacts } from "../platform";
import type { Session } from "../protocol";
import type { Daemon } from "../store";
import { SEND_KEY_BINDINGS, sessionComposerEnabled, type ComposerSendKey } from "./composerSetting";

/** Whether a session's composer is offered: it is on in this window (`enabled`), the daemon keeps a queue (`offered`),
 * and the session is one a message can be written to (there, and not archived). */
export function composerOffered(enabled: boolean, offered: boolean, session: Pick<Session, "status"> | undefined): boolean {
  return enabled && offered && session !== undefined && session.status !== "archived";
}

/**
 * Whether text put into `session`'s input (a Quote, Add as context) goes into its composer rather than its terminal:
 * whether the composer is offered for it now, read when asked. The same test as `useComposerShown`, for an event
 * handler rather than a render.
 */
export function composerTakesInput(store: Daemon["store"], session: string): boolean {
  const state = store.getState();
  return composerOffered(sessionComposerEnabled.get(), state.messageQueues !== null, state.sessions.get(session));
}

/**
 * Whether a key press in the composer's text area sends the message under the chosen send key. ⌘ Enter (Ctrl Enter
 * elsewhere) always sends; a plain Enter does when the send key is Enter, and then Shift Enter starts a new line. Alt Enter
 * never sends, and a key an input method is composing with is the method's.
 */
export function sendsMessage(
  event: Pick<KeyboardEvent, "key" | "isComposing" | "keyCode" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey">,
  sendKey: ComposerSendKey,
  host: Pick<HostFacts, "modifier">,
): boolean {
  if (event.key !== "Enter" || isImeKey(event) || event.shiftKey || event.altKey) return false;
  const withPrimaryModifier = isPrimaryModifier(event, host);
  // Neither the primary modifier nor the other one (Control on a Mac, the Windows key elsewhere) is held.
  const { primary, other } = bindingOf({ code: "Enter", metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey }, host);
  const plain = !primary && !other;
  // The primary modifier with Enter sends under either setting; a plain Enter only where Enter is the send key.
  return withPrimaryModifier || (plain && !SEND_KEY_BINDINGS[sendKey].send.primary);
}
