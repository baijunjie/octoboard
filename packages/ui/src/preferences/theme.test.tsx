// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { loadInRemoteWindow } from "../test/remoteWindow";
import { ACCENT_COLORS, accentColor } from "./accentColor";
import { OWN_DEFAULT } from "./persistedPreference";
import { ThemeProvider, themeChoice, useOctoboardTheme } from "./theme";

type ThemeValue = ReturnType<typeof useOctoboardTheme>;

/** The OS's colour scheme as the window asks for it: `set` changes it and tells whoever listens. */
function stubSystemTheme(initial: "light" | "dark") {
  let dark = initial === "dark";
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    get matches() {
      return media === "(prefers-color-scheme: dark)" && dark;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    set(next: "light" | "dark") {
      dark = next === "dark";
      act(() => listeners.forEach((listener) => listener()));
    },
    listening: () => listeners.size,
  };
}

/** Mounts a `ThemeProvider` around a probe that hands out what `useOctoboardTheme` gives; `unmount` ends it early. */
function mountTheme() {
  const seen: { current?: ThemeValue } = {};
  function Probe(): null {
    seen.current = useOctoboardTheme();
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let mounted = true;
  const unmount = () => {
    if (!mounted) return;
    mounted = false;
    act(() => root.unmount());
    container.remove();
  };
  onTestFinished(unmount);
  act(() =>
    root.render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    ),
  );
  return { theme: () => seen.current!, unmount };
}

const htmlClasses = () => Array.from(document.documentElement.classList).sort();

beforeEach(() => {
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-theme");
});

afterEach(() => {
  act(() => themeChoice.set("system"));
  act(() => accentColor.set("blue"));
  delete document.documentElement.dataset.accent;
  document.documentElement.style.removeProperty("--accent-preset");
  localStorage.clear();
  vi.unstubAllGlobals();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-theme");
});

describe("the theme choice", () => {
  it("is kept under heroui-theme, with nothing stored for system", () => {
    themeChoice.set("dark");
    expect(localStorage.getItem("heroui-theme")).toBe("dark");
    themeChoice.set("light");
    expect(localStorage.getItem("heroui-theme")).toBe("light");
    themeChoice.set("system");
    expect(localStorage.getItem("heroui-theme")).toBeNull();
  });

  it("reads a stored value it does not know as system, and one it knows as itself", () => {
    const stored = (raw: string | null) => window.dispatchEvent(new StorageEvent("storage", { key: "heroui-theme", newValue: raw, storageArea: localStorage }));
    stored("dark");
    expect(themeChoice.get()).toBe("dark");
    stored("purple");
    expect(themeChoice.get()).toBe("system");
    stored("light");
    expect(themeChoice.get()).toBe("light");
    stored(null);
    expect(themeChoice.get()).toBe("system");
  });

  it("is kept as the window's own system, not as no entry, in a remote daemon's window, which then no longer falls back to the local window's choice", async () => {
    localStorage.setItem("heroui-theme", "dark");
    onTestFinished(() => localStorage.clear());
    const remote = await loadInRemoteWindow("me@host", () => import("./theme"));
    expect(remote.themeChoice.get()).toBe("dark");
    remote.themeChoice.set("system");
    expect(localStorage.getItem("heroui-theme@me@host")).toBe(OWN_DEFAULT);
    expect(localStorage.getItem("heroui-theme")).toBe("dark");
    const reopened = await loadInRemoteWindow("me@host", () => import("./theme"));
    expect(reopened.themeChoice.get()).toBe("system");
  });
});

describe("ThemeProvider", () => {
  it("applies accent changes immediately and keeps them across system and explicit theme changes", () => {
    const system = stubSystemTheme("light");
    const { theme } = mountTheme();
    const root = document.documentElement;
    expect(root.dataset.accent).toBe("blue");
    act(() => accentColor.set("orange"));
    expect(root.dataset.accent).toBe("orange");
    expect(root.style.getPropertyValue("--accent-preset")).toBe(ACCENT_COLORS.orange);
    expect(theme()).toMatchObject({ choice: "system", resolved: "light" });
    system.set("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(root.dataset.accent).toBe("orange");
    expect(root.style.getPropertyValue("--accent-preset")).toBe(ACCENT_COLORS.orange);
    act(() => theme().setChoice("light"));
    expect(root.dataset.accent).toBe("orange");
    act(() => accentColor.set("blue"));
    expect(root.dataset.accent).toBe("blue");
    expect(root.style.getPropertyValue("--accent-preset")).toBe(ACCENT_COLORS.blue);
    expect(theme().choice).toBe("light");
  });

  it("resolves to the choice when it is light or dark, whatever the system is", () => {
    stubSystemTheme("dark");
    const { theme } = mountTheme();
    act(() => themeChoice.set("light"));
    expect(theme()).toMatchObject({ choice: "light", resolved: "light" });
    act(() => themeChoice.set("dark"));
    expect(theme()).toMatchObject({ choice: "dark", resolved: "dark" });
  });

  it("resolves system to the OS's scheme and follows its changes", () => {
    const system = stubSystemTheme("dark");
    const { theme } = mountTheme();
    expect(theme()).toMatchObject({ choice: "system", resolved: "dark" });
    system.set("light");
    expect(theme()).toMatchObject({ choice: "system", resolved: "light" });
    expect(htmlClasses()).toEqual(["light"]);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("puts the resolved class and data-theme on html and takes the other class off", () => {
    stubSystemTheme("light");
    document.documentElement.classList.add("dark", "other");
    mountTheme();
    expect(htmlClasses()).toEqual(["light", "other"]);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    act(() => themeChoice.set("dark"));
    expect(htmlClasses()).toEqual(["dark", "other"]);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("sets the preference from setChoice, which stores it", () => {
    stubSystemTheme("light");
    const { theme } = mountTheme();
    act(() => theme().setChoice("dark"));
    expect(themeChoice.get()).toBe("dark");
    expect(localStorage.getItem("heroui-theme")).toBe("dark");
    expect(theme().resolved).toBe("dark");
  });

  it("stops listening to the OS when it unmounts", () => {
    const system = stubSystemTheme("light");
    const { unmount } = mountTheme();
    expect(system.listening()).toBeGreaterThan(0);
    unmount();
    expect(system.listening()).toBe(0);
  });

  it("refuses its hook outside a provider", () => {
    stubSystemTheme("light");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const container = document.createElement("div");
    const root = createRoot(container);
    function Bare(): null {
      useOctoboardTheme();
      return null;
    }
    expect(() => act(() => root.render(<Bare />))).toThrow("useOctoboardTheme() called outside a ThemeProvider");
    act(() => root.unmount());
  });
});
