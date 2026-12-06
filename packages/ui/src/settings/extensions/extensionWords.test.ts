// @vitest-environment jsdom
import { expect, it } from "vitest";

import { t } from "../../i18n/language";
import { consoleOf } from "../../fixtures/builders";
import { TEST_PROVIDERS } from "../../test/testProviders";
import type { ExtensionPackage } from "../../protocol";
import { deliveryKey, kindWords, originWords, ruleWords, SESSION_KINDS, sessionKindWords, wordedKind } from "./extensionWords";

it("names a package's kind, and a kind it does not know by its id", () => {
  expect(kindWords(t, "skill")).toBe("Skill");
  expect(kindWords(t, "plugin")).toBe("Plugin");
  expect(kindWords(t, "connector")).toBe("Connector");
  expect(kindWords(t, "bundle" as never)).toBe("bundle");
});

it("takes a package's kind's own wording in a message that names the kind, and a skill's for a kind it does not know", () => {
  const worded = (kind: string) => wordedKind({ kind } as ExtensionPackage);
  expect([worded("skill"), worded("plugin"), worded("connector"), worded("bundle")]).toEqual(["skill", "plugin", "connector", "skill"]);
});

it("names where a package came from: the app, an import, or the marketplace, a gone one and an unknown origin too", () => {
  expect(originWords(t, { origin: "built_in" })).toBe("Built in");
  expect(originWords(t, { origin: "import" })).toBe("Imported");
  expect(originWords(t, { origin: "marketplace", marketplace_name: "acme" })).toBe("From acme");
  expect(originWords(t, { origin: "marketplace" })).toBe("From a removed marketplace");
  expect(originWords(t, { origin: "somewhere" as never })).toBe("somewhere");
});

it("offers the session kinds in the order both, console, project, each worded", () => {
  expect(SESSION_KINDS).toEqual(["both", "console", "project"]);
  expect(SESSION_KINDS.map((kinds) => sessionKindWords(t, kinds))).toEqual(["Console and project sessions", "Console sessions", "Project sessions"]);
});

it("words a rule as its sessions, console and agents, naming a console that is gone and the agents by label", () => {
  const work = consoleOf("c-work", "Work");
  const consoles = new Map([[work.id, work]]);
  expect(ruleWords(t, { session_kinds: "both" }, consoles, TEST_PROVIDERS)).toBe("Console and project sessions · Every console · Every agent");
  expect(ruleWords(t, { console_id: "c-work", session_kinds: "project", agents: [] }, consoles, TEST_PROVIDERS)).toBe("Project sessions · Work · No agent");
  expect(ruleWords(t, { console_id: "c-deleted", session_kinds: "console" }, consoles, TEST_PROVIDERS)).toBe("Console sessions · Deleted console · Every agent");
  const [first, second] = TEST_PROVIDERS;
  const words = ruleWords(t, { session_kinds: "both", agents: [first!.id, second!.id] }, consoles, TEST_PROVIDERS);
  expect(words.split(" · ")[2]!.split(", ")).toHaveLength(2);
});

it("words how an agent takes a kind of content, reading one this build does not know as not supported", () => {
  expect([deliveryKey("native"), deliveryKey("fallback"), deliveryKey("unsupported"), deliveryKey("later")]).toEqual([
    "settings.extensions.support.native",
    "settings.extensions.support.fallback",
    "settings.extensions.support.unsupported",
    "settings.extensions.support.unsupported",
  ]);
});
