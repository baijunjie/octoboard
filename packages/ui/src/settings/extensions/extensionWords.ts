// How the Skills and plugins section words a package, its rules and an agent's support, from what the daemon sends.
import { providerLabel } from "../../agents/providers";
import type { PlainMessageKey, Translate } from "../../i18n/catalog";
import { isolate } from "../../i18n/isolate";
import type { Workspace, ExtensionDelivery, ExtensionPackage, ExtensionRule, ExtensionSessionKinds, ProviderInfo } from "../../protocol";

/** Which kind's wording a package takes in a message that names its kind (a deletion, a failed switch); a kind this build
 * does not know is worded as a skill's. */
export function wordedKind(pkg: ExtensionPackage): "skill" | "plugin" | "connector" {
  return pkg.kind === "plugin" ? "plugin" : pkg.kind === "connector" ? "connector" : "skill";
}

/** The words of a package's kind; a kind this build does not know is named by its id. */
export function kindWords(t: Translate, kind: ExtensionPackage["kind"]): string {
  if (kind === "skill") return t("settings.extensions.kind.skill");
  if (kind === "plugin") return t("settings.extensions.kind.plugin");
  if (kind === "connector") return t("settings.extensions.kind.connector");
  return kind;
}

/** The words of where a package came from: shipped with the app, imported, or the marketplace it was installed from.
 * An origin this build does not know is named by its id. */
export function originWords(t: Translate, pkg: Pick<ExtensionPackage, "origin" | "marketplace_name">): string {
  if (pkg.origin === "built_in") return t("settings.extensions.origin.builtIn");
  if (pkg.origin === "import") return t("settings.extensions.origin.import");
  if (pkg.origin === "marketplace") return pkg.marketplace_name ? t("settings.extensions.origin.marketplace", { marketplace: pkg.marketplace_name }) : t("settings.extensions.origin.marketplaceGone");
  return pkg.origin;
}

/** The session kinds a rule matches, as the rules editor offers them, in its order. */
export const SESSION_KINDS: readonly ExtensionSessionKinds[] = ["both", "hub", "project"];

/** The words of the sessions a rule matches. */
export function sessionKindWords(t: Translate, kinds: ExtensionRule["session_kinds"]): string {
  if (kinds === "hub") return t("settings.extensions.rule.sessions.hub");
  if (kinds === "project") return t("settings.extensions.rule.sessions.project");
  return t("settings.extensions.rule.sessions.both");
}

/** One rule in a line: the sessions, the workspaces and the agents it matches, as a run joined by `·`. Workspaces the window
 * does not hold any more are named once as gone; an agent by its provider's label. Each workspace name is isolated, so that
 * names in another direction than the language keep the separators between them where they belong. */
export function ruleWords(t: Translate, rule: ExtensionRule, workspaces: ReadonlyMap<string, Workspace>, providers: readonly ProviderInfo[]): string {
  const separator = t("settings.extensions.rule.separator");
  const workspaces_ = rule.workspace_ids === undefined
    ? t("settings.extensions.rule.workspace.every")
    : [
      ...rule.workspace_ids.flatMap((id) => { const name = workspaces.get(id)?.name; return name === undefined ? [] : [isolate(name)]; }),
      ...(rule.workspace_ids.some((id) => !workspaces.has(id)) ? [t("settings.extensions.rule.workspace.gone")] : []),
    ].join(separator);
  const agents = rule.agents === undefined
    ? t("settings.extensions.rule.agents.every")
    : rule.agents.length === 0
      ? t("settings.extensions.rule.agents.none")
      : rule.agents.map((agent) => providerLabel(t, providers, agent)).join(separator);
  return [sessionKindWords(t, rule.session_kinds), workspaces_, agents].join(" · ");
}

/** The message key of how an agent takes one kind of content; a delivery this build does not know reads as unsupported. */
export function deliveryKey(delivery: ExtensionDelivery | (string & {})): PlainMessageKey {
  if (delivery === "native") return "settings.extensions.support.native";
  if (delivery === "fallback") return "settings.extensions.support.fallback";
  return "settings.extensions.support.unsupported";
}
