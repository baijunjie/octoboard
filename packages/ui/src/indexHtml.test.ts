// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import page from "../index.html?raw";
import { OWN_DEFAULT } from "./preferences/persistedPreference";

/** The inline script that puts the theme on `<html>` before the first paint, which repeats what the theme preference
 * resolves because nothing else can run that early. */
const BOOTSTRAP = (() => {
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]).filter((script) => script.includes("data-theme-choice"));
  if (scripts.length !== 1) throw new Error(`expected one theme bootstrap script in index.html, found ${scripts.length}`);
  return scripts[0];
})();

type WindowSetup = { name: string; tauri: boolean; search: string };
const WINDOWS: WindowSetup[] = [
  { name: "a page outside the shell", tauri: false, search: "?remote=Host&daemon=me%40host" },
  { name: "the local daemon's window", tauri: true, search: "" },
  { name: "a remote daemon's window", tauri: true, search: "?remote=Host&daemon=me%40host" },
  { name: "a remote window with no daemon identity", tauri: true, search: "?remote=Host" },
  { name: "the flyout", tauri: true, search: "?remote=Host&daemon=me%40host&flyout=1" },
];

/** Opens the page the way the shell would (or a browser), with `entries` in `localStorage`, and the OS on `osTheme`. */
function openPage({ tauri, search }: WindowSetup, entries: Record<string, string | undefined>, osTheme: "light" | "dark" = "light"): void {
  window.history.replaceState(null, "", `/${search}`);
  if (tauri) Reflect.set(window, "__TAURI_INTERNALS__", {});
  else Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  localStorage.clear();
  for (const [key, value] of Object.entries(entries)) if (value !== undefined) localStorage.setItem(key, value);
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: media === "(prefers-color-scheme: dark)" && osTheme === "dark" }));
}

/** Runs the bootstrap script on a bare `<html>` and says what it left there. */
function bootstrap() {
  const root = document.documentElement;
  root.className = "";
  root.removeAttribute("data-theme");
  root.removeAttribute("data-theme-choice");
  new Function(BOOTSTRAP)();
  return { classes: [...root.classList], theme: root.getAttribute("data-theme"), choice: root.getAttribute("data-theme-choice") };
}

afterEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  vi.unstubAllGlobals();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-theme-choice");
});

const [OUTSIDE, LOCAL, REMOTE, NO_IDENTITY, FLYOUT] = WINDOWS;

describe("the theme bootstrap in index.html", () => {
  it.each([
    [LOCAL, { "heroui-theme": "dark" }, "dark"],
    [LOCAL, { "heroui-theme": "light", "heroui-theme@me@host": "dark" }, "light"],
    [REMOTE, { "heroui-theme@me@host": "dark", "heroui-theme": "light" }, "dark"],
    [REMOTE, { "heroui-theme": "dark" }, "dark"],
    [REMOTE, { "heroui-theme@me@host": OWN_DEFAULT, "heroui-theme": "dark" }, "system"],
    [REMOTE, { "heroui-theme@me@host": "purple", "heroui-theme": "dark" }, "system"],
    [REMOTE, {}, "system"],
    [NO_IDENTITY, { "heroui-theme": "dark", "heroui-theme@me@host": "light" }, "dark"],
    [FLYOUT, { "heroui-theme": "dark", "heroui-theme@me@host": "light" }, "dark"],
    [OUTSIDE, { "heroui-theme": "dark", "heroui-theme@me@host": "light" }, "dark"],
  ] as const)("in %j reads %j as the choice %s", (window_, entries, choice) => {
    openPage(window_, entries);
    expect(bootstrap().choice).toBe(choice);
  });

  it.each([
    ["light", "light", "light"],
    ["dark", "light", "dark"],
    ["system", "dark", "dark"],
    ["system", "light", "light"],
  ] as const)("puts the resolved theme of the choice %s with the OS on %s as the class and data-theme, which is %s", (choice, os, resolved) => {
    openPage(REMOTE, { "heroui-theme@me@host": choice === "system" ? OWN_DEFAULT : choice }, os);
    expect(bootstrap()).toEqual({ classes: [resolved], theme: resolved, choice });
  });

  it("agrees with the theme preference on the choice in every window and with every stored entry", async () => {
    const bare = [undefined, "light", "dark", "purple"];
    const own = [undefined, "light", "dark", OWN_DEFAULT, "purple"];
    for (const window_ of WINDOWS) {
      for (const bareEntry of bare) {
        for (const ownEntry of own) {
          openPage(window_, { "heroui-theme": bareEntry, "heroui-theme@me@host": ownEntry });
          const fromScript = bootstrap().choice;
          // The entry's own steps: the identity the window kind gives, then the preference created under it.
          vi.resetModules();
          const { daemonIdentity } = await import("./platform/windowKind");
          const { setPreferenceDaemonIdentity } = await import("./preferences/persistedPreference");
          setPreferenceDaemonIdentity(daemonIdentity());
          const { themeChoice } = await import("./preferences/theme");
          expect(fromScript, `${window_.name}, bare ${bareEntry}, own ${ownEntry}`).toBe(themeChoice.get());
        }
      }
    }
  });
});
