// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { expect, it, vi } from "vitest";

import { MIXED_RESULT, REVIEW } from "../fixtures/configurationReview";
import type { ClientRequestBody, Event, ImportedConnector, InspectedConnector } from "../protocol";
import { createImportProgressListeners, type ImportProgressEvent } from "../store";
import { ImportConfigurationDialog } from "./ImportConfigurationDialog";
import { mountDialog, openTab, press } from "./testSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOCUMENT = { format: "octoboard-configuration", version: 6, workspaces: [{ name: "Work laptop" }], connectors: [] };

const CONNECTORS: InspectedConnector[] = [
  { name: "github", description: "GitHub's tools", status: "new", error: null, enabled: false, secrets_to_set: 2, signs_in: true },
  { name: "linear", description: null, status: "existing", error: null, enabled: true, secrets_to_set: 1, signs_in: false },
  {
    name: "octoboard",
    description: null,
    status: "invalid",
    error: { code: "connector_invalid", params: { field: "name" }, message: "the connector's `name` is reserved" },
    enabled: true,
    secrets_to_set: 0,
    signs_in: false,
  },
];

const IMPORTED: ImportedConnector[] = [
  { name: "github", status: "created", extension: "e-1", error: null },
  { name: "linear", status: "existing", extension: "e-2", error: null },
  { name: "octoboard", status: "failed", extension: null, error: { code: "connector_invalid", params: { field: "name" }, message: "the connector's `name` is reserved" } },
];

function reply(connectors: InspectedConnector[] | null = CONNECTORS) {
  return (body: ClientRequestBody): Promise<Event> => {
    if (body.type === "inspect_configuration") return Promise.resolve({ type: "configuration_inspected", ...REVIEW, ...(connectors && { connectors }) });
    if (body.type === "import_configuration") {
      return Promise.resolve({ type: "configuration_imported", ...MIXED_RESULT, ...(body.apply_connectors && { connectors: IMPORTED }) });
    }
    return Promise.reject(new Error(`unexpected ${body.type}`));
  };
}

function mount(answer = reply(), members = {}) {
  return mountDialog(
    (onClose) => <ImportConfigurationDialog onClose={onClose} />,
    answer,
    { save: vi.fn(), open: vi.fn(async () => ({ name: "mine.json", text: JSON.stringify(DOCUMENT) })) },
    {},
    {},
    members,
  );
}

const text = () => document.body.textContent ?? "";
const tabNames = () => Array.from(document.body.querySelectorAll("[role=tab]")).map((tab) => tab.textContent);
const tab = (name: string) => Array.from(document.body.querySelectorAll("[role=tab]")).find((t) => t.textContent?.startsWith(name))!;
const regionBox = (label: string) =>
  Array.from(document.body.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).find((input) => input.labels?.[0]?.textContent === label)!;
const rowOf = (name: string) => Array.from(document.body.querySelectorAll("[role=tabpanel] li")).find((li) => li.textContent?.startsWith(name))!;
const lastImport = (sent: ClientRequestBody[]) => sent.filter((body) => body.type === "import_configuration").at(-1)!;

it("offers the connectors as a part of their own, checked, with a tab of their own", async () => {
  mount();
  await press("Choose file");
  expect(regionBox("Connectors").checked).toBe(true);
  expect(tabNames()).toContain("Connectors");
  await act(async () => regionBox("Connectors").click());
  expect(tabNames()).not.toContain("Connectors");
});

it.each([
  { file: "carries none", connectors: null },
  { file: "carries an empty list of them", connectors: [] },
])("offers no connectors part for a file that $file", async ({ connectors }) => {
  mount(reply(connectors));
  await press("Choose file");
  expect(regionBox("Connectors")).toBeUndefined();
  expect(tabNames()).not.toContain("Connectors");
});

it("lists each connector with what importing it comes to, what is left to fill in, and marks the tab for one that cannot be created", async () => {
  mount();
  await press("Choose file");
  expect(tab("Connectors").getAttribute("aria-label")).toBe("Connectors, needs attention");
  await openTab("Connectors");
  const github = rowOf("github").textContent;
  expect(github).toContain("New");
  expect(github).toContain("Disabled");
  expect(github).toContain("2 secrets to set");
  expect(github).toContain("Sign-in needed");
  expect(github).toContain("GitHub's tools");
  // One kept as it is takes nothing of the file's, so nothing is left to fill in for it.
  const linear = rowOf("linear").textContent;
  expect(linear).toContain(format("en", "configuration.import.connectors.status.existing"));
  expect(linear).not.toContain("secret");
  const mark = rowOf("octoboard").querySelector("button[data-status-mark]")!;
  expect(mark.getAttribute("aria-label")).toBe("⁨octoboard⁩ cannot be created");
});

it("asks for the connectors while their part is checked", async () => {
  const mounted = mount();
  await press("Choose file");
  await press("Import");
  expect(lastImport(mounted.sent())).toMatchObject({ type: "import_configuration", apply_connectors: true });
});

it("does not ask for the connectors once their part is unchecked", async () => {
  const unchecked = mount();
  await press("Choose file");
  await act(async () => regionBox("Connectors").click());
  await press("Import");
  expect(lastImport(unchecked.sent())).not.toHaveProperty("apply_connectors");
});

it("imports the connectors alone: they are something to import", async () => {
  const mounted = mount();
  await press("Choose file");
  await act(async () => regionBox("Workspaces and projects").click());
  const importButton = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent === "Import")!;
  expect(importButton.disabled).toBe(false);
  await press("Import");
  expect(lastImport(mounted.sent())).toMatchObject({ apply_workspaces: false, apply_connectors: true });
});

it("reports what came of each connector, with their totals, and that the new ones are still to be filled in", async () => {
  mount();
  await press("Choose file");
  await press("Import");
  await openTab("Connectors");
  expect(tab("Connectors").getAttribute("aria-label")).toBe("Connectors, needs attention");
  expect(document.body.querySelector("[role=tabpanel] ul[aria-label='Totals for connectors']")?.textContent).toBe(
    "1 connector created·1 connector already existed·1 failed",
  );
  expect(rowOf("github").textContent).toContain("Created");
  expect(rowOf("linear").textContent).toContain("Already existed");
  expect(rowOf("octoboard").textContent).toContain("Failed");
  expect(text()).toContain(format("en", "configuration.import.result.connectors.secretsNote"));
  expect(text()).toContain(format("en", "configuration.import.result.connectors.signInNote"));
});

it("lists the connectors in the progress view as the daemon reports them", async () => {
  const progress = createImportProgressListeners();
  let finish: () => void = () => {};
  const sent: ClientRequestBody[] = [];
  const answer = (body: ClientRequestBody): Promise<Event> => {
    sent.push(body);
    if (body.type === "import_configuration") return new Promise((resolve) => (finish = () => resolve({ type: "configuration_imported", ...MIXED_RESULT, connectors: IMPORTED })));
    return reply()(body);
  };
  mount(answer, { onImportProgress: (id: string, listener: Parameters<typeof progress.subscribe>[1]) => progress.subscribe(id, listener) });
  await press("Choose file");
  await press("Import");
  const importId = (sent.find((body) => body.type === "import_configuration") as Extract<ClientRequestBody, { type: "import_configuration" }>).import_id!;
  const report = (connector: number, state: "waiting" | "creating" | "done") =>
    act(() => progress.deliver({ type: "configuration_import_progress", import_id: importId, item: { kind: "connector", connector }, state } as ImportProgressEvent));
  await report(0, "waiting");
  await report(1, "waiting");
  const card = () => Array.from(document.body.querySelectorAll("section")).find((s) => s.querySelector("h3")?.textContent === "Connectors")!;
  expect(card().textContent).toContain("github");
  expect(card().textContent).toContain("linear");
  expect(card().textContent).not.toContain("octoboard");
  await report(0, "creating");
  await report(0, "done");
  await report(1, "done");
  expect(document.body.querySelector("[role=progressbar]")!.getAttribute("aria-valuetext")).toBe("2 of 2 processed");
  await act(async () => finish());
});
