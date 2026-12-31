import { describe, expect, it } from "vitest";

import { grok } from "./grok";
import { providerPresentation } from "./registry";

const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();

describe("the Grok Build presentation module's degraded-launch wording", () => {
  const leader = "provider.grok.leader_not_overridden";
  const sandbox = "provider.grok.sandbox_unsupported";

  it("is the registered module of its id", () => {
    expect(providerPresentation("grok")).toBe(grok);
  });

  it("declares the leader-mode notice as a daemon code with the agent's name, and no remedy of its own", () => {
    expect(grok.codes[leader]).toMatchObject({ origin: "daemon" });
    expect(Object.keys(grok.messages.en)).not.toContain(`${leader}.remedy`);
    for (const [language, messages] of Object.entries(grok.messages)) {
      expect(placeholders(messages[leader]), language).toEqual(["agent"]);
    }
  });

  it("declares the sandbox notice parameters in every language", () => {
    for (const [language, messages] of Object.entries(grok.messages)) {
      expect(placeholders(messages[sandbox]), language).toEqual(["agent", "profile", "source"]);
    }
  });
});
