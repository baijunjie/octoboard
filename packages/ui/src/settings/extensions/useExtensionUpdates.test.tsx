// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { errorAlerts } from "../../components/alerts/errorAlerts";
import type { ClientRequestBody, Event, ExtensionMarketplace, ExtensionPackage } from "../../protocol";
import { daemonError } from "../../test/daemonError";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { useExtensionUpdates, type ExtensionUpdates } from "./useExtensionUpdates";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const marketplace: ExtensionMarketplace = { id: "mkt-1", name: "acme", format: "claude", source: "acme/plugins", refreshed_at: 1, created_at: 1 };

function packageOf(id: string, name: string, fields: Partial<ExtensionPackage> = {}): ExtensionPackage {
  return { id, kind: "plugin", origin: "marketplace", name, skills: [], auto_update: false, enabled: true, created_at: 1, marketplace: marketplace.id, marketplace_name: marketplace.name, version: "1.0.0", current_version: `${id}-v1`, versions: [{ id: `${id}-v1`, path: `/lib/${id}/v1`, installed_at: 1 }], ...fields };
}

const alpha = packageOf("ext-alpha", "alpha");
const beta = packageOf("ext-beta", "beta", { kind: "skill" });
const imported = packageOf("ext-imported", "imported", { origin: "import", marketplace: undefined, marketplace_name: undefined });

/** What the daemon does when asked to install an update: a package given a new version, or answering with the one held. */
type Install = (pkg: ExtensionPackage) => ExtensionPackage | Error;

function mount(options: { install?: Install; updates?: readonly string[] | Error; refreshFails?: boolean } = {}) {
  const asked: ClientRequestBody[] = [];
  const request = async (body: ClientRequestBody): Promise<Event> => {
    asked.push(body);
    if (body.type === "refresh_extension_marketplace") {
      if (options.refreshFails) throw daemonError("extension_marketplace_fetch_failed", { source: "acme/plugins", detail: "offline" });
      return { type: "extension_marketplace_refreshed", id: null, marketplace };
    }
    if (body.type === "check_extension_updates") {
      if (options.updates instanceof Error) throw options.updates;
      return { type: "extension_updates_checked", id: null, updates: (options.updates ?? []).map((extension) => ({ extension, version: "1.0.0", latest_version: "2.0.0" })) };
    }
    if (body.type === "install_extension_update") {
      const pkg = [alpha, beta, imported].find((candidate) => candidate.id === body.extension)!;
      const installed = (options.install ?? ((held) => held))(pkg);
      if (installed instanceof Error) throw installed;
      return { type: "extension_installed", id: null, extension: installed };
    }
    throw new Error(`unexpected ${body.type}`);
  };
  const showNotice = vi.fn();
  const seen: { updates?: ExtensionUpdates } = {};
  function Probe() {
    seen.updates = useExtensionUpdates([alpha, beta, imported]);
    return null;
  }
  mountHost(<Probe />, { daemon: testDaemon({ request: request as never, showNotice }) });
  return { seen, asked, showNotice };
}

const newer: Install = (pkg) => ({ ...pkg, version: "2.0.0", current_version: `${pkg.id}-v2` });
const alertTitles = () => errorAlerts.getSnapshot().map((alert) => alert.title);

it("updates a package by reading its marketplace again and installing what is offered, and says to what version", async () => {
  const { seen, asked, showNotice } = mount({ install: newer });
  await act(async () => seen.updates!.updatePackage(alpha));
  expect(asked.map((body) => body.type)).toEqual(["refresh_extension_marketplace", "install_extension_update"]);
  expect(asked[0]).toEqual({ type: "refresh_extension_marketplace", marketplace: marketplace.id });
  expect(showNotice).toHaveBeenCalledTimes(1);
  expect(showNotice.mock.calls[0]![0].replace(/[⁨⁩]/g, "")).toBe("Updated alpha to 2.0.0");
});

it("says a package is up to date when installing leaves it on the version it had", async () => {
  const { seen, showNotice } = mount();
  await act(async () => seen.updates!.updatePackage(alpha));
  expect(showNotice.mock.calls[0]![0].replace(/[⁨⁩]/g, "")).toBe("alpha is up to date");
});

it("says a package with no version of its own was updated, without a version number", async () => {
  const { seen, showNotice } = mount({ install: (pkg) => ({ ...pkg, version: undefined, current_version: `${pkg.id}-v2` }) });
  await act(async () => seen.updates!.updatePackage(alpha));
  const notice = showNotice.mock.calls[0]![0].replace(/[⁨⁩]/g, "");
  expect(notice).toContain("alpha");
  expect(notice).toMatch(/updated/i);
  expect(notice).not.toContain("undefined");
});

it("reads no marketplace for a package that came from none", async () => {
  const { seen, asked } = mount({ install: newer });
  await act(async () => seen.updates!.updatePackage(imported));
  expect(asked.map((body) => body.type)).toEqual(["install_extension_update"]);
});

it("raises the failure as an alert titled for the package's kind, says nothing, and settles", async () => {
  const failed = mount({ refreshFails: true });
  await act(async () => failed.seen.updates!.updatePackage(alpha));
  expect(failed.showNotice).not.toHaveBeenCalled();
  expect(alertTitles()).toEqual(["Could not update the plugin"]);
});

it("checks once, installs each newer version of the packages found, and counts those updated and those that failed", async () => {
  const { seen, asked } = mount({
    updates: [alpha.id, beta.id],
    install: (pkg) => (pkg.id === beta.id ? daemonError("extension_marketplace_fetch_failed", { source: "acme/plugins", detail: "offline" }) : newer(pkg)),
  });
  let result: Awaited<ReturnType<ExtensionUpdates["updateAll"]>>;
  await act(async () => void (result = await seen.updates!.updateAll()));
  expect(result!).toEqual({ updated: 1, failed: 1 });
  expect(asked.filter((body) => body.type === "check_extension_updates")).toHaveLength(1);
  expect(asked.filter((body) => body.type === "install_extension_update").map((body) => (body as { extension: string }).extension).sort()).toEqual([alpha.id, beta.id]);
  expect(alertTitles()).toEqual(["Could not update the skill"]);
});

it("leaves out a package track refuses as it is about to be installed", async () => {
  const { seen, asked } = mount({ updates: [alpha.id, beta.id] });
  await act(async () => void (await seen.updates!.updateAll((id) => (id === alpha.id ? undefined : () => {}))));
  expect(asked.filter((body) => body.type === "install_extension_update").map((body) => (body as { extension: string }).extension)).toEqual([beta.id]);
});

it("reports each package to track while its install runs", async () => {
  const { seen } = mount({ updates: [alpha.id, beta.id] });
  const events: string[] = [];
  await act(async () => void (await seen.updates!.updateAll((id) => { events.push(`start ${id}`); return () => events.push(`end ${id}`); })));
  expect(events.sort()).toEqual([`end ${alpha.id}`, `end ${beta.id}`, `start ${alpha.id}`, `start ${beta.id}`]);
});

it("installs nothing for a package the check did not find, and counts nothing when everything is current", async () => {
  const { seen, asked } = mount({ updates: [] });
  let result: Awaited<ReturnType<ExtensionUpdates["updateAll"]>>;
  await act(async () => void (result = await seen.updates!.updateAll()));
  expect(result!).toEqual({ updated: 0, failed: 0 });
  expect(asked.map((body) => body.type)).toEqual(["check_extension_updates"]);
});

it("counts a package the check found that stays on its version as not updated", async () => {
  const { seen } = mount({ updates: [alpha.id] });
  let result: Awaited<ReturnType<ExtensionUpdates["updateAll"]>>;
  await act(async () => void (result = await seen.updates!.updateAll()));
  expect(result!).toEqual({ updated: 0, failed: 0 });
});

it("answers undefined and raises an alert when the check itself fails, installing nothing", async () => {
  const { seen, asked } = mount({ updates: daemonError("extension_marketplace_fetch_failed", { source: "acme/plugins", detail: "offline" }) });
  let result: Awaited<ReturnType<ExtensionUpdates["updateAll"]>> = { updated: 0, failed: 0 };
  await act(async () => void (result = await seen.updates!.updateAll()));
  expect(result).toBeUndefined();
  expect(asked.map((body) => body.type)).toEqual(["check_extension_updates"]);
  expect(alertTitles()).toHaveLength(1);
});
