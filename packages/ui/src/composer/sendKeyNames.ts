import type { Translate } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import type { HostFacts } from "../platform";
import type { Binding } from "../shortcuts/binding";
import { SEND_KEY_BINDINGS, type ComposerSendKey } from "./composerSetting";

/** `binding` named as the user's keyboard names it: ⌘ on a Mac and Ctrl elsewhere for the primary modifier, then Shift,
 * then Enter. The names of Enter, Ctrl and Shift are the ones the shortcuts settings use. */
function enterBindingName(binding: Binding, t: Translate, host: Pick<HostFacts, "modifier">): string {
  const parts = [
    binding.primary ? (host.modifier === "meta" ? "⌘" : t("settings.shortcuts.key.ctrl")) : undefined,
    binding.shift ? t("settings.shortcuts.key.shift") : undefined,
    t("settings.shortcuts.key.enter"),
  ];
  return parts.filter((part) => part !== undefined).join(" ");
}

/** The key that sends under `sendKey`, named as the user's keyboard names it: Enter, or ⌘ Enter on a Mac and Ctrl Enter
 * elsewhere. */
export function sendKeyName(sendKey: ComposerSendKey, t: Translate, host: Pick<HostFacts, "modifier">): string {
  return enterBindingName(SEND_KEY_BINDINGS[sendKey].send, t, host);
}

/** The key that starts a new line under `sendKey`: Shift Enter where Enter sends, Enter where the other does. */
export function newLineKeyName(sendKey: ComposerSendKey, t: Translate, host: Pick<HostFacts, "modifier">): string {
  return enterBindingName(SEND_KEY_BINDINGS[sendKey].newLine, t, host);
}

/** What the send key's setting says of `sendKey`: which key sends and which starts a new line. The names are isolated
 * (as `isolate` says why), except where the text is matched (`isolated` false), which the marks would break up. */
export function sendKeyDescription(sendKey: ComposerSendKey, t: Translate, host: Pick<HostFacts, "modifier">, isolated = true): string {
  const name = (text: string) => (isolated ? isolate(text) : text);
  return t("settings.composerSendKey.description", { send: name(sendKeyName(sendKey, t, host)), newline: name(newLineKeyName(sendKey, t, host)) });
}
