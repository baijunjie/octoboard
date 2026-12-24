// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, onTestFinished } from "vitest";

import { visibleText } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { ComposerToolbar } from "./ComposerToolbar";
import { layOutToolbar, NARROW, WIDE } from "./composerToolbarTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** More than a measurement's rounding, so a width this far from the content's is clearly over or under it. */
const MARGIN = 8;
const LONG = "A very long mode name";
const SHORT = "Manual";

/** A toolbar of two buttons as the composer's are: each shows its label, or keeps it from view where compact. */
function setUp({ width = WIDE, label = SHORT } = {}) {
  const layout = layOutToolbar({ width });
  const drawn: boolean[] = [];
  const toolbar = (mode: string) => (
    <ComposerToolbar>
      {(compact) => {
        drawn.push(compact);
        return (
          <>
            <input type="file" hidden />
            <button type="button">{!compact && "Attach files"}</button>
            <button type="button"><span className={compact ? "sr-only" : undefined}>{mode}</span></button>
          </>
        );
      }}
    </ComposerToolbar>
  );
  const container = mountHost(toolbar(label));
  return {
    layout,
    drawn,
    container,
    /** What each button shows. */
    shown: () => [...container.querySelectorAll("button")].map(visibleText),
    say: (mode: string) => container.render(toolbar(mode)),
    /** The width the labels take, read while they are shown. */
    labelled: (mode: string) => {
      container.render(toolbar(mode));
      layout.resize(WIDE);
      return layout.contentWidth();
    },
  };
}

const LABELS = ["Attach files", SHORT];
const ICONS = ["", ""];

describe("ComposerToolbar", () => {
  it("shows the labels while they fit on one line, turns every button compact where they do not, and brings all back on widening", () => {
    const { layout, shown } = setUp();
    expect(shown()).toEqual(LABELS);
    const needed = layout.contentWidth();
    layout.resize(needed + MARGIN);
    expect(shown()).toEqual(LABELS);
    layout.resize(needed - MARGIN);
    expect(shown()).toEqual(ICONS);
    // Wider than the icons take, still short of the labels.
    layout.resize(needed - MARGIN / 2);
    expect(shown()).toEqual(ICONS);
    layout.resize(needed + MARGIN);
    expect(shown()).toEqual(LABELS);
  });

  it("counts the gaps between the items in what one line takes", () => {
    const { layout, shown, container } = setUp();
    const needed = layout.contentWidth();
    (container.firstElementChild as HTMLElement).style.columnGap = `${MARGIN * 4}px`;
    layout.resize(needed + MARGIN);
    expect(shown()).toEqual(ICONS);
  });

  it("settles as icons at a width the labels do not fit, without drawing them again for the same width or content", () => {
    const { layout, shown, drawn, say } = setUp({ width: NARROW });
    expect(shown()).toEqual(ICONS);
    const settled = drawn.length;
    layout.resize(NARROW);
    layout.resize(NARROW);
    say(SHORT);
    expect(shown()).toEqual(ICONS);
    expect(drawn.slice(settled)).not.toContain(false);
  });

  it("measures again as what a compact row says changes, bringing back labels that now fit at the same width", () => {
    const { say, shown, labelled, layout } = setUp();
    const short = labelled(SHORT);
    const long = labelled(LONG);
    layout.resize((short + long) / 2);
    expect(shown()).toEqual(ICONS);
    say(SHORT);
    expect(shown()).toEqual(LABELS);
    say(LONG);
    expect(shown()).toEqual(ICONS);
  });

  it("changes nothing while the row is not laid out", () => {
    const { layout, shown, say } = setUp({ label: LONG });
    layout.resize(0);
    expect(shown()).toEqual(["Attach files", LONG]);
    layout.resize(NARROW);
    layout.resize(0);
    say(SHORT);
    expect(shown()).toEqual(ICONS);
    layout.resize(WIDE);
    expect(shown()).toEqual(LABELS);
  });

  it.each([
    ["brings the labels back where the real font is narrower than the fallback", -MARGIN, 6, ICONS, LABELS],
    ["turns shown labels compact where the real font is wider than the fallback", MARGIN, 10, LABELS, ICONS],
  ])("measures again once the fonts have loaded, and %s", async (_, spare, characterWidth, before, after) => {
    let loaded!: () => void;
    Object.defineProperty(document, "fonts", { configurable: true, value: { ready: new Promise<void>((resolve) => { loaded = resolve; }) } });
    onTestFinished(() => void delete (document as { fonts?: unknown }).fonts);
    const { layout, shown } = setUp();
    layout.resize(layout.contentWidth() + spare);
    expect(shown()).toEqual(before);
    // The width stays, so no resize tells of it.
    layout.setCharacterWidth(characterWidth);
    await act(async () => loaded());
    expect(shown()).toEqual(after);
  });

  it("stops watching its row once it is gone", () => {
    const { layout, container } = setUp();
    const watching = layout.rowObservers();
    expect(watching.length).toBeGreaterThan(0);
    container.render(null);
    expect(watching.every((one) => one.disconnected)).toBe(true);
  });
});
