// @vitest-environment jsdom
import { act, useEffect } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { clampComposerHeight, COMPOSER_DEFAULT_HEIGHT, COMPOSER_MIN_HEIGHT, composerMaxHeight, editorHeightOfRows, resetComposerHeight, useComposerHeight, type ComposerHeight } from "./composerHeight";

const seen: { current?: ComposerHeight } = {};
/** Hands the hook's latest answer to `seen` after each commit. */
function Probe() {
  const height = useComposerHeight();
  useEffect(() => {
    seen.current = height;
  });
  return null;
}

function setWindowHeight(height: number) {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

afterEach(() => {
  act(() => seen.current?.reset());
  localStorage.clear();
  setWindowHeight(768);
});

describe("the composer's editor height bounds", () => {
  it("takes 22px a row and 14px of frame: one row at the smallest, as tall as a desktop Input, three by default", () => {
    expect(editorHeightOfRows(1)).toBe(36);
    expect(editorHeightOfRows(5)).toBe(124);
    expect(COMPOSER_MIN_HEIGHT).toBe(editorHeightOfRows(1));
    expect(COMPOSER_DEFAULT_HEIGHT).toBe(editorHeightOfRows(3));
  });

  it("allows one line at least and half of the window at most, never less than one line", () => {
    expect(composerMaxHeight(800)).toBe(400);
    expect(composerMaxHeight(801)).toBe(400);
    expect(composerMaxHeight(40)).toBe(COMPOSER_MIN_HEIGHT);
    expect(clampComposerHeight(5, 800)).toBe(COMPOSER_MIN_HEIGHT);
    expect(clampComposerHeight(250, 800)).toBe(250);
    expect(clampComposerHeight(900, 800)).toBe(400);
  });
});

describe("useComposerHeight", () => {
  it("starts at three lines, between one line and half the window", () => {
    setWindowHeight(800);
    mountHost(<Probe />, { daemon: testDaemon() });
    expect(seen.current).toMatchObject({ height: COMPOSER_DEFAULT_HEIGHT, min: COMPOSER_MIN_HEIGHT, max: 400 });
  });

  it("keeps a chosen height, clamped to the bounds, in the client's storage", () => {
    setWindowHeight(800);
    mountHost(<Probe />, { daemon: testDaemon() });
    act(() => seen.current!.setHeight(200));
    expect(seen.current!.height).toBe(200);
    expect(localStorage.getItem(PREFERENCE_KEYS.composerHeight)).toBe("200");
    act(() => seen.current!.setHeight(1000));
    expect(seen.current!.height).toBe(400);
    act(() => seen.current!.setHeight(2));
    expect(seen.current!.height).toBe(COMPOSER_MIN_HEIGHT);
  });

  it("stores a height only when the drag that sets it ends", () => {
    mountHost(<Probe />, { daemon: testDaemon() });
    act(() => seen.current!.setHeight(150, { persist: false }));
    expect(seen.current!.height).toBe(150);
    expect(localStorage.getItem(PREFERENCE_KEYS.composerHeight)).toBeNull();
    act(() => seen.current!.persist());
    expect(localStorage.getItem(PREFERENCE_KEYS.composerHeight)).toBe("150");
  });

  it("holds the chosen height within a window made shorter and gives it back as the window grows again", () => {
    setWindowHeight(800);
    mountHost(<Probe />, { daemon: testDaemon() });
    act(() => seen.current!.setHeight(350));
    setWindowHeight(500);
    expect(seen.current).toMatchObject({ height: 250, max: 250 });
    setWindowHeight(800);
    expect(seen.current!.height).toBe(350);
  });

  it("returns to the default on reset", () => {
    mountHost(<Probe />, { daemon: testDaemon() });
    act(() => seen.current!.setHeight(200));
    act(() => seen.current!.reset());
    expect(seen.current!.height).toBe(COMPOSER_DEFAULT_HEIGHT);
    expect(localStorage.getItem(PREFERENCE_KEYS.composerHeight)).toBeNull();
  });

  it("is returned to the default by resetComposerHeight for a window that is open, as it is for the next window a test mounts", () => {
    mountHost(<Probe />, { daemon: testDaemon() });
    act(() => seen.current!.setHeight(200));
    expect(localStorage.getItem(PREFERENCE_KEYS.composerHeight)).toBe("200");
    act(() => resetComposerHeight());
    expect(seen.current!.height).toBe(COMPOSER_DEFAULT_HEIGHT);
    expect(localStorage.getItem(PREFERENCE_KEYS.composerHeight)).toBeNull();
  });
});
