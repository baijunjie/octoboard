// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import type { PlatformAdapter } from "../../platform";
import type { ClientRequestBody, ExtensionPackage } from "../../protocol";
import type { ExtensionChangeEvent } from "../../store";
import { fakeTimers } from "../../test/clock";
import { click, withoutIsolates } from "../../test/dom";
import { daemonError } from "../../test/daemonError";
import { BROWSER_HOST } from "../../test/hosts";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { ConnectorSignInAlerts } from "./ConnectorSignInAlerts";
import { type ConnectorActions, InstalledConnectors } from "./InstalledConnectors";
import type { ExtensionLibrary } from "./useExtensionLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function connectorOf(id: string, name: string, fields: Partial<ExtensionPackage> = {}): ExtensionPackage {
  return {
    id, kind: "connector", origin: "created", name, skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "", versions: [],
    connector: { type: "remote", url: `https://${name}.example.com/mcp`, transport: "streamable_http", headers: {}, oauth: {} },
    ...fields,
  };
}

function listing<T>(items: readonly T[]) {
  return { items, status: "ready" as const, failure: undefined, retry: () => {}, retrying: false };
}

function mount(
  connectors: ExtensionPackage[],
  respond: (body: ClientRequestBody) => unknown = () => ({ type: "ack", id: null }),
  platformKind: PlatformAdapter["kind"] = "browser",
  openLink?: (url: string) => Promise<void>,
) {
  const sent: ClientRequestBody[] = [];
  const listeners = new Set<(event: ExtensionChangeEvent) => void>();
  const opened: string[] = [];
  const notices: string[] = [];
  const daemon = testDaemon({
    showNotice: (message) => void notices.push(message),
    request: async (body) => {
      sent.push(body);
      return respond(body) as never;
    },
    onExtensionChange: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });
  const open = openLink ?? (async (url: string) => void opened.push(url));
  const platform: PlatformAdapter = { kind: platformKind, host: BROWSER_HOST, links: { open, openAuthorizationPage: open } } as PlatformAdapter;
  const library = { packages: listing(connectors), marketplaces: listing([]), catalogues: {} as never, rules: new Map() } satisfies ExtensionLibrary;
  const actions: ConnectorActions = { onEdit: vi.fn(), onConfigure: vi.fn(), onRules: vi.fn(), onDelete: vi.fn(), onNew: vi.fn(), onImportJson: vi.fn() };
  const container = mountHost(
    <>
      <ConnectorSignInAlerts />
      <InstalledConnectors query="" library={library} actions={actions} />
    </>,
    { daemon, platform },
  );
  const broadcast = (event: ExtensionChangeEvent) => act(() => listeners.forEach((listener) => listener(event)));
  return { container, sent, opened, notices, broadcast, daemon };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[role="listitem"]')];
/** The status badge, a button named by its status and the details it opens, of the `index`th row to have that status. */
const statusButton = (root: ParentNode, status: string, index = 0) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].filter((element) => withoutIsolates(element.getAttribute("aria-label"))?.startsWith(`${status}. Show details of`))[index];
const buttonLabelled = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => withoutIsolates(element.getAttribute("aria-label")) === label);

it("shows where each OAuth connector's sign-in stands, an unknown state read as signed out, and nothing on one without OAuth", async () => {
  const { container } = mount([
    connectorOf("ext-a", "atlas", { connector_sign_in: { state: "signed_in", signed_in_at: Date.now() } }),
    connectorOf("ext-b", "beacon", { connector_sign_in: { state: "expired", error: "invalid_grant: the refresh token was revoked" } }),
    connectorOf("ext-c", "comet", { connector_sign_in: { state: "suspended" } }),
    connectorOf("ext-d", "delta", { connector: { type: "remote", url: "https://delta.example.com/mcp", transport: "streamable_http", headers: {} } }),
  ]);
  const [atlas, beacon, comet, delta] = rows(container).map((row) => withoutIsolates(row.textContent));
  expect(atlas).toContain("Signed in");
  expect(atlas).toContain("Sign out");
  await click(statusButton(container, "Signed in"));
  expect(withoutIsolates(document.body.querySelector("[data-status-mark-popover]")!.textContent)).toContain("Signed in just now");
  expect(beacon).toContain("Sign-in expired");
  expect(beacon).not.toContain("invalid_grant");
  expect(beacon).toContain("Sign in again");
  expect(comet).toContain("Not signed in");
  await click(statusButton(container, "Not signed in"));
  expect([...document.body.querySelectorAll("[data-status-mark-popover]")].map((popover) => popover.textContent).join("")).toContain(messageText("en", "settings.extensions.connector.signIn.signedOutNote"));
  expect(delta).not.toContain("Sign in");
  expect(delta).not.toContain("signed in");
});

it("signs in by opening the page the daemon answers with, waits with Cancel, and tells of the success it hears of", async () => {
  const { container, sent, opened, notices, broadcast } = mount([connectorOf("ext-a", "atlas")], (body) =>
    body.type === "sign_in_connector" ? { type: "connector_sign_in_started", id: null, extension: "ext-a", authorization_url: "https://auth.example.com/authorize?x=1", run: 1 } : { type: "ack", id: null });
  await click(buttonLabelled(container, "Sign in to atlas"));
  await settle();
  expect(sent).toEqual([{ type: "sign_in_connector", extension: "ext-a", confirm_browser_open: true }]);
  expect(opened).toEqual(["https://auth.example.com/authorize?x=1"]);
  expect(container.textContent).toContain("Signing in…");
  await click(buttonLabelled(container, "Cancel signing in to atlas"));
  await settle();
  expect(sent.at(-1)).toEqual({ type: "cancel_connector_sign_in", extension: "ext-a", run: 1 });
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 1, outcome: "succeeded" });
  await settle();
  expect(container.textContent).not.toContain("Signing in…");
  expect(buttonLabelled(container, "Cancel signing in to atlas")).toBeUndefined();
  expect(notices.map(withoutIsolates)).toEqual(["Signed in to atlas."]);
});

const CONFIRMABLE_URL = "https://auth.example.com/authorize?state=private";
const confirmationReply = (run: number) => ({
  type: "connector_sign_in_started", id: null, extension: "ext-a", authorization_url: CONFIRMABLE_URL, run, confirm_browser_open: true,
});
const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === label);

it("lets a browser user open and confirm the authorization page before the connector waits for a callback", async () => {
  const { container, sent, opened, broadcast } = mount([connectorOf("ext-a", "atlas")], (body) =>
    body.type === "sign_in_connector" ? confirmationReply(42) : { type: "ack", id: null });
  await click(buttonLabelled(container, "Sign in to atlas"));
  await settle();
  expect(sent).toEqual([{ type: "sign_in_connector", extension: "ext-a", confirm_browser_open: true }]);
  expect(opened).toEqual([]);
  expect(dialogButton("Page is open")?.disabled).toBe(true);
  await click(dialogButton("Open authorization page"));
  await settle();
  expect(opened).toEqual([CONFIRMABLE_URL]);
  expect(dialogButton("Page is open")?.disabled).toBe(false);
  expect(sent).toHaveLength(1);
  await click(dialogButton("Page is open"));
  await settle();
  expect(sent.at(-1)).toEqual({ type: "confirm_connector_sign_in_open", extension: "ext-a", run: 42 });
  expect(dialogButton("Page is open")).toBeUndefined();
  expect(container.textContent).toContain("Signing in…");
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 42, outcome: "succeeded" });
  expect(container.textContent).not.toContain("Signing in…");
});

it("takes the callback's outcome when confirmation finds the connector listener has already ended", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  try {
    const { container, sent, notices, broadcast } = mount([connectorOf("ext-a", "atlas")], (body) => {
      if (body.type === "sign_in_connector") return confirmationReply(42);
      if (body.type === "confirm_connector_sign_in_open") throw daemonError("connector_sign_in_not_running", {});
      return { type: "ack", id: null };
    });
    await click(buttonLabelled(container, "Sign in to atlas"));
    await click(dialogButton("Open authorization page"));
    await click(dialogButton("Page is open"));
    await settle();
    expect(sent.at(-1)).toEqual({ type: "confirm_connector_sign_in_open", extension: "ext-a", run: 42 });
    expect(report).not.toHaveBeenCalled();
    broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 42, outcome: "succeeded" });
    expect(dialogButton("Page is open")).toBeUndefined();
    expect(notices.map(withoutIsolates)).toEqual(["Signed in to atlas."]);
  } finally {
    report.mockRestore();
  }
});

it("ends the exact connector attempt and reports an error when the desktop authorization page will not open", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const open = vi.fn(async () => { throw new Error(CONFIRMABLE_URL); });
  try {
    const { container, sent } = mount([connectorOf("ext-a", "atlas")], (body) =>
      body.type === "sign_in_connector" ? confirmationReply(42) : { type: "ack", id: null }, "tauri", open);
    await click(buttonLabelled(container, "Sign in to atlas"));
    await settle();
    expect(open).toHaveBeenCalledExactlyOnceWith(CONFIRMABLE_URL);
    expect(sent).toEqual([
      { type: "sign_in_connector", extension: "ext-a", confirm_browser_open: true },
      { type: "cancel_connector_sign_in", extension: "ext-a", run: 42 },
    ]);
    expect(container.textContent).not.toContain("Signing in…");
    expect(buttonLabelled(container, "Cancel signing in to atlas")).toBeUndefined();
    expect(buttonLabelled(container, "Sign in to atlas")?.getAttribute("aria-busy")).not.toBe("true");
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: "Could not sign in to the connector",
      message: "Could not open the authorization page",
    }));
    expect(JSON.stringify(report.mock.calls)).not.toContain(CONFIRMABLE_URL);
  } finally {
    report.mockRestore();
  }
});

it("stops a connector waiting on its first reply after 30 seconds and cancels a late run without touching the retry", async () => {
  fakeTimers();
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const answers: ((event: ReturnType<typeof confirmationReply>) => void)[] = [];
  try {
    const { container, sent, opened, broadcast } = mount([connectorOf("ext-a", "atlas")], (body) =>
      body.type === "sign_in_connector"
        ? new Promise<ReturnType<typeof confirmationReply>>((resolve) => answers.push(resolve))
        : { type: "ack", id: null });
    await click(buttonLabelled(container, "Sign in to atlas"));
    expect(buttonLabelled(container, "Sign in to atlas")?.getAttribute("aria-busy")).toBe("true");
    act(() => vi.advanceTimersByTime(29_999));
    expect(buttonLabelled(container, "Sign in to atlas")?.getAttribute("aria-busy")).toBe("true");
    expect(report).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(buttonLabelled(container, "Sign in to atlas")?.getAttribute("aria-busy")).not.toBe("true");
    expect(buttonLabelled(container, "Cancel signing in to atlas")).toBeUndefined();
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: "Could not sign in to the connector",
      message: "Preparing the authorization page timed out.",
    }));

    await click(buttonLabelled(container, "Sign in to atlas"));
    await act(async () => answers[0]!(confirmationReply(42)));
    expect(opened).toEqual([]);
    expect(sent).toEqual([
      { type: "sign_in_connector", extension: "ext-a", confirm_browser_open: true },
      { type: "sign_in_connector", extension: "ext-a", confirm_browser_open: true },
      { type: "cancel_connector_sign_in", extension: "ext-a", run: 42 },
    ]);
    expect(buttonLabelled(container, "Sign in to atlas")?.getAttribute("aria-busy")).toBe("true");
    await act(async () => answers[1]!(confirmationReply(43)));
    // Once the listener has a run, the daemon owns its deadline and can still report a fast callback's success.
    act(() => vi.advanceTimersByTime(30_000));
    expect(dialogButton("Open authorization page")).toBeDefined();
    expect(sent).toHaveLength(3);
    expect(report).toHaveBeenCalledOnce();
    broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 43, outcome: "succeeded" });
  } finally {
    report.mockRestore();
  }
});

it("raises a failed, timed-out or unknown end of a sign-in as an error alert, and says nothing of a cancelled one", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container, broadcast } = mount([connectorOf("ext-a", "atlas")], (body) =>
    body.type === "sign_in_connector" ? { type: "connector_sign_in_started", id: null, extension: "ext-a", authorization_url: "https://auth.example.com/a", run: 1 } : { type: "ack", id: null });
  for (const outcome of ["failed", "timed_out", "later_outcome", "cancelled"]) {
    await click(buttonLabelled(container, "Sign in to atlas"));
    await settle();
    await broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 1, outcome, error: "access_denied" });
    await settle();
  }
  const titles = report.mock.calls.map(([alert]) => alert.title);
  expect(titles).toEqual(["Could not sign in to the connector", "Could not sign in to the connector", "Could not sign in to the connector"]);
  expect(withoutIsolates(String(report.mock.calls[1]![0].message))).toBe("The sign-in to atlas was not finished in the browser in time.");
  report.mockRestore();
});

it("signs out, and raises a refusal of a sign-in without leaving the row waiting", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container, sent, notices } = mount(
    [connectorOf("ext-a", "atlas", { connector_sign_in: { state: "signed_in", signed_in_at: 1 } }), connectorOf("ext-b", "beacon")],
    (body) => {
      if (body.type === "sign_in_connector") throw daemonError("connector_sign_in_failed", {});
      return { type: "ack", id: null };
    },
  );
  await click(buttonLabelled(container, "Sign out of atlas"));
  await settle();
  expect(sent).toEqual([{ type: "sign_out_connector", extension: "ext-a" }]);
  expect(notices.map(withoutIsolates)).toEqual(["Signed out of atlas."]);
  await click(buttonLabelled(container, "Sign in to beacon"));
  await settle();
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not sign in to the connector" }));
  expect(container.textContent).not.toContain("Signing in…");
  report.mockRestore();
});

it("words the end of a sign-in only in the window that asked for it, and keeps the run when Settings closes", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container, daemon, broadcast, notices } = mount([connectorOf("ext-a", "atlas")], (body) =>
    body.type === "sign_in_connector" ? { type: "connector_sign_in_started", id: null, extension: "ext-a", authorization_url: "https://auth.example.com/a", run: 1 } : { type: "ack", id: null });
  // Another window's sign-in ending: this window recorded no run for it.
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 1, outcome: "failed", error: "access_denied" });
  expect(report).not.toHaveBeenCalled();
  await click(buttonLabelled(container, "Sign in to atlas"));
  await settle();
  expect([...daemon.store.getState().connectorSignIns.keys()]).toEqual(["ext-a"]);
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 1, outcome: "succeeded" });
  expect(daemon.store.getState().connectorSignIns.size).toBe(0);
  expect(notices).toHaveLength(1);
  report.mockRestore();
});

it("shows a sign-in the listing says waits, with Cancel, though this window did not start it", async () => {
  const { container, sent } = mount([connectorOf("ext-a", "atlas", { connector_sign_in: { state: "signed_out", waiting_run: 1 } })]);
  expect(container.textContent).toContain("Signing in…");
  await click(buttonLabelled(container, "Cancel signing in to atlas"));
  await settle();
  expect(sent).toEqual([{ type: "cancel_connector_sign_in", extension: "ext-a", run: 1 }]);
});

it("sends one cancel for a sign-in however often Cancel is pressed before the daemon answers", async () => {
  let release: (reply: unknown) => void = () => {};
  const { container, sent } = mount([connectorOf("ext-a", "atlas")], (body) => {
    if (body.type === "sign_in_connector") return { type: "connector_sign_in_started", id: null, extension: "ext-a", authorization_url: "https://auth.example.com/a", run: 1 };
    return new Promise((resolve) => void (release = resolve));
  });
  await click(buttonLabelled(container, "Sign in to atlas"));
  await settle();
  await click(buttonLabelled(container, "Cancel signing in to atlas"));
  await click(buttonLabelled(container, "Cancel signing in to atlas"));
  expect(sent.filter((body) => body.type === "cancel_connector_sign_in")).toHaveLength(1);
  release({ type: "ack", id: null });
  await settle();
});

it("does not take the end of the run a new sign-in replaced for the end of the new one", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  let answer: (reply: unknown) => void = () => {};
  const { container, daemon, broadcast } = mount([connectorOf("ext-a", "atlas")], (body) =>
    body.type === "sign_in_connector" ? new Promise((resolve) => void (answer = resolve)) : { type: "ack", id: null });
  await click(buttonLabelled(container, "Sign in to atlas"));
  // The daemon ends the sign-in this one replaces before it answers: the old run's end, before this run has a name.
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 1, outcome: "cancelled" });
  expect([...daemon.store.getState().connectorSignIns.keys()]).toEqual(["ext-a"]);
  answer({ type: "connector_sign_in_started", id: null, extension: "ext-a", authorization_url: "https://auth.example.com/a", run: 2 });
  await settle();
  expect(container.textContent).toContain("Signing in…");
  // An end of an earlier run that still arrives is not this run's either.
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 1, outcome: "failed", error: "late" });
  expect(container.textContent).toContain("Signing in…");
  expect(report).not.toHaveBeenCalled();
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-a", run: 2, outcome: "succeeded" });
  expect(daemon.store.getState().connectorSignIns.size).toBe(0);
  report.mockRestore();
});

it("gives a connector whose sign-in expired and whose secret is not set one status, the secret, with both in its details", async () => {
  const headers = { Authorization: { kind: "secret" as const, set: false } };
  const { container } = mount([
    connectorOf("ext-a", "atlas", {
      connector: { type: "remote", url: "https://atlas.example.com/mcp", transport: "streamable_http", headers, oauth: {} },
      connector_sign_in: { state: "expired", error: "invalid_grant" },
    }),
    connectorOf("ext-b", "beacon", { connector: { type: "remote", url: "https://beacon.example.com/mcp", transport: "streamable_http", headers } }),
  ]);
  const [atlas, beacon] = rows(container);
  const statuses = (row: HTMLElement) => [...row.querySelectorAll("button")].map((element) => withoutIsolates(element.getAttribute("aria-label"))).filter((label) => label?.includes("Show details of"));
  expect(statuses(atlas!)).toEqual(["Secret not set. Show details of atlas"]);
  expect(statuses(beacon!)).toEqual(["Secret not set. Show details of beacon"]);
  await click(statusButton(atlas!, "Secret not set"));
  expect(document.body.textContent).toContain(messageText("en", "settings.extensions.connector.signIn.expiredNoWhy"));
  expect(document.body.textContent).toContain(messageText("en", "settings.extensions.connector.secretNotSet"));
  expect(document.body.textContent).toContain("invalid_grant");
});

it("opens a row's status details on a mouse click as well", async () => {
  const { container } = mount([connectorOf("ext-a", "atlas", { connector_sign_in: { state: "signed_in", signed_in_at: Date.now() } })]);
  const badge = statusButton(container, "Signed in")!;
  const pointer = (type: string) => badge.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse", pointerId: 1, button: 0, isPrimary: true }));
  await act(async () => {
    pointer("pointerdown");
    pointer("pointerup");
    badge.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
  expect(document.body.querySelector("[data-status-mark-popover]")).not.toBeNull();
});
