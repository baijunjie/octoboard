// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { useStackedAttachments } from "./useStackedAttachments";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The widths a jsdom element reports: `data-width` for `offsetWidth` and `clientWidth` alike (jsdom has no layout). */
const widthOf = (element: HTMLElement) => Number(element.getAttribute("data-width") ?? 0);

let observers: Array<{ callback: () => void; observed: Element[]; disconnected: boolean }> = [];

beforeEach(() => {
  observers = [];
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return widthOf(this); });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return widthOf(this); });
  vi.stubGlobal("ResizeObserver", class {
    readonly record = { callback: () => {}, observed: [] as Element[], disconnected: false };
    constructor(callback: () => void) {
      this.record.callback = callback;
      observers.push(this.record);
    }
    observe(element: Element) { this.record.observed.push(element); }
    unobserve() {}
    disconnect() { this.record.disconnected = true; }
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Toolbar({ present, toolbar, others }: { present: boolean; toolbar: number; others: number[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const stacked = useStackedAttachments(ref, present);
  return (
    <div ref={ref} style={{ columnGap: "8px" }} data-width={toolbar} data-stacked={String(stacked)}>
      <div data-attachments="" data-width={500} />
      {others.map((width, index) => <span key={index} data-width={width} />)}
    </div>
  );
}

function mount(props: { present?: boolean; toolbar: number; others: number[] }) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (next: typeof props) => act(() => root.render(<Toolbar present={next.present ?? true} toolbar={next.toolbar} others={next.others} />));
  render(props);
  const stacked = () => container.firstElementChild!.getAttribute("data-stacked") === "true";
  return { stacked, container, render };
}

describe("useStackedAttachments", () => {
  it("leaves the row beside the controls where at least 64px stay free after the controls and their gaps", () => {
    // 400 - (100 + 100 + 2 gaps of 8) = 184 free.
    expect(mount({ toolbar: 400, others: [100, 100] }).stacked()).toBe(false);
    // 280 - 216 = 64 free: exactly the least width.
    expect(mount({ toolbar: 280, others: [100, 100] }).stacked()).toBe(false);
  });

  it("puts the row on a line of its own where less than 64px would be left", () => {
    expect(mount({ toolbar: 279, others: [100, 100] }).stacked()).toBe(true);
    expect(mount({ toolbar: 250, others: [100, 100] }).stacked()).toBe(true);
  });

  it("does not count the attachment row itself, nor a control that takes no width", () => {
    // The row (500 wide) and a hidden control (0) are ignored: 300 - (100 + 8) = 192 free.
    expect(mount({ toolbar: 300, others: [100, 0] }).stacked()).toBe(false);
  });

  it("is not stacked while the toolbar has no layout, as in jsdom", () => {
    expect(mount({ toolbar: 0, others: [100, 100] }).stacked()).toBe(false);
  });

  it("is not stacked while there are no attachments, however narrow the toolbar", () => {
    expect(mount({ present: false, toolbar: 100, others: [100, 100] }).stacked()).toBe(false);
  });

  it("follows the attachments coming and going", () => {
    const { stacked, render } = mount({ toolbar: 200, others: [100, 100], present: false });
    expect(stacked()).toBe(false);
    render({ toolbar: 200, others: [100, 100], present: true });
    expect(stacked()).toBe(true);
    render({ toolbar: 200, others: [100, 100], present: false });
    expect(stacked()).toBe(false);
  });

  it("measures again when the toolbar or one of its controls is resized", () => {
    const { stacked, container } = mount({ toolbar: 400, others: [100, 100] });
    const observer = observers.at(-1)!;
    expect(observer.observed).toContain(container.firstElementChild);
    expect(observer.observed).toHaveLength(3);
    expect(stacked()).toBe(false);
    act(() => {
      container.firstElementChild!.setAttribute("data-width", "230");
      observer.callback();
    });
    expect(stacked()).toBe(true);
    act(() => {
      container.firstElementChild!.setAttribute("data-width", "400");
      observer.callback();
    });
    expect(stacked()).toBe(false);
  });

  it("stops observing once the toolbar goes", () => {
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    act(() => root.render(<Toolbar present toolbar={400} others={[100]} />));
    const observer = observers.at(-1)!;
    expect(observer.disconnected).toBe(false);
    act(() => root.unmount());
    container.remove();
    expect(observer.disconnected).toBe(true);
  });
});
