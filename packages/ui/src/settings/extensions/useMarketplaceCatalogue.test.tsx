// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import type { ClientRequestBody, Event, ExtensionMarketplace, ExtensionPackage, MarketplacePlugin } from "../../protocol";
import { daemonError } from "../../test/daemonError";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { installedPackage, useMarketplaceCatalogues, type MarketplaceCatalogues } from "./useMarketplaceCatalogue";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const acme: ExtensionMarketplace = { id: "mkt-acme", name: "acme", format: "claude", source: "acme/plugins", refreshed_at: 1, created_at: 1 };
const team: ExtensionMarketplace = { id: "mkt-team", name: "team", format: "codex", source: "/team", refreshed_at: 1, created_at: 1 };
const plugin = (name: string, fields: Partial<MarketplacePlugin> = {}): MarketplacePlugin => ({ name, installable: true, ...fields });

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};

/** `answer` is given the marketplace id and the number of times it was asked. */
function mount(answer: (marketplace: string, asked: number) => Promise<MarketplacePlugin[]>, initial: readonly ExtensionMarketplace[] = [acme, team]) {
  const counts = new Map<string, number>();
  const request = vi.fn(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type !== "list_marketplace_plugins") throw new Error(`unexpected ${body.type}`);
    const asked = (counts.get(body.marketplace) ?? 0) + 1;
    counts.set(body.marketplace, asked);
    return { type: "marketplace_plugins_listed", id: null, marketplace: body.marketplace, plugins: await answer(body.marketplace, asked) };
  });
  const seen: { catalogues?: MarketplaceCatalogues } = {};
  function Probe({ marketplaces }: { marketplaces: readonly ExtensionMarketplace[] }) {
    seen.catalogues = useMarketplaceCatalogues(marketplaces);
    return null;
  }
  const container = mountHost(<Probe marketplaces={initial} />, { daemon: testDaemon({ request: request as never }) });
  return { seen, request, show: (marketplaces: readonly ExtensionMarketplace[]) => act(() => container.render(<Probe marketplaces={marketplaces} />)) };
}

it("reads each marketplace's catalogue as it appears, one read each, and holds it as ready", async () => {
  const { seen, request } = mount(async (marketplace) => [plugin(`${marketplace}-plugin`)]);
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(seen.catalogues!.of(acme)).toMatchObject({ status: "ready", value: [plugin("mkt-acme-plugin")], attempt: 0, retrying: false });
  expect(seen.catalogues!.of(team).value).toEqual([plugin("mkt-team-plugin")]);
});

it("is loading until the read answers, and failed with the reason when it fails, the other marketplace unaffected", async () => {
  let answerAcme!: (plugins: MarketplacePlugin[]) => void;
  const refusal = daemonError("extension_marketplace_fetch_failed", { source: "/team", detail: "offline" });
  const { seen } = mount((marketplace) => (marketplace === acme.id ? new Promise((resolve) => (answerAcme = resolve)) : Promise.reject(refusal)));
  await settle();
  expect(seen.catalogues!.of(acme)).toMatchObject({ status: "loading", value: undefined });
  expect(seen.catalogues!.of(team)).toMatchObject({ status: "failed", failure: refusal });
  await act(async () => answerAcme([plugin("a")]));
  expect(seen.catalogues!.of(acme).status).toBe("ready");
});

it("reads a catalogue again when its marketplace is refreshed (its refreshed_at changes), and not otherwise", async () => {
  const { seen, request, show } = mount(async (_, asked) => [plugin(`read-${asked}`)], [acme]);
  await settle();
  expect(seen.catalogues!.of(acme).value).toEqual([plugin("read-1")]);
  await show([{ ...acme }]);
  await settle();
  expect(request).toHaveBeenCalledTimes(1);
  const refreshed = { ...acme, refreshed_at: 2 };
  await show([refreshed]);
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(seen.catalogues!.of(refreshed).value).toEqual([plugin("read-2")]);
});

it("reads the catalogue of a marketplace added later, and none again for those already read", async () => {
  const { seen, request, show } = mount(async (marketplace) => [plugin(marketplace)], [acme]);
  await settle();
  await show([acme, team]);
  await settle();
  expect(request.mock.calls.map(([body]) => (body as { marketplace: string }).marketplace)).toEqual([acme.id, team.id]);
  expect(seen.catalogues!.of(team).value).toEqual([plugin(team.id)]);
});

it("asks again on Try again, counting the attempt, and shows the new answer", async () => {
  const { seen, request } = mount(async (_, asked) => {
    if (asked === 1) throw daemonError("extension_marketplace_fetch_failed", { source: "acme/plugins", detail: "offline" });
    return [plugin("back")];
  }, [acme]);
  await settle();
  expect(seen.catalogues!.of(acme).status).toBe("failed");
  act(() => seen.catalogues!.of(acme).retry());
  expect(seen.catalogues!.of(acme)).toMatchObject({ retrying: true, attempt: 1 });
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(seen.catalogues!.of(acme)).toMatchObject({ status: "ready", value: [plugin("back")], retrying: false, failure: undefined, attempt: 1 });
});

it("keeps a read that is out when another marketplace is refreshed, so no catalogue is left loading", async () => {
  let answerTeam!: (plugins: MarketplacePlugin[]) => void;
  const { seen, show } = mount((marketplace) => (marketplace === team.id ? new Promise((resolve) => (answerTeam = resolve)) : Promise.resolve([plugin("a")])));
  await settle();
  const refreshed = { ...acme, refreshed_at: 2 };
  await show([refreshed, team]);
  await settle();
  await act(async () => answerTeam([plugin("t")]));
  expect(seen.catalogues!.of(team)).toMatchObject({ status: "ready", value: [plugin("t")] });
  expect(seen.catalogues!.of(refreshed).status).toBe("ready");
});

const held = (marketplace: string, name: string): ExtensionPackage => ({ id: `ext-${name}`, kind: "plugin", origin: "marketplace", name, skills: [], auto_update: false, enabled: true, created_at: 1, marketplace, current_version: "v1", versions: [] });

it("finds the package a plugin is installed as: the one the catalogue names, else the one of its name from that marketplace, and never from the catalogue alone", () => {
  const a = held(acme.id, "a");
  expect(installedPackage([a], acme, plugin("renamed", { extension: "ext-a" }))).toBe(a);
  expect(installedPackage([], acme, plugin("a", { extension: "ext-a" }))).toBeUndefined();
  expect(installedPackage([a], acme, plugin("a"))).toBe(a);
  expect(installedPackage([held(team.id, "a")], acme, plugin("a"))).toBeUndefined();
  expect(installedPackage([held(acme.id, "b")], acme, plugin("a"))).toBeUndefined();
  expect(installedPackage([], acme, plugin("a"))).toBeUndefined();
});

it("finds a plugin's own package beside those of the same name from elsewhere, whatever their order", () => {
  const own = { ...held(acme.id, "a"), id: "ext-own" };
  const others = [{ ...held(team.id, "a"), id: "ext-team" }, { ...held(team.id, "a"), id: "ext-gone", marketplace: undefined }, { ...held(team.id, "a"), id: "ext-import", origin: "import" as const, marketplace: undefined }];
  expect(installedPackage([...others, own], acme, plugin("a"))).toBe(own);
  expect(installedPackage([own, ...others], acme, plugin("a"))).toBe(own);
  expect(installedPackage(others, acme, plugin("a"))).toBeUndefined();
  // A name in the catalogue that another package has since taken does not outweigh the id.
  expect(installedPackage([{ ...held(acme.id, "a"), id: "ext-new" }, own], acme, plugin("a", { extension: "ext-own" }))).toBe(own);
});
