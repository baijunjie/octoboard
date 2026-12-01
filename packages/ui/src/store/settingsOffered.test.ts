import { expect, it } from "vitest";

import type { HostInfo } from "../protocol";
import { MACOS_MACHINE } from "../fixtures/builders";
import { offersExportProjects } from "./settingsOffered";

it("offers the choice of projects of an export only where the daemon says it reads them", () => {
  const { export_projects: _sent, ...withoutField } = MACOS_MACHINE.host;
  expect(offersExportProjects({ host: { ...MACOS_MACHINE.host, export_projects: true } })).toBe(true);
  expect(offersExportProjects({ host: { ...MACOS_MACHINE.host, export_projects: false } })).toBe(false);
  // A daemon released before it sends no such field, and a window not yet told of the host has no host.
  expect(offersExportProjects({ host: withoutField as unknown as HostInfo })).toBe(false);
  expect(offersExportProjects({ host: null })).toBe(false);
});
