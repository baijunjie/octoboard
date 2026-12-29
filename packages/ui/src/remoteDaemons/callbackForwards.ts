import { useEffect } from "react";
import type { StoreApi } from "zustand";

import { accountLoginOf, loginIsActive } from "../accounts/accountRecords";
import type { PlatformAdapter, RemoteForwardsCapability } from "../platform";
import { CallbackForwardError } from "../platform/linkForwardError";
import { useOptionalPlatform } from "../platform/react";
import { callbackSignInKey } from "./callbackSignInKey";
import type { LoopbackCallback } from "../protocol";
import { dropCallbackForwards, trackCallbackForward, useDaemon, useDaemonStore, type CallbackForward, type CallbackSignIn, type State } from "../store";


/** The address a sign-in's browser is sent back to, written whole: what the shell forwards. */
export function callbackAddress(callback: LoopbackCallback): string {
  return `${callback.scheme}://${callback.host}:${callback.port}${callback.path}`;
}

/** Where the forward of the loopback callback of `signIn` stands in this window: `undefined` where none was asked for
 * (a sign-in with no loopback callback, any window but a remote one, a sign-in this window did not open, or one that
 * ended). What the paste field of a sign-in reads, to tell whether the redirect is expected to come through. */
export function useCallbackForwardFor(): (signIn: CallbackSignIn) => CallbackForward | undefined {
  const forwards = useDaemonStore((state) => state.callbackForwards);
  return (signIn) => forwards.get(callbackSignInKey(signIn));
}

/** Whether `signIn` has not ended, as the store has it: an account's login starting or waiting, or a sign-in to a server
 * this window started that it has not seen end. */
function signInIsRunning(state: State, signIn: CallbackSignIn): boolean {
  if (signIn.kind === "account_login") return loginIsActive(accountLoginOf(state.accountLogins, signIn.agent, signIn.account));
  const run = state.connectorSignIns.get(signIn.key);
  return run?.action === "sign_in" && !run.abandoned;
}

/** Forwards `callback` of `signIn` to the same port number on this computer, noting in the store where it stands. A
 * forward that comes through after the sign-in ended, or after a later one replaced its note, is let go at once. The
 * lease of a forward this sign-in held before is let go only once the new one has settled, so that a forward of the same
 * port is not stopped and made again in between. */
async function forwardCallback(store: StoreApi<State>, forwards: RemoteForwardsCapability, signIn: CallbackSignIn, callback: LoopbackCallback): Promise<void> {
  const key = callbackSignInKey(signIn);
  const held = store.getState().callbackForwards.get(key);
  const replaced = held?.status === "forwarded" ? held.lease : undefined;
  const asked: CallbackForward = { signIn, port: callback.port, status: "forwarding" };
  trackCallbackForward(store, key, asked);
  try {
    let outcome: CallbackForward;
    try {
      const { lease } = await forwards.forwardCallback(callbackAddress(callback));
      if (store.getState().callbackForwards.get(key) !== asked) {
        void forwards.releaseCallback(lease);
        return;
      }
      outcome = { signIn, port: callback.port, status: "forwarded", lease };
    } catch (failure) {
      if (store.getState().callbackForwards.get(key) !== asked) return;
      outcome = failure instanceof CallbackForwardError
        ? { signIn, port: callback.port, status: "unavailable", reason: failure.reason, ...(failure.message && { detail: failure.message }) }
        : { signIn, port: callback.port, status: "unavailable", reason: "failed", detail: failure instanceof Error ? failure.message : String(failure) };
    }
    trackCallbackForward(store, key, outcome);
  } finally {
    if (replaced !== undefined) void forwards.releaseCallback(replaced);
  }
}

/** Opens the page of `signIn` in the user's browser. In a remote window a sign-in whose browser is sent back to a
 * loopback address of the daemon's machine (`callback`) has that port forwarded to the same number on this computer
 * first, so that the redirect reaches the daemon's machine; the page opens whether or not that worked, the store noting
 * which (`useCallbackForwardFor`). A page that is itself on the daemon machine's loopback opens through the window's
 * forwarding of such addresses, as any link does (`LinkCapability.open`). A caller can stop the open after forwarding
 * with `isCurrent`. Rejects as `LinkCapability.open` does. */
export async function openSignInPage(platform: PlatformAdapter | undefined, store: StoreApi<State>, signIn: CallbackSignIn, url: string, callback: LoopbackCallback | undefined, isCurrent?: () => boolean): Promise<void> {
  const forwards = platform?.remoteForwards;
  if (callback && forwards) await forwardCallback(store, forwards, signIn, callback);
  if (isCurrent?.() !== false) await platform?.links?.open(url);
}

/** Opens an authorization page from the user's press, reporting a refused open without exposing its address. */
export async function openAuthorizationPage(platform: PlatformAdapter | undefined, store: StoreApi<State>, signIn: CallbackSignIn, url: string, callback: LoopbackCallback | undefined, isCurrent?: () => boolean): Promise<void> {
  if (isCurrent?.() === false) return;
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    throw new Error("The authorization page address is invalid.");
  }
  if (!/^https?:\/\//i.test(url) || address.username || address.password) {
    throw new Error("The authorization page address is invalid.");
  }
  if (!platform?.links) throw new Error("The authorization page opener is unavailable.");
  if (platform.kind === "browser") {
    const links = platform.links;
    if (!links.openAuthorizationPage) throw new Error("The authorization page opener is unavailable.");
    await links.openAuthorizationPage(address.href);
    return;
  }

  try {
    await openSignInPage(platform, store, signIn, address.href, callback, isCurrent);
  } catch {
    throw new Error("The authorization page could not be opened.");
  }
}

/** Lets the callback forward of each sign-in go once the sign-in is seen to have ended (succeeded, failed, cancelled or
 * timed out), whether or not Settings is open: the shell then stops the forward unless another sign-in holds it or an
 * address opened from the window made it. A forward stopped from the Forwarded ports list was let go with it by the
 * shell: its entry is dropped once the window's forwards no longer list its port, so the sign-in no longer counts on
 * the redirect coming through. Mounted for as long as the window lives. */
export function useReleaseCallbackForwards(): void {
  const { store } = useDaemon();
  const platform = useOptionalPlatform();
  const forwards = platform?.remoteForwards;
  useEffect(() => {
    if (!forwards) return;
    let live = true;
    // The ended entries are dropped in one update before their leases are let go: dropping them calls this listener
    // again, with a state that no longer holds them, so each lease is let go once.
    const release = (state: State) => {
      const ended = [...state.callbackForwards].filter(([, forward]) => !signInIsRunning(state, forward.signIn));
      dropCallbackForwards(store, ended);
      for (const [, forward] of ended) if (forward.status === "forwarded") void forwards.releaseCallback(forward.lease);
    };
    // Only the entries forwarded when the list was asked for are judged by it: one forwarded later was held by the shell
    // after that, and may be missing from an answer that was already on its way.
    const reconcile = () => {
      const asked = [...store.getState().callbackForwards].filter(([, forward]) => forward.status === "forwarded");
      if (asked.length === 0) return;
      void forwards.list().then((list) => {
        if (!live) return;
        const listed = new Set(list.map((forward) => forward.remotePort));
        dropCallbackForwards(store, asked.filter(([, forward]) => !listed.has(forward.port)));
      }, () => undefined);
    };
    release(store.getState());
    reconcile();
    const unsubscribe = store.subscribe(release);
    const unlisten = forwards.onChange(reconcile);
    return () => {
      live = false;
      unsubscribe();
      unlisten();
    };
  }, [store, forwards]);
}

/** `useReleaseCallbackForwards` as a component of its own that renders nothing. */
export function CallbackForwardReleaser(): null {
  useReleaseCallbackForwards();
  return null;
}
