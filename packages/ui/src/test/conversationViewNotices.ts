import { expect } from "vitest";

import { CATALOGS, type Message } from "../i18n/catalog";
import type { Language } from "../i18n/languages";
import { en } from "../i18n/messages/en";

const firstForm = (message: Message) => (typeof message === "string" ? message : Object.values(message)[0]!);

/** Asserts that a provider's notices call the agent's terminal the conversation view: in English by name, and in every
 * language its module carries without the core catalog's word for a terminal. */
export function expectConversationViewNotices(messages: { en: Record<string, string> } & Record<string, Record<string, string>>, keys: readonly string[]): void {
  for (const [language, catalog] of Object.entries(messages)) {
    const terminal = firstForm(CATALOGS[language as Language]?.["common.terminal"] ?? en["common.terminal"]).toLowerCase();
    for (const key of keys) expect(catalog[key]!.toLowerCase(), `${language} ${key}`).not.toContain(terminal);
  }
  for (const key of keys) expect(messages.en[key], key).toMatch(/conversation view/);
}
