// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import type { PlatformAdapter, RemoteForwardsCapability } from "../platform";
import { CallbackForwardError } from "../platform/linkForwardError";
import type { AccountLogin, LoopbackCallback } from "../protocol";
import { useOpenLoginPages } from "../settings/accounts/AccountLogin";
import { trackAccountLogin, trackConnectorSignIn } from "../store";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import { callbackAddress, CallbackForwardReleaser, openSignInPage } from "./callbackForwards";
import { callbackSignInKey } from "./callbackSignInKey";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CALLBACK: LoopbackCallback = { scheme: "http", host: "localhost", port: 1455, path: "/auth/callback" };
const LOGIN_SIGN_IN = { kind: "account_login", agent: "codex", account: "work" } as const;
const LOGIN_KEY = callbackSignInKey(LOGIN_SIGN_IN);

const login = (patch: Partial<AccountLogin> = {}): AccountLogin => ({
  agent: "codex", account: "work", status: "waiting", authorization_url: "https://auth.test/authorize", device_code: null, opened_by_agent: false, failure: null, callback: CALLBACK, ...patch,
});

/** A remote window's platform (or, with `remote` false, any other window's), saying in what order it was asked what. */
function platform({ remote = true, forward = () => Promise.resolve({ lease: 7 }) }: { remote?: boolean; forward?: (url: string) => Promise<{ lease: number }> } = {}) {
  const calls: string[] = [];
  const open = vi.fn((url: string) => {
    calls.push(`open ${url}`);
    return Promise.resolve();
  });
  const forwardCallback = vi.fn((url: string) => {
    calls.push(`forward ${url}`);
    return forward(url);
  });
  const releaseCallback = vi.fn((lease: number) => {
    calls.push(`release ${lease}`);
    return Promise.resolve();
  });
  // The remote ports the shell lists as forwarded, and the listener it tells of a change.
  const listed = { ports: [] as number[] };
  let changed = () => {};
  const remoteForwards: RemoteForwardsCapability = {
    list: async () => listed.ports.map((port) => ({ remotePort: port, localPort: port, address: `http://localhost:${port}/`, localAddress: `http://localhost:${port}/` })),
    stop: async () => {},
    onChange: (listener) => {
      changed = listener;
      return () => (changed = () => {});
    },
    forwardCallback,
    releaseCallback,
  };
  const adapter = { links: { open }, ...(remote && { remoteForwards }) } as unknown as PlatformAdapter;
  return { adapter, calls, open, forwardCallback, releaseCallback, listed, change: () => act(async () => changed()) };
}

/** Mounts `children` in a window over a test daemon, with `adapter` as its platform. */
function mount(adapter: PlatformAdapter, children: React.ReactNode) {
  const daemon = testDaemon();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => root.render(<TestHost daemon={daemon} platform={adapter}>{children}</TestHost>));
  return daemon.store;
}

function Opener(): null {
  useOpenLoginPages();
  return null;
}

it("writes a callback address whole, as the redirect names it", () => {
  expect(callbackAddress(CALLBACK)).toBe("http://localhost:1455/auth/callback");
  expect(callbackAddress({ scheme: "http", host: "[::1]", port: 8080, path: "/" })).toBe("http://[::1]:8080/");
});

it("forwards a login's callback port before its page opens, in a remote window", async () => {
  const shell = platform();
  const store = mount(shell.adapter, <Opener />);
  trackAccountLogin(store, "codex", "work", true);
  await act(async () => store.setState({ accountLogins: [login()] }));
  expect(shell.calls).toEqual(["forward http://localhost:1455/auth/callback", "open https://auth.test/authorize"]);
  expect(store.getState().callbackForwards.get(LOGIN_KEY)).toEqual({ signIn: LOGIN_SIGN_IN, port: 1455, status: "forwarded", lease: 7 });
});

it("opens the page with no forward in any window but a remote one", async () => {
  const shell = platform({ remote: false });
  const store = mount(shell.adapter, null);
  await openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK);
  expect(shell.calls).toEqual(["open https://auth.test/authorize"]);
  expect(store.getState().callbackForwards.size).toBe(0);
});

it("forwards nothing for a sign-in with no loopback callback, and opens a page on the daemon's loopback as any link", async () => {
  const shell = platform();
  const store = mount(shell.adapter, null);
  // Such a page (a key-entry page served by the agent's CLI) is forwarded by the link opener itself.
  await openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "http://127.0.0.1:41234/#token=abc", undefined);
  expect(shell.calls).toEqual(["open http://127.0.0.1:41234/#token=abc"]);
  expect(store.getState().callbackForwards.size).toBe(0);
});

it("notes why a callback could not be forwarded, and opens the page all the same", async () => {
  const shell = platform({ forward: () => Promise.reject(new CallbackForwardError("port_taken", 1455)) });
  const store = mount(shell.adapter, null);
  trackAccountLogin(store, "codex", "work", true);
  act(() => store.setState({ accountLogins: [login()] }));
  await openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK);
  expect(shell.open).toHaveBeenCalledExactlyOnceWith("https://auth.test/authorize");
  expect(store.getState().callbackForwards.get(LOGIN_KEY)).toEqual({ signIn: LOGIN_SIGN_IN, port: 1455, status: "unavailable", reason: "port_taken" });
});

it("notes an unexpected rejection as a failure with its text", async () => {
  const shell = platform({ forward: () => Promise.reject(new Error("broken")) });
  const store = mount(shell.adapter, null);
  act(() => store.setState({ accountLogins: [login()] }));
  await openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK);
  expect(store.getState().callbackForwards.get(LOGIN_KEY)).toMatchObject({ status: "unavailable", reason: "failed", detail: "broken" });
});

it("lets a login's forward go once the login ends, and not before", async () => {
  const shell = platform();
  const store = mount(shell.adapter, <CallbackForwardReleaser />);
  act(() => store.setState({ accountLogins: [login()] }));
  await act(() => openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK));
  act(() => store.setState({ accountLogins: [login({ device_code: "X" })] }));
  expect(shell.releaseCallback).not.toHaveBeenCalled();
  act(() => store.setState({ accountLogins: [login({ status: "succeeded", authorization_url: null })] }));
  expect(shell.releaseCallback).toHaveBeenCalledExactlyOnceWith(7);
  expect(store.getState().callbackForwards.size).toBe(0);
});

it.each(["failed", "timed_out", "cancelled"] as const)("lets a login's forward go when the login ends as %s", async (status) => {
  const shell = platform();
  const store = mount(shell.adapter, <CallbackForwardReleaser />);
  act(() => store.setState({ accountLogins: [login()] }));
  await act(() => openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK));
  act(() => store.setState({ accountLogins: [login({ status, authorization_url: null })] }));
  expect(shell.releaseCallback).toHaveBeenCalledExactlyOnceWith(7);
  expect(store.getState().callbackForwards.size).toBe(0);
});

it("lets a server sign-in's forward go once this window sees it end", async () => {
  const shell = platform();
  const store = mount(shell.adapter, <CallbackForwardReleaser />);
  const signIn = { kind: "connector_sign_in", key: "e-1" } as const;
  trackConnectorSignIn(store, "e-1", { action: "sign_in", name: "Linear", daemonRun: 3, cancelling: false });
  await act(() => openSignInPage(shell.adapter, store, signIn, "https://auth.test/authorize", CALLBACK));
  expect(store.getState().callbackForwards.get(callbackSignInKey(signIn))).toMatchObject({ status: "forwarded" });
  act(() => trackConnectorSignIn(store, "e-1", undefined));
  expect(shell.releaseCallback).toHaveBeenCalledExactlyOnceWith(7);
  expect(store.getState().callbackForwards.size).toBe(0);
});

it("lets a forward that comes through after its sign-in ended go at once", async () => {
  let answer: (forward: { lease: number }) => void = () => {};
  const shell = platform({ forward: () => new Promise((resolve) => (answer = resolve)) });
  const store = mount(shell.adapter, <CallbackForwardReleaser />);
  act(() => store.setState({ accountLogins: [login()] }));
  const opening = openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK);
  expect(store.getState().callbackForwards.get(LOGIN_KEY)).toMatchObject({ status: "forwarding" });
  act(() => store.setState({ accountLogins: [login({ status: "cancelled", authorization_url: null })] }));
  expect(store.getState().callbackForwards.size).toBe(0);
  await act(async () => {
    answer({ lease: 9 });
    await opening;
  });
  expect(shell.releaseCallback).toHaveBeenCalledExactlyOnceWith(9);
  expect(store.getState().callbackForwards.size).toBe(0);
});

it("lets nothing go in a window that does not forward", () => {
  const shell = platform({ remote: false });
  const store = mount(shell.adapter, <CallbackForwardReleaser />);
  act(() => store.setState({ callbackForwards: new Map([[LOGIN_KEY, { signIn: LOGIN_SIGN_IN, port: 1455, status: "forwarded", lease: 1 }]]) }));
  expect(store.getState().callbackForwards.size).toBe(1);
});

it("drops a forward stopped from the Forwarded ports list, with nothing to let go", async () => {
  const shell = platform();
  const store = mount(shell.adapter, <CallbackForwardReleaser />);
  act(() => store.setState({ accountLogins: [login()] }));
  shell.listed.ports = [1455];
  await act(() => openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK));
  await shell.change();
  expect(store.getState().callbackForwards.get(LOGIN_KEY)).toMatchObject({ status: "forwarded" });
  shell.listed.ports = [3000];
  await shell.change();
  expect(store.getState().callbackForwards.size).toBe(0);
  expect(shell.releaseCallback).not.toHaveBeenCalled();
});

it("lets each lease go once when two sign-ins end in one update", async () => {
  let lease = 0;
  const shell = platform({ forward: async () => ({ lease: ++lease }) });
  const store = mount(shell.adapter, <CallbackForwardReleaser />);
  const other = { kind: "account_login", agent: "claude", account: null } as const;
  const otherLogin = login({ agent: "claude", account: null });
  act(() => store.setState({ accountLogins: [login(), otherLogin] }));
  await act(() => openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK));
  await act(() => openSignInPage(shell.adapter, store, other, "https://auth.test/authorize", { ...CALLBACK, port: 54545 }));
  act(() => store.setState({ accountLogins: [login({ status: "succeeded" }), { ...otherLogin, status: "failed" }] }));
  expect(shell.releaseCallback.mock.calls.map(([held]) => held).sort()).toEqual([1, 2]);
  expect(store.getState().callbackForwards.size).toBe(0);
});

it("lets the lease a sign-in held before go only once its new forward has settled", async () => {
  let answer: (forward: { lease: number }) => void = () => {};
  const shell = platform({ forward: () => new Promise((resolve) => (answer = resolve)) });
  const store = mount(shell.adapter, null);
  act(() => store.setState({ accountLogins: [login()], callbackForwards: new Map([[LOGIN_KEY, { signIn: LOGIN_SIGN_IN, port: 1455, status: "forwarded", lease: 3 }]]) }));
  const opening = openSignInPage(shell.adapter, store, LOGIN_SIGN_IN, "https://auth.test/authorize", CALLBACK);
  await act(async () => {});
  expect(shell.releaseCallback).not.toHaveBeenCalled();
  await act(async () => {
    answer({ lease: 4 });
    await opening;
  });
  expect(shell.calls).toEqual(["forward http://localhost:1455/auth/callback", "release 3", "open https://auth.test/authorize"]);
  expect(store.getState().callbackForwards.get(LOGIN_KEY)).toMatchObject({ status: "forwarded", lease: 4 });
});
