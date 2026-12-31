import { describe, expect, it } from "vitest";

import { codex } from "./codex";
import { providerPresentation } from "./registry";

const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();

// A launch that fell back a tier says what it left out; each is a standing notice the daemon raises, with nothing for
// the user to do, so none carries a remedy.
describe("the Codex notices of a launch that left something out", () => {
  const hooks = "provider.codex.hooks_left_out";
  const setting = "provider.codex.setting_left_out";
  const permissions = "provider.codex.permissions_left_out";

  it("is the registered module of its id", () => {
    expect(providerPresentation("codex")).toBe(codex);
  });

  it("declares each as a daemon code, the two that name a setting taking its key from the daemon, and none with a remedy", () => {
    expect(codex.codes[hooks]).toEqual({ origin: "daemon" });
    expect(codex.codes[setting]).toEqual({ origin: "daemon", codeParams: ["key"] });
    expect(codex.codes[permissions]).toEqual({ origin: "daemon", codeParams: ["key"] });
    for (const key of [hooks, setting, permissions]) {
      expect(Object.keys(codex.messages.en), key).not.toContain(`${key}.remedy`);
    }
  });

  it("words each in every language with the placeholders its code supplies", () => {
    for (const [language, messages] of Object.entries(codex.messages)) {
      expect(placeholders(messages[hooks]), `${language} hooks`).toEqual(["codex"]);
      expect(placeholders(messages[setting]), `${language} setting`).toEqual(["codex", "key"]);
      expect(placeholders(messages[permissions]), `${language} permissions`).toEqual(["codex", "key"]);
    }
  });

  it("uses the Codex placeholder in each missing-program remedy", () => {
    const remedy = "provider.codex.native_program_missing.recovery";
    for (const [language, messages] of Object.entries(codex.messages)) {
      expect(placeholders(messages[remedy]), language).toEqual(["codex"]);
    }
  });
});
