// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished } from "vitest";

import { CLIENT_SETTING_SCOPE, createPersistedPreference } from "../preferences/persistedPreference";
import { useViewChoice } from "./useViewChoice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type View = "a" | "b";
const KEY = "test.viewChoice";
// `b` is the stored one: only it is written, `a` clears the key, as the viewer's own choices do.
const preference = createPersistedPreference<View>(KEY, (raw) => (raw === "b" ? "b" : "a"), (value) => (value === "b" ? value : null), CLIENT_SETTING_SCOPE);

beforeEach(() => {
  preference.set("a");
  localStorage.clear();
});

/** Renders the hook with `props` and returns what it gives, as of the latest render, and a way to render it again. */
function mount(props: { resetKey: string; line?: number }) {
  const latest: { view?: View; choose?: (view: View) => void } = {};
  const Probe = ({ resetKey, line }: { resetKey: string; line?: number }) => {
    [latest.view, latest.choose] = useViewChoice(preference, resetKey, line, "b");
    return null;
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const render = (next: { resetKey: string; line?: number }) => act(() => root.render(createElement(Probe, next)));
  render(props);
  return { latest, render };
}

it("gives the stored preference, and the preference's own default until one is stored", () => {
  expect(mount({ resetKey: "f" }).latest.view).toBe("a");
  preference.set("b");
  expect(mount({ resetKey: "f" }).latest.view).toBe("b");
});

it("gives the view that has lines when the file is opened at a line, whatever the stored preference, and stores nothing", () => {
  const { latest } = mount({ resetKey: "f", line: 3 });
  expect(latest.view).toBe("b");
  expect(localStorage.getItem(KEY)).toBeNull();
});

it("takes a chosen view, and stores it", () => {
  const { latest } = mount({ resetKey: "f" });
  act(() => latest.choose!("b"));
  expect(latest.view).toBe("b");
  expect(localStorage.getItem(KEY)).toBe("b");
  act(() => latest.choose!("a"));
  expect(latest.view).toBe("a");
  expect(localStorage.getItem(KEY)).toBeNull();
});

it("keeps a view chosen for a file at a line while it stays at that line, and gives the view for a line again at another line", () => {
  const { latest, render } = mount({ resetKey: "f", line: 3 });
  act(() => latest.choose!("a"));
  expect(latest.view).toBe("a");
  render({ resetKey: "f", line: 3 });
  expect(latest.view).toBe("a");
  render({ resetKey: "f", line: 4 });
  expect(latest.view).toBe("b");
});

it("does not carry a choice over to another file, which takes the stored preference or its line's view", () => {
  const { latest, render } = mount({ resetKey: "f" });
  act(() => latest.choose!("b"));
  preference.set("a");
  render({ resetKey: "g" });
  expect(latest.view).toBe("a");
  render({ resetKey: "g", line: 1 });
  expect(latest.view).toBe("b");
  act(() => latest.choose!("a"));
  render({ resetKey: "h", line: 1 });
  expect(latest.view).toBe("b");
});
