// @vitest-environment jsdom
import { expect, it } from "vitest";


import { isolate } from "../../i18n/isolate";
import { t } from "../../i18n/language";
import { workspaceOf } from "../../fixtures/builders";
import { TEST_PROVIDERS } from "../../test/testProviders";
import type { ExtensionPackage } from "../../protocol";
import { deliveryKey, kindWords, originWords, ruleWords, SESSION_KINDS, sessionKindWords, wordedKind } from "./extensionWords";

it("names a package's kind, and a kind it does not know by its id", () => {
  expect(kindWords(t, "skill")).toBe(t("settings.extensions.kind.skill"));
  expect(kindWords(t, "plugin")).toBe(t("settings.extensions.kind.plugin"));
  expect(kindWords(t, "connector")).toBe(t("settings.extensions.kind.connector"));
  expect(kindWords(t, "bundle" as never)).toBe("bundle");
});

it("takes a package's kind's own wording in a message that names the kind, and a skill's for a kind it does not know", () => {
  const worded = (kind: string) => wordedKind({ kind } as ExtensionPackage);
  expect([worded("skill"), worded("plugin"), worded("connector"), worded("bundle")]).toEqual(["skill", "plugin", "connector", "skill"]);
});

it("names where a package came from: the app, an import, or the marketplace, a gone one and an unknown origin too", () => {
  expect(originWords(t, { origin: "built_in" })).toBe(t("settings.extensions.origin.builtIn"));
  expect(originWords(t, { origin: "import" })).toBe(t("settings.extensions.origin.import"));
  expect(originWords(t, { origin: "marketplace", marketplace_name: "acme" })).toBe(t("settings.extensions.origin.marketplace", { marketplace: "acme" }));
  expect(originWords(t, { origin: "marketplace" })).toBe(t("settings.extensions.origin.marketplaceGone"));
  expect(originWords(t, { origin: "somewhere" as never })).toBe("somewhere");
});

it("offers the session kinds in the order both, workspace, project, each worded", () => {
  expect(SESSION_KINDS).toEqual(["both", "hub", "project"]);
  expect(SESSION_KINDS.map((kinds) => sessionKindWords(t, kinds))).toEqual([t("settings.extensions.rule.sessions.both"), t("settings.extensions.rule.sessions.hub"), t("settings.extensions.rule.sessions.project")]);
});

it("words a rule as its sessions, workspace and agents, naming a workspace that is gone and the agents by label", () => {
  const work = workspaceOf("c-work", "Work");
  const workspaces = new Map([[work.id, work]]);
  expect(ruleWords(t, { session_kinds: "both" }, workspaces, TEST_PROVIDERS)).toBe([t("settings.extensions.rule.sessions.both"), t("settings.extensions.rule.workspace.every"), t("settings.extensions.rule.agents.every")].join(" · "));
  expect(ruleWords(t, { workspace_ids: ["c-work"], session_kinds: "project", agents: [] }, workspaces, TEST_PROVIDERS)).toBe([t("settings.extensions.rule.sessions.project"), isolate("Work"), t("settings.extensions.rule.agents.none")].join(" · "));
  expect(ruleWords(t, { workspace_ids: ["c-deleted"], session_kinds: "hub" }, workspaces, TEST_PROVIDERS)).toBe([t("settings.extensions.rule.sessions.hub"), t("settings.extensions.rule.workspace.gone"), t("settings.extensions.rule.agents.every")].join(" · "));
  const [first, second] = TEST_PROVIDERS;
  const words = ruleWords(t, { session_kinds: "both", agents: [first!.id, second!.id] }, workspaces, TEST_PROVIDERS);
  expect(words.split(" · ")[2]!.split(t("settings.extensions.rule.separator"))).toHaveLength(2);
});

it("words a rule's workspaces as the names of those it lists, with Deleted workspace once however many are gone", () => {
  const work = workspaceOf("c-work", "Work");
  const home = workspaceOf("c-home", "Home");
  const workspaces = new Map([[work.id, work], [home.id, home]]);
  const workspacesPart = (workspace_ids: string[]) => ruleWords(t, { workspace_ids, session_kinds: "both" }, workspaces, TEST_PROVIDERS).split(" · ")[1];
  expect(workspacesPart(["c-work", "c-home"])).toBe([isolate("Work"), isolate("Home")].join(t("settings.extensions.rule.separator")));
  expect(workspacesPart(["c-home", "c-gone-1", "c-work", "c-gone-2"])).toBe([isolate("Home"), isolate("Work"), t("settings.extensions.rule.workspace.gone")].join(t("settings.extensions.rule.separator")));
  expect(workspacesPart(["c-gone-1", "c-gone-2"])).toBe(t("settings.extensions.rule.workspace.gone"));
});

it("names two different workspaces that share a name, both", () => {
  const first = workspaceOf("c-1", "Work");
  const second = workspaceOf("c-2", "Work");
  const workspaces = new Map([[first.id, first], [second.id, second]]);
  expect(ruleWords(t, { workspace_ids: ["c-1", "c-2"], session_kinds: "both" }, workspaces, TEST_PROVIDERS).split(" · ")[1]).toBe([isolate("Work"), isolate("Work")].join(t("settings.extensions.rule.separator")));
});

it("words how an agent takes a kind of content, reading one this build does not know as not supported", () => {
  expect([deliveryKey("native"), deliveryKey("fallback"), deliveryKey("unsupported"), deliveryKey("later")]).toEqual([
    "settings.extensions.support.native",
    "settings.extensions.support.fallback",
    "settings.extensions.support.unsupported",
    "settings.extensions.support.unsupported",
  ]);
});
