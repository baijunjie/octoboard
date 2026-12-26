// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SESSION_ORDER } from "../sessions/order";
import { loadInRemoteWindow } from "../test/remoteWindow";
import { createPersistedPreference, OWN_DEFAULT, type PersistedPreference, setPreferenceDaemonIdentity, storageKeyFor } from "./persistedPreference";
import { PREFERENCE_KEYS } from "./preferenceKeys";

/** A text preference that falls back to `fallback`. */
const parse = (fallback?: string) => (raw: string | null): string | undefined => raw ?? fallback;
const serialize = (value: string | undefined): string | null => value ?? null;

/** Opens the page as the entry does for a window: the local daemon's, or with `remote` the window of the daemon
 * `identity` names, whose identity the entry hands in. */
function openWindow(remote?: { identity: string }): void {
  setPreferenceDaemonIdentity(remote?.identity);
}

/** What another window storing `value` at `key` sends this one. */
function storedElsewhere(key: string, value: string | null): void {
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: value, storageArea: localStorage }));
}

afterEach(() => {
  localStorage.clear();
  setPreferenceDaemonIdentity(undefined);
});

describe("a daemon's preference", () => {
  it("is kept under the bare key in the local daemon's window, so what it kept before stays", () => {
    openWindow();
    localStorage.setItem("p.workspace", "c1");
    const workspace = createPersistedPreference<string | undefined>("p.workspace", parse(), serialize, { scope: "daemon" });
    expect(workspace.get()).toBe("c1");
    workspace.set("c2");
    expect(localStorage.getItem("p.workspace")).toBe("c2");
  });

  it("is kept under the daemon's identity in another daemon's window, which neither changes nor removes the local one's", () => {
    localStorage.setItem("p.workspace", "local");
    openWindow({ identity: "me@host" });
    const workspace = createPersistedPreference<string | undefined>("p.workspace", parse(), serialize, { scope: "daemon" });
    expect(workspace.get()).toBeUndefined();
    workspace.set("remote");
    expect(localStorage.getItem("p.workspace@me@host")).toBe("remote");
    workspace.set(undefined);
    expect(localStorage.getItem("p.workspace@me@host")).toBeNull();
    expect(localStorage.getItem("p.workspace")).toBe("local");
  });

  it("takes no change another window stores, which is another daemon's", () => {
    openWindow();
    const workspace = createPersistedPreference<string | undefined>("p.workspace", parse("none"), serialize, { scope: "daemon" });
    storedElsewhere("p.workspace", "elsewhere");
    expect(workspace.get()).toBe("none");
  });

  it("starts from the application's value when it inherits and the daemon has none of its own yet", () => {
    localStorage.setItem("p.width", "300");
    openWindow({ identity: "me@host" });
    expect(createPersistedPreference<string | undefined>("p.width", parse("default"), serialize, { scope: "daemon", inherit: true }).get()).toBe("300");
    expect(createPersistedPreference<string | undefined>("p.width", parse("default"), serialize, { scope: "daemon" }).get()).toBe("default");
    localStorage.setItem("p.width@me@host", "500");
    expect(createPersistedPreference<string | undefined>("p.width", parse("default"), serialize, { scope: "daemon", inherit: true }).get()).toBe("500");
  });

  it("is kept under the bare key until the entry hands in an identity", () => {
    expect(storageKeyFor("p.workspace", "daemon")).toBe("p.workspace");
    expect(storageKeyFor("p.workspace", "daemon", "me@host")).toBe("p.workspace@me@host");
  });
});

describe("an application preference", () => {
  it("is kept under the bare key in every window", () => {
    openWindow({ identity: "me@host" });
    const size = createPersistedPreference<string | undefined>("p.size", parse("12"), serialize);
    size.set("14");
    expect(localStorage.getItem("p.size")).toBe("14");
  });

  it("takes up a change another window stores, and tells its subscribers", () => {
    openWindow({ identity: "me@host" });
    const size = createPersistedPreference<string | undefined>("p.size", parse("12"), serialize);
    const calls: string[] = [];
    size.subscribe(() => calls.push(`changed to ${size.get()}`));
    storedElsewhere("p.other", "99");
    storedElsewhere("p.size", "16");
    expect(size.get()).toBe("16");
    storedElsewhere("p.size", null);
    expect(size.get()).toBe("12");
    expect(calls).toEqual(["changed to 16", "changed to 12"]);
  });
});

describe("following another window's storage", () => {
  it("is not done by a daemon's preference until asked, and then only for its own key", () => {
    openWindow();
    const workspace = createPersistedPreference<string | undefined>("p.followed", parse(), serialize, { scope: "daemon" });
    const other = createPersistedPreference<string | undefined>("p.other", parse(), serialize, { scope: "daemon" });
    storedElsewhere("p.followed", "x");
    expect(workspace.get()).toBeUndefined();
    workspace.followStorage?.();
    workspace.followStorage?.();
    storedElsewhere("p.followed", "y");
    storedElsewhere("p.other", "z");
    expect(workspace.get()).toBe("y");
    expect(other.get()).toBeUndefined();
  });
});

describe("a daemon's preference that follows", () => {
  it("takes up a change another window stores under its key, and tells its subscribers, in the local daemon's window", () => {
    openWindow();
    const size = createPersistedPreference<string | undefined>("p.size", parse("12"), serialize, { scope: "daemon", follow: true });
    const calls: string[] = [];
    size.subscribe(() => calls.push(`changed to ${size.get()}`));
    storedElsewhere("p.other", "99");
    storedElsewhere("p.size", "16");
    expect(size.get()).toBe("16");
    storedElsewhere("p.size", null);
    expect(size.get()).toBe("12");
    expect(calls).toEqual(["changed to 16", "changed to 12"]);
  });

  it("takes up a change under its daemon's key in a remote daemon's window, and none under the bare key, which is the local window's", () => {
    openWindow({ identity: "me@host" });
    const size = createPersistedPreference<string | undefined>("p.size", parse("12"), serialize, { scope: "daemon", follow: true });
    storedElsewhere("p.size", "16");
    expect(size.get()).toBe("12");
    storedElsewhere("p.size@me@host", "18");
    expect(size.get()).toBe("18");
    storedElsewhere("p.size@other@host", "20");
    expect(size.get()).toBe("18");
  });
});

describe("a daemon's preference that inherits", () => {
  const inheriting = { scope: "daemon", inherit: true, follow: true } as const;
  /** A preference whose default is stored as nothing, as most are. */
  const make = (scope: Parameters<typeof createPersistedPreference>[3]) => createPersistedPreference<string | undefined>("p.size", parse("12"), serialize, scope);

  it("stores a value of nothing as the window's own default in a remote daemon's window, and reads it back without the local window's value", () => {
    localStorage.setItem("p.size", "14");
    openWindow({ identity: "me@host" });
    const size = make(inheriting);
    expect(size.get()).toBe("14");
    size.set(undefined);
    expect(localStorage.getItem("p.size@me@host")).toBe(OWN_DEFAULT);
    expect(localStorage.getItem("p.size")).toBe("14");
    expect(make(inheriting).get()).toBe("12");
  });

  it("reads the own default another window of the daemon stores as the default, not as the marker's text", () => {
    localStorage.setItem("p.size", "14");
    openWindow({ identity: "me@host" });
    const size = make(inheriting);
    storedElsewhere("p.size@me@host", OWN_DEFAULT);
    expect(size.get()).toBe("12");
  });

  it("still removes the entry for a value of nothing in the local daemon's window", () => {
    openWindow();
    const size = make(inheriting);
    size.set("14");
    size.set(undefined);
    expect(localStorage.getItem("p.size")).toBeNull();
  });

  it("does not copy the local window's value under its own key, so the next load follows the local window's change", () => {
    localStorage.setItem("p.size", "14");
    openWindow({ identity: "me@host" });
    expect(make(inheriting).get()).toBe("14");
    expect(localStorage.getItem("p.size@me@host")).toBeNull();
    localStorage.setItem("p.size", "16");
    expect(make(inheriting).get()).toBe("16");
  });
});

describe("a daemon's preference that inherits once", () => {
  const once = { scope: "daemon", inherit: "once", follow: true } as const;
  /** A preference whose default, 12, is stored as nothing. */
  const make = () => createPersistedPreference<string | undefined>("p.size", parse("12"), (value) => (value === "12" ? null : serialize(value)), once);

  it("keeps what it started from under its own key, so a later change of the local window's does not reach the next load", () => {
    localStorage.setItem("p.size", "14");
    openWindow({ identity: "me@host" });
    expect(make().get()).toBe("14");
    expect(localStorage.getItem("p.size@me@host")).toBe("14");
    localStorage.setItem("p.size", "16");
    expect(make().get()).toBe("14");
  });

  it("keeps the default as the window's own default when the local window has no value either", () => {
    openWindow({ identity: "me@host" });
    expect(make().get()).toBe("12");
    expect(localStorage.getItem("p.size@me@host")).toBe(OWN_DEFAULT);
    localStorage.setItem("p.size", "16");
    expect(make().get()).toBe("12");
  });

  it("takes nothing from the local window where the daemon already has an entry, and writes nothing over it", () => {
    localStorage.setItem("p.size", "14");
    localStorage.setItem("p.size@me@host", "18");
    openWindow({ identity: "me@host" });
    expect(make().get()).toBe("18");
    expect(localStorage.getItem("p.size@me@host")).toBe("18");
  });

  it("writes nothing in the local daemon's window until the value is set, and then under the bare key", () => {
    openWindow();
    const size = make();
    expect(localStorage.length).toBe(0);
    size.set("14");
    expect(localStorage.getItem("p.size")).toBe("14");
    expect(localStorage.length).toBe(1);
  });

  it("does not follow what the local window stores under the bare key in a remote daemon's window", () => {
    localStorage.setItem("p.size", "14");
    openWindow({ identity: "me@host" });
    const size = make();
    storedElsewhere("p.size", "99");
    expect(size.get()).toBe("14");
  });
});

/** Every setting the client keeps for itself, each with a value other than its default and the text that is stored
 * for it, which is what a window's own entry holds. */
function setting<T>(name: string, key: string, load: () => Promise<PersistedPreference<T>>, value: T, raw: string) {
  return { name, key, load: load as () => Promise<PersistedPreference<unknown>>, value, raw };
}
const CLIENT_SETTINGS = [
  setting("the theme", PREFERENCE_KEYS.theme, async () => (await import("./theme")).themeChoice, "dark", "dark"),
  setting("the session order", PREFERENCE_KEYS.sessionOrder, async () => (await import("../store/sessionOrder")).sessionOrderPreference, { ...DEFAULT_SESSION_ORDER, inactiveProjects: "used" }, '{"inactiveProjects":"used"}'),
  setting("the terminal font size", PREFERENCE_KEYS.terminalFontSize, async () => (await import("../terminal/terminalFontSize")).terminalFontSize, 20, "20"),
  setting("the terminal scroll speed", PREFERENCE_KEYS.terminalScrollSpeed, async () => (await import("../terminal/terminalScrollSpeed")).terminalScrollSpeed, 2.5, "2.5"),
  setting("the Markdown style", PREFERENCE_KEYS.markdownStyle, async () => (await import("../viewer/markdown/markdownStyle")).markdownStyle, "github", "github"),
  setting("the Markdown view", PREFERENCE_KEYS.markdownView, async () => (await import("../viewer/markdown/markdownView")).markdownView, "source", "source"),
  setting("the SVG view", PREFERENCE_KEYS.svgView, async () => (await import("../viewer/image/svgView")).svgView, "source", "source"),
  setting("the diff layout", PREFERENCE_KEYS.diffLayout, async () => (await import("../viewer/code/diffLayout")).diffLayout, "split", "split"),
  setting("the word wrap", PREFERENCE_KEYS.wordWrap, async () => (await import("../viewer/code/wordWrap")).wordWrap, true, "true"),
  setting("the composer switch", PREFERENCE_KEYS.sessionComposer, async () => (await import("../composer/composerSetting")).sessionComposerEnabled, true, "true"),
  setting("the composer send key", PREFERENCE_KEYS.composerSendKey, async () => (await import("../composer/composerSetting")).composerSendKey, "primary_enter", "primary_enter"),
  setting("whether project focus lists hub sessions", PREFERENCE_KEYS.projectFocusIncludeHubSessions, async () => (await import("../sidebar/projectFocusPreference")).projectFocusIncludeHubSessions, true, "true"),
  setting("the keyboard shortcuts", PREFERENCE_KEYS.keyboardShortcuts, async () => (await import("../shortcuts/store")).shortcutOverrides, { newSession: { code: "KeyK", primary: true, alt: true } }, '{"newSession":{"code":"KeyK","primary":true,"alt":true}}'),
];

/** What `key` holds in storage, or `raw` in its place, as the value it stands for: a JSON document is compared as one,
 * not by the order of its keys. */
function stored(key: string, raw: string | null = localStorage.getItem(key)): unknown {
  try {
    return JSON.parse(raw as string);
  } catch {
    return raw;
  }
}

describe.each(CLIENT_SETTINGS)("$name, a client setting", ({ key, load, value, raw }) => {
  it("is kept under the bare key in the local daemon's window", async () => {
    vi.resetModules();
    const local = await load();
    local.set(value);
    expect(stored(key)).toEqual(stored(key, raw));
    expect(Object.keys(localStorage).filter((name) => name.includes("@"))).toEqual([]);
  });

  it("is kept under the daemon's identity in a remote daemon's window, leaving the local window's entry alone", async () => {
    const remote = await loadInRemoteWindow("me@host", load);
    remote.set(value);
    expect(stored(`${key}@me@host`)).toEqual(stored(key, raw));
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("starts a remote daemon's window from the local window's value once, so a later change of the local window's does not reach it", async () => {
    localStorage.setItem(key, raw);
    const first = await loadInRemoteWindow("me@host", load);
    expect(first.get()).toEqual(value);
    localStorage.removeItem(key);
    const reopened = await loadInRemoteWindow("me@host", load);
    expect(reopened.get()).toEqual(value);
    expect(stored(`${key}@me@host`)).toEqual(stored(key, raw));
  });
});

describe("the content search split, a layout setting", () => {
  const split = () => import("../project-browser/files/contentSearch/ContentSearchSplit").then((module) => module.contentSearchSplit);

  it("is kept under the daemon's identity in a remote daemon's window, which starts from the local window's value but keeps none of its own until it is set", async () => {
    localStorage.setItem(PREFERENCE_KEYS.contentSearchSplit, "0.3");
    const remote = await loadInRemoteWindow("me@host", split);
    expect(remote.get()).toBe(0.3);
    expect(localStorage.getItem(`${PREFERENCE_KEYS.contentSearchSplit}@me@host`)).toBeNull();
    remote.set(0.7);
    expect(localStorage.getItem(`${PREFERENCE_KEYS.contentSearchSplit}@me@host`)).toBe("0.7");
    expect(localStorage.getItem(PREFERENCE_KEYS.contentSearchSplit)).toBe("0.3");
  });

  it("keeps the even split as the window's own choice in a remote daemon's window, instead of the local window's share", async () => {
    localStorage.setItem(PREFERENCE_KEYS.contentSearchSplit, "0.3");
    const remote = await loadInRemoteWindow("me@host", split);
    remote.set(0.5);
    expect(localStorage.getItem(`${PREFERENCE_KEYS.contentSearchSplit}@me@host`)).toBe(OWN_DEFAULT);
    const reopened = await loadInRemoteWindow("me@host", split);
    expect(reopened.get()).toBe(0.5);
  });
});
