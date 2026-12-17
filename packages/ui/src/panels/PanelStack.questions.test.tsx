// @vitest-environment jsdom
import { FolderClosed, MessageCircleQuestionMark } from "lucide-react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { PanelHeader } from "../components/panel/PanelHeader";
import type { Project } from "../protocol";
import { closedQuestionSetsPreference } from "./closedQuestionSets";
import { PanelStack } from "./PanelStack";
import { stacksPreference } from "./usePanelStacks";

vi.mock("./panelRegistry", () => {
  const entry = (name: string, kind: string, maximizable: boolean, Icon: typeof FolderClosed) => ({
    icon: Icon,
    name: "panel.files.name",
    toggle: { show: "titleBar.files.show", hide: "titleBar.files.hide" },
    label: () => name,
    maximizable,
    Content: ({ questionSet }: { questionSet: string | undefined }) => (
      <>
        <PanelHeader title={name} />
        <button type="button" data-kind={kind}>{questionSet ?? "inside"}</button>
      </>
    ),
  });
  return {
    PANEL_ENTRIES: {
      questions: entry("Questions", "questions", false, MessageCircleQuestionMark),
      report: entry("Report", "report", true, FolderClosed),
      terminal: entry("Terminal", "terminal", true, FolderClosed),
      files: entry("Files", "files", true, FolderClosed),
      processes: entry("Processes", "processes", false, FolderClosed),
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  localStorage.clear();
  closedQuestionSetsPreference.set([]);
  stacksPreference.set({ project: { open: ["files", "terminal"], shares: {} }, report: { open: ["report"], shares: {} }, console: { open: [], shares: {} } });
});

function mount(props: Partial<React.ComponentProps<typeof PanelStack>> = {}) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      <PanelStack
        onViewFile={() => {}}
        owner={{ kind: "project", project: "p" }}
        project={{ id: "p", name: "p" } as Project}
        active
        selectedSessionId="s"
        questionSet="q1"
        focusTerminal={() => {}}
        peek={undefined}
        peekKind={undefined}
        onDismiss={() => {}}
        maximizeArea={{ current: null }}
        {...props}
      />,
    ),
  );
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

const cards = (container: HTMLElement) => Array.from(container.querySelectorAll("[data-panel-card]"), (card) => card.id);

it("never draws the Questions panel in the docked column, whose cards keep their height handle and their own Maximize beside it", () => {
  const container = mount();
  expect(cards(container)).toEqual(["panel-terminal", "panel-files"]);
  expect(container.querySelector("[role=separator]")).not.toBeNull();
  expect(container.querySelectorAll("[aria-label='Maximize panel']")).toHaveLength(2);
});

it("closes the Questions panel for its set, and keeps the maximization, when a column card is maximized", () => {
  const container = mount();
  act(() => container.querySelector<HTMLElement>("#panel-files [aria-label='Maximize panel']")!.click());
  expect(closedQuestionSetsPreference.get()).toEqual(["q1"]);
  expect(stacksPreference.get().project.maximized).toBe("files");
  expect(stacksPreference.get().project.open).toEqual(["terminal", "files"]);
});

it("leaves the Questions panel open, and the shares of the column as they were, when a column card is closed", () => {
  stacksPreference.set({ project: { open: ["terminal", "files"], shares: { terminal: 0.3, files: 0.7 } }, report: { open: ["report"], shares: {} }, console: { open: [], shares: {} } });
  const container = mount();
  act(() => container.querySelector<HTMLElement>("#panel-files [aria-label='Close panel']")!.click());
  expect(closedQuestionSetsPreference.get()).toEqual([]);
  expect(stacksPreference.get().project.open).toEqual(["terminal"]);
  expect(JSON.stringify(stacksPreference.get())).not.toContain("questions");
});

it("draws the Questions panel as the one floating panel at 768px and narrower, with its set and no Maximize", () => {
  const onClose = vi.fn();
  const container = mount({ floating: { stack: { open: ["questions"], shares: {} }, onClose } });
  expect(cards(container)).toEqual(["panel-questions"]);
  expect(container.querySelector("[data-kind=questions]")!.textContent).toBe("q1");
  expect(container.querySelector("[aria-label='Maximize panel']")).toBeNull();
  act(() => container.querySelector<HTMLElement>("[aria-label='Close panel']")!.click());
  expect(onClose).toHaveBeenCalledOnce();
});
