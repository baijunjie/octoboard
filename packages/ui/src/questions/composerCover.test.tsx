// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { describe, expect, it, vi } from "vitest";

import { ComposerEditor } from "../composer/editor/ComposerEditor";
import { fakeTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { coversComposer, useComposerInUse } from "./composerCover";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("useComposerInUse", () => {
  function Probe() {
    return (
      <>
        <output>{String(useComposerInUse())}</output>
        <div data-region="composer"><textarea /></div>
        <div data-region="terminal"><textarea /></div>
        {/* In no region, as a menu's portal is. */}
        <button type="button">Menu item</button>
      </>
    );
  }

  function mountProbe() {
    fakeTimers();
    const host = mountHost(<Probe />);
    const get = (selector: string) => host.querySelector<HTMLElement>(selector)!;
    const composer = get('[data-region="composer"] textarea');
    const terminal = get('[data-region="terminal"] textarea');
    const menuItem = get("button");
    const focus = (element: HTMLElement) => act(() => element.focus());
    const pointer = (type: string, target: HTMLElement) => act(() => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1 })));
    const nextFrame = () => act(() => void vi.advanceTimersToNextFrame());
    return { inUse: () => get("output").textContent, composer, terminal, menuItem, focus, pointer, nextFrame };
  }

  it("is in use from when the composer takes focus until another region does", () => {
    const { inUse, composer, terminal, focus } = mountProbe();
    expect(inUse()).toBe("false");
    focus(composer);
    expect(inUse()).toBe("true");
    focus(terminal);
    expect(inUse()).toBe("false");
  });

  it("is in use from the start where the composer already has focus", () => {
    const composer = document.body.appendChild(document.createElement("div"));
    composer.dataset.region = "composer";
    composer.appendChild(document.createElement("textarea")).focus();
    const host = mountHost(<Probe />);
    composer.remove();
    expect(host.querySelector("output")!.textContent).toBe("true");
  });

  it("stays in use while focus is in what belongs to no region, or on nothing", () => {
    const { inUse, composer, menuItem, focus } = mountProbe();
    focus(composer);
    focus(menuItem);
    expect(inUse()).toBe("true");
    act(() => menuItem.blur());
    expect(document.activeElement).toBe(document.body);
    expect(inUse()).toBe("true");
  });

  it.each(["pointerup", "pointercancel"])("ends, where focus leaves by a press, only a frame after its %s", (release) => {
    const { inUse, composer, terminal, focus, pointer, nextFrame } = mountProbe();
    focus(composer);
    pointer("pointerdown", terminal);
    focus(terminal);
    nextFrame();
    expect(inUse()).toBe("true");
    pointer(release, terminal);
    expect(inUse()).toBe("true");
    // A second press before that frame holds the change back again.
    pointer("pointerdown", terminal);
    nextFrame();
    expect(inUse()).toBe("true");
    pointer(release, terminal);
    nextFrame();
    expect(inUse()).toBe("false");
    // The press is over: focus moved by the keys ends it at once again.
    focus(composer);
    focus(terminal);
    expect(inUse()).toBe("false");
  });

  it("ends where the window loses focus during the press and its release is never seen", () => {
    const { inUse, composer, terminal, focus, pointer, nextFrame } = mountProbe();
    focus(composer);
    pointer("pointerdown", terminal);
    focus(terminal);
    act(() => void window.dispatchEvent(new Event("blur")));
    nextFrame();
    expect(inUse()).toBe("false");
  });

  it("is not in use where the composer that had focus hands it on in the commit that mounts the reader", () => {
    const terminalField = () => document.querySelector<HTMLElement>('[data-region="terminal"] textarea')!;
    // As the composer of a session switched away from does.
    function LeavingComposer() {
      useLayoutEffect(() => () => terminalField().focus(), []);
      return <div data-region="composer"><textarea /></div>;
    }
    function Reader() {
      return <output>{String(useComposerInUse())}</output>;
    }
    const ui = (switched: boolean) => (
      <>
        {switched ? <Reader /> : <LeavingComposer />}
        <div data-region="terminal"><textarea /></div>
      </>
    );
    const host = mountHost(ui(false));
    act(() => host.querySelector<HTMLElement>('[data-region="composer"] textarea')!.focus());
    host.render(ui(true));
    expect(document.activeElement).toBe(terminalField());
    expect(host.querySelector("output")!.textContent).toBe("false");
  });

  it("stays in use where focus is back in the composer before that frame", () => {
    const { inUse, composer, terminal, focus, pointer, nextFrame } = mountProbe();
    focus(composer);
    pointer("pointerdown", terminal);
    focus(terminal);
    pointer("pointerup", terminal);
    focus(composer);
    nextFrame();
    expect(inUse()).toBe("true");
  });
});

describe("coversComposer", () => {
  const rectFrom = (top: number) => () => new DOMRect(0, top, 500, 80);

  /** A card ending at `cardBottom` over a real composer editor shown from 600, below the composer's own top at 560,
   * its text scrolled by `scrolled` px. */
  function laidOut(cardBottom: number, scrolled = 0) {
    const host = mountHost(
      <>
        <section id="card" />
        <div data-region="composer"><ComposerEditor value="" onChange={() => {}} label="Message" height={80} landing /></div>
      </>,
    );
    const region = host.querySelector<HTMLElement>('[data-region="composer"]')!;
    host.querySelector<HTMLElement>("#card")!.getBoundingClientRect = () => new DOMRect(0, 40, 500, cardBottom - 40);
    region.getBoundingClientRect = rectFrom(560);
    region.querySelectorAll<HTMLElement>("*").forEach((element) => (element.getBoundingClientRect = rectFrom(600)));
    region.querySelector<HTMLElement>("[data-region-landing]")!.getBoundingClientRect = rectFrom(600 - scrolled);
    return coversComposer("card");
  }

  it.each([
    { where: "ends over the editor", cardBottom: 601, covers: true },
    { where: "ends at the editor's top", cardBottom: 600, covers: false },
    { where: "ends over the composer above the editor", cardBottom: 590, covers: false },
  ])("is $covers where the card $where", ({ cardBottom, covers }) => {
    expect(laidOut(cardBottom)).toBe(covers);
  });

  it("is false where the card is clear of an editor whose long text is scrolled", () => {
    expect(laidOut(550, 300)).toBe(false);
  });

  it("is false without a composer", () => {
    const host = mountHost(<section id="card" />);
    host.querySelector<HTMLElement>("#card")!.getBoundingClientRect = () => new DOMRect(0, 40, 500, 700);
    expect(coversComposer("card")).toBe(false);
  });
});
