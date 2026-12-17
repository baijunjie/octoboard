// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { setLanguage } from "../i18n/language";
import { LanguageProvider } from "../i18n/react";
import { MAX_NAMED_INTERRUPTED } from "../lifecycle/ExitConfirmDialog";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { mountHost } from "../test/mountHost";
import type { RemoteDaemonSession } from "../platform";
import { RemoteDaemonRestartDialog, type RestartWouldInterrupt } from "./RemoteDaemonRestartDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const onRestart = vi.fn(async () => {});
const onLater = vi.fn();
beforeEach(() => {
  setLanguage("en");
  acknowledgeAllAlerts();
  onRestart.mockReset().mockResolvedValue(undefined);
  onLater.mockClear();
});

const WOULD_INTERRUPT: RestartWouldInterrupt = { outcome: "restart_would_interrupt", version: "2.0.0", remoteVersion: "1.4.0", uncertain: false, sessions: [], shellTerminals: [], unreachedShellTerminals: 0 };

/** A remote session titled `title`, working under Claude Code's default account, or as `extra` says. */
const remote = (title: string, extra: Partial<RemoteDaemonSession> = {}): RemoteDaemonSession => ({
  id: `s-${title}`,
  title,
  status: "working",
  agent: "claude",
  account: { name: "", path: false },
  ...extra,
});

function mount({ sessions = [], ...restart }: Omit<Partial<RestartWouldInterrupt>, "sessions"> & { sessions?: (string | RemoteDaemonSession)[] } = {}) {
  const listed = sessions.map((session, index) => (typeof session === "string" ? remote(session, { id: `s${index}` }) : session));
  mountHost(
    <LanguageProvider>
      <RemoteDaemonRestartDialog name="Staging" restart={{ ...WOULD_INTERRUPT, ...restart, sessions: listed }} onRestart={onRestart} onLater={onLater} />
    </LanguageProvider>,
  );
}

const dialog = () => document.body.querySelector<HTMLElement>("[role=dialog], [role=alertdialog]")!;
/** The dialog's text without the isolates that keep the names substituted into it apart. */
const shown = () => dialog().textContent!.replace(/[⁨⁩]/g, "");
/** Each row's title, or the text of a row with none (the last one's "and N more"). */
const rows = () => [...dialog().querySelectorAll("ul > li")].map((row) => (row.querySelector("span[dir=auto]") ?? row).textContent);
const row = (title: string) => [...dialog().querySelectorAll<HTMLElement>("ul > li")].find((item) => item.querySelector("span[dir=auto]")?.textContent === title)!;
const buttonNamed = (name: string) => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.trim() === name);
const press = (name: string) => act(async () => buttonNamed(name)!.click());

describe("the question a restart that would interrupt work asks", () => {
  it("names the server and both versions, lists the sessions by title and says the terminals end", async () => {
    mount({ sessions: ["Fix the build", "Write the docs"], shellTerminals: ["make"] });
    expect(shown()).toContain("Restart Octoboard on the remote device");
    expect(shown()).toContain("Version 2.0.0 is installed on Staging. Octoboard there runs version 1.4.0 until it restarts.");
    expect(shown()).toContain("interrupts the sessions below and ends programs running in terminals");
    expect(rows()).toEqual(["Fix the build", "Write the docs"]);
  });

  it("draws each session as the app's own restart does: its status glyph, its agent's mark and the agent and account read out", () => {
    mount({ sessions: [remote("Fix the build", { status: "waiting_user", account: { name: "Work", path: false } }), remote("Write the docs")] });
    const fix = row("Fix the build");
    // The status glyph, then the agent's mark, before the agent read out and the title.
    expect(fix.firstElementChild!.querySelector("svg") ?? fix.firstElementChild!.matches("svg")).toBeTruthy();
    expect(fix.firstElementChild!.getAttribute("aria-hidden")).not.toBe("true");
    expect(fix.children.length).toBe(4);
    expect(fix.querySelector(".sr-only")!.textContent!.replace(/[⁨⁩]/g, "")).toBe("Claude Code (Work), ");
    // The default account with no name of the owner's is named in this app's words.
    expect(row("Write the docs").querySelector(".sr-only")!.textContent!.replace(/[⁨⁩]/g, "")).toBe("Claude Code (Default), ");
  });

  it("keeps an unknown status's glyph place empty, and marks an agent this app does not know as it marks one", () => {
    mount({ sessions: [remote("Known"), remote("Unknown", { status: "something new", agent: "newagent", account: null })] });
    const unknown = row("Unknown");
    const placeholder = unknown.firstElementChild!;
    expect(placeholder.getAttribute("aria-hidden")).toBe("true");
    expect(placeholder.querySelector("svg")).toBeNull();
    // No account named: the agent alone is read out.
    expect(unknown.querySelector(".sr-only")!.textContent!.replace(/[⁨⁩]/g, "")).toBe("newagent, ");
  });

  it("names an account no longer kept by its directory", () => {
    mount({ sessions: [remote("Fix the build", { account: { name: "/home/me/.claude-work", path: true } })] });
    expect(row("Fix the build").querySelector(".sr-only")!.textContent).toContain("/home/me/.claude-work");
  });

  it("says the sessions below are interrupted for sessions alone", () => {
    mount({ sessions: ["Fix the build"] });
    expect(shown()).toContain("Restarting interrupts the sessions below.");
    expect(shown()).not.toContain("terminals");
  });

  it("says what is told may be interrupted, not will be, where the daemon could not tell", () => {
    mount({ uncertain: true, sessions: ["Fix the build"] });
    expect(shown()).toContain("Could not check which sessions keep running through the update. The sessions below may be interrupted.");
  });

  it("ends the list with how many more where there are more than it names, those without a title gathered in", () => {
    const sessions = Array.from({ length: MAX_NAMED_INTERRUPTED + 1 }, (_, index) => `Session ${index + 1}`);
    mount({ sessions });
    expect(rows()).toEqual(["Session 1", "Session 2", "Session 3", "Session 4", "and 2 more"]);
    expect(shown()).not.toContain("Session 5");
  });

  it("counts the sessions it cannot name where none has a title", () => {
    mount({ sessions: ["", " "] });
    expect(shown()).toContain("Restarting interrupts 2 sessions.");
    expect(rows()).toEqual([]);
  });

  it("says terminals that could not be reached may end too", () => {
    mount({ shellTerminals: ["make"], unreachedShellTerminals: 2, sessions: ["Fix the build"] });
    expect(shown()).toContain("Terminals that cannot be reached right now may end too.");
  });

  it("says it could not check what the restart interrupts where the daemon listed nothing", () => {
    mount();
    expect(shown()).toContain("Could not check what restarting interrupts. Sessions and terminals running on the server may be interrupted.");
  });
});

describe("answering it", () => {
  it("restarts with Restart, which waits for the restart", async () => {
    mount({ sessions: ["Fix the build"] });
    await press("Restart");
    expect(onRestart).toHaveBeenCalledOnce();
    expect(onLater).not.toHaveBeenCalled();
  });

  it("leaves the restart for later with Later and with Escape", async () => {
    mount({ sessions: ["Fix the build"] });
    await press("Later");
    expect(onLater).toHaveBeenCalledTimes(1);
    await act(async () => {
      dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onLater).toHaveBeenCalledTimes(2);
    expect(onRestart).not.toHaveBeenCalled();
  });

  it("is not entered with Enter: focus does not start on the Restart button", () => {
    mount({ sessions: ["Fix the build"] });
    expect(document.activeElement).not.toBe(buttonNamed("Restart"));
  });

  it("says why a restart that failed did, in an alert titled for the update, and keeps asking", async () => {
    onRestart.mockRejectedValueOnce(new Error("the daemon did not come back"));
    mount({ sessions: ["Fix the build"] });
    await press("Restart");
    expect(errorAlerts.getSnapshot()[0].title).toBe("Could not update Octoboard on the remote device");
    expect((errorAlerts.getSnapshot()[0].error as Error).message).toBe("the daemon did not come back");
    acknowledgeAllAlerts();
    expect(buttonNamed("Restart")).toBeDefined();
  });
});
