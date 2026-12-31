// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { acknowledgeAllAlerts } from "../test/alertQueue";
import { errorAlertOf, raiseError } from "../components/alerts/raiseError";
import { raiseQuoteRefused } from "../components/host/raiseQuoteRefused";
import { t } from "../i18n/language";
import { appConfig } from "../appConfig";
import { CodedError } from "../errors/codedError";
import { ActionableError } from "../errors/actionableError";
import { PlatformProvider } from "../platform/react";
import type { PlatformAdapter } from "../platform";
import { focusAfterLoss, MODAL_CLOSE_SETTLE_MS, setFocusAfterModalLoss } from "../components/focus/modalFocus";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { errorDetails, errorDetailsTrigger, withoutErrorDetails } from "../components/alerts/detailsTestSupport";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { Dialog } from "../components/dialog/Dialog";
import { failureOf, framesAsTimers, openable, settleFrames, trackMountRefocus } from "../components/dialog/dialogTestSupport";
import { OpensAnotherDialog } from "../components/dialog/nestedDialogTestSupport";
import { ErrorAlerts } from "./ErrorAlerts";
import { issueUrl } from "../components/alerts/useIssueReport";
import { TextInput } from "../components/form/TextInput";
import { errorNotification, type Daemon } from "../store";
import { testDaemon } from "../test/testDaemon";
import { reportDaemonExit } from "../lifecycle/exitFailure";
import { issueReportUrl, recordNames } from "../errors/issueReport";
import { registerSettingsLauncher } from "../settings/settingsLauncher";
import { registerSessionModelLauncher } from "../dialogs/sessionModelLauncher";
import { BROWSER_HOST } from "../test/hosts";
import { fakeTimers, fakeTimersKeepingFrames } from "../test/clock";

vi.mock("../errors/issueReport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../errors/issueReport")>();
  return { ...actual, issueReportUrl: vi.fn(actual.issueReportUrl), recordNames: vi.fn(actual.recordNames) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { vi.clearAllMocks(); });

function mount(child?: React.ReactNode, platform: PlatformAdapter = { kind: "browser", host: BROWSER_HOST }, daemon?: Daemon, strict = false): void {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const tree = <PlatformProvider value={platform}>{child}<ErrorAlerts daemon={daemon} /></PlatformProvider>;
  act(() => root.render(strict ? <StrictMode>{tree}</StrictMode> : tree));
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
}

it("keeps errors across host mounting, deduplicates queued copies and acknowledges one at a time", () => {
  errorAlerts.report({ message: "first", session: "one" });
  errorAlerts.report({ message: "first", session: "one" });
  errorAlerts.report({ message: "first", session: "two" });
  errorAlerts.report({ message: "last" });
  mount();
  expect(errorAlerts.getSnapshot()).toHaveLength(3);
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("first");
  act(() => document.querySelector<HTMLButtonElement>('[role="alertdialog"] button')?.click());
  expect(errorAlerts.getSnapshot()).toHaveLength(2);
  act(() => errorAlerts.acknowledge());
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("last");
  act(() => errorAlerts.acknowledge());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it("stays above an open form until acknowledged and leaves the form available for retry", async () => {
  framesAsTimers();
  const close = vi.fn();
  mount(<Dialog title="Edit project" onClose={close} submitLabel="Save" onSubmit={() => {}}><input aria-label="Name" defaultValue="Kept" /></Dialog>);
  act(() => errorAlerts.report({ message: "Save failed" }));
  await settleFrames();
  const alert = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  expect(alert).not.toBeNull();
  expect(alert.querySelector('[aria-label="Close"]')).not.toBeNull();
  expect(alert.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(alert);
  act(() => alert.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect(document.querySelector('[role="alertdialog"]')).toBe(alert);
  expect(close).not.toHaveBeenCalled();
  act(() => alert.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true })));
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  act(() => alert.querySelector<HTMLButtonElement>("button")?.click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe("Kept");
  expect(close).not.toHaveBeenCalled();
});

it("reports an identical immediate failure again after acknowledgement and retry", async () => {
  const confirm = vi.fn().mockRejectedValue(new Error("Refused"));
  mount(<ConfirmDialog title="Save project" message="Save it?" errorTitle="Could not save the project" onConfirm={confirm} onCancel={() => {}} />);
  const submit = () => document.querySelector('[role="alertdialog"] form')!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await act(async () => { submit(); });
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  act(() => errorAlerts.acknowledge());
  await act(async () => { submit(); });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(errorAlerts.getSnapshot()[0].message).toBe("Refused");
});

it("gives known disk and lock failures specific remedies without bug-report instructions", () => {
  mount();
  act(() => errorAlerts.report({ message: "No space left on device (os error 28)", error: new CodedError("No space left on device (os error 28)", "internal_error", {}) }));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Free space on the disk");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).not.toContain("This may be a bug");
  act(() => errorAlerts.acknowledge());
  act(() => errorAlerts.report({ message: "Session locked", error: new CodedError("Session locked", "session_locked", { session: "s1" }) }));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("choose Unlock");
});

it("gives every alert a close button that acknowledges it as OK does, Escape staying off", () => {
  mount();
  act(() => errorAlerts.report({ message: "Action failed" }));
  const alert = document.querySelector('[role="alertdialog"]')!;
  expect([...alert.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Close", "OK"]);
  act(() => alert.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect(document.querySelector('[role="alertdialog"]')).toBe(alert);
  act(() => alert.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it("offers Issue guidance for unexpected failures, opening only after a user click", async () => {
  let opened!: () => void;
  const open = vi.fn(() => new Promise<void>((resolve) => { opened = resolve; }));
  mount(undefined, { kind: "browser", host: BROWSER_HOST, links: { open } });
  const source = new Error("Renderer invariant failed");
  act(() => errorAlerts.report({ message: source.message, error: source }));
  const alert = document.querySelector('[role="alertdialog"]')!;
  expect(alert.textContent).toContain("This may be a bug");
  expect(alert.textContent).toContain("Renderer invariant failed");
  expect(open).not.toHaveBeenCalled();
  const report = [...alert.querySelectorAll("a")].find((link) => link.textContent === "Report issue")!;
  // The link carries a description of the failure, with the title and the body of a new issue.
  const reportUrl = report.getAttribute("href")!;
  expect(reportUrl.startsWith(`${appConfig.issueUrl}?`)).toBe(true);
  const prefilled = new URL(reportUrl).searchParams;
  expect(prefilled.get("title")).toBe("Unexpected error: Renderer invariant failed");
  expect(prefilled.get("body")).toContain("Renderer invariant failed");
  expect(report.classList.contains("button--secondary")).toBe(true);
  expect(alert.querySelector("p [data-inline-reference]")?.textContent).toBe("Report issue");
  expect(alert.querySelector("p a")).toBeNull();
  expect(report.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  expect(alert.querySelectorAll(`a[href^="${appConfig.issueUrl}"]`)).toHaveLength(1);
  await act(async () => report.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(reportUrl);
  expect(report.getAttribute("aria-busy")).toBe("true");
  await act(async () => report.click());
  expect(open).toHaveBeenCalledTimes(1);
  await act(async () => opened());
  expect(report.getAttribute("aria-busy") === "true").toBe(false);
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
});

it("immediately shows an actionable manual URL fallback if opening an Issue fails", async () => {
  const open = vi.fn().mockRejectedValue(Object.assign(new Error("Browser unavailable"), { code: "EACCES" }));
  mount(undefined, { kind: "tauri", host: BROWSER_HOST, links: { open } });
  act(() => errorAlerts.report({ message: "Unexpected failure" }));
  const report = [...document.querySelectorAll("a")].find((link) => link.textContent === "Report issue")!;
  await act(async () => report.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(report.getAttribute("href"));
  expect(open.mock.calls[0]).toEqual([expect.stringMatching(/^[^?]+\?title=Unexpected\+error&body=/)]);
  const alert = document.querySelector('[role="alertdialog"]')!;
  expect(alert.textContent).toContain(messageText("en", "error.issue.openFailed"));
  // The address shown to be typed is the bare one, not the long prefilled link.
  expect(alert.textContent).toContain(issueUrl);
  expect(alert.textContent).not.toContain("title=");
  expect(alert.textContent).toContain(messageText("en", "error.recovery.issueAddress"));
  // The system's reason is not part of the alert's words; it is behind Error details, on a surface of its own.
  const details = errorDetails(alert)!;
  expect(errorDetailsTrigger(alert)?.getAttribute("aria-expanded")).toBe("false");
  expect(details.querySelector(".app-code")?.textContent).toContain("Browser unavailable");
  expect(alert.textContent?.replace(details.textContent ?? "", "")).not.toContain("Browser unavailable");
  expect([...alert.querySelectorAll("a")].some((link) => link.textContent === "Report issue")).toBe(false);
  expect(errorAlerts.getSnapshot()).toHaveLength(2);
  act(() => errorAlerts.acknowledge());
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Unexpected failure");
});

it("carries the plain text of an alert's own details into the report", () => {
  mount();
  act(() => errorAlerts.report({ message: "Crashed", details: <pre>shown</pre>, diagnostic: "Error: render failed\n    at /Users/alice/app/x.ts:1:2" }));
  const report = [...document.querySelectorAll("a")].find((link) => link.textContent === "Report issue")!;
  const prefilled = new URL(report.getAttribute("href")!).searchParams;
  expect(prefilled.get("title")).toBe("Unexpected error: Error: render failed");
  expect(prefilled.get("body")).toContain("```\nError: render failed\n    at <path>:1:2\n```");
});

const reportLink = () => [...document.querySelectorAll("a")].find((link) => link.textContent === "Report issue");
const reportOf = () => new URL(reportLink()!.getAttribute("href")!).searchParams;

it("redacts the daemon's record names and home directory from the report", () => {
  const daemon = testDaemon({ state: {
    homeDir: "/Users/alice",
    projects: new Map([["p", { name: "Zeta Project", path: "/Users/alice/zeta" }]]) as never,
  } });
  mount(undefined, { kind: "browser", host: BROWSER_HOST }, daemon);
  const error = new Error("Cannot open Zeta Project at /Users/alice/zeta/a.ts");
  act(() => errorAlerts.report({ message: error.message, error }));
  const prefilled = reportOf();
  expect(prefilled.get("title")).toBe("Unexpected error: Cannot open <name> at <path>");
  expect(`${prefilled.get("title")}${prefilled.get("body")}`).not.toMatch(/Zeta|alice/);
});

it("leaves the alert's own words, session and body out of the report", () => {
  mount();
  const error = new CodedError("raw", "unexpected_error", {});
  error.stack = "Error: raw failure\n    at x (tauri://localhost/assets/a.js:1:2)";
  act(() => errorAlerts.report({ message: "Could not save Secret Plan", title: "Saving Secret Plan failed", session: "s-secret", content: <p>Body about Secret Plan</p>, error }));
  const prefilled = reportOf();
  expect(prefilled.get("title")).toBe("Unexpected error: raw");
  expect(`${prefilled.get("title")}${prefilled.get("body")}`).not.toMatch(/Secret|s-secret/);
});

it("puts the application's version, from the platform, in the report", async () => {
  mount(undefined, { kind: "tauri", host: BROWSER_HOST, links: { open: vi.fn() }, updater: { currentVersion: async () => "9.8.7" } as PlatformAdapter["updater"], appVersion: async () => "9.8.7" });
  await act(async () => errorAlerts.report({ message: "x", error: new Error("boom") }));
  expect(reportOf().get("body")).toContain(`- ${appConfig.name}: 9.8.7`);
});

it("neither walks the records nor builds a report for an actionable failure that has only a message", () => {
  mount();
  act(() => errorAlerts.report({ message: "Copy failed", recovery: "clipboardCopy" }));
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(reportLink()).toBeUndefined();
  expect(vi.mocked(recordNames)).not.toHaveBeenCalled();
  expect(vi.mocked(issueReportUrl)).not.toHaveBeenCalled();
  act(() => errorAlerts.report({ message: "Boom", error: new Error("boom") }, { immediate: true }));
  expect(vi.mocked(issueReportUrl)).toHaveBeenCalled();
  expect(vi.mocked(recordNames)).toHaveBeenCalled();
});

it("carries the detail of a lifecycle failure into the report", () => {
  mount();
  act(() => reportDaemonExit("daemon exited at /Users/alice/run: status 1", vi.fn()));
  expect(reportOf().get("body")).toContain("```\ndaemon exited at <path>: status 1\n```");
});

it("retains explicit clipboard recovery metadata through the queue", () => {
  mount();
  const error = new ActionableError("Copy failed", "clipboardRetry");
  act(() => errorAlerts.report({ message: error.message, error }));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Allow clipboard access");
});

it.each([
  ["input", "Quote again once the session is ready for input."],
  ["program", "Quote again once the agent is back at its prompt."],
] as const)("shows the remedy of a Quote refused for the %s", (block, remedy) => {
  onTestFinished(acknowledgeAllAlerts);
  raiseQuoteRefused(block, t);
  mount();
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(remedy);
});

it("words the copy remedy of a text surface without the terminal's shortcuts", () => {
  mount();
  act(() => errorAlerts.report({ message: "Copy failed", error: new ActionableError("Copy failed", "clipboardCopy") }));
  const text = document.querySelector('[role="alertdialog"]')?.textContent;
  expect(text).toContain(messageText("en", "error.recovery.clipboardCopy"));
  expect(text).not.toContain("terminal");
});

it.each([
  ["connection", ["Try again"]],
  ["path", ["Browse"]],
  ["unlock", ["Unlock"]],
  ["modelChange", ["Change model"]],
  ["changeModelSetting", ["Change model"]],
] as const)("renders %s recovery control references as chips", (recovery, labels) => {
  mount();
  act(() => errorAlerts.report({ message: "Action failed", recovery }));
  const chips = [...document.querySelectorAll('[role="alertdialog"] [data-inline-reference]')].map((chip) => chip.textContent);
  expect(chips).toEqual(labels);
});

it.each([
  ["account", "Manage accounts", undefined],
  ["addedAgents", "Manage accounts", undefined],
  ["accountDisabled", "Manage accounts", undefined],
  ["accountNotSignedIn", "Manage accounts", undefined],
  ["agentNotAdded", "Add agent", true],
] as const)("offers a button for %s recovery that opens Settings' Agent accounts", (recovery, label, addAgent) => {
  mount();
  const open = vi.fn();
  onTestFinished(registerSettingsLauncher(open));
  act(() => errorAlerts.report({ message: "Action failed", recovery }));
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).find((b) => b.textContent === label);
  expect(button).toBeDefined();
  act(() => button!.click());
  expect(open).toHaveBeenCalledWith("accounts", { addAgent });
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it("answers a missing Git with its sentence, the install remedy and a link to the download page, not the unexpected-error guidance", () => {
  mount();
  act(() => raiseError(new CodedError("raw", "binary_not_found", { binary: "git" }), { title: "Could not add the project" }));
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain("Git is not installed, or it is not on PATH.");
  expect(dialog.textContent).toContain("Install Git in the environment where sessions run and make sure it is on PATH, then try again.");
  expect(dialog.textContent).not.toContain(issueUrl);
  const link = [...dialog.querySelectorAll<HTMLAnchorElement>("a")].find((a) => a.textContent?.includes("Download Git"));
  expect(link?.getAttribute("href")).toBe("https://git-scm.com/downloads");
  expect([...dialog.querySelectorAll("a")].some((a) => a.textContent === "Report issue")).toBe(false);
});

it.each(["modelChange", "changeModelSetting"] as const)("offers a button for %s recovery that opens Change model for the alert's session", (recovery) => {
  mount();
  const open = vi.fn();
  onTestFinished(registerSessionModelLauncher(open));
  act(() => errorAlerts.report({ message: "Action failed", session: "s-1", recovery }));
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).filter((b) => b.textContent);
  expect(buttons.map((b) => b.textContent)).toEqual(["Change model", "OK"]);
  act(() => buttons[0].click());
  expect(open).toHaveBeenCalledExactlyOnceWith("s-1");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

describe("the Change model remedy for a session the store holds", () => {
  const daemonWith = async (status: string) => {
    const { sessionOf } = await import("../fixtures/builders");
    return testDaemon({ state: { sessions: new Map([["s-1", sessionOf("s-1", "c", "p", "Fix login", status)]]) } });
  };
  const footerLabels = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).filter((b) => b.textContent).map((b) => b.textContent);

  it("is offered for a session of a status this client knows", async () => {
    mount(undefined, undefined, await daemonWith("interrupted"));
    act(() => errorAlerts.report({ message: "Action failed", session: "s-1", recovery: "modelChange" }));
    expect(footerLabels()).toEqual(["Change model", "OK"]);
  });

  it.each(["modelChange", "changeModelSetting"] as const)("is not offered for %s recovery on a session of a status this client does not know, which keeps its OK", async (recovery) => {
    mount(undefined, undefined, await daemonWith("from_a_newer_daemon"));
    const open = vi.fn();
    onTestFinished(registerSessionModelLauncher(open));
    act(() => errorAlerts.report({ message: "Action failed", session: "s-1", recovery }));
    expect(footerLabels()).toEqual(["OK"]);
    expect(open).not.toHaveBeenCalled();
  });
});

it("offers no Change model button for an alert that is about no session", () => {
  mount();
  act(() => errorAlerts.report({ message: "Action failed", recovery: "modelChange" }));
  expect(Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Close", "OK"]);
});

describe("the session an alert is about", () => {
  const alertText = () => document.querySelector('[role="alertdialog"]')?.textContent ?? "";

  it("is named with its project as the store has them while the alert shows, so a rename after the alert was raised shows", async () => {
    const { workspaceOf, projectOf, sessionOf } = await import("../fixtures/builders");
    const daemon = testDaemon({
      state: {
        workspaces: new Map([["c", workspaceOf("c", "Main")]]),
        projects: new Map([["p", projectOf("p", "c", "Octoboard")]]),
        sessions: new Map([["s", sessionOf("s", "c", "p", "Fix login", "idle")]]),
      },
    });
    raiseError(new Error("boom"), { title: "Could not archive the session", session: "s" });
    mount(undefined, undefined, daemon);
    expect(alertText()).toContain("Session: Fix login");
    expect(alertText()).toContain("Project: Octoboard");
    act(() => daemon.store.setState((state) => ({ sessions: new Map([["s", { ...state.sessions.get("s")!, title: "Fix signup" }]]) })));
    expect(alertText()).toContain("Session: Fix signup");
    expect(alertText()).not.toContain("Fix login");
  });

  it("keeps the name and place it showed when the session leaves the store while the alert is on screen", async () => {
    const { workspaceOf, projectOf, sessionOf } = await import("../fixtures/builders");
    const daemon = testDaemon({
      state: {
        workspaces: new Map([["c", workspaceOf("c", "Main")]]),
        projects: new Map([["p", projectOf("p", "c", "Octoboard")]]),
        sessions: new Map([["s", sessionOf("s", "c", "p", "Fix login", "idle")]]),
      },
    });
    raiseError(new Error("boom"), { title: "Could not archive the session", session: "s" });
    mount(undefined, undefined, daemon);
    expect(alertText()).toContain("Session: Fix login");
    act(() => daemon.store.setState({ sessions: new Map() }));
    expect(alertText()).toContain("Session: Fix login");
    expect(alertText()).toContain("Project: Octoboard");
  });

  it("is named by its workspace for a hub session, and its place is unknown when the store lacks it", async () => {
    const { workspaceOf, sessionOf } = await import("../fixtures/builders");
    const daemon = testDaemon({ state: { workspaces: new Map([["c", workspaceOf("c", "Main")]]), sessions: new Map([["s", sessionOf("s", "c", undefined, "Notes", "idle")], ["t", sessionOf("t", "c", "p-gone", "Draft", "idle")]]) } });
    mount(undefined, undefined, daemon);
    act(() => raiseError(new Error("boom"), { title: "Could not lock the session", session: "s" }));
    expect(alertText()).toContain("Workspace: Main");
    act(() => errorAlerts.acknowledge());
    act(() => raiseError(new Error("boom"), { title: "Could not lock the session", session: "t" }));
    expect(alertText()).toContain("Project: Unknown");
  });

  it("is named by the name its notice carried once the store no longer holds it, with no place, and not at all with neither", () => {
    mount(undefined, undefined, testDaemon());
    act(() => errorAlerts.report({ ...errorAlertOf(errorNotification(new Error("boom"), { title: "Could not start the session", session: "s9" })), sessionName: "Fix login" }));
    expect(alertText()).toContain("Session: Fix login");
    expect(alertText()).not.toContain("Project: ");
    act(() => errorAlerts.acknowledge());
    act(() => raiseError(new Error("boom"), { title: "Could not start the session", session: "s9" }));
    expect(alertText()).toContain(messageText("en", "daemon.launch_failed.alertTitle"));
    expect(alertText()).not.toContain("Session: ");
  });
});

describe("an alert's own action", () => {
  const controls = () => Array.from(document.querySelectorAll<HTMLElement>('[role="alertdialog"] button, [role="alertdialog"] a')).map((c) => c.getAttribute("aria-label") ?? c.textContent);
  const press = (label: string) => act(() => Array.from(document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')).find((b) => b.textContent === label)!.click());
  const known = () => new CodedError("Session locked", "session_locked", { session: "s1" });
  const buttonNamed = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')).find((b) => b.textContent === label)!;

  it("sits beside OK on a failure the application names, and acknowledges the alert before it runs", () => {
    mount();
    const queued: number[] = [];
    const onPress = vi.fn(() => { queued.push(errorAlerts.getSnapshot().length); });
    act(() => errorAlerts.report({ message: "Session locked", error: known(), action: { label: "Try it", onPress } }));
    expect(controls()).toEqual(expect.arrayContaining(["Close", "Try it", "OK"]));
    expect(controls()).not.toContain("Report issue");
    expect(buttonNamed("Try it").classList.contains("button--secondary")).toBe(true);
    expect(buttonNamed("Try it").classList.contains("button--primary")).toBe(false);
    expect(onPress).not.toHaveBeenCalled();
    press("Try it");
    expect(onPress).toHaveBeenCalledOnce();
    expect(queued).toEqual([0]);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it("leaves OK out beside Report issue, the close button standing for it", () => {
    mount();
    const onPress = vi.fn();
    act(() => errorAlerts.report({ message: "Boom", error: new Error("boom"), action: { label: "Try it", onPress } }));
    expect(controls()).toEqual(expect.arrayContaining(["Close", "Report issue", "Try it"]));
    expect(controls()).not.toContain("OK");
    expect(buttonNamed("Try it").classList.contains("button--primary")).toBe(true);
    expect(buttonNamed("Try it").classList.contains("button--secondary")).toBe(false);
    act(() => document.querySelector<HTMLButtonElement>('[role="alertdialog"] [aria-label="Close"]')!.click());
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onPress).not.toHaveBeenCalled();
  });

  it("keeps OK beside Report issue on an alert that has none", () => {
    mount();
    act(() => errorAlerts.report({ message: "Boom", error: new Error("boom") }));
    expect(controls()).toEqual(expect.arrayContaining(["Close", "Report issue", "OK"]));
  });

  it("is the daemon-exited alert's Restart, beside Report issue, without OK", () => {
    mount();
    const restart = vi.fn();
    act(() => reportDaemonExit("daemon exited: status 1", restart));
    expect(controls()).toEqual(expect.arrayContaining(["Close", "Report issue", "Restart"]));
    expect(controls()).not.toContain("OK");
    expect(buttonNamed("Restart").classList.contains("button--primary")).toBe(true);
    press("Restart");
    expect(restart).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
});

it("offers the footer action for a batch only when every failure shares that recovery", () => {
  mount();
  const labels = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).map((b) => b.textContent);
  act(() => errorAlerts.report({ message: "Batch", failures: [{ error: "a", recovery: "account" }, { error: "b", recovery: "account" }] }));
  expect(labels()).toContain("Manage accounts");
  act(() => errorAlerts.acknowledge());
  act(() => errorAlerts.report({ message: "Mixed", failures: [{ error: "a", recovery: "account" }, { error: "b", recovery: "path" }] }));
  expect(labels()).not.toContain("Manage accounts");
});

it("hands focus to the window's fallback when acknowledging the last alert leaves it on the page body", async () => {
  fakeTimers();
  mount();
  const fallback = vi.fn();
  onTestFinished(setFocusAfterModalLoss(fallback));
  act(() => errorAlerts.report({ message: "Plain", recovery: "none" }));
  expect(document.querySelector('[role="alertdialog"] p')).toBeNull();
  act(() => errorAlerts.acknowledge());
  (document.activeElement as HTMLElement | null)?.blur();
  await act(async () => { vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS); });
  expect(fallback).toHaveBeenCalledOnce();
});

/** Mounts a dialog opened by a press without a pointer, so its own opening focus is deferred a frame and it holds no
 * focus yet. An alert raised over it must still end up focused itself, not on its first control: focusing the alert in
 * the commit that mounted it, by a layout or passive effect (its own, or its frame's), makes that dialog's focus
 * containment queue a move to the alert's first control, which lands a frame later. Each frame comes as a 0 ms timer,
 * so it runs ahead of any timer set after it was asked for, as a browser may render one before the next timer task:
 * the dialog's opening focus then lands before anything an alert put off to a timer, the order a loaded test run or a
 * busy window can produce. `strict` mounts it all in `StrictMode`, as the app and the gallery are, which runs every
 * effect a second time on mount. With `deferred`, the dialog is not opened but the function that opens it is
 * returned, for a test to call in one update with raising an alert, the way a press that fails at once does. */
function mountOverVirtuallyOpenedDialog(strict: boolean, deferred = false): () => void {
  framesAsTimers();
  const opener = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => { opener.remove(); });
  opener.focus();
  const { element, open } = openable(<Dialog title="Edit project" onClose={() => {}} submitLabel="Save" onSubmit={() => {}}><input aria-label="Name" /></Dialog>, deferred);
  mount(element, undefined, undefined, strict);
  return open;
}

/** How long `waitFor` waits for a timer that runs on the real clock: only a bound, the wait ends when the state appears. */
const REAL_TIMER_WAIT_MS = 5000;

const alertHoldsFocus = (message: string) => {
  const alert = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  expect(alert.textContent).toContain(message);
  expect(alert.closest('[aria-hidden="true"], [inert]')).toBeNull();
  expect(document.activeElement).toBe(alert);
};

describe.each([{ strict: false }, { strict: true }])("over a dialog opened without a pointer (StrictMode: $strict)", ({ strict }) => {
  it("ends on the alert raised over it, not its first control", async () => {
    mountOverVirtuallyOpenedDialog(strict);
    act(() => errorAlerts.report({ message: "Refused", recovery: "accountNotSignedIn" }));
    await settleFrames();
    alertHoldsFocus("Refused");
  });

  it("ends on the alert raised in the same task as the press that opens it", async () => {
    const open = mountOverVirtuallyOpenedDialog(strict, true);
    act(() => {
      open();
      errorAlerts.report({ message: "Refused", recovery: "accountNotSignedIn" });
    });
    await settleFrames();
    alertHoldsFocus("Refused");
  });

  it.each([
    ["the queued alert shown once the first is acknowledged", false, false],
    ["an immediate alert put in front of the first", false, true],
    ["an immediate alert raised once the first has settled", true, true],
  ])("ends on %s, not its first control", async (_case, settleFirst, immediate) => {
    mountOverVirtuallyOpenedDialog(strict);
    act(() => errorAlerts.report({ message: "Refused", recovery: "accountNotSignedIn" }));
    if (settleFirst) await settleFrames();
    act(() => errorAlerts.report({ message: "Still refused", recovery: "accountNotSignedIn" }, { immediate }));
    if (!immediate) {
      await settleFrames();
      act(() => errorAlerts.acknowledge());
    }
    await settleFrames();
    alertHoldsFocus("Still refused");
  });

  // react-aria's dialog takes focus off itself half a second after it opens, when focus was not inside it as it
  // mounted, and puts it back once no transition is running on the page. A transition that never reports its end (in
  // Chrome, one still running inside a disclosure as it folds away) leaves focus on the page body until it ends.
  it("keeps focus on the alert while a transition underneath never ends", async () => {
    mountOverVirtuallyOpenedDialog(strict);
    const name = document.querySelector('input[aria-label="Name"]')!;
    name.dispatchEvent(Object.assign(new Event("transitionrun", { bubbles: true }), { propertyName: "translate" }));
    act(() => errorAlerts.report({ message: "Refused", recovery: "accountNotSignedIn" }));
    const mountRefocused = trackMountRefocus();
    await settleFrames();
    await mountRefocused();
    await settleFrames();
    alertHoldsFocus("Refused");
  });
});

// An alert raised in the same task as a press without a pointer that opens a dialog takes focus before the dialog's own
// opening focus, which react-aria puts off a frame and then drops, so acknowledging it gives focus back to nothing: the
// press left it on `<body>`. The window's fallback then puts it where that dialog's opening focus would have gone.
describe.each([{ strict: false }, { strict: true }])("acknowledged over a dialog its own press opened in the same task (StrictMode: $strict)", ({ strict }) => {
  const alertdialogWith = (text: string) => Array.from(document.querySelectorAll('[role="alertdialog"]')).find((dialog) => dialog.textContent?.includes(text)) ?? null;
  const cases: [string, () => React.ReactElement, () => Element | null][] = [
    [
      "a form dialog, on its first text field",
      () => <Dialog title="Open session" onClose={() => {}} submitLabel="Open" onSubmit={() => {}}><TextInput label="Name" value="" onChange={() => {}} autoFocus /></Dialog>,
      () => document.querySelector('[role="dialog"] input'),
    ],
    [
      "a dialog with no text field, on its submit button",
      () => <Dialog title="Export" onClose={() => {}} submitLabel="Export" autoFocusSubmit onSubmit={() => {}}><p>Everything is exported.</p></Dialog>,
      () => document.querySelector('[role="dialog"] button[type="submit"]'),
    ],
    [
      "a confirmation, on its confirm button",
      () => <ConfirmDialog title="Save project" message="Save it?" confirmLabel="Save" errorTitle="Could not save" onConfirm={async () => {}} onCancel={() => {}} />,
      () => alertdialogWith("Save it?")?.querySelector('button[type="submit"]') ?? null,
    ],
    [
      "a destructive confirmation, on the confirmation itself",
      () => <ConfirmDialog title="Delete project" message="Delete it?" confirmLabel="Delete" destructive errorTitle="Could not delete" onConfirm={async () => {}} onCancel={() => {}} />,
      () => alertdialogWith("Delete it?"),
    ],
    [
      "a confirmation asking for a typed word, on that field",
      () => <ConfirmDialog title="Delete project" message="Delete it?" confirmLabel="Delete" destructive typeToConfirm="delete" errorTitle="Could not delete" onConfirm={async () => {}} onCancel={() => {}} />,
      () => alertdialogWith("Delete it?")?.querySelector("input") ?? null,
    ],
  ];

  it.each(cases)("returns focus to %s", async (_case, dialog, landing) => {
    framesAsTimers();
    onTestFinished(setFocusAfterModalLoss(() => focusAfterLoss(() => {})));
    (document.activeElement as HTMLElement | null)?.blur();
    const { element, open } = openable(dialog(), true);
    mount(element, undefined, undefined, strict);
    act(() => {
      open();
      errorAlerts.report({ message: "Refused" });
    });
    const mountRefocused = trackMountRefocus();
    await settleFrames();
    expect(document.activeElement).toBe(alertdialogWith("Refused"));
    // A person reads the alert before acknowledging it. Acknowledging within half a second of the dialog's mount would
    // race react-aria's `useDialog`, which then focuses the dialog itself if it finds focus on `<body>`, as it is in the
    // moment between the alert closing and the fallback running.
    await mountRefocused();
    act(() => errorAlerts.acknowledge());
    await settleFrames();
    // The window's fallback runs once the closing alert has settled, on a timer of its own.
    await vi.waitFor(() => {
      expect(landing()).not.toBeNull();
      expect(document.activeElement).toBe(landing());
    }, { timeout: REAL_TIMER_WAIT_MS });
  });

  it("returns focus to the control that had it when the alert came after the dialog settled", async () => {
    onTestFinished(setFocusAfterModalLoss(() => focusAfterLoss(() => {})));
    mount(<Dialog title="Open session" onClose={() => {}} submitLabel="Open" onSubmit={() => {}}><TextInput label="Name" value="" onChange={() => {}} autoFocus /></Dialog>, undefined, undefined, strict);
    await settleFrames();
    const cancel = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Cancel")!;
    act(() => cancel.focus());
    act(() => errorAlerts.report({ message: "Refused" }));
    await settleFrames();
    act(() => errorAlerts.acknowledge());
    await settleFrames();
    await vi.waitFor(() => expect(document.activeElement).toBe(cancel), { timeout: REAL_TIMER_WAIT_MS });
  });
});

// An error alert acknowledged with focus left on `<body>` hands focus to the window's fallback, which puts it where the
// dialog under it opens: OK of an ordinary failure form, which marks it as its opening focus; the dialog itself for an
// unprompted question's, whose OK does not.
it.each([
  ["an ordinary failure form, on its OK", false, "button"],
  ["an unprompted failure form, on the dialog itself", true, "[role=alertdialog]"],
])("returns focus to %s once an alert raised over it is acknowledged with focus on the page body", async (_case, unprompted, landed) => {
  framesAsTimers();
  onTestFinished(setFocusAfterModalLoss(() => focusAfterLoss(() => {})));
  mount(<Dialog title="Rename" onClose={() => {}} submitLabel="Save" onSubmit={() => {}} focusesItselfOnOpen={unprompted} failure={failureOf("Gone.")}><span>body</span></Dialog>);
  const mountRefocused = trackMountRefocus();
  await settleFrames();
  // Past react-aria's half-second refocus of a dialog that finds focus on `<body>`, which the next step leaves it on.
  await mountRefocused();
  const failed = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  act(() => (document.activeElement as HTMLElement).blur());
  act(() => errorAlerts.report({ message: "Refused" }));
  await settleFrames();
  expect(document.activeElement?.closest('[role="alertdialog"]')?.textContent).toContain("Refused");
  // The fallback that follows the alert's close waits MODAL_CLOSE_SETTLE_MS from the acknowledgement.
  fakeTimersKeepingFrames();
  act(() => errorAlerts.acknowledge());
  await settleFrames();
  act(() => void vi.advanceTimersByTime(MODAL_CLOSE_SETTLE_MS));
  await settleFrames();
  expect(document.activeElement).toBe(unprompted ? failed : failed.querySelector("button[data-opening-focus]"));
  expect(document.activeElement?.matches(landed)).toBe(true);
});

it("shows foreign-realm diagnostic stacks and an accurate manual Issue fallback", () => {
  mount(undefined, { kind: "tauri", host: BROWSER_HOST });
  const error = { message: "Foreign failure", stack: "Foreign stack trace" };
  act(() => errorAlerts.report({ message: error.message, error }));
  const alert = document.querySelector('[role="alertdialog"]')!;
  expect(errorDetails(alert)?.textContent).toContain("Foreign stack trace");
  expect(alert.textContent).toContain("Open https://github.com/baijunjie/octoboard/issues/new in your browser");
  expect(alert.textContent).toContain(issueUrl);
  expect(alert.textContent).not.toContain("use Report issue");
});

it.each(["Module load reason", { message: "Module load reason" }])("shows original diagnostics when a generic failure summary has no source stack: %s", (error) => {
  mount();
  act(() => errorAlerts.report({ message: "Formula rendering failed", content: <p>Formula rendering failed</p>, error }));
  expect(errorDetails(document.querySelector('[role="alertdialog"]')!)?.textContent).toContain("Module load reason");
});

it("preserves an unhandled foreign rejection's message and stack through the reporting normalizer", () => {
  mount();
  act(() => raiseError({ message: "Foreign rejection", stack: "Foreign rejection stack" }, { title: undefined }));
  const alert = document.querySelector('[role="alertdialog"]')!;
  expect(alert.textContent).toContain("Foreign rejection");
  expect(errorDetails(alert)?.textContent).toContain("Foreign rejection stack");
});

it("shows a failed account-switch batch as prose: the target once, a short reason per session, the remedy once, and the raw text only in Error details", async () => {
  const { runAccountSwitchBatch } = await import("../dialogs/accountSwitchBatch");
  const { createStateStore } = await import("../store");
  const { sessionOf } = await import("../fixtures/builders");
  const sessions = ["one", "two"].map((id) => sessionOf(id, "c-1", "p-1", `Session ${id}`, "idle"));
  const store = createStateStore({ sessions: new Map(sessions.map((s) => [s.id, s])) });
  const switchOne = vi.fn(async () => {
    throw new CodedError("No space left on device (os error 28)", "relocation_failed", { path: "/home/w/.claude", detail: "No space left on device (os error 28)" });
  });
  mount();
  await act(async () => { await runAccountSwitchBatch(store, ["one", "two"], "a-1", { accountName: "Work", switchOne }); });
  const alert = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  expect(alert.querySelector("h2")?.textContent).toBe("Could not switch account");
  expect(alert.textContent).toContain("2 sessions could not move to Work");
  expect(alert.textContent?.match(/They stay on their current account\./g)).toHaveLength(1);
  expect(alert.textContent).toContain("Session one");
  expect(alert.textContent).toContain("Session two");
  expect(alert.textContent?.match(/Free space on the disk/g)).toHaveLength(1);
  expect(alert.textContent).not.toContain("Report issue");
  const details = errorDetails(alert)!;
  expect(details.textContent).toContain("No space left on device (os error 28)");
  const visible = (alert.textContent ?? "").replace(details.textContent ?? "", "");
  expect(visible).not.toContain("os error 28");
  expect([...alert.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["Close", "Error details", "Copy", "Copy", "OK"]);
});

async function failedBatch(failures: Record<string, Error>, accountName = "Work") {
  const { runAccountSwitchBatch } = await import("../dialogs/accountSwitchBatch");
  const { createStateStore } = await import("../store");
  const { sessionOf } = await import("../fixtures/builders");
  const sessions = Object.keys(failures).map((id) => sessionOf(id, "c-1", "p-1", `Session ${id}`, "idle"));
  const store = createStateStore({ sessions: new Map(sessions.map((s) => [s.id, s])) });
  mount();
  await act(async () => {
    await runAccountSwitchBatch(store, Object.keys(failures), "a-1", { accountName, switchOne: async (id) => { throw failures[id]; } });
  });
  const alert = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  const details = errorDetails(alert);
  const visible = (alert.textContent ?? "").replace(details?.textContent ?? "\u0000", "");
  return { alert, details, visible };
}

it.each([
  ["switch_did_not_come_up", "The session ended as soon as it was relaunched."],
  ["session_did_not_stop", "The session did not stop in time. It may still be running."],
])("keeps %s batch rows to the reason, with the session and account state already named", async (code, reason) => {
  const { alert, visible } = await failedBatch({ a: new CodedError("raw", code, { session: "a" }) });
  expect(alert.querySelector("li")?.textContent).toBe(`Session a${reason}`);
  expect(visible.match(/stays on its current account/g)).toHaveLength(1);
});

it("says a code's own remedy once for the code, and not the kind's generic remedy for it", async () => {
  const unreachable = () => new CodedError("raw", "config_dir_unreachable", { agent: "Claude Code", path: "/home/w/.claude" });
  const { visible } = await failedBatch({ a: unreachable(), b: unreachable(), c: new CodedError("Session is locked", "session_locked", {}) });
  expect(visible.match(/Recreate it, or point the account at a different directory\./g)).toHaveLength(1);
  expect(visible).not.toContain("correct the path in the dialog");
  expect(visible.match(/Unlock/g)?.length).toBe(1);
});

it("gives an unexpected failure a short reason in its row and keeps its stack for Error details only", async () => {
  const boom = new Error("Boom happened");
  const { visible, details } = await failedBatch({ a: boom });
  expect(visible).toContain(messageText("en", "dialog.switchAccount.unexpectedReason"));
  expect(visible).not.toContain("Boom happened");
  expect(visible).toContain("Report issue");
  expect(details!.textContent).toContain("Boom happened");
  expect(details!.querySelector("h3")?.textContent).toBe("Session a");
  expect(details!.querySelector('[role="region"]')).toBeNull();
});

it("words each stage of a failed conversation copy, and says where an older item is kept", async () => {
  const stage = (stageName: string, extra: Record<string, string> = {}) => new CodedError("raw", "relocation_failed", { path: "/t", stage: stageName, detail: "disk full", ...extra });
  const { visible } = await failedBatch({
    a: stage("thread_record"),
    b: stage("kept_staging", { kept_in: "/t/.octoboard-switch/x" }),
  });
  expect(visible).toContain("was copied into /t, but the target account's record of the thread could not be updated");
  expect(visible).toContain("kept in /t/.octoboard-switch/x until the daemon next starts");
  expect(visible).not.toContain("disk full");
});

it("shows an alert's own details in place of the diagnostics it would work out for an unexpected failure", () => {
  mount();
  act(() => errorAlerts.report({ message: "Failed", error: new Error("worked out"), details: <p>supplied detail</p> }));
  const alert = document.querySelector('[role="alertdialog"]')!;
  const details = errorDetails(alert)!;
  expect(alert.querySelectorAll("button[aria-expanded]")).toHaveLength(1);
  expect(details.textContent).toContain("supplied detail");
  expect(details.textContent).not.toContain("worked out");
});

it("puts a wrapped error's message ahead of a stack that has only frames, and a coded failure's message alone", async () => {
  const jsc = new Error("Boom happened");
  jsc.stack = "runBatch@http://localhost/app.js:10:5\nasync@[native code]";
  const { details } = await failedBatch({ a: jsc });
  expect(details!.textContent).toContain("Boom happened\nrunBatch@http://localhost/app.js:10:5");
  acknowledgeAllAlerts();
  const coded = new CodedError("Something internal", "internal_error", { detail: "no sentence for this" });
  const { details: codedDetails } = await failedBatch({ b: coded });
  expect(codedDetails?.textContent ?? "").not.toContain("@http");
});

it("puts the message ahead of a stack whose first line only ends the same way as a short message", async () => {
  const short = new Error("no");
  short.stack = "Error: another\nframe@x:1:1";
  const { details } = await failedBatch({ a: short });
  expect(details!.textContent).toContain("no\nError: another");
});

it("shows no Error details at all when no session has any, rather than every stack together", async () => {
  const unreachable = () => new CodedError("raw", "config_dir_unreachable", { agent: "Claude Code", path: "/home/w/.claude" });
  const first = unreachable();
  first.stack = "frames only";
  const { details } = await failedBatch({ a: first, b: unreachable() });
  expect(details).toBeNull();
});

it("keeps a shell-environment failure's own remedy and shows its command only in the details", async () => {
  const timeout = new CodedError("raw", "shell_environment_timeout", { shell: "/bin/zsh", command: "env", timeout: "5" });
  const { visible, details } = await failedBatch({ a: timeout });
  expect(visible).not.toContain("/bin/zsh");
  expect(details!.textContent).toContain("/bin/zsh -l -i -c 'env'");
  expect(visible).toContain(messageText("en", "daemon.shell_environment_timeout.recovery"));
});

it.each([
  ["permission_denied", "Check the folder’s file permissions"],
  ["no_space", "Free space on the disk"],
  ["busy", "Close other programs using the account's files"],
  ["symlink", "contain a symbolic link"],
  ["not_restored", "copy it out of the folder named above"],
])("treats a conversation move that failed for %s as something to fix, not as a bug", async (cause, remedy) => {
  const stage = cause === "not_restored" ? "kept_staging" : cause === "symlink" ? "copy" : "thread_record";
  const failure = new CodedError("raw", "relocation_failed", { path: "/t", stage, cause, detail: "the system's own words", kept_in: "/t/.octoboard-switch/x" });
  const { visible, details } = await failedBatch({ a: failure });
  expect(visible).toContain(remedy);
  expect(visible).not.toContain("Report issue");
  expect(visible).not.toContain("the system's own words");
  expect(details!.textContent).toContain("the system's own words");
});

it.each([
  ["provider.codex.relocation_config_unreadable", "readable file of valid TOML"],
  ["provider.codex.relocation_home_unlocatable", "to an absolute path"],
])("uses the provider's remedy for %s while keeping diagnostics in Details", async (code, remedy) => {
  const failure = new CodedError("raw", code, { path: "/t", stage: "thread_record", cause: "other", detail: "the system's own words" });
  const { visible, details } = await failedBatch({ a: failure });
  expect(visible).toContain(remedy);
  expect(visible).not.toContain("Report issue");
  expect(visible).not.toContain("the system's own words");
  expect(details!.textContent).toContain("the system's own words");
});

it("still treats a conversation move with cause other as unexpected, and an os error in its detail as the disk's", async () => {
  const other = new CodedError("raw", "relocation_failed", { path: "/t", stage: "copy", cause: "other", detail: "odd" });
  expect((await failedBatch({ a: other })).visible).toContain("Report issue");
  acknowledgeAllAlerts();
  const full = new CodedError("raw", "relocation_failed", { path: "/t", stage: "copy", cause: "other", detail: "No space left on device (os error 28)" });
  const { visible } = await failedBatch({ b: full });
  expect(visible).toContain("Free space on the disk");
});

it("says both remedies when an older item is kept aside and the system also reported a full disk", async () => {
  const failure = new CodedError("raw", "relocation_failed", { path: "/t", stage: "kept_staging", cause: "not_restored", detail: "No space left on device (os error 28)", kept_in: "/t/.octoboard-switch/x" });
  const { visible } = await failedBatch({ a: failure });
  expect(visible).toContain("copy it out of the folder named above");
  expect(visible).toContain("Free space on the disk");
  expect(visible.indexOf("copy it out")).toBeLessThan(visible.indexOf("Free space"));
  expect(visible).not.toContain("Report issue");
});

it.each([
  { case: "an internal error", error: new CodedError("database is locked", "internal_error", { detail: "database is locked" }), sentence: "Something unexpected went wrong.", raw: "database is locked" },
  { case: "a code the catalog lacks", error: new CodedError("a newer daemon's text", "a_newer_code", {}), sentence: "Something unexpected went wrong.", raw: "a newer daemon's text" },
  { case: "a code whose sentence leaves its detail out", error: new CodedError("fallback", "git_failed", { detail: "fatal: bad object" }), sentence: "Git could not read this.", raw: "fatal: bad object" },
])("says $case in the application's own words, the daemon's own text, not this window's stack, behind Error details", ({ error, sentence, raw }) => {
  mount();
  act(() => raiseError(error, { title: undefined }));
  const alert = document.querySelector('[role="alertdialog"]')!;
  const triggers = [...alert.querySelectorAll("button[aria-expanded]")].filter((button) => button.textContent === "Error details");
  expect(triggers).toHaveLength(1);
  expect(triggers[0].getAttribute("aria-expanded")).toBe("false");
  expect(errorDetails(alert)!.querySelector("pre")?.textContent).toBe(raw);
  const explanation = withoutErrorDetails(alert);
  expect(explanation.textContent?.replace(/[⁦-⁩]/g, "")).toContain(sentence);
  expect(explanation.textContent).not.toContain(raw);
  expect(explanation.querySelector("pre")).toBeNull();
});

it("keeps the sentence of a failure the client raises itself, which is already the application's own words", () => {
  mount();
  act(() => raiseError(new CodedError("The request timed out.", "request_timed_out", {}), { title: undefined }));
  const alert = document.querySelector('[role="alertdialog"]')!;
  expect(alert.textContent).toContain("The request timed out.");
  expect(alert.textContent).not.toContain(messageText("en", "error.unexpected.summary"));
});

it("adds no remedy line of the failure's kind after a daemon message that says what to do itself", () => {
  mount();
  act(() => raiseError(new CodedError("archived", "session_archived", { session: "s1" }), { title: undefined }));
  const text = document.querySelector('[role="alertdialog"]')?.textContent;
  expect(text).toContain(messageText("en", "daemon.session_archived.recovery"));
  expect(text).not.toContain(messageText("en", "error.recovery.session"));
  act(() => errorAlerts.acknowledge());
  // A body of the caller's own says nothing of the daemon's remedy, so the kind's line stays.
  act(() => raiseError(new CodedError("archived", "session_archived", { session: "s1" }), { title: undefined, content: <p>Archived.</p> }));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(messageText("en", "error.recovery.session"));
});

// A dialog that opens a second one from a passive effect as it mounts (Settings opening an account's settings dialog for
// View in Settings, or its Add agent dialog for an alert's Add agent) mounts that second one in the same commit as an
// alert raised in the task of the press that opened it: the alert must stay usable over both, and the second dialog
// be usable once the alert is acknowledged.
describe.each([{ strict: false }, { strict: true }])("raised as a dialog opens another dialog a commit later (StrictMode: $strict)", ({ strict }) => {
  it.each(["virtual", "pointer"] as const)("ends on the alert, which nothing hides (press: %s)", async (modality) => {
    framesAsTimers(modality);
    const { element, open } = openable(<OpensAnotherDialog />, true);
    mount(element, undefined, undefined, strict);
    act(() => {
      open();
      errorAlerts.report({ message: "Refused" });
    });
    await settleFrames();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    alertHoldsFocus("Refused");
    // The alert's own hiding still covers both, as an alert raised over an open dialog's does.
    for (const covered of document.querySelectorAll('[role="dialog"]')) expect(covered.closest('[aria-hidden="true"], [inert]')).not.toBeNull();
  });

  it("leaves the second dialog usable once the alert is acknowledged", async () => {
    framesAsTimers();
    const { element, open } = openable(<OpensAnotherDialog />, true);
    mount(element, undefined, undefined, strict);
    act(() => {
      open();
      errorAlerts.report({ message: "Refused" });
    });
    await settleFrames();
    act(() => errorAlerts.acknowledge());
    await settleFrames();
    const account = Array.from(document.querySelectorAll('[role="dialog"]')).find((dialog) => dialog.textContent?.includes("Account settings"))!;
    expect(account.closest('[aria-hidden="true"], [inert]')).toBeNull();
  });
});

// A dialog that opens while an alert is up (a question the daemon pushes, a login taken up) goes on top of it, holding
// focus, and closing it puts focus back in the alert, which is still waiting for its acknowledgement.
describe.each([{ strict: false }, { strict: true }])("with a dialog opened after it (StrictMode: $strict)", ({ strict }) => {
  it.each(["pointer", "keyboard"] as const)("lets that dialog hold focus, then returns focus to the alert as it closes (press: %s)", async (modality) => {
    framesAsTimers(modality);
    let openLater = () => {};
    function Later() {
      const [shown, setShown] = useState(false);
      openLater = () => setShown(true);
      return shown ? <Dialog title="Later" onClose={() => setShown(false)} footer={null}><TextInput label="Field" value="" onChange={() => {}} autoFocus /></Dialog> : null;
    }
    mount(<Later />, undefined, undefined, strict);
    act(() => errorAlerts.report({ message: "Refused" }));
    await settleFrames();
    alertHoldsFocus("Refused");
    act(() => openLater());
    await settleFrames();
    const later = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const field = later.querySelector("input")!;
    const covered = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(later.closest('[aria-hidden="true"], [inert]')).toBeNull();
    expect(document.activeElement).toBe(field);
    // On top by its later place in the page, and the alert under it hidden by its hiding.
    expect(covered.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(covered.closest('[aria-hidden="true"], [inert]')).not.toBeNull();
    // jsdom has no Tab of its own: each press moves focus only through the later dialog's focus containment, from its
    // field to its close button and round again.
    for (let press = 0; press < 4; press++) {
      const before = document.activeElement;
      act(() => before!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
      expect(document.activeElement).not.toBe(before);
      expect(later.contains(document.activeElement)).toBe(true);
    }
    act(() => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await settleFrames();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const alert = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(alert.closest('[aria-hidden="true"], [inert]')).toBeNull();
    expect(alert.contains(document.activeElement)).toBe(true);
  });
});

describe("the daemon's account_not_signed_in alert", () => {
  const refused = (params: Record<string, string>) => new CodedError("Work (Test Agent) is not logged in.", "account_not_signed_in", { agent: "Test Agent", account: "Work", ...params });
  const raise = (error: CodedError) => {
    mount(undefined, { kind: "browser", host: BROWSER_HOST }, testDaemon());
    act(() => errorAlerts.report({ message: "Refused", error }));
    return {
      text: document.querySelector('[role="alertdialog"]')!.textContent!,
      labels: Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).map((b) => b.textContent),
    };
  };

  it("says how to log in with the provider's own command, and offers no way to Settings, for a provider with no login flow", () => {
    const { text, labels } = raise(refused({ agent_id: "test_agent", config_dir: "/accounts/work" }));
    expect(text).toContain("To log in, run test-agent login in a terminal, with /accounts/work as its configuration directory.");
    expect(text).not.toContain(messageText("en", "error.recovery.accountNotSignedIn"));
    expect(labels).not.toContain("Manage accounts");
  });

  it("falls back to the provider's usual directory for the default account, which the daemon names none for yet", () => {
    const { text } = raise(refused({ agent_id: "test_agent" }));
    expect(text).toContain("with ~/.octoboard-test-agent as its configuration directory.");
  });

  it("keeps the advice to log in and its way to Settings for a provider with a login flow", () => {
    const { text, labels } = raise(refused({ agent_id: "claude", config_dir: "/accounts/work" }));
    expect(text).toContain(messageText("en", "error.recovery.accountNotSignedIn"));
    expect(text).not.toContain("To log in, run");
    expect(labels).toContain("Manage accounts");
  });

  it("keeps it for an older daemon's error that names no agent_id", () => {
    const { text, labels } = raise(refused({}));
    expect(text).toContain(messageText("en", "error.recovery.accountNotSignedIn"));
    expect(labels).toContain("Manage accounts");
  });
});
