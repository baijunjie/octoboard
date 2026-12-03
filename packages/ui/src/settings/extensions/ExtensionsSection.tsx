import { FolderInput, Plus, RefreshCw, Store, Table2 } from "lucide-react";
import React, { useRef, useState } from "react";

import { IconAction } from "../../components/controls/IconAction";
import { useMinimumSpin } from "../../components/controls/useMinimumSpin";
import { FieldClearButton } from "../../components/controls/FieldClearButton";
import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { ActionMenu } from "../../components/menus/ActionMenu";
import type { ActionMenuEntry } from "../../components/menus/menuEntries";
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
import { ExtensionFilesDialog } from "./ExtensionFilesDialog";
import { ExtensionRulesDialog } from "./ExtensionRulesDialog";
import { ExtensionVersionsDialog } from "./ExtensionVersionsDialog";
import { ImportExtensionDialog } from "./ImportExtensionDialog";
import { InstalledExtensions, type PackageDialog } from "./InstalledExtensions";
import { MarketplaceExtensions } from "./MarketplaceExtensions";
import { MarketplaceCatalogueDialog } from "./MarketplaceCatalogueDialog";
import { useExtensionLibrary } from "./useExtensionLibrary";
import { useExtensionUpdates } from "./useExtensionUpdates";
import { useMarketplaceRefresh } from "./useMarketplaceRefresh";

/** What the section has open over it: one dialog at a time, about one package (by id, so it follows the library as it
 * changes and closes when its subject goes). */
type Open =
  | { kind: "import" | "add-marketplace" | "support" }
  | { kind: "marketplace-plugins" | "remove-marketplace"; marketplace: string }
  | { kind: PackageDialog; extension: string; skill?: ExtensionSkill };

type Tab = "skills" | "plugins" | "marketplace";

/**
 * The Skills and plugins section: the skills and plugins of the extension library, and the plugin marketplaces they are
 * installed from.
 *
 * - One underline tab strip, Skills, Plugins and Marketplace, across the row with its actions at its end: the support
 *   by agent table (what each agent takes of skills, a plugin's MCP servers and whole plugins), on the Skills and Plugins
 *   tabs Update all (checks every package whose marketplace is still added and installs what is newer; its icon turns
 *   for at least `MIN_SPIN_MS`), and on the Marketplace tab Refresh all marketplaces (an icon button that reads every
 *   catalogue again and turns every row's Refresh with it), and Add, a menu to import a folder or zip archive or add a
 *   marketplace. Under it a search over the list of the tab shown, by name and description. Update all says what it did
 *   as a notice (each failure is its own alert). Update is always a check and an
 *   install in one; nothing here only checks.
 * - Skills and Plugins: what is installed, grouped by where it came from (`InstalledExtensions`).
 * - Marketplace: the added marketplaces, to refresh or remove, each opening a dialog of all the plugins it offers, to
 *   install (`MarketplaceExtensions`, `MarketplaceCatalogueDialog`).
 *
 * A package imported or installed (from the marketplace's plugins dialog too, which it replaces) is given the default
 * rule by the daemon, so it reaches every session at once; the section shows its tab and says so as a notice. The lead
 * says that a change reaches new and restarted sessions only.
 */
export function ExtensionsSection(): React.ReactElement {
  const t = useT();
  const { request, showNotice } = useDaemon();
  const library = useExtensionLibrary();
  const { packages, marketplaces, catalogues } = library;
  const [tab, setTab] = useState<Tab>("skills");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Open>();
  useSectionRefocus([packages.items.length, marketplaces.items.length]);

  const close = () => setOpen(undefined);
  const openedMarketplace = open && "marketplace" in open ? marketplaces.items.find((held) => held.id === open.marketplace) : undefined;
  const openedPackage = open && "extension" in open ? packages.items.find((pkg) => pkg.id === open.extension) : undefined;
  const added = (how: "installed" | "imported") => (pkg: ExtensionPackage) => {
    setTab(pkg.kind === "plugin" ? "plugins" : "skills");
    close();
    showNotice(t(`settings.extensions.${how}`, { name: isolate(pkg.name) }));
  };

  const { updatePackage, updateAll: runUpdateAll } = useExtensionUpdates(packages.items);
  const [updating, setUpdating] = useState<ReadonlySet<string>>(new Set());
  // The packages being updated as of now, which a press reads whatever render it was made in.
  const running = useRef(new Set<string>());
  // Marks a package as updating until the returned function is called; `undefined` where it already is, so one update of
  // a package runs at a time, whichever of the menu, the Versions dialog and Update all asks.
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

  const addEntries: ActionMenuEntry[] = [
    { label: t("settings.extensions.add.import"), icon: FolderInput, onClick: () => setOpen({ kind: "import" }) },
    { label: t("settings.extensions.marketplace.add.title"), icon: Store, onClick: () => setOpen({ kind: "add-marketplace" }) },
  ];
  const installed = (kind: "skills" | "plugins") => (
    <InstalledExtensions
      kind={kind}
      query={query}
      library={library}
      actions={{ updating, onUpdate: updateNow, onOpen: (dialog, pkg, skill) => setOpen({ kind: dialog, extension: pkg.id, skill }), onImport: () => setOpen({ kind: "import" }), onMarketplace: () => setTab("marketplace") }}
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
              { id: "skills", label: t("settings.extensions.tab.skills") },
              { id: "plugins", label: t("settings.extensions.tab.plugins") },
              { id: "marketplace", label: t("settings.extensions.tab.marketplace") },
            ]}
            trailingWidth="calc(3 * var(--row-control-size) + 0.5rem)"
            trailing={
              <div className="flex items-center gap-1">
                <IconAction label={t("settings.extensions.group.support")} icon={Table2} onPress={() => setOpen({ kind: "support" })} />
                {tab === "marketplace" ? (
                  <IconAction label={t("settings.extensions.marketplace.refreshAll")} icon={RefreshCw} spinning={refreshingAll} onPress={refreshAll} />
                ) : (
                  <IconAction label={t("settings.extensions.updates.all")} icon={RefreshCw} spinning={updatingAll} onPress={updateAll} />
                )}
                <ActionMenu label={t("settings.extensions.add.label")} tooltip={t("settings.extensions.add.label")} trigger={<Plus className="size-4" />} items={addEntries} placement="bottom end" />
              </div>
            }
          />
          <div className="pt-4">
            <SearchField label={t(tab === "marketplace" ? "settings.extensions.search.marketplaceLabel" : "settings.extensions.search.label")} placeholder={t("common.search")} value={query} onChange={setQuery} clearButton={<FieldClearButton />} variant="secondary" />
          </div>
          <SettingsTabPanel id="skills">{installed("skills")}</SettingsTabPanel>
          <SettingsTabPanel id="plugins">{installed("plugins")}</SettingsTabPanel>
          <SettingsTabPanel id="marketplace">
            <MarketplaceExtensions query={query} library={library} actions={{ onOpen: (marketplace) => setOpen({ kind: "marketplace-plugins", marketplace: marketplace.id }), onRemove: (marketplace) => setOpen({ kind: "remove-marketplace", marketplace: marketplace.id }), onAddMarketplace: () => setOpen({ kind: "add-marketplace" }), onRefresh: refreshMarketplace, refreshingAll }} />
          </SettingsTabPanel>
        </Tabs>
      </SettingsSearchBlock>

      {open?.kind === "import" && <ImportExtensionDialog onImported={added("imported")} onClose={close} />}
      {open?.kind === "add-marketplace" && <AddMarketplaceDialog onAdded={() => { setTab("marketplace"); close(); }} onClose={close} />}
      {open?.kind === "marketplace-plugins" && openedMarketplace && <MarketplaceCatalogueDialog marketplace={openedMarketplace} catalogue={catalogues.of(openedMarketplace)} packages={packages.items} onInstalled={added("installed")} onClose={close} />}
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
          title={t(openedPackage.kind === "plugin" ? "settings.extensions.delete.title.plugin" : "settings.extensions.delete.title.skill")}
          errorTitle={t(openedPackage.kind === "plugin" ? "settings.extensions.delete.failedTitle.plugin" : "settings.extensions.delete.failedTitle.skill")}
          subject={<Message id="settings.extensions.delete.subject" params={{ name: <InlineReference dir="auto" wrap>{openedPackage.name}</InlineReference> }} />}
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

