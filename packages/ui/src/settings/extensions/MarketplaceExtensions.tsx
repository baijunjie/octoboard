import { RefreshCw, SearchX, Store, Trash2 } from "lucide-react";
import React from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { PaneFailure } from "../../components/alerts/PaneFailure";
import { ActionMenu } from "../../components/menus/ActionMenu";
import { IconAction } from "../../components/controls/IconAction";
import { useMinimumSpin } from "../../components/controls/useMinimumSpin";
import { useListMotion } from "../../components/motion/useListMotion";
import { EmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { StatusBadge } from "../../components/status/StatusBadge";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { errorPresentation } from "../../errors/errorPresentation";
import { isolate } from "../../i18n/isolate";
import { providerLabel } from "../../agents/providers";
import { useT } from "../../i18n/react";
import type { ExtensionMarketplace } from "../../protocol";
import { useProviders } from "../../store";
import { textMatches } from "./InstalledExtensions";
import { ListGroup } from "./ListGroup";
import { PressableListRow } from "./PressableListRow";
import type { ExtensionLibrary } from "./useExtensionLibrary";
import { type MarketplaceCatalogue, pluginInstalled } from "./useMarketplaceCatalogue";

/** What the Marketplace tab opens, told to the section that holds them. */
export interface MarketplaceActions {
  /** A marketplace's row was pressed: its plugins are to be shown. */
  onOpen: (marketplace: ExtensionMarketplace) => void;
  /** A marketplace's Remove was chosen: it is to be confirmed. */
  onRemove: (marketplace: ExtensionMarketplace) => void;
  /** With no marketplace added, the way to add one. */
  onAddMarketplace: () => void;
  /** Reads a marketplace's catalogue again. */
  onRefresh: (marketplace: ExtensionMarketplace) => Promise<unknown>;
  /** Every marketplace is being refreshed from the toolbar: each row's Refresh then spins with the others. */
  refreshingAll: boolean;
}

/**
 * The Marketplace tab: the added marketplaces and nothing else, in one list under the "Added marketplaces" heading and
 * its count, those that match `query` by name or source. A row has two lines, the name with its format and then the
 * source with a status (how many of its plugins are not installed, all installed, offers none, or that its catalogue
 * could not be listed), then Refresh, a menu to remove it (the section asks first, in a confirmation). The row itself is a button, named for the marketplace, that
 * opens the plugins dialog (`onOpen`); Refresh and the menu stay controls of their own above it. With no marketplace
 * added it is an empty state with Add marketplace. A search matching none says so, silently on screen and announced.
 * The catalogues come from the library, read as each marketplace appears and again when it is refreshed.
 */
export function MarketplaceExtensions({ query, library, actions }: { query: string; library: ExtensionLibrary; actions: MarketplaceActions }): React.ReactElement {
  const t = useT();
  const listRef = useListMotion<HTMLDivElement>();
  const { marketplaces, packages, catalogues } = library;
  if (marketplaces.status === "loading") return <div className="py-4"><LoadingState label={t("settings.extensions.marketplace.loading")} /></div>;
  if (marketplaces.status === "failed") {
    return (
      <div className="py-4">
        <PaneFailure title={t("settings.extensions.marketplace.loadFailed")} message={errorPresentation(marketplaces.failure)} announce pending={marketplaces.retrying} onRetry={marketplaces.retry} />
      </div>
    );
  }
  if (marketplaces.items.length === 0) {
    return (
      <div className="py-4">
        <EmptyPanel
          icon={Store}
          message={t("settings.extensions.marketplace.empty")}
          description={t("settings.extensions.marketplace.emptyDescription")}
          action={{ label: t("settings.extensions.marketplace.add.title"), icon: Store, onPress: actions.onAddMarketplace }}
        />
      </div>
    );
  }
  const listed = marketplaces.items.filter((marketplace) => textMatches(query, marketplace.name, marketplace.source));
  const noMatch = query.trim() !== "" && listed.length === 0 ? t("settings.extensions.search.none") : undefined;
  return (
    <div ref={listRef} className="relative">
      <StatusAnnouncer text={noMatch} />
      {noMatch !== undefined && <div className="py-4"><EmptyPanel compact silent icon={SearchX} message={noMatch} /></div>}
      {listed.length > 0 && (
        <ListGroup motionKey="group:added" title={t("settings.extensions.group.addedMarketplaces")} count={listed.length}>
          {listed.map((marketplace) => (
            <MarketplaceRow
              key={marketplace.id}
              marketplace={marketplace}
              packages={packages.items}
              catalogue={catalogues.of(marketplace)}
              onOpen={() => actions.onOpen(marketplace)}
              refreshingAll={actions.refreshingAll}
              onRefresh={() => actions.onRefresh(marketplace)}
              onRemove={() => actions.onRemove(marketplace)}
            />
          ))}
        </ListGroup>
      )}
    </div>
  );
}

/** One marketplace as a `PressableListRow`: its name and format, under them the source and a status from its catalogue
 * (nothing while that is read, the failure in the danger colour when it could not be), with Refresh and the menu at its
 * end. */
function MarketplaceRow({ marketplace, packages, catalogue, refreshingAll, onOpen, onRefresh, onRemove }: {
  marketplace: ExtensionMarketplace;
  packages: ExtensionLibrary["packages"]["items"];
  catalogue: MarketplaceCatalogue;
  onOpen: () => void;
  refreshingAll: boolean;
  onRefresh: () => Promise<unknown>;
  onRemove: () => void;
}): React.ReactElement {
  const t = useT();
  const providers = useProviders();
  const { spinning, spin } = useMinimumSpin();
  const notInstalled = catalogue.value?.filter((plugin) => !pluginInstalled(packages, marketplace, plugin)).length;
  const status =
    catalogue.status === "failed" ? t("settings.extensions.marketplace.plugins.loadFailed")
      : notInstalled === undefined ? undefined
        : catalogue.value!.length === 0 ? t("settings.extensions.marketplace.plugins.none")
          : notInstalled === 0 ? t("settings.extensions.marketplace.plugins.allInstalled")
            : t("settings.extensions.marketplace.plugins.notInstalled", { count: notInstalled });
  return (
    <PressableListRow
      motionKey={marketplace.id}
      label={t("settings.extensions.marketplace.plugins.open", { marketplace: isolate(marketplace.name) })}
      name={marketplace.name}
      badges={<StatusBadge>{providerLabel(t, providers, marketplace.format)}</StatusBadge>}
      below={
        <div className="flex min-w-0 items-baseline gap-1.5">
          {/* Each text clips on its own, with its own tooltip: the source keeps a share of the line, as an installed row's does. */}
          <span className="flex max-w-[45%] shrink-0"><FadeOverflow as="span" dir="ltr" className="min-w-0 font-mono text-xs" titleWhenClipped={marketplace.source}>{marketplace.source}</FadeOverflow></span>
          {status !== undefined && (
            <>
              <span aria-hidden="true" className="shrink-0">·</span>
              <span className="flex min-w-0 flex-1"><FadeOverflow as="span" className={catalogue.status === "failed" ? "min-w-0 text-(--tint-danger-fg)" : "min-w-0"} titleWhenClipped={status}>{status}</FadeOverflow></span>
            </>
          )}
        </div>
      }
      onPress={onOpen}
    >
      <IconAction
        tooltip={t("settings.extensions.marketplace.refresh")}
        label={t("settings.extensions.marketplace.refreshLabel", { marketplace: isolate(marketplace.name) })}
        icon={RefreshCw}
        spinning={spinning || refreshingAll}
        onPress={() => spin(onRefresh())}
      />
      <ActionMenu
        label={t("settings.extensions.marketplace.actions", { marketplace: isolate(marketplace.name) })}
        items={[{ label: t("common.remove"), icon: Trash2, destructive: true, onClick: onRemove }]}
      />
    </PressableListRow>
  );
}
