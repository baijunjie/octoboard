// @vitest-environment jsdom
import { FolderClosed } from "lucide-react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { PanelHeader } from "../components/panel/PanelHeader";
import type { Project } from "../protocol";
import { PanelStack } from "./PanelStack";
import { stacksPreference } from "./usePanelStacks";

vi.mock("./panelRegistry", () => {
  const entry = (name: string, contentSurface: boolean) => ({
    icon: FolderClosed,
    name: "panel.files.name",
    toggle: { show: "titleBar.files.show", hide: "titleBar.files.hide" },
    label: () => name,
    contentSurface,
    Content: () => <PanelHeader title={name} />,
  });
  return {
    PANEL_ENTRIES: {
      questions: entry("Questions", true),
      report: entry("Report", true),
      terminal: entry("Terminal", false),
      files: entry("Files", false),
      processes: entry("Processes", false),
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  localStorage.clear();
  stacksPreference.set({ project: { open: ["files", "terminal"], shares: {} }, report: { open: ["report", "terminal"], shares: {} }, console: { open: [], shares: {} } });
});

const PROPS: React.ComponentProps<typeof PanelStack> = {
  onViewFile: () => {},
  owner: { kind: "report", consoleSession: "s" },
  project: undefined as unknown as Project,
  active: true,
  selectedSessionId: "s",
  reportSessionId: "s",
  focusTerminal: () => {},
  peek: undefined,
  peekKind: undefined,
  onDismiss: () => {},
  maximizeArea: { current: null },
};

function mount(props: Partial<React.ComponentProps<typeof PanelStack>> = {}) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (next: Partial<React.ComponentProps<typeof PanelStack>>) => act(() => root.render(<PanelStack {...PROPS} {...next} />));
  render(props);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const card = (kind: string) => container.querySelector<HTMLElement>(`#panel-${kind}`)!;
  const flash = (kind: string) => card(kind).querySelector<HTMLElement>(".panel-flash");
  return { container, card, flash, render };
}

it("gives the Report card the session view's surface and every other card the sidebar's, with the header on the sidebar's colour in both", () => {
  const { card } = mount();
  expect(card("report").classList.contains("bg-panel")).toBe(true);
  expect(card("report").classList.contains("bg-panel-sidebar")).toBe(false);
  expect(card("terminal").classList.contains("bg-panel-sidebar")).toBe(true);
  expect(card("terminal").classList.contains("bg-panel")).toBe(false);
  for (const kind of ["report", "terminal"]) expect(card(kind).querySelector("h2")!.closest(".bg-panel-sidebar"), kind).not.toBeNull();
});

it("lifts the fields of the cards that take the session view's surface in dark, and of no other card", () => {
  const { card } = mount();
  expect(card("report").classList.contains("content-card-fills")).toBe(true);
  expect(card("terminal").classList.contains("content-card-fills")).toBe(false);
});

it("draws the flash on the card whose kind has a token, and on no other", () => {
  const { card, flash } = mount({ flashes: { report: 1 } });
  const overlay = flash("report")!;
  expect(overlay).not.toBeNull();
  expect(overlay.parentElement).toBe(card("report"));
  expect(overlay.getAttribute("aria-hidden")).toBe("true");
  expect(overlay.classList.contains("pointer-events-none")).toBe(true);
  expect(flash("terminal")).toBeNull();
});

it("draws no flash without tokens", () => {
  const { container, render } = mount();
  expect(container.querySelector(".panel-flash")).toBeNull();
  render({ flashes: {} });
  expect(container.querySelector(".panel-flash")).toBeNull();
});

it("plays the flash again for a new token, and keeps it as it is for the same one", () => {
  const { flash, render } = mount({ flashes: { report: 1 } });
  const first = flash("report")!;
  render({ flashes: { report: 1 } });
  expect(flash("report")).toBe(first);
  render({ flashes: { report: 2 } });
  expect(flash("report")).not.toBe(first);
  expect(flash("report")).not.toBeNull();
});

it("removes the flash once the token is gone", () => {
  const { flash, render } = mount({ flashes: { terminal: 1 } });
  expect(flash("terminal")).not.toBeNull();
  render({ flashes: {} });
  expect(flash("terminal")).toBeNull();
});
