import { FolderInput, History, Package, Pencil, RefreshCw, SearchX, Store, Trash2 } from "lucide-react";
import React, { useId } from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { raiseError } from "../../components/alerts/raiseError";
import { PaneFailure } from "../../components/alerts/PaneFailure";
import type { ActionMenuEntry } from "../../components/menus/menuEntries";
import { ActionMenu } from "../../components/menus/ActionMenu";
import { useListMotion } from "../../components/motion/useListMotion";
import { EmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { StatusBadge } from "../../components/status/StatusBadge";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { errorPresentation } from "../../errors/errorPresentation";
import type { PlainMessageKey, Translate } from "../../i18n/catalog";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import type { ExtensionPackage, ExtensionRule, ExtensionSkill } from "../../protocol";
import { Spinner } from "../../primitives";
import { useDaemon } from "../../store";
import { updatable } from "./extensionModel";
import { originWords } from "./extensionWords";
import { SettingSwitch } from "../SettingRow";
import { ListGroup } from "./ListGroup";
import { DisabledBadge, ExtensionRow, PackageDetails, PackageSwitch, textMatches } from "./packageRow";
import type { ExtensionLibrary } from "./useExtensionLibrary";

/** What an installed package's dialogs and delete are opened for. */
export type PackageDialog = "rules" | "files" | "versions" | "delete";

/** What the installed lists do with a package, handed down by the section that holds its dialogs. */
export interface PackageActions {
  /** The ids of the packages being updated now. */
  updating: ReadonlySet<string>;
  /** Checks the package's marketplace and installs what it offers (the menu's Update). */
  onUpdate: (pkg: ExtensionPackage) => void;
  /** `skill` names the skill of a plugin whose files alone the files dialog lists. */
  onOpen: (kind: PackageDialog, pkg: ExtensionPackage, skill?: ExtensionSkill) => void;
  /** The empty list's ways forward: import something, or look at what the marketplaces offer. */
  onImport: () => void;
  onMarketplace: () => void;
}

/** The groups the installed lists are divided into, by where their packages came from, in the order shown. */
const ORIGIN_GROUPS: readonly { id: ExtensionPackage["origin"]; title: PlainMessageKey }[] = [
  { id: "built_in", title: "settings.extensions.origin.builtIn" },
  { id: "import", title: "settings.extensions.origin.import" },
  { id: "marketplace", title: "settings.extensions.group.marketplace" },
];

/** One skill of the library: a skill package, or a skill a plugin holds, which is read only and acted on through its
 * plugin. */
interface SkillEntry {
  key: string;
  name: string;
  dir: string;
  description: string | undefined;
  pkg: ExtensionPackage;
}

function skillEntries(packages: readonly ExtensionPackage[]): SkillEntry[] {
  return packages.flatMap((pkg) => pkg.skills.map((skill) => ({ key: `${pkg.id}:${skill.dir}`, name: skill.name, dir: skill.dir, description: skill.description, pkg })));
}

/** The installed skills or plugins, grouped by where they came from with a count beside each heading (an empty group is
 * left out), those that match `query` by name or description. A skill a plugin holds carries only what belongs to the
 * skill: a badge naming the plugin, a Disabled badge while the skill or its plugin is off, where it came from and its
 * description, and a switch of its own that turns that skill on or off (unavailable, with the reason, while the plugin
 * is off); it has no menu, no version, and no rules or automatic updates, which are the plugin's. A skill package and a
 * plugin take the full menu (rules, Update for one a marketplace still added keeps up to date, versions, Delete but for a
 * built-in one) and a switch that turns them on or off, a package turned off showing a Disabled badge, and one being updated a small spinner after its badges;
 * pressing a row opens its files (a plugin's skill: that skill's alone). Each row says where it came from and
 * its description in one line (each clipped on its own), the version in a badge after the name, and under it what its
 * automatic updates and rules say; a package with no rules says it reaches no session. With nothing installed the list
 * offers Import and Marketplace; a search matching nothing says so, silently on screen and announced. A listing still loading, or that failed before anything was held, is the state of the whole list. */
export function InstalledExtensions({ kind, query, library, actions }: {
  kind: "skills" | "plugins";
  query: string;
  library: ExtensionLibrary;
  actions: PackageActions;
}): React.ReactElement {
  const t = useT();
  const listRef = useListMotion<HTMLDivElement>();
  const { packages, rules } = library;
  if (packages.status === "loading") return <div className="py-4"><LoadingState label={t("settings.extensions.packages.loading")} /></div>;
  if (packages.status === "failed") {
    return (
      <div className="py-4">
        <PaneFailure title={t("settings.extensions.packages.loadFailed")} message={errorPresentation(packages.failure)} announce pending={packages.retrying} onRetry={packages.retry} />
      </div>
    );
  }
  const plugins = kind === "plugins";
  const rows: { origin: ExtensionPackage["origin"]; row: React.ReactElement }[] = plugins
    ? packages.items
      .filter((pkg) => pkg.kind === "plugin" && textMatches(query, pkg.name, pkg.description))
      .map((pkg) => ({ origin: pkg.origin, row: <PackageRow key={pkg.id} pkg={pkg} rules={rules.get(pkg.id)} actions={actions} /> }))
    : skillEntries(packages.items)
      .filter((entry) => textMatches(query, entry.name, entry.description))
      .map((entry) => ({ origin: entry.pkg.origin, row: <SkillRow key={entry.key} entry={entry} rules={rules.get(entry.pkg.id)} actions={actions} /> }));
  const noMatch = rows.length === 0 && query.trim() !== "" ? t("settings.extensions.search.none") : undefined;
  if (rows.length === 0) {
    return (
      <div className="py-4">
        <StatusAnnouncer text={noMatch} />
        {noMatch !== undefined
          ? <EmptyPanel compact silent icon={SearchX} message={noMatch} />
          : (
            <EmptyPanel
              icon={Package}
              message={t(plugins ? "settings.extensions.plugins.empty" : "settings.extensions.skills.empty")}
              description={t("settings.extensions.packages.emptyDescription")}
              action={{ label: t("settings.extensions.import.submit"), icon: FolderInput, onPress: actions.onImport }}
              secondaryAction={{ label: t("settings.extensions.tab.marketplace"), icon: Store, onPress: actions.onMarketplace }}
            />
          )}
      </div>
    );
  }
  // A package whose origin this build does not know is listed with the marketplaces'.
  return (
    <div ref={listRef} className="relative">
      {ORIGIN_GROUPS.map((group) => {
        const held = rows.filter(({ origin }) => (origin === "built_in" || origin === "import" ? origin : "marketplace") === group.id);
        return held.length > 0 && (
          <ListGroup key={group.id} motionKey={`group:${group.id}`} title={t(group.title)} count={held.length}>
            {held.map(({ row }) => row)}
          </ListGroup>
        );
      })}
    </div>
  );
}

/** The menu of a package: its rules, Update where a marketplace still added keeps it up to date (disabled while it
 * runs), its versions unless it was imported (an import has the one version it was imported with), and Delete unless it
 * is built in (its files are the row's own press). */
function packageMenu(t: Translate, pkg: ExtensionPackage, actions: PackageActions): ActionMenuEntry[] {
  const { onOpen } = actions;
  return [
    { label: t("settings.extensions.rules.button"), icon: Pencil, onClick: () => onOpen("rules", pkg) },
    ...(updatable(pkg) ? [{ label: t("settings.extensions.update.button"), icon: RefreshCw, disabled: actions.updating.has(pkg.id), onClick: () => actions.onUpdate(pkg) }] : []),
    ...(pkg.origin !== "import" ? [{ label: t("settings.extensions.versions.open"), icon: History, onClick: () => onOpen("versions", pkg) }] : []),
    ...(pkg.origin !== "built_in" ? ["separator" as const, { label: t("common.delete"), icon: Trash2, destructive: true, onClick: () => onOpen("delete", pkg) }] : []),
  ];
}

/** The switch that turns one skill of a plugin on or off, at the end of its row. While the plugin is off the skill is
 * not given whatever its own switch says, so the switch shows off, cannot be changed and says why (the skill's own state is
 * kept and shows again once the plugin is on). A failure is the error alert. */
function SkillSwitch({ pkg, skill }: { pkg: ExtensionPackage; skill: string }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  return (
    <SettingSwitch
      label={t("settings.extensions.enabled.label", { name: isolate(skill) })}
      isSelected={pkg.enabled && !(pkg.disabled_skills ?? []).includes(skill)}
      unavailable={pkg.enabled ? "" : t("settings.extensions.skill.pluginOff", { plugin: isolate(pkg.name) })}
      onChange={(enabled) =>
        request({ type: "set_extension_enabled", extension: pkg.id, skill, enabled }).catch((error: unknown) => {
          raiseError(error, { title: t("settings.extensions.enabled.failedTitle.skill") });
        })}
    />
  );
}

/** The switch that turns one MCP server of a plugin on or off, beside its name in the plugin's row: as a skill's switch,
 * it shows off, cannot be changed and says why while the plugin is off. A failure is the error alert. */
function ServerSwitch({ pkg, server }: { pkg: ExtensionPackage; server: string }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  return (
    <SettingSwitch
      label={t("settings.extensions.server.enabledLabel", { name: isolate(server) })}
      isSelected={pkg.enabled && !(pkg.disabled_servers ?? []).includes(server)}
      unavailable={pkg.enabled ? "" : t("settings.extensions.server.pluginOff", { plugin: isolate(pkg.name) })}
      onChange={(enabled) =>
        request({ type: "set_extension_enabled", extension: pkg.id, server, enabled }).catch((error: unknown) => {
          raiseError(error, { title: t("settings.extensions.enabled.failedTitle.pluginServer") });
        })}
    />
  );
}

/** The MCP servers a plugin declares, as lines of its row's grid under its details: a label, then a list with each server's
 * name and its own switch, in the controls' column, so the switches line up with the row's switch, set apart from it by the
 * label's line and each server on a line of its own. Above the row's press area so the switches stay controls of their own.
 * Nothing for a plugin that declares none. */
function PluginServers({ pkg }: { pkg: ExtensionPackage }): React.ReactElement | null {
  const t = useT();
  const labelId = useId();
  const servers = pkg.servers ?? [];
  if (servers.length === 0) return null;
  return (
    <>
      <span id={labelId} className="relative z-10 col-span-2 mt-3 text-sm text-app-muted">{t("settings.extensions.plugin.servers")}</span>
      <span role="list" aria-labelledby={labelId} className="relative z-10 col-span-2 mt-1 grid grid-cols-subgrid gap-y-1 text-sm text-app-muted">
        {servers.map((server) => (
          <span role="listitem" key={server} className="col-span-2 grid min-h-6 grid-cols-subgrid items-center">
            <span className="flex min-w-0"><FadeOverflow as="span" dir="ltr" className="min-w-0" titleWhenClipped={server}>{server}</FadeOverflow></span>
            <span className="flex justify-end gap-1">
              <ServerSwitch pkg={pkg} server={server} />
              <span aria-hidden="true" className="row-icon-control shrink-0" />
            </span>
          </span>
        ))}
      </span>
    </>
  );
}

/** What a package carries after its name while it is being updated: a small spinner, named for assistive technology. */
function UpdatingSpinner(): React.ReactElement {
  const t = useT();
  return <Spinner size="compact" label={t("settings.extensions.update.running")} />;
}

/** A skill package or a skill of a plugin. The latter's files are read only and it carries only what is the skill's: it
 * names its plugin in a badge, its switch turns that skill alone on or off and its press opens that skill's files; its
 * rules, automatic updates and menu are the plugin's, on the plugin's row. */
function SkillRow({ entry, rules, actions }: { entry: SkillEntry; rules: readonly ExtensionRule[] | undefined; actions: PackageActions }): React.ReactElement {
  const t = useT();
  const { pkg } = entry;
  const inPlugin = pkg.kind === "plugin";
  const name = isolate(entry.name);
  return (
    <ExtensionRow
      rowKey={entry.key}
      name={entry.name}
      badges={
        <>
          {!inPlugin && pkg.version !== undefined && <StatusBadge dir="ltr">{pkg.version}</StatusBadge>}
          {!inPlugin && actions.updating.has(pkg.id) && <UpdatingSpinner />}
          {inPlugin && <StatusBadge dir="auto">{t("settings.extensions.skill.pluginBadge", { plugin: isolate(pkg.name) })}</StatusBadge>}
          {(!pkg.enabled || (inPlugin && (pkg.disabled_skills ?? []).includes(entry.name))) && <DisabledBadge />}
        </>
      }
      source={originWords(t, pkg)}
      description={entry.description}
      details={inPlugin ? undefined : <PackageDetails pkg={pkg} rules={rules} />}
      menu={inPlugin ? undefined : <ActionMenu label={t("settings.extensions.actions", { name })} items={packageMenu(t, pkg, actions)} />}
      onOpen={() => actions.onOpen("files", pkg, inPlugin ? { name: entry.name, dir: entry.dir } : undefined)}
    >
      {inPlugin ? <SkillSwitch pkg={pkg} skill={entry.name} /> : <PackageSwitch pkg={pkg} />}
    </ExtensionRow>
  );
}

/** A plugin package, with the number of skills it holds and, under its details, the MCP servers it declares with their
 * switches. */
function PackageRow({ pkg, rules, actions }: { pkg: ExtensionPackage; rules: readonly ExtensionRule[] | undefined; actions: PackageActions }): React.ReactElement {
  const t = useT();
  const name = isolate(pkg.name);
  return (
    <ExtensionRow
      rowKey={pkg.id}
      name={pkg.name}
      badges={
        <>
          {pkg.version !== undefined && <StatusBadge dir="ltr">{pkg.version}</StatusBadge>}
          <StatusBadge>{t("settings.extensions.plugin.skills", { count: pkg.skills.length })}</StatusBadge>
          {actions.updating.has(pkg.id) && <UpdatingSpinner />}
          {!pkg.enabled && <DisabledBadge />}
        </>
      }
      source={originWords(t, pkg)}
      description={pkg.description}
      details={<PackageDetails pkg={pkg} rules={rules} />}
      extra={<PluginServers pkg={pkg} />}
      menu={<ActionMenu label={t("settings.extensions.actions", { name })} items={packageMenu(t, pkg, actions)} />}
      onOpen={() => actions.onOpen("files", pkg)}
    >
      <PackageSwitch pkg={pkg} />
    </ExtensionRow>
  );
}
