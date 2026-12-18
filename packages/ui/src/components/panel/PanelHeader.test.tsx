// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";

import { PanelFrameProvider, PanelHeader } from "./PanelHeader";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps the accessible heading, tab and action nodes when the number of columns changes", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const render = (compact: boolean) => act(() => root.render(
    <PanelFrameProvider value={{ compact, canMaximize: true, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
      <PanelHeader title="Terminal" actions={<button>New terminal</button>}>
        <div role="tablist" aria-label="Shell terminals"><button role="tab" aria-selected="true">shell</button></div>
      </PanelHeader>
    </PanelFrameProvider>,
  ));
  render(false);
  const heading = container.querySelector("h2")!;
  const list = container.querySelector("[role=tablist]");
  const tab = container.querySelector<HTMLElement>("[role=tab]")!;
  const action = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "New terminal");
  act(() => tab.focus());
  for (const compact of [true, false]) {
    render(compact);
    expect(container.querySelector("h2")).toBe(heading);
    expect(heading.textContent).toBe("Terminal");
    expect(heading.hasAttribute("aria-hidden")).toBe(false);
    expect(heading.hidden).toBe(false);
    expect(container.querySelector("[role=tablist]")).toBe(list);
    expect(container.querySelector("[role=tab]")).toBe(tab);
    expect(Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "New terminal")).toBe(action);
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab);
  }
});

it("lets only a narrow card's children slot that asks for it take the room the title and controls leave free", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const slotGrows = (growChildren: boolean) => {
    act(() => root.render(
      <PanelFrameProvider value={{ compact: true, canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
        <PanelHeader title="Report" growChildren={growChildren}><b>stamp</b></PanelHeader>
      </PanelFrameProvider>,
    ));
    return container.querySelector("b")!.parentElement!.classList.contains("flex-1");
  };
  expect(slotGrows(false)).toBe(false);
  expect(slotGrows(true)).toBe(true);
});

it("paints the sidebar's colour itself, so it keeps it on a card with another surface", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => root.render(
    <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
      <PanelHeader title="Report" />
    </PanelFrameProvider>,
  ));
  const header = container.querySelector("h2")!.closest(".bg-panel-sidebar");
  expect(header).not.toBeNull();
  expect(container.contains(header)).toBe(true);
  expect(header!.querySelector("h2")).not.toBeNull();
});
