// @vitest-environment jsdom
import React, { act, useState } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { Label } from "./Field";
import { TEXT_AREA_MAX_ROWS } from "./textAreaFit";
import { mount } from "./testSupport";
import { TextArea, TextField } from "./TextField";

/** What jsdom, which lays nothing out, is made to say about a text area: a line `line` px tall, 8px of padding and 1px
 * of border above and below (border-box), and text that wraps at one character per 10px of the width it is measured at. */
interface Layout {
  line: number;
  width: number;
}

/** The hidden box the text is measured in: a `div` put at the start of the page, whatever page it is in. */
const isProbe = (element: Element): element is HTMLDivElement => element instanceof HTMLDivElement && element.getAttribute("aria-hidden") === "true" && element.style.visibility === "hidden" && element.style.whiteSpace === "pre-wrap";
const probes = () => [...document.body.querySelectorAll<HTMLDivElement>("div[aria-hidden=true]")].filter(isProbe);

/** Stubs the measures `TextArea` fits itself by (its computed style, its layout width, and the height its text takes in
 * the measuring box), removed as the test finishes. Returns what the measuring box held each time its height was read. */
function stubLayout(layout: Layout): { measured: string[]; widths: number[] } {
  const real = globalThis.getComputedStyle.bind(globalThis);
  const spy = vi.spyOn(globalThis, "getComputedStyle").mockImplementation((element, pseudo) => {
    const base = real(element, pseudo);
    if (!(element instanceof HTMLTextAreaElement)) return base;
    const overrides: Record<string, string> = {
      lineHeight: `${layout.line}px`,
      fontSize: "14px",
      boxSizing: "border-box",
      paddingTop: "8px",
      paddingBottom: "8px",
      borderTopWidth: "1px",
      borderBottomWidth: "1px",
    };
    return new Proxy(base, {
      get(target, key) {
        if (typeof key === "string" && key in overrides) return overrides[key];
        if (key === "getPropertyValue") return () => "";
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
  const measured: string[] = [];
  const widths: number[] = [];
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this instanceof HTMLTextAreaElement ? layout.width : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (!isProbe(this)) return 0;
      // The box holds the text with a zero-width space after it, which makes a final line break a line of its own.
      const text = this.textContent.replace(/\u200b$/u, "");
      measured.push(text);
      const width = parseFloat(this.style.width);
      widths.push(width);
      const perLine = Math.max(1, Math.floor(width / 10));
      const lines = text.split("\n").reduce((sum, part) => sum + Math.max(1, Math.ceil(part.length / perLine)), 0);
      return lines * layout.line + 16 + 2;
    },
  });
  onTestFinished(() => {
    spy.mockRestore();
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", original);
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalWidth);
  });
  return { measured, widths };
}

/** A ResizeObserver that tells nothing until the test fires it, and remembers what it watches. */
function controllableResizeObservers() {
  const observers: { callback: () => void; targets: Element[]; disconnected: boolean }[] = [];
  vi.stubGlobal("ResizeObserver", class {
    private readonly record: (typeof observers)[number];
    constructor(callback: () => void) {
      this.record = { callback, targets: [], disconnected: false };
      observers.push(this.record);
    }
    observe(target: Element): void {
      this.record.targets.push(target);
    }
    unobserve(): void {}
    disconnect(): void {
      this.record.disconnected = true;
    }
  });
  onTestFinished(() => void vi.unstubAllGlobals());
  return {
    watching: (area: Element) => observers.filter((one) => one.targets.includes(area)),
    fire: (area: Element) => act(() => void observers.filter((one) => one.targets.includes(area) && !one.disconnected).forEach((one) => one.callback())),
  };
}

const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index}`).join("\n");

function Area({ value, ...area }: { value: string } & React.ComponentProps<typeof TextArea>) {
  return (
    <TextField value={value} onChange={() => {}}>
      <Label>Key</Label>
      <TextArea {...area} />
    </TextField>
  );
}

const areaIn = (container: HTMLElement) => container.querySelector("textarea")!;

it("makes the area as tall as its text, by its min-height, with the padding and border it draws", () => {
  stubLayout({ line: 20, width: 300 });
  const { container } = mount(<Area value={lines(5)} rows={3} />);
  expect(areaIn(container).style.minHeight).toBe(`${5 * 20 + 18}px`);
});

it("measures at the width the area is laid out at", () => {
  const { widths } = stubLayout({ line: 20, width: 300 });
  mount(<Area value="text" />);
  expect(widths.length).toBeGreaterThan(0);
  expect(widths.every((width) => width === 300)).toBe(true);
});

it("gives a final line break a line of its own", () => {
  stubLayout({ line: 20, width: 300 });
  const { container } = mount(<Area value={"one\ntwo\n"} />);
  expect(areaIn(container).style.minHeight).toBe(`${3 * 20 + 18}px`);
});

it("stops growing at the most lines the caller allows, 12 by default, and scrolls past them", () => {
  stubLayout({ line: 20, width: 300 });
  const { container } = mount(<Area value={lines(30)} />);
  expect(areaIn(container).style.minHeight).toBe(`${TEXT_AREA_MAX_ROWS * 20 + 18}px`);
  const capped = mount(<Area value={lines(30)} maxRows={5} />);
  expect(areaIn(capped.container).style.minHeight).toBe(`${5 * 20 + 18}px`);
});

it("fits its text again as the field's value is typed or set from outside", () => {
  stubLayout({ line: 20, width: 300 });
  function Typed() {
    const [value, setValue] = useState("");
    return (
      <TextField value={value} onChange={setValue}>
        <Label>Key</Label>
        <TextArea />
      </TextField>
    );
  }
  const typed = mount(<Typed />);
  const typing = areaIn(typed.container);
  expect(typing.style.minHeight).toBe(`${1 * 20 + 18}px`);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(typing, lines(4));
    typing.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(typing.style.minHeight).toBe(`${4 * 20 + 18}px`);

  const outside = mount(<Area value="" />);
  expect(areaIn(outside.container).style.minHeight).toBe(`${1 * 20 + 18}px`);
  outside.render(<Area value={lines(7)} />);
  expect(areaIn(outside.container).style.minHeight).toBe(`${7 * 20 + 18}px`);
});

it("fits its text again after every render, as its face or the most lines it grows to changes", () => {
  const layout: Layout = { line: 20, width: 300 };
  stubLayout(layout);
  const { container, render } = mount(<Area value={lines(10)} maxRows={4} />);
  expect(areaIn(container).style.minHeight).toBe(`${4 * 20 + 18}px`);
  render(<Area value={lines(10)} maxRows={8} />);
  expect(areaIn(container).style.minHeight).toBe(`${8 * 20 + 18}px`);
  // Nothing the area is given changes, but what it is drawn in does.
  layout.line = 30;
  render(<Area value={lines(10)} maxRows={8} />);
  expect(areaIn(container).style.minHeight).toBe(`${8 * 30 + 18}px`);
});

it("fits its text again when its width changes, but not when only its height does", () => {
  const layout: Layout = { line: 20, width: 300 };
  stubLayout(layout);
  const observers = controllableResizeObservers();
  // 60 characters: two lines at 30 characters a line, four at 15.
  const { container } = mount(<Area value={"x".repeat(60)} />);
  const area = areaIn(container);
  expect(observers.watching(area).length).toBeGreaterThan(0);
  expect(area.style.minHeight).toBe(`${2 * 20 + 18}px`);

  // The size changes, the width does not: the text stands on the same lines.
  layout.line = 30;
  observers.fire(area);
  expect(area.style.minHeight).toBe(`${2 * 20 + 18}px`);

  layout.line = 20;
  layout.width = 150;
  observers.fire(area);
  expect(area.style.minHeight).toBe(`${4 * 20 + 18}px`);
});

it("measures in one hidden box that is no text area, stays in the page, and holds no text once it has measured", () => {
  const { measured } = stubLayout({ line: 20, width: 300 });
  const first = mount(<Area value="s3cret key" />);
  mount(<Area value={lines(3)} />);
  expect(measured).toContain("s3cret key");
  const [box, ...others] = probes();
  expect(others).toEqual([]);
  expect(box).toBeDefined();
  expect(box!.tagName).toBe("DIV");
  expect(document.body.firstElementChild).toBe(box);
  // Only the real areas are text areas, and the box keeps none of what it measured.
  expect(document.body.querySelectorAll("textarea")).toHaveLength(2);
  expect(box!.textContent).toBe("");
  first.render(<Area value="another secret" />);
  expect(box!.textContent).toBe("");
});

it("keeps the height the caller gives it and never grows with its text", () => {
  stubLayout({ line: 20, width: 300 });
  const observers = controllableResizeObservers();
  const { container } = mount(<Area value={lines(30)} height={120} />);
  const area = areaIn(container);
  expect(area.style.height).toBe("120px");
  expect(area.style.minHeight).toBe("");
  expect(observers.watching(area)).toHaveLength(0);
});

it("lets go of its min-height when it stops growing or is removed", () => {
  stubLayout({ line: 20, width: 300 });
  const observers = controllableResizeObservers();
  const { container, render } = mount(<Area value={lines(5)} />);
  const area = areaIn(container);
  expect(area.style.minHeight).not.toBe("");
  render(<Area value={lines(5)} height={120} />);
  expect(area.style.minHeight).toBe("");
  render(<Area value={lines(5)} />);
  expect(area.style.minHeight).not.toBe("");
  render(<div />);
  expect(area.style.minHeight).toBe("");
  expect(observers.watching(area).every((one) => one.disconnected)).toBe(true);
});
