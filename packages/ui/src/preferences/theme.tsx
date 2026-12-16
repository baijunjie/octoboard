import React, { createContext, useContext, useLayoutEffect, useSyncExternalStore } from "react";

import { ACCENT_COLORS, accentColor } from "./accentColor";
import { CLIENT_SETTING_SCOPE, createPersistedPreference } from "./persistedPreference";
import { PREFERENCE_KEYS } from "./preferenceKeys";

/** The user's stated intent — "system" means follow the OS, the other two are an explicit override. */
export type ThemeChoice = "light" | "dark" | "system";

interface ThemeContextValue {
  /** The user's stated intent, for the sidebar control to show which of the three is active. */
  choice: ThemeChoice;
  /** What "system" resolves to right now, or just `choice` when it is not "system" — what
   * everything that cannot use CSS alone (the terminal's xterm instance, a code block's highlighting)
   * needs to match the theme. */
  resolved: "light" | "dark";
  setChoice: (choice: ThemeChoice) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

function parseThemeChoice(raw: string | null): ThemeChoice {
  return raw === "light" || raw === "dark" ? raw : "system";
}

/** The appearance, a setting each window keeps under its daemon (`CLIENT_SETTING_SCOPE`); "system" is stored as no
 * entry (`OWN_DEFAULT` under a remote daemon's key). `index.html`'s bootstrap script reads it too, under the same
 * scope, and has to stay in step with it. */
export const themeChoice = createPersistedPreference<ThemeChoice>(
  PREFERENCE_KEYS.theme,
  parseThemeChoice,
  (value) => (value === "system" ? null : value),
  CLIENT_SETTING_SCOPE,
);

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribeSystemTheme(listener: () => void): () => void {
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function systemTheme(): "light" | "dark" {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

/**
 * Applies the theme's class and `data-theme` attribute to `<html>` for whichever screen is mounted — `StartupScreen`
 * included, since `main.tsx` renders it in place of `App` until a daemon address is known, and the theme has to read
 * right there too. It writes them in a layout effect, before paint; `index.html`'s bootstrap script already put the
 * same ones there before any of this ran. The accent is needed only once there are controls to paint.
 *
 * Must wrap everything that reads `useOctoboardTheme`.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const choice = themeChoice.useValue();
  const accent = accentColor.useValue();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.accent = accent;
    root.style.setProperty("--accent-preset", ACCENT_COLORS[accent]);
  }, [accent]);
  const system = useSyncExternalStore(subscribeSystemTheme, systemTheme);
  const resolved = choice === "system" ? system : choice;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.remove(resolved === "dark" ? "light" : "dark");
    root.classList.add(resolved);
    root.setAttribute("data-theme", resolved);
  }, [resolved]);
  const value: ThemeContextValue = { choice, resolved, setChoice: (next) => themeChoice.set(next) };
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useOctoboardTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("useOctoboardTheme() called outside a ThemeProvider");
  return value;
}
