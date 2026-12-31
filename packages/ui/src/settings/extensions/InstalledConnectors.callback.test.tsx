// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { framesAsTimers } from "../../components/dialog/dialogTestSupport";
import { MODAL_CLOSE_SETTLE_MS } from "../../components/focus/modalFocus";
import type { PlatformAdapter } from "../../platform";
import type { ClientRequestBody, ExtensionPackage, LoopbackCallback } from "../../protocol";
import type { CallbackForward, ExtensionChangeEvent } from "../../store";
import { trackCallbackForward, trackConnectorSignIn } from "../../store";
import { click, type, withoutIsolates } from "../../test/dom";
import { daemonError } from "../../test/daemonError";
import { fakeTimersKeepingFrames } from "../../test/clock";
import { BROWSER_HOST } from "../../test/hosts";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { ConnectorCallbackDialog } from "./ConnectorCallbackDialog";
import { type ConnectorActions, InstalledConnectors } from "./InstalledConnectors";
import { useConnectorSignIns } from "./useConnectorSignIns";
import type { ExtensionLibrary } from "./useExtensionLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CALLBACK: LoopbackCallback = { scheme: "http", host: "127.0.0.1", port: 33418, path: "/oauth/callback" };
const PASTED = "http://127.0.0.1:33418/oauth/callback?code=abc&state=xyz";

const atlas: ExtensionPackage = {
  id: "ext-a", kind: "connector", origin: "created", name: "atlas", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "", versions: [],
  connector: { type: "remote", url: "https://atlas.example.com/mcp", transport: "streamable_http", headers: {}, oauth: {} },
};

function listing<T>(items: readonly T[]) {
  return { items, status: "ready" as const, failure: undefined, retry: () => {}, retrying: false };
}

function mount({ isLocal = false, desktop = false, callback = CALLBACK, listed = atlas, submit = () => ({ type: "ack", id: null }) }: {
  /** Whether the connection counts the window on the daemon's machine; `"unknown"` for a window that cannot tell. */
  isLocal?: boolean | "unknown";
  /** Whether the window is the desktop app's rather than a browser page. */
  desktop?: boolean;
  /** The package the listing holds. */
  listed?: ExtensionPackage;
  /** `null` for a sign-in answered with none. */
  callback?: LoopbackCallback | null;
  submit?: () => unknown;
} = {}) {
  const sent: ClientRequestBody[] = [];
  const notices: string[] = [];
  const daemon = testDaemon({
    isLocal: isLocal === "unknown" ? undefined : isLocal,
    showNotice: (message) => void notices.push(message),
    request: async (body) => {
      sent.push(body);
      if (body.type === "sign_in_connector") return { type: "connector_sign_in_started", id: null, extension: "ext-a", authorization_url: "https://auth.example.com/a", run: 1, ...(callback && { callback }) } as never;
      if (body.type === "submit_connector_sign_in_callback") return submit() as never;
      return { type: "ack", id: null } as never;
    },
    onExtensionChange: (_listener: (event: ExtensionChangeEvent) => void) => () => {},
  });
  const platform: PlatformAdapter = { kind: desktop ? "tauri" : "browser", host: BROWSER_HOST, links: { open: async () => {} } } as PlatformAdapter;
  const libraryOf = (held: ExtensionPackage) => ({ packages: listing([held]), marketplaces: listing([]), catalogues: {} as never, rules: new Map() }) satisfies ExtensionLibrary;
  const actions: ConnectorActions = { onEdit: vi.fn(), onConfigure: vi.fn(), onRules: vi.fn(), onDelete: vi.fn(), onNew: vi.fn(), onImportJson: vi.fn() };
  const container = mountHost(<InstalledConnectors query="" library={libraryOf(listed)} actions={actions} />, { daemon, platform });
  /** Lists `held` in place of the package the listing held. */
  const relist = (held: ExtensionPackage) => container.render(<InstalledConnectors query="" library={libraryOf(held)} actions={actions} />);
  return { container, sent, notices, daemon, relist };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const buttonLabelled = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => withoutIsolates(element.getAttribute("aria-label")) === label);
const PASTE = "Paste address for atlas";
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const field = () => [...(dialog()?.querySelectorAll("input") ?? [])].find((input) => input.labels?.[0]?.textContent === "Address from the browser");
const dialogButton = (name: string) => [...(dialog()?.querySelectorAll("button") ?? [])].find((found) => found.textContent === name);

async function startSignIn(container: HTMLElement) {
  await click(buttonLabelled(container, "Sign in to atlas"));
  await settle();
}

it("offers a tertiary Paste address in a browser reaching the daemon at a loopback address, which may be an SSH forward", async () => {
  const { container } = mount({ isLocal: true });
  await startSignIn(container);
  expect(buttonLabelled(container, PASTE)!.className).toContain("tertiary");
});

it("offers no paste in the desktop app's own window on the daemon's machine, nor for a sign-in answered with no callback", async () => {
  const local = mount({ isLocal: true, desktop: true });
  await startSignIn(local.container);
  expect(buttonLabelled(local.container, PASTE)).toBeUndefined();
  const uncalled = mount({ callback: null });
  await startSignIn(uncalled.container);
  expect(buttonLabelled(uncalled.container, PASTE)).toBeUndefined();
});

it("offers Paste address in a window that cannot tell whether it is on the daemon's machine", async () => {
  const { container } = mount({ isLocal: "unknown" });
  await startSignIn(container);
  expect(buttonLabelled(container, PASTE)).toBeDefined();
});

it("offers no paste for a sign-in this window did not start, though the listing says it waits", async () => {
  const { container } = mount({ listed: { ...atlas, connector_sign_in: { state: "signed_out", waiting_run: 9 } } });
  await settle();
  expect(buttonLabelled(container, "Cancel signing in to atlas")).toBeDefined();
  expect(buttonLabelled(container, PASTE)).toBeUndefined();
});

it("takes the paste button and its dialog away once the sign-in ends", async () => {
  framesAsTimers();
  fakeTimersKeepingFrames();
  const { container, daemon } = mount();
  await startSignIn(container);
  await click(buttonLabelled(container, PASTE));
  await settle();
  expect(dialog()).not.toBeNull();
  field()!.focus();
  act(() => trackConnectorSignIn(daemon.store, "ext-a", undefined));
  await settle();
  expect(buttonLabelled(container, PASTE)).toBeUndefined();
  expect(dialog()).toBeNull();
  // Focus the closing dialog leaves on the page goes to the row's own Sign in, its opener being gone too.
  act(() => void vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS));
  await settle();
  expect(document.activeElement).toBe(buttonLabelled(container, "Sign in to atlas"));
});

it("hands focus to the row's Sign out when the sign-in ends signed in while the dialog is open", async () => {
  framesAsTimers();
  fakeTimersKeepingFrames();
  const { container, daemon, relist } = mount();
  await startSignIn(container);
  await click(buttonLabelled(container, PASTE));
  await settle();
  field()!.focus();
  act(() => {
    trackConnectorSignIn(daemon.store, "ext-a", undefined);
    relist({ ...atlas, connector_sign_in: { state: "signed_in", signed_in_at: 1 } });
  });
  await settle();
  expect(dialog()).toBeNull();
  expect(buttonLabelled(container, "Sign out of atlas")).toBeDefined();
  act(() => void vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS));
  await settle();
  expect(document.activeElement).toBe(buttonLabelled(container, "Sign out of atlas"));
});

it("offers Paste address as a secondary button where the callback is not forwarded, and a tertiary one while it is", async () => {
  const { container, daemon } = mount();
  expect(buttonLabelled(container, PASTE)).toBeUndefined();
  await startSignIn(container);
  const paste = buttonLabelled(container, PASTE)!;
  expect(paste.textContent).toBe("Paste address");
  expect(paste.className).toContain("secondary");
  const forward: CallbackForward = { signIn: { kind: "connector_sign_in", key: "ext-a" }, port: CALLBACK.port, status: "forwarded", lease: 1 };
  act(() => trackCallbackForward(daemon.store, "connector_sign_in:ext-a", forward));
  await settle();
  expect(buttonLabelled(container, PASTE)!.className).toContain("tertiary");
});

it("sends the pasted address from its dialog, which closes once it was delivered and says so", async () => {
  const { container, sent, notices } = mount();
  await startSignIn(container);
  await click(buttonLabelled(container, PASTE));
  await settle();
  expect(withoutIsolates(dialog()!.textContent)).toContain("The sign-in to atlas needs the address the browser is sent to.");
  expect(withoutIsolates(dialog()!.textContent)).toContain(messageText("en", "settings.signInCallback.prompt"));
  type(field()!, PASTED);
  await click(dialogButton("Send"));
  await settle();
  expect(sent.at(-1)).toEqual({ type: "submit_connector_sign_in_callback", extension: "ext-a", address: PASTED });
  expect(dialog()).toBeNull();
  expect(notices).toEqual([messageText("en", "settings.signInCallback.sent")]);
});

it.each([
  ["sign_in_callback_not_loopback", "This is not the address the browser was sent to."],
  ["sign_in_callback_mismatch", "This address is not the one this sign-in is waiting for."],
])("keeps the dialog open with the refusal %s under the field, the address kept and no alert raised", async (code, words) => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container } = mount({ submit: () => { throw daemonError(code, {}); } });
  await startSignIn(container);
  await click(buttonLabelled(container, PASTE));
  await settle();
  type(field()!, PASTED);
  await click(dialogButton("Send"));
  await settle();
  expect(withoutIsolates(dialog()!.textContent)).toContain(words);
  expect(field()!.value).toBe(PASTED);
  expect(field()!.getAttribute("aria-invalid")).toBe("true");
  expect(report).not.toHaveBeenCalled();
  report.mockRestore();
});

it.each([
  ["sign_in_callback_not_answered", "Nothing on the computer running the daemon answered this address."],
  ["connector_sign_in_not_running", "No sign-in to this connector is waiting any more."],
])("raises the refusal %s as an error alert, keeping the dialog open and the address", async (code, words) => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container } = mount({ submit: () => { throw daemonError(code, {}); } });
  await startSignIn(container);
  await click(buttonLabelled(container, PASTE));
  await settle();
  type(field()!, PASTED);
  await click(dialogButton("Send"));
  await settle();
  expect(report.mock.calls.map(([alert]) => [alert.title, withoutIsolates(String(alert.message))])).toEqual([["Could not send the address", expect.stringContaining(words)]]);
  expect(dialog()).not.toBeNull();
  expect(field()!.value).toBe(PASTED);
  expect(field()!.getAttribute("aria-invalid")).not.toBe("true");
  expect(withoutIsolates(dialog()!.textContent)).not.toContain(words);
  report.mockRestore();
});

it("keeps Send available in the dialog, and says under the field that an address is wanted when it is pressed with none", async () => {
  const { container, sent } = mount();
  await startSignIn(container);
  await click(buttonLabelled(container, PASTE));
  await settle();
  const before = sent.length;
  expect(dialogButton("Send")!.hasAttribute("disabled")).toBe(false);
  expect(dialogButton("Send")!.getAttribute("aria-disabled")).not.toBe("true");
  expect(withoutIsolates(dialog()!.textContent)).not.toContain(messageText("en", "settings.signInCallback.required"));
  await click(dialogButton("Send"));
  await settle();
  expect(sent.length).toBe(before);
  expect(withoutIsolates(dialog()!.textContent)).toContain(messageText("en", "settings.signInCallback.required"));
  expect(field()!.getAttribute("aria-invalid")).toBe("true");
  type(field()!, PASTED);
  await settle();
  expect(withoutIsolates(dialog()!.textContent)).not.toContain(messageText("en", "settings.signInCallback.required"));
});

it("sends the plugin server's name with the address of a plugin server's sign-in", async () => {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({ request: async (body) => (sent.push(body), { type: "ack", id: null } as never) });
  const target = { key: "p1\u0000wiki", extension: "p1", server: "wiki", name: "wiki", signIn: undefined };
  function Harness() {
    return <ConnectorCallbackDialog target={target} signIns={useConnectorSignIns()} callback={CALLBACK} paste="prompt" onClose={() => {}} />;
  }
  mountHost(<Harness />, { daemon });
  await settle();
  type(field()!, PASTED);
  await click(dialogButton("Send"));
  await settle();
  expect(sent).toEqual([{ type: "submit_connector_sign_in_callback", extension: "p1", server: "wiki", address: PASTED }]);
});
