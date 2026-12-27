// First, before any module that creates a preference: see the module.
import "./preferenceIdentity";
import React from "react";
import ReactDOM from "react-dom/client";

import { App } from "./App";
import { AppRoot } from "./AppRoot";
import { suppressNativeContextMenu } from "./input/contextMenuGuard";
import { isKeylessDaemonPage, resolveDaemonAddress, resolveRecovered, resolveStartupCause, resolveStartupError } from "./daemon";
import { followLocalLanguage } from "./i18n/language";
import { runtimeError } from "./errors/runtimeError";
import { TrayFlyout } from "./shell/TrayFlyout";
import { connectShellSettings } from "./lifecycle/shellSettings";
import { selectPlatform, windowKind } from "./platform";
import { KeyRefusedScreen } from "./shell/KeyRefusedScreen";
import { DaemonFailedScreen, NoAddressMessage, StartupScreen } from "./StartupScreen";
import { watchDirectWake } from "./remoteDaemons/directWake";
import { remoteDaemonsOffered } from "./remoteDaemons/remoteDaemonsOffered";
import { createDaemon, createInertDaemon } from "./store";
import "./input/focusGuard";
import "./style.css";
import { raiseError } from "./components/alerts/raiseError";

window.addEventListener("error", (event) => {
  const error = runtimeError(event);
  if (error !== undefined) raiseError(error, { title: undefined });
});
window.addEventListener("unhandledrejection", (event) => {
  raiseError(event.reason, { title: undefined });
});

const rootEl = document.getElementById("root")!;
const root = ReactDOM.createRoot(rootEl);

const platform = selectPlatform();
suppressNativeContextMenu(platform);
// The notification-area flyout has no daemon, and the shell shows and themes its window itself.
const kind = windowKind();
const trayFlyout = kind === "flyout";
// A window with no daemon shows the local language, and follows it when a window of the local daemon changes it.
if (trayFlyout) followLocalLanguage();
// The shell holds the run-in-background and menu bar icon choices and starts from its own file; from here a change of
// either reaches it, and what the page kept before the file existed is handed over once. The flyout leaves that to the
// windows that show the settings.
if (!trayFlyout) {
  connectShellSettings({
    runInBackground: platform.backgroundRun && ((enabled) => platform.backgroundRun!.set(enabled)),
    showMenuBarIcon: platform.statusItem?.setVisible && ((shown) => platform.statusItem!.setVisible!(shown)),
  });
}

// Where the shell puts a translucent material behind a transparent webview (the macOS application,
// `decorate` in `apps/desktop/src-tauri/src/chrome/macos.rs`), the page leaves the window chrome's
// background clear and paints the content panel opaquely (`style.css`, `ContentPanel`). A browser
// has no material, and keeps an opaque chrome colour.
if (platform.translucentWindow) document.documentElement.dataset.windowMaterial = "translucent";

// The native window is created hidden (`open_main_window` in
// `apps/desktop/src-tauri/src/lib.rs`), so that AppKit never gets to paint it in the OS's own
// appearance before this page has painted anything themed — nothing CSS can reach fixes a flash
// in the window's own chrome. Pushing the theme and revealing the window happen here, imperatively,
// rather than from a component: the error path renders `ErrorBoundary`'s fallback *outside*
// `ThemeProvider` (see `AppRoot`), so a hook mounted under it, like
// `useNativeWindowTheme`, never runs there — and the window still has to end up both themed and
// visible on that path, same as on every other one.
//
// The theme pushed is the choice `index.html`'s bootstrap script already resolved onto `<html>`
// before this module ran, read back from there rather than re-derived from `localStorage` a
// second time in this file (see that script's own comment for why). `nativeWindow.setTheme` wants
// `null` for "follow the OS", not the value "system" happened to resolve to at this moment, so the
// raw choice decides which of the two it gets, not the resolved class alone.
const initialThemeChoice = document.documentElement.dataset.themeChoice;
const initialResolvedTheme = document.documentElement.dataset.theme;
// The flyout's window is themed and shown by the shell (`reveal` would show it at load).
const shownWindow = trayFlyout ? undefined : platform.nativeWindow;
const initialNativeThemePush = shownWindow
  ?.setTheme(initialThemeChoice === "system" ? undefined : (initialResolvedTheme as "light" | "dark"))
  .catch(() => {});

const startupError = resolveStartupError(platform);
const startupCause = resolveStartupCause(platform);
const daemonAddress = resolveDaemonAddress(platform);
// Created here rather than by a component: the connection lives as long as the window, and a
// component that owned it would drop it, for good, on its first unmount (StrictMode's included).
// The application's own window has no daemon to connect to when it failed to start, but still has what remote connections
// need none for (the Remote devices page): it gets an inert one, which the window then shows the failure over.
const pageWithoutDaemon = !trayFlyout && !!startupError && remoteDaemonsOffered(platform);
const daemon = pageWithoutDaemon
  ? createInertDaemon()
  : !trayFlyout && !startupError && daemonAddress ? createDaemon(daemonAddress, {
    remote: kind === "remote",
    beforeRetry: platform.remoteConnection?.retryNow,
    onReachable: platform.remoteConnection?.onUp,
  }) : undefined;

if (platform.remoteConnection?.direct) watchDirectWake(platform.remoteConnection);

function screen(): React.ReactElement {
  if (trayFlyout) return <TrayFlyout />;
  if (startupError) {
    // The daemon failed to start before the window even opened, and the shell passed the message
    // along via `?error=` instead of `?port=` — there is nothing to connect to, same as the
    // missing-address case below, just with a specific reason instead of a generic one.
    const failed = <DaemonFailedScreen error={startupError} cause={startupCause} />;
    return pageWithoutDaemon ? <App startupScreen={failed} /> : failed;
  }
  if (!daemon) {
    if (isKeylessDaemonPage(platform)) {
      // The production browser build, opened at an address with no key: the page the daemon serves, without the key
      // its address carries. Whoever opens it is a user of the server form, not a developer to be told which variables
      // to set.
      return <KeyRefusedScreen keyless />;
    }
    // Neither a `?key=` nor `VITE_DAEMON_KEY` gave a key; or there is no `?port=` or
    // `VITE_DAEMON_PORT` and the page's own origin is not one that can be the daemon — there is
    // nothing to connect to, so say so instead of guessing. Only a page loaded by hand gets here: the
    // packaged shell always passes a port and a key, or an error.
    return <StartupScreen message={<NoAddressMessage />} />;
  }
  return <App />;
}

root.render(
  <React.StrictMode>
    <AppRoot platform={platform} daemon={daemon} nativeSync={!trayFlyout} firstCheckDelayMs={trayFlyout ? null : undefined}>
      {screen()}
    </AppRoot>
  </React.StrictMode>,
);

// Reveals the window, now that `render()` above has committed a themed screen into it — a top-level
// call rather than an effect inside the tree, for the same reason the initial theme push above is
// one: it must run whichever of the tree's screens ended up mounted, `ErrorBoundary`'s fallback
// included, so a crash during the very first render still ends with a visible window rather than
// one stuck hidden forever behind the shell's own, much longer, `REVEAL_SAFETY_NET` timeout (see
// `open_main_window` in `apps/desktop/src-tauri/src/lib.rs`).
//
// Waiting for a painted frame first is not available here, however much it would suit: WebKit
// suspends a hidden page's animation-frame callbacks entirely, so a `requestAnimationFrame` gate
// in front of this call can only open once something *else* has shown the window — measured as
// zero callbacks in 1200 ms, then the first one ~20 ms after an unrelated show. Gating on a frame
// would leave every launch waiting out the shell's whole `REVEAL_SAFETY_NET`. It costs nothing
// real: the page does paint while hidden (only the callbacks are suspended), so what is revealed
// here has already rendered.
//
// Not on a reload after the shell restarted a daemon that died (`?recovered=1`): that window may
// have been closed into the background since it was revealed, and stays there. A window still
// visible stays visible either way, and one never revealed is shown by the shell's safety net.
//
// `initialNativeThemePush` is still waited on. Revealing before that IPC round trip settles would
// only move the flash from "before this page painted" to "before the window's appearance matched it".
void Promise.resolve(initialNativeThemePush).then(() => {
  if (!resolveRecovered()) return shownWindow?.reveal().catch(() => {});
});
