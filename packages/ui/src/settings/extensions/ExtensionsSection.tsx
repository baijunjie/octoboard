import { FileJson, FolderInput, Plus, RefreshCw, SquarePlus, Store, Table2 } from "lucide-react";
import React, { useRef, useState } from "react";

import { IconAction } from "../../components/controls/IconAction";
import { useMinimumSpin } from "../../components/controls/useMinimumSpin";
import { FieldClearButton } from "../../components/controls/FieldClearButton";
import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { ActionMenu } from "../../components/menus/ActionMenu";
import type { ActionMenuItem } from "../../components/menus/menuEntries";
import { TextTabStrip } from "../../components/tabs/TextTabStrip";
import { InlineReference } from "../../i18n/InlineReference";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import type { ExtensionPackage, ExtensionSkill } from "../../protocol";
import { SearchField, Tabs } from "../../primitives";
import { useDaemon } from "../../store";
import { SettingsLead } from "../SettingsLead";
import { SettingsSearchBlock } from "../settingsSearchFilter";
import { SettingsTabPanel } from "../SettingsTabPanel";
import { useSectionRefocus } from "../useSectionRefocus";
import { AddMarketplaceDialog } from "./AddMarketplaceDialog";
import { AgentSupportDialog } from "./AgentSupportDialog";
import { useRetestUnconnected } from "./connectionTests";
import { ConnectorEditorDialog } from "./ConnectorEditorDialog";
import { ExtensionFilesDialog } from "./ExtensionFilesDialog";
import { ExtensionRulesDialog } from "./ExtensionRulesDialog";
import { ExtensionVersionsDialog } from "./ExtensionVersionsDialog";
import { ImportExtensionDialog } from "./ImportExtensionDialog";
import { ImportMcpJsonDialog } from "./ImportMcpJsonDialog";
import { InstalledConnectors } from "./InstalledConnectors";
import { InstalledExtensions, type PackageDialog } from "./InstalledExtensions";
import { MarketplaceExtensions } from "./MarketplaceExtensions";
import { MarketplaceCatalogueDialog } from "./MarketplaceCatalogueDialog";
import { PluginServerEditorDialog } from "./PluginServerEditorDialog";
import { wordedKind } from "./extensionWords";
import { useExtensionLibrary } from "./useExtensionLibrary";
import { useExtensionUpdates } from "./useExtensionUpdates";
import { useMarketplaceRefresh } from "./useMarketplaceRefresh";

/** What the section has open over it: one dialog at a time, about one package (by id, so it follows the library as it
 * changes and closes when its subject goes). */
type Open =
  | { kind: "import" | "support" | "new-connector" | "import-json" }
  | { kind: "add-marketplace"; source?: string }
  | { kind: "edit-connector"; extension: string }
  | { kind: "configure-server"; extension: string; server: string }
  | { kind: "marketplace-plugins" | "remove-marketplace"; marketplace: string }
  | { kind: PackageDialog; extension: string; skill?: ExtensionSkill };

type Tab = "connectors" | "skills" | "plugins" | "marketplace";

/** The tab a package is listed on. */
const tabOf = (pkg: ExtensionPackage): Tab => (pkg.kind === "plugin" ? "plugins" : pkg.kind === "connector" ? "connectors" : "skills");

/**
 * The Extensions section: the skills, plugins and connectors of the extension library, and the plugin
 * marketplaces they are installed from.
 *
 * - One underline tab strip, Connectors (where the section opens), Skills, Plugins and Marketplace, across the row with its actions at its end:
 *   the support by agent table (what each agent takes of skills, MCP servers and whole plugins), on the Skills and
 *   Plugins tabs Update all (checks every package whose marketplace is still added and installs what is newer; its icon
 *   turns for at least `MIN_SPIN_MS`), on the Marketplace tab Refresh all marketplaces (an icon button that reads every
 *   catalogue again and turns every row's Refresh with it), and Add, which offers what adds to the tab shown: on Connectors
 *   a menu to create a connector or import connectors from MCP JSON, on Skills and Plugins a button that imports a folder
 *   or zip archive, on Marketplace one that adds a marketplace. Under it a search over the list of the tab shown,
 *   by name and description (and a connector's target). Update all says what it did
 *   as a notice (each failure is its own alert). Update is always a check and an
 *   install in one; nothing here only checks.
 * - Skills and Plugins: what is installed, grouped by where it came from (`InstalledExtensions`).
 * - Connectors: the connectors (`InstalledConnectors`), each edited in `ConnectorEditorDialog`, given rules and deleted
 *   as any package is; `ImportMcpJsonDialog` creates several from MCP JSON. Beside them, From plugins, the MCP servers of
 *   the installed plugins, each configured in `PluginServerEditorDialog`.
 *   Opening the section tests again every enabled server whose latest test did not connect (`useRetestUnconnected`).
 * - Marketplace: the added marketplaces, to refresh or remove, each opening a dialog of all the plugins it offers, to
 *   install (`MarketplaceExtensions`, `MarketplaceCatalogueDialog`).
 *
 * A package imported, created or installed is given the default rule by the daemon, so it reaches every session at once,
 * and a notice says so. An import or a creation closes its dialog and the section shows the tab of what it added; an
 * install leaves the marketplace's plugins dialog open, with the section on the tab it was on. The lead
 * says that a change reaches new and restarted sessions only.
 */
export function ExtensionsSection(): React.ReactElement {
  const t = useT();
  const { request, showNotice } = useDaemon();
  const library = useExtensionLibrary();
  const { packages, marketplaces, catalogues } = library;
  useRetestUnconnected(packages);
  const [tab, setTab] = useState<Tab>("connectors");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Open>();
  useSectionRefocus([packages.items.length, marketplaces.items.length]);

  const close = () => setOpen(undefined);
  const openedMarketplace = open && "marketplace" in open ? marketplaces.items.find((held) => held.id === open.marketplace) : undefined;
  const openedPackage = open && "extension" in open ? packages.items.find((pkg) => pkg.id === open.extension) : undefined;
  const openedServer = open?.kind === "configure-server" ? openedPackage?.plugin_servers?.find((held) => held.name === open.server) : undefined;
  // An import or a creation closes its dialog and turns to the tab of what it added.
  const added = (how: "imported" | "created") => (pkg: ExtensionPackage) => {
    setTab(tabOf(pkg));
    close();
    showNotice(t(`settings.extensions.${how}`, { name: isolate(pkg.name) }));
  };
  // The skills ticked from a source are imported together: the section turns to the Skills tab, and one notice counts them.
  const importedAll = (imported: ExtensionPackage[]) => {
    if (imported.length === 1) return added("imported")(imported[0]);
    setTab("skills");
    close();
    showNotice(t("settings.extensions.importedMany", { count: imported.length }));
  };
  // A plugin installed from a marketplace's catalogue leaves the catalogue open, its row now marked Installed, so that
  // more of its plugins can be installed, and the section stays on the tab it was on.
  const onInstalled = (pkg: ExtensionPackage) => showNotice(t("settings.extensions.installed", { name: isolate(pkg.name) }));

  const { updatePackage, updateAll: runUpdateAll } = useExtensionUpdates(packages.items);
  const [updating, setUpdating] = useState<ReadonlySet<string>>(new Set());
  // The packages being updated as of now, which a press reads whatever render it was made in.
  const running = useRef(new Set<string>());
  // Marks a package as updating until the returned function is called; `undefined` where it already is, so one update of
  // a package runs at a time, whichever of the Versions dialog and Update all asks.
  const hold = (id: string) => {
    if (running.current.has(id)) return undefined;
    running.current.add(id);
    setUpdating(new Set(running.current));
    return () => {
      running.current.delete(id);
      setUpdating(new Set(running.current));
    };
  };
  const updateNow = (pkg: ExtensionPackage) => {
    const release = hold(pkg.id);
    return release === undefined ? Promise.resolve() : updatePackage(pkg).then(release);
  };
  // Update all: its icon turns while it works, and what it did is a notice, as a package's own Update says.
  const { spinning: updatingAll, spin } = useMinimumSpin();
  // A press while it runs is ignored: each one would check and install everything again.
  const updateAll = () => {
    if (updatingAll) return;
    spin(
      runUpdateAll(hold).then((done) => {
        if (done === undefined || (done.updated === 0 && done.failed > 0)) return;
        showNotice(done.updated > 0 ? t("settings.extensions.updates.done", { count: done.updated }) : t("settings.extensions.updates.none"));
      }),
    );
  };
  // The marketplaces' toolbar Refresh reads every catalogue again, and keeps every row's icon turning for as long as it takes.
  const refreshMarketplace = useMarketplaceRefresh();
  const { spinning: refreshingAll, spin: spinAll } = useMinimumSpin();
  const refreshAll = () => spinAll(Promise.all(marketplaces.items.map(refreshMarketplace)));

  // The strip's Add offers only what adds to the tab shown: a menu where that is more than one thing, otherwise a button
  // that does the one thing and is named by it.
  const addEntries: ActionMenuItem[] =
    tab === "connectors"
      ? [
        { label: t("settings.extensions.connector.newTitle"), icon: SquarePlus, onClick: () => setOpen({ kind: "new-connector" }) },
        { label: t("settings.extensions.mcpJson.title"), icon: FileJson, onClick: () => setOpen({ kind: "import-json" }) },
      ]
      : tab === "marketplace"
        ? [{ label: t("settings.extensions.marketplace.add.title"), icon: Store, onClick: () => setOpen({ kind: "add-marketplace" }) }]
        : [{ label: t("settings.extensions.add.import"), icon: FolderInput, onClick: () => setOpen({ kind: "import" }) }];
  const installed = (kind: "skills" | "plugins") => (
    <InstalledExtensions
      kind={kind}
      query={query}
      library={library}
      actions={{ updating, onOpen: (dialog, pkg, skill) => setOpen({ kind: dialog, extension: pkg.id, skill }), onImport: () => setOpen({ kind: "import" }), onMarketplace: () => setTab("marketplace") }}
    />
  );

  return (
    <>
      <SettingsLead>{t("settings.extensions.lead")}</SettingsLead>
      <SettingsSearchBlock id="extensions.library">
        <Tabs
          variant="underline"
          selectedKey={tab}
          onSelectionChange={(key) => setTab(key as Tab)}
          className="gap-0"
        >
          <TextTabStrip
            underline="hairline"
            label={t("settings.section.extensions")}
            tabs={[
              { id: "connectors", label: t("settings.extensions.tab.connectors") },
              { id: "skills", label: t("settings.extensions.tab.skills") },
              { id: "plugins", label: t("settings.extensions.tab.plugins") },
              { id: "marketplace", label: t("settings.extensions.tab.marketplace") },
            ]}
            trailingWidth="calc(3 * var(--row-control-size) + 0.5rem)"
            trailing={
              <div className="flex items-center gap-1">
                <IconAction label={t("settings.extensions.group.support")} icon={Table2} onPress={() => setOpen({ kind: "support" })} />
                {tab === "marketplace" && <IconAction label={t("settings.extensions.marketplace.refreshAll")} icon={RefreshCw} spinning={refreshingAll} onPress={refreshAll} />}
                {(tab === "skills" || tab === "plugins") && <IconAction label={t("settings.extensions.updates.all")} icon={RefreshCw} spinning={updatingAll} onPress={updateAll} />}
                {addEntries.length === 1 ? (
                  <IconAction label={addEntries[0].label} icon={Plus} onPress={addEntries[0].onClick} />
                ) : (
                  <ActionMenu label={t("settings.extensions.add.label")} tooltip={t("settings.extensions.add.label")} trigger={<Plus className="size-4" />} items={addEntries} placement="bottom end" />
                )}
              </div>
            }
          />
          <div className="pt-4">
            <SearchField label={t(tab === "marketplace" ? "settings.extensions.search.marketplaceLabel" : tab === "connectors" ? "settings.extensions.search.connectorsLabel" : "settings.extensions.search.label")} placeholder={t("common.search")} value={query} onChange={setQuery} clearButton={<FieldClearButton />} variant="secondary" />
          </div>
          <SettingsTabPanel id="skills">{installed("skills")}</SettingsTabPanel>
          <SettingsTabPanel id="plugins">{installed("plugins")}</SettingsTabPanel>
          <SettingsTabPanel id="connectors">
            <InstalledConnectors
              query={query}
              library={library}
              actions={{
                onEdit: (connector) => setOpen({ kind: "edit-connector", extension: connector.id }),
                onRules: (connector) => setOpen({ kind: "rules", extension: connector.id }),
                onConfigure: (plugin, server) => setOpen({ kind: "configure-server", extension: plugin.id, server: server.name }),
                onDelete: (connector) => setOpen({ kind: "delete", extension: connector.id }),
                onNew: () => setOpen({ kind: "new-connector" }),
                onImportJson: () => setOpen({ kind: "import-json" }),
              }}
            />
          </SettingsTabPanel>
          <SettingsTabPanel id="marketplace">
            <MarketplaceExtensions query={query} library={library} actions={{ onOpen: (marketplace) => setOpen({ kind: "marketplace-plugins", marketplace: marketplace.id }), onRemove: (marketplace) => setOpen({ kind: "remove-marketplace", marketplace: marketplace.id }), onAddMarketplace: () => setOpen({ kind: "add-marketplace" }), onRefresh: refreshMarketplace, refreshingAll }} />
          </SettingsTabPanel>
        </Tabs>
      </SettingsSearchBlock>

      {open?.kind === "import" && <ImportExtensionDialog onImported={importedAll} onAddMarketplace={(source) => setOpen({ kind: "add-marketplace", source })} onClose={close} />}
      {open?.kind === "new-connector" && <ConnectorEditorDialog subject={{ kind: "new" }} onSaved={(created) => created && added("created")(created)} onClose={close} />}
      {open?.kind === "edit-connector" && openedPackage && <ConnectorEditorDialog subject={{ kind: "edit", connector: openedPackage }} onSaved={close} onClose={close} />}
      {open?.kind === "configure-server" && openedPackage && openedServer && <PluginServerEditorDialog plugin={openedPackage} server={openedServer} onSaved={close} onClose={close} />}
      {open?.kind === "import-json" && (
        <ImportMcpJsonDialog
          onCreated={(count) => {
            close();
            showNotice(t("settings.extensions.mcpJson.created", { count }));
          }}
          onClose={close}
        />
      )}
      {open?.kind === "add-marketplace" && <AddMarketplaceDialog initialSource={open.source} onAdded={close} onClose={close} />}
      {open?.kind === "marketplace-plugins" && openedMarketplace && <MarketplaceCatalogueDialog marketplace={openedMarketplace} catalogue={catalogues.of(openedMarketplace)} packages={packages.items} onInstalled={onInstalled} onClose={close} />}
      {open?.kind === "remove-marketplace" && openedMarketplace && (
        <ConfirmDialog
          title={t("settings.extensions.marketplace.remove.title")}
          errorTitle={t("settings.extensions.marketplace.remove.failedTitle")}
          subject={<Message id="settings.extensions.marketplace.remove.subject" params={{ marketplace: <InlineReference dir="auto" wrap>{openedMarketplace.name}</InlineReference> }} />}
          message={t("settings.extensions.marketplace.remove.message")}
          confirmLabel={t("common.remove")}
          destructive
          resetKey={openedMarketplace.id}
          onConfirm={async () => {
            await request({ type: "remove_extension_marketplace", marketplace: openedMarketplace.id });
            close();
          }}
          onCancel={close}
        />
      )}
      {open?.kind === "support" && <AgentSupportDialog onClose={close} />}
      {open?.kind === "rules" && openedPackage && <ExtensionRulesDialog pkg={openedPackage} onClose={close} />}
      {open?.kind === "files" && openedPackage && <ExtensionFilesDialog pkg={openedPackage} skill={open.skill} onClose={close} />}
      {open?.kind === "versions" && openedPackage && (
        <ExtensionVersionsDialog pkg={openedPackage} updating={updating.has(openedPackage.id)} onUpdate={() => updateNow(openedPackage)} onClose={close} />
      )}
      {open?.kind === "delete" && openedPackage && (
        <ConfirmDialog
          title={t(`settings.extensions.delete.title.${wordedKind(openedPackage)}`)}
          errorTitle={t(`settings.extensions.delete.failedTitle.${wordedKind(openedPackage)}`)}
          subject={<Message id={openedPackage.kind === "connector" ? "settings.extensions.delete.subject.connector" : "settings.extensions.delete.subject"} params={{ name: <InlineReference dir="auto" wrap>{openedPackage.name}</InlineReference> }} />}
          message={t("settings.extensions.delete.message")}
          confirmLabel={t("common.delete")}
          destructive
          resetKey={openedPackage.id}
          onConfirm={async () => {
            await request({ type: "delete_extension", extension: openedPackage.id });
            close();
          }}
          onCancel={close}
        />
      )}
    </>
  );
}

