// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { CodedError } from "../errors/codedError";
import { sessionOf } from "../fixtures/builders";
import type { ExitCapability } from "../platform";
import { PlatformProvider } from "../platform/react";
import type { SessionStatus, ShellTerminal } from "../protocol";
import { confirmationAsks, HANDOVER_CHECK_TIMEOUT_MS, quitHolders, restartConfirmation, useAppExit, type HandoverCheck } from "./useAppExit";
import { BROWSER_HOST } from "../test/hosts";
import { fakeTimers } from "../test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Whether anything holds the quit up. */
const holdsQuit = (...args: Parameters<typeof quitHolders>) => {
  const holders = quitHolders(...args);
  return holders.sessions || holders.terminals;
};

describe("quitHolders", () => {
  it.each<[SessionStatus, boolean]>([
    ["starting", true],
    ["working", true],
    ["waiting_user", true],
    ["dormant", true],
    ["idle", false],
    ["interrupted", false],
    ["archived", false],
  ])("a session %s holds the quit up: %s", (status, expected) => {
    expect(holdsQuit([sessionOf("s", "c", "p", "S", status)])).toBe(expected);
  });

  it("asks for a session awaiting instructions only while it has work running in the background", () => {
    const idle = sessionOf("s", "c", "p", "S", "idle");
    expect(holdsQuit([{ ...idle, background_tasks: [{ id: "b1" }] }])).toBe(true);
    expect(holdsQuit([{ ...idle, background_tasks: [] }])).toBe(false);
  });

  it("asks for a session waiting only for answers to questions, whatever it does beneath the hand", () => {
    for (const beneath of ["idle", "working"] as const) {
      expect(holdsQuit([sessionOf("s", "c", "p", "S", "waiting_user", { pending_question_set: { id: "q", status_beneath: beneath } })])).toBe(true);
    }
  });

  it("asks when any one session holds it up", () => {
    expect(holdsQuit([sessionOf("a", "c", "p", "A", "idle"), sessionOf("b", "c", "p", "B", "working")])).toBe(true);
  });

  it("does not ask with no sessions", () => {
    expect(holdsQuit([])).toBe(false);
  });

  it("asks while a shell terminal runs something, never for an idle or exited one", () => {
    const shell = (state: ShellTerminal["state"], busy: boolean) => ({ id: "t", project_id: "p", worktree: null, cwd: "/p", title: "zsh", renamed: false, state, busy, created_at: 0 });
    expect(holdsQuit([], [shell("running", true)])).toBe(true);
    expect(holdsQuit([], [shell("running", false)])).toBe(false);
    expect(holdsQuit([], [shell("exited", false)])).toBe(false);
    expect(quitHolders([sessionOf("a", "c", "p", "A", "working")], [shell("running", true)])).toEqual({ sessions: true, terminals: true });
  });
});

/** A case of `apps/daemon/testdata/quit_holders_cases.json`, which the daemon's stop check (`apps/daemon/src/coordinator/stop_check.rs`) runs too. */
interface QuitCase {
  name: string;
  sessions: { id: string; status: SessionStatus; background?: boolean; standing?: boolean; beneath?: SessionStatus }[];
  shellTerminals: { id: string; state: ShellTerminal["state"]; busy: boolean }[];
  holdingSessions: string[];
  holdingShellTerminals: string[];
}

describe("the quit rule shared with the daemon's stop check", () => {
  const { cases } = JSON.parse(
    readFileSync(new URL("../../../../apps/daemon/testdata/quit_holders_cases.json", pathToFileURL(`${import.meta.dirname}/`)), "utf8"),
  ) as { cases: QuitCase[] };

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))("%s", (_, testCase) => {
    const sessions = testCase.sessions.map(({ id, status, background, standing, beneath }) =>
      sessionOf(id, "c", "p", id, status, {
        ...(background || standing ? { background_tasks: [{ id: "b", standing }] } : {}),
        ...(beneath ? { pending_question_set: { id: "set", status_beneath: beneath } } : {}),
      }),
    );
    const terminals = testCase.shellTerminals.map(({ id, state, busy }): ShellTerminal => ({ id, project_id: "p", worktree: null, cwd: "/p", title: "zsh", renamed: false, state, busy, created_at: 0 }));
    // `quitHolders` answers for the whole set, so each session and terminal is asked about alone.
    expect(sessions.filter((session) => quitHolders([session]).sessions).map(({ id }) => id)).toEqual(testCase.holdingSessions);
    expect(terminals.filter((terminal) => quitHolders([], [terminal]).terminals).map(({ id }) => id)).toEqual(testCase.holdingShellTerminals);
    expect(quitHolders(sessions, terminals)).toEqual({ sessions: testCase.holdingSessions.length > 0, terminals: testCase.holdingShellTerminals.length > 0 });
  });
});

/** A case of `apps/daemon/testdata/restart_impact_cases.json`, which the daemon's restart check runs too. */
interface RestartCase {
  name: string;
  known: boolean;
  sessions: { id: string; status: SessionStatus }[];
  listedSessions: string[];
  shellTerminals: { id: string; state: ShellTerminal["state"]; busy: boolean }[];
  listedShellTerminals: string[];
  unreachedShellTerminals: number;
  verdict: "safe" | "interrupts" | "may_interrupt";
  countedSessions: string[];
  countedShellTerminals: string[];
}

describe("the restart rule shared with the daemon's restart check", () => {
  const { cases } = JSON.parse(
    readFileSync(new URL("../../../../apps/daemon/testdata/restart_impact_cases.json", pathToFileURL(`${import.meta.dirname}/`)), "utf8"),
  ) as { cases: RestartCase[] };

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))("%s", (_, testCase) => {
    const sessions = testCase.sessions.map(({ id, status }) => sessionOf(id, "c", "p", id, status));
    const terminals = testCase.shellTerminals.map(({ id, state, busy }): ShellTerminal => ({ id, project_id: "p", worktree: null, cwd: "/p", title: "zsh", renamed: false, state, busy, created_at: 0 }));
    const answer: HandoverCheck = {
      known: testCase.known,
      sessions: testCase.listedSessions,
      shellTerminals: testCase.listedShellTerminals,
      unreachedShellTerminals: Array.from({ length: testCase.unreachedShellTerminals }, (_unused, n) => `unreached-${n}`),
    };
    const confirmation = restartConfirmation(answer, sessions, terminals);
    const verdict = !confirmationAsks(confirmation) ? "safe" : confirmation.detail.uncertain ? "may_interrupt" : "interrupts";
    expect(verdict).toBe(testCase.verdict);
    const held = new Set(testCase.sessions.map(({ id }) => id));
    expect(confirmation.sessions.map(({ id }) => id)).toEqual(testCase.countedSessions.filter((id) => held.has(id)));
    expect(confirmation.sessions.length + confirmation.detail.unnamedSessions).toBe(testCase.countedSessions.length);
    expect(confirmation.holders.terminals).toBe(testCase.countedShellTerminals.length > 0);
    expect(confirmation.detail.unreachedTerminals).toBe(testCase.unreachedShellTerminals);
  });
});

describe("restarting", () => {
  const shell = (id: string, busy: boolean): ShellTerminal => ({ id, project_id: "p", worktree: null, cwd: "/p", title: "zsh", renamed: false, state: "running", busy, created_at: 0 });
  /** What the daemon answers with a proven answer that lists `lists`. */
  const known = (lists: Partial<HandoverCheck> = {}): HandoverCheck => ({ known: true, sessions: [], shellTerminals: [], unreachedShellTerminals: [], ...lists });
  const unknown: HandoverCheck = { known: false, sessions: [], shellTerminals: [], unreachedShellTerminals: [] };

  function mount(
    sessions: Parameters<typeof quitHolders>[0],
    options: { confirmQuit?: ExitCapability["confirmQuit"]; handover?: HandoverCheck | Error | "never"; terminals?: ShellTerminal[]; withoutCheck?: boolean; installed?: { holderFloor: string | null; version: string | null } } = {},
  ) {
    const { confirmQuit = async () => {}, handover = known(), terminals = [], withoutCheck = false, installed } = options;
    let quitGesture = () => {};
    let restartGesture = () => {};
    let daemonExited: (detail: string) => void = () => {};
    const order: string[] = [];
    const exit: ExitCapability = {
      register: ({ onQuitRequested, onRestartRequested, onDaemonExited }) => {
        quitGesture = onQuitRequested;
        restartGesture = onRestartRequested;
        daemonExited = onDaemonExited;
        return () => {};
      },
      heartbeat: async () => {},
      beginQuit: vi.fn(async () => void order.push("beginQuit")),
      confirmQuit: vi.fn(async (...args: Parameters<ExitCapability["confirmQuit"]>) => {
        order.push("confirmQuit");
        return confirmQuit(...args);
      }),
    };
    const requestShutdown = vi.fn(async () => void order.push("shutdown"));
    const requestPlannedStop = vi.fn(async () => {});
    const checkHandover = vi.fn(async (_floor: string | null, _version: string | null): Promise<HandoverCheck> => {
      if (handover === "never") return new Promise(() => {});
      if (handover instanceof Error) throw handover;
      return handover;
    });
    let current!: ReturnType<typeof useAppExit>;
    const Host = () => {
      current = useAppExit({ getSessions: () => [...sessions], getShellTerminals: () => [...terminals], getInstalledUpdate: () => installed, requestShutdown, requestPlannedStop, checkHandover: withoutCheck ? undefined : checkHandover });
      return null;
    };
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    onTestFinished(() => {
      act(() => root.unmount());
      container.remove();
    });
    act(() => root.render(createElement(PlatformProvider, { value: { kind: "tauri", host: BROWSER_HOST, exit } }, createElement(Host))));
    return { exit, order, requestShutdown, requestPlannedStop, checkHandover, hook: () => current, quit: () => quitGesture(), restart: () => restartGesture(), daemonExited: (detail: string) => daemonExited(detail) };
  }

  it("asks the daemon even when nothing is running, and relaunches at once on an answer that lists nothing", async () => {
    const { exit, requestShutdown, requestPlannedStop, checkHandover, hook } = mount([]);
    await act(async () => hook().requestRestart(null, null));
    expect(checkHandover).toHaveBeenCalledOnce();
    expect(requestPlannedStop).toHaveBeenCalledOnce();
    expect(requestShutdown).not.toHaveBeenCalled();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
  });

  it("restarts for the shell's Restart App against this build's own range of holders, which asks nothing where nothing is lost", async () => {
    const { exit, order, requestShutdown, requestPlannedStop, checkHandover, hook, restart } = mount([sessionOf("s", "c", "p", "S", "working")]);
    await act(async () => restart());
    expect(checkHandover).toHaveBeenCalledExactlyOnceWith(__OCTOBOARD_HOLDER_FLOOR__, __OCTOBOARD_VERSION__);
    expect(hook().exitConfirmOpen).toBe(false);
    expect(requestPlannedStop).toHaveBeenCalledOnce();
    expect(requestShutdown).not.toHaveBeenCalled();
    expect(order).toEqual(["confirmQuit"]);
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
  });

  it("restarts for Restart App against the installed update's range, which is where the relaunch goes", async () => {
    const { checkHandover, restart } = mount([sessionOf("s", "c", "p", "S", "working")], { installed: { holderFloor: "0.2.0", version: "0.3.0" } });
    await act(async () => restart());
    expect(checkHandover).toHaveBeenCalledExactlyOnceWith("0.2.0", "0.3.0");
  });

  it("asks about everything running for Restart App into an installed update whose range is not known", async () => {
    const { exit, checkHandover, hook, restart } = mount([sessionOf("s", "c", "p", "S", "working")], { installed: { holderFloor: null, version: null }, handover: unknown });
    await act(async () => restart());
    expect(checkHandover).toHaveBeenCalledExactlyOnceWith(null, null);
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitRestarts: true });
    expect(exit.confirmQuit).not.toHaveBeenCalled();
  });

  it("restarts for Restart App once the daemon is gone without asking it anything, as the exit notice's Restart does", async () => {
    const { exit, requestPlannedStop, checkHandover, daemonExited, restart } = mount([sessionOf("s", "c", "p", "S", "working")]);
    act(() => daemonExited("exit code 1"));
    await act(async () => restart());
    expect(checkHandover).not.toHaveBeenCalled();
    expect(requestPlannedStop).not.toHaveBeenCalled();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
  });

  it("pings the shell's heartbeat before a Restart App once the daemon is gone", async () => {
    const { exit, daemonExited, restart } = mount([]);
    const heartbeat = vi.spyOn(exit, "heartbeat");
    act(() => daemonExited("exit code 1"));
    await act(async () => restart());
    expect(heartbeat).toHaveBeenCalledOnce();
    expect(exit.confirmQuit).toHaveBeenCalledOnce();
  });

  it("asks before a Restart App that would interrupt a session, and a quit while it is open turns it into a quit", async () => {
    const { exit, requestShutdown, requestPlannedStop, hook, restart, quit } = mount([sessionOf("w", "c", "p", "W", "working")], { handover: known({ sessions: ["w"] }) });
    await act(async () => restart());
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitRestarts: true });
    expect(exit.confirmQuit).not.toHaveBeenCalled();
    await act(async () => quit());
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitRestarts: false });
    await act(async () => hook().confirmExit());
    expect(requestShutdown).toHaveBeenCalledOnce();
    expect(requestPlannedStop).not.toHaveBeenCalled();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: false });
  });

  it("answers a Restart App that no work stands in the way of with no confirmation and no quit", async () => {
    const { exit, requestShutdown, hook, restart } = mount([], { handover: known() });
    await act(async () => restart());
    expect(hook().exitConfirmOpen).toBe(false);
    expect(requestShutdown).not.toHaveBeenCalled();
    expect(exit.beginQuit).not.toHaveBeenCalled();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
  });

  it("hands the update's holder floor and version to the daemon's check", async () => {
    const { checkHandover, hook } = mount([sessionOf("s", "c", "p", "S", "working")]);
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(checkHandover).toHaveBeenCalledExactlyOnceWith("0.2.0", "0.3.0");
  });

  it("relaunches without asking when a proven answer lists nothing, whatever is running", async () => {
    const { exit, requestPlannedStop, hook } = mount([sessionOf("s", "c", "p", "S", "working"), sessionOf("i", "c", "p", "I", "idle")], { terminals: [shell("t", true)] });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook().exitConfirmOpen).toBe(false);
    expect(requestPlannedStop).toHaveBeenCalledOnce();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
  });

  it("asks for an idle session the daemon lists, which a quit would not ask for", async () => {
    const { exit, hook } = mount([sessionOf("i", "c", "p", "I", "idle")], { handover: known({ sessions: ["i"] }) });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitRestarts: true, exitHolders: { sessions: true, terminals: false }, exitKeepsRest: true });
    expect(hook().exitInterrupted.map((s) => s.id)).toEqual(["i"]);
    expect(hook().exitRestartDetail).toEqual({ uncertain: false, unnamedSessions: 0, unreachedTerminals: 0 });
    expect(exit.confirmQuit).not.toHaveBeenCalled();
  });

  it("names the idle incompatible session beside a compatible busy one the daemon does not list", async () => {
    const { hook } = mount([sessionOf("w", "c", "p", "W", "working"), sessionOf("i", "c", "p", "I", "idle")], { handover: known({ sessions: ["i"] }) });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook().exitConfirmOpen).toBe(true);
    expect(hook().exitInterrupted.map((s) => s.id)).toEqual(["i"]);
  });

  it("asks first, naming the sessions the daemon lists, and relaunches only once confirmed", async () => {
    const working = sessionOf("s", "c", "p", "S", "working");
    const { exit, requestPlannedStop, hook } = mount([working, sessionOf("o", "c", "p", "O", "working"), sessionOf("i", "c", "p", "I", "idle")], { handover: known({ sessions: ["s", "i"] }) });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitRestarts: true, exitHolders: { sessions: true, terminals: false } });
    expect(hook().exitInterrupted.map((s) => s.id)).toEqual(["s", "i"]);
    expect(hook().exitKeepsRest).toBe(true);
    expect(exit.confirmQuit).not.toHaveBeenCalled();
    expect(requestPlannedStop).not.toHaveBeenCalled();
    await act(async () => hook().confirmExit());
    expect(requestPlannedStop).toHaveBeenCalledOnce();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
  });

  it("keeps the ids the daemon lists that this window does not know, as a count", async () => {
    const { hook } = mount([sessionOf("s", "c", "p", "S", "working")], { handover: known({ sessions: ["s", "gone-1", "gone-2"] }) });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook().exitInterrupted.map((s) => s.id)).toEqual(["s"]);
    expect(hook().exitRestartDetail.unnamedSessions).toBe(2);
    const onlyUnknown = mount([], { handover: known({ sessions: ["gone"] }) });
    await act(async () => onlyUnknown.hook().requestRestart("0.2.0", "0.3.0"));
    expect(onlyUnknown.hook()).toMatchObject({ exitConfirmOpen: true, exitHolders: { sessions: true, terminals: false }, exitInterrupted: [] });
    expect(onlyUnknown.hook().exitRestartDetail.unnamedSessions).toBe(1);
  });

  it("asks for a listed busy shell terminal, and for no other one", async () => {
    const terminals = [shell("busy", true), shell("other", true), shell("idle", false)];
    const asked = mount([], { handover: known({ shellTerminals: ["busy"] }), terminals });
    await act(async () => asked.hook().requestRestart("0.2.0", "0.3.0"));
    expect(asked.hook()).toMatchObject({ exitConfirmOpen: true, exitHolders: { sessions: false, terminals: true } });
    const idle = mount([sessionOf("w", "c", "p", "W", "working")], { handover: known({ shellTerminals: ["idle"] }), terminals });
    await act(async () => idle.hook().requestRestart("0.2.0", "0.3.0"));
    expect(idle.hook().exitConfirmOpen).toBe(false);
  });

  it("cannot say everything else keeps running when a listed terminal at its prompt would end unmentioned", async () => {
    const terminals = [shell("busy", true), shell("idle", false)];
    const { hook } = mount([], { handover: known({ shellTerminals: ["busy", "idle"] }), terminals });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitKeepsRest: false });
  });

  it("asks for terminals of an unreached holder, whose busy state is not known, and cannot say the rest keeps running", async () => {
    const { hook } = mount([], { handover: known({ unreachedShellTerminals: ["p1", "p2"] }) });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitHolders: { sessions: false, terminals: false }, exitKeepsRest: false });
    expect(hook().exitRestartDetail.unreachedTerminals).toBe(2);
  });

  it("counts a listed terminal this window does not hold as a busy one, not as unreached", async () => {
    const { hook } = mount([], { handover: known({ shellTerminals: ["gone"] }) });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitHolders: { sessions: false, terminals: true }, exitKeepsRest: true });
    expect(hook().exitRestartDetail.unreachedTerminals).toBe(0);
  });

  it("names an idle listed session beside a busy listed terminal", async () => {
    const { hook } = mount([sessionOf("i", "c", "p", "I", "idle")], { handover: known({ sessions: ["i"], shellTerminals: ["busy"] }), terminals: [shell("busy", true)] });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitHolders: { sessions: true, terminals: true }, exitKeepsRest: true });
    expect(hook().exitInterrupted.map((s) => s.id)).toEqual(["i"]);
  });

  describe("without a proven answer", () => {
    const sessions = [
      sessionOf("w", "c", "p", "W", "working"),
      sessionOf("i", "c", "p", "I", "idle"),
      { ...sessionOf("p", "c", "p", "P", "idle"), holder_link: "pending" as const },
      sessionOf("x", "c", "p", "X", "interrupted"),
      sessionOf("a", "c", "p", "A", "archived"),
    ];

    it.each([
      ["failure", new Error("closed")],
      ["a answer that is not known", unknown],
    ] as const)("warns, with uncertain copy, for every session with a running process on %s", async (_name, handover) => {
      const { exit, hook } = mount(sessions, { handover });
      await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
      expect(hook()).toMatchObject({ exitConfirmOpen: true, exitRestarts: true, exitKeepsRest: false });
      expect(hook().exitInterrupted.map((s) => s.id)).toEqual(["w", "i", "p"]);
      expect(hook().exitRestartDetail).toEqual({ uncertain: true, unnamedSessions: 0, unreachedTerminals: 0 });
      expect(exit.confirmQuit).not.toHaveBeenCalled();
    });

    it("keeps the terminals the daemon could not reach from an answer that is not known, and asks for them alone", async () => {
      const { hook } = mount([], { handover: { ...unknown, unreachedShellTerminals: ["p1", "p2"] } });
      await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
      expect(hook()).toMatchObject({ exitConfirmOpen: true, exitHolders: { sessions: false, terminals: false }, exitKeepsRest: false });
      expect(hook().exitRestartDetail).toEqual({ uncertain: true, unnamedSessions: 0, unreachedTerminals: 2 });
    });

    it("warns for an idle session alone, and for a busy shell terminal alone", async () => {
      const idle = mount([sessionOf("i", "c", "p", "I", "idle")], { handover: unknown });
      await act(async () => idle.hook().requestRestart("0.2.0", "0.3.0"));
      expect(idle.hook()).toMatchObject({ exitConfirmOpen: true, exitHolders: { sessions: true, terminals: false } });
      const busy = mount([], { handover: unknown, terminals: [shell("b", true), shell("i", false)] });
      await act(async () => busy.hook().requestRestart("0.2.0", "0.3.0"));
      expect(busy.hook()).toMatchObject({ exitConfirmOpen: true, exitHolders: { sessions: false, terminals: true } });
    });

    it("warns when the daemon does not answer in time, and when there is no check to ask", async () => {
      fakeTimers();
      const slow = mount([sessionOf("i", "c", "p", "I", "idle")], { handover: "never" });
      const pending = act(async () => slow.hook().requestRestart("0.2.0", "0.3.0"));
      await act(async () => vi.advanceTimersByTimeAsync(HANDOVER_CHECK_TIMEOUT_MS));
      await pending;
      expect(slow.hook()).toMatchObject({ exitConfirmOpen: true, exitRestartDetail: { uncertain: true } });
      const none = mount([sessionOf("i", "c", "p", "I", "idle")], { withoutCheck: true });
      await act(async () => none.hook().requestRestart("0.2.0", "0.3.0"));
      expect(none.hook()).toMatchObject({ exitConfirmOpen: true, exitRestartDetail: { uncertain: true } });
    });

    it("relaunches without asking when nothing has a running process or is busy", async () => {
      const { exit, hook } = mount([sessionOf("x", "c", "p", "X", "interrupted")], { handover: new Error("closed"), terminals: [shell("t", false)] });
      await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
      expect(hook().exitConfirmOpen).toBe(false);
      expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
    });
  });

  it("tells the shell the quit has begun, then shuts the daemon down, without asking the handover check", async () => {
    const { exit, order, requestShutdown, requestPlannedStop, checkHandover, hook, quit } = mount([sessionOf("s", "c", "p", "S", "working")]);
    await act(async () => quit());
    expect(hook()).toMatchObject({ exitConfirmOpen: true, exitRestarts: false, exitInterrupted: [] });
    await act(async () => hook().confirmExit());
    expect(checkHandover).not.toHaveBeenCalled();
    expect(order).toEqual(["beginQuit", "shutdown", "confirmQuit"]);
    expect(requestShutdown).toHaveBeenCalledOnce();
    expect(requestPlannedStop).not.toHaveBeenCalled();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: false });
  });

  it("does not tell the shell a quit has begun for a restart", async () => {
    const { exit, hook } = mount([]);
    await act(async () => hook().requestRestart(null, null));
    expect(exit.beginQuit).not.toHaveBeenCalled();
  });

  it("quits even when the shell cannot record the quit", async () => {
    const { exit, hook } = mount([]);
    vi.mocked(exit.beginQuit).mockRejectedValueOnce(new Error("no"));
    await act(async () => hook().requestQuit());
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: false });
  });

  it("leaves everything running when the user cancels the confirmation", async () => {
    const { exit, requestShutdown, requestPlannedStop, hook } = mount([sessionOf("s", "c", "p", "S", "working")], { handover: known({ sessions: ["s"] }) });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    act(() => hook().closeExitConfirm());
    expect(hook().exitConfirmOpen).toBe(false);
    expect(requestShutdown).not.toHaveBeenCalled();
    expect(requestPlannedStop).not.toHaveBeenCalled();
    expect(exit.confirmQuit).not.toHaveBeenCalled();
  });

  describe("restarting now", () => {
    it("asks the shell to restart at once, asking nothing, whatever is running, and says it is under way", async () => {
      const { exit, order, requestShutdown, checkHandover, hook } = mount([sessionOf("w", "c", "p", "W", "working")], { handover: known({ sessions: ["w"] }), terminals: [shell("t", true)] });
      let underWay: boolean | undefined;
      await act(async () => { underWay = await hook().restartNow(); });
      expect(underWay).toBe(true);
      expect(hook().exitConfirmOpen).toBe(false);
      expect(checkHandover).not.toHaveBeenCalled();
      expect(requestShutdown).not.toHaveBeenCalled();
      expect(exit.beginQuit).not.toHaveBeenCalled();
      expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
      expect(order).toEqual(["confirmQuit"]);
    });

    it("sends no planned stop of its own, the shell making it, and so waits on none", async () => {
      const { exit, requestPlannedStop, hook } = mount([]);
      requestPlannedStop.mockImplementation(() => new Promise(() => {}));
      await act(async () => hook().restartNow());
      expect(requestPlannedStop).not.toHaveBeenCalled();
      expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
    });

    it("says in its own words that the restart did not happen, and that it is not under way, when the shell cannot relaunch", async () => {
      const { hook } = mount([], { confirmQuit: async () => { throw new Error("ipc: no such window"); } });
      let underWay: boolean | undefined;
      await act(async () => { underWay = await hook().restartNow(); });
      expect(underWay).toBe(false);
      const [alert] = errorAlerts.getSnapshot();
      onTestFinished(() => act(() => errorAlerts.acknowledge()));
      expect(alert.title).toBe(messageText("en", "exit.restartFailed.title"));
      expect(alert.message).toBe(messageText("en", "exit.restartFailed"));
    });

    it("shows a refusal the shell gives as plain text, not as undefined", async () => {
      const { hook } = mount([], { confirmQuit: async () => { throw "no such window"; } });
      await act(async () => hook().restartNow());
      const [alert] = errorAlerts.getSnapshot();
      onTestFinished(() => act(() => errorAlerts.acknowledge()));
      expect(JSON.stringify(alert.details)).not.toContain("undefined");
    });

    it("takes the daemon's going away for the restart's own doing while under way, and not once the shell refused", async () => {
      const under = mount([]);
      await act(async () => under.hook().restartNow());
      act(() => under.daemonExited("signal 9"));
      expect(errorAlerts.getSnapshot()).toEqual([]);

      const refused = mount([], { confirmQuit: async () => { throw new Error("ipc"); } });
      await act(async () => refused.hook().restartNow());
      onTestFinished(() => { act(() => errorAlerts.acknowledge()); act(() => errorAlerts.acknowledge()); });
      expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual([messageText("en", "exit.restartFailed.title")]);
      act(() => refused.daemonExited("signal 9"));
      expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual([messageText("en", "exit.restartFailed.title"), messageText("en", "exit.daemonExited.title")]);
    });

    it("does nothing without a shell, even where a page could restart a daemon", async () => {
      const restartDaemon = vi.fn(async () => {});
      const requestPlannedStop = vi.fn(async () => {});
      let current!: ReturnType<typeof useAppExit>;
      const Host = () => {
        current = useAppExit({ restartDaemon, requestPlannedStop });
        return null;
      };
      const container = document.body.appendChild(document.createElement("div"));
      const root = createRoot(container);
      onTestFinished(() => {
        act(() => root.unmount());
        container.remove();
      });
      act(() => root.render(createElement(PlatformProvider, { value: { kind: "browser", host: BROWSER_HOST } }, createElement(Host))));
      let underWay: boolean | undefined;
      await act(async () => { underWay = await current.restartNow(); });
      expect(underWay).toBe(false);
      expect(restartDaemon).not.toHaveBeenCalled();
      expect(requestPlannedStop).not.toHaveBeenCalled();
      expect(errorAlerts.getSnapshot()).toEqual([]);
    });
  });

  it("turns an open restart confirmation into a quit when a quit is asked for meanwhile", async () => {
    const { exit, hook, quit } = mount([sessionOf("s", "c", "p", "S", "working")], { handover: known({ sessions: ["s"] }) });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    await act(async () => quit());
    expect(hook().exitRestarts).toBe(false);
    expect(hook().exitInterrupted).toEqual([]);
    await act(async () => hook().confirmExit());
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: false });
  });

  it.each([
    ["restart", "Could not restart", "The app kept running instead of relaunching. Quit it and open it again."],
    ["quit", "Could not quit", "The app kept running instead of ending. Try quitting it again."],
  ] as const)("says in its own words that a %s did not happen, with the shell's text behind Details", async (action, title, message) => {
    const { hook, quit } = mount([], { confirmQuit: async () => { throw new Error("ipc: no such window"); } });
    await act(async () => (action === "restart" ? hook().requestRestart(null, null) : quit()));
    const [alert] = errorAlerts.getSnapshot();
    onTestFinished(() => act(() => errorAlerts.acknowledge()));
    expect(alert.title).toBe(title);
    expect(alert.message).toBe(message);
    expect(alert.message).not.toContain("ipc");
    expect(alert.details).not.toBeNull();
    // Nothing the user did explains it, so the alert offers Report issue.
    expect(alert.classification.kind).toBe("unexpected");
  });
});

describe("the daemon exiting by itself", () => {
  it("says so in the application's words, with the shell's text behind Details", async () => {
    let exited: (detail: string) => void = () => {};
    const exit: ExitCapability = {
      register: ({ onDaemonExited }) => {
        exited = onDaemonExited;
        return () => {};
      },
      heartbeat: async () => {},
      beginQuit: async () => {},
      confirmQuit: async () => {},
    };
    const Host = () => {
      useAppExit();
      return null;
    };
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    onTestFinished(() => {
      act(() => root.unmount());
      container.remove();
    });
    act(() => root.render(createElement(PlatformProvider, { value: { kind: "tauri", host: BROWSER_HOST, exit } }, createElement(Host))));
    act(() => exited("signal 9"));
    const [alert] = errorAlerts.getSnapshot();
    onTestFinished(() => act(() => errorAlerts.acknowledge()));
    expect(alert.title).toBe(messageText("en", "exit.daemonExited.title"));
    expect(alert.message).toBe(messageText("en", "exit.daemonExited"));
    expect(alert.message).not.toContain("signal");
    expect(alert.details).not.toBeNull();
    expect(alert.classification.kind).toBe("unexpected");
  });

  it("offers Restart on the alert, which relaunches the application at once", async () => {
    let exited: (detail: string) => void = () => {};
    const exit: ExitCapability = {
      register: ({ onDaemonExited }) => {
        exited = onDaemonExited;
        return () => {};
      },
      heartbeat: async () => {},
      beginQuit: vi.fn(async () => {}),
      confirmQuit: vi.fn(async () => {}),
    };
    const Host = () => {
      useAppExit();
      return null;
    };
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    onTestFinished(() => {
      act(() => root.unmount());
      container.remove();
    });
    act(() => root.render(createElement(PlatformProvider, { value: { kind: "tauri", host: BROWSER_HOST, exit } }, createElement(Host))));
    act(() => exited("signal 9"));
    const [alert] = errorAlerts.getSnapshot();
    onTestFinished(() => act(() => errorAlerts.acknowledge()));
    expect(alert.action?.label).toBe("Restart");
    expect(exit.confirmQuit).not.toHaveBeenCalled();
    await act(async () => alert.action!.onPress());
    expect(exit.beginQuit).not.toHaveBeenCalled();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
  });
});

describe("restarting the daemon a browser tab is served by", () => {
  function mount({ restartDaemon, handover }: { restartDaemon: (target: string | null) => Promise<unknown>; handover: HandoverCheck }) {
    const checkHandover = vi.fn(async () => handover);
    let current!: ReturnType<typeof useAppExit>;
    const Host = () => {
      current = useAppExit({ getSessions: () => [sessionOf("s", "c", "p", "S", "working")], restartDaemon, checkHandover });
      return null;
    };
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    onTestFinished(() => {
      act(() => root.unmount());
      container.remove();
    });
    act(() => root.render(createElement(PlatformProvider, { value: { kind: "browser", host: BROWSER_HOST } }, createElement(Host))));
    return { checkHandover, hook: () => current };
  }
  const proven: HandoverCheck = { known: true, sessions: [], shellTerminals: [], unreachedShellTerminals: [] };

  it("sends the restart, with the version it goes to, once the daemon says nothing is interrupted", async () => {
    const restartDaemon = vi.fn(async () => {});
    const { checkHandover, hook } = mount({ restartDaemon, handover: proven });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(checkHandover).toHaveBeenCalledExactlyOnceWith("0.2.0", "0.3.0");
    expect(restartDaemon).toHaveBeenCalledExactlyOnceWith("0.3.0");
  });

  it("asks first when sessions would be interrupted, and sends the restart only once confirmed", async () => {
    const restartDaemon = vi.fn(async () => {});
    const { hook } = mount({ restartDaemon, handover: { ...proven, sessions: ["s"] } });
    await act(async () => hook().requestRestart("0.2.0", "0.3.0"));
    expect(hook().exitConfirmOpen).toBe(true);
    expect(restartDaemon).not.toHaveBeenCalled();
    await act(async () => hook().confirmExit());
    expect(restartDaemon).toHaveBeenCalledExactlyOnceWith("0.3.0");
    expect(hook().exitConfirmOpen).toBe(false);
  });

  it("does not wait for an answer the exiting daemon never gives, and reports a refusal in the restart's words", async () => {
    fakeTimers();
    const hung = mount({ restartDaemon: () => new Promise(() => {}), handover: proven });
    const request = act(async () => hung.hook().requestRestart(null, "0.3.0"));
    await act(async () => vi.advanceTimersByTimeAsync(2500));
    await request;
    expect(errorAlerts.getSnapshot()).toHaveLength(0);

    const refused = mount({ restartDaemon: async () => { throw new CodedError("Shutting down.", "daemon_shutting_down", {}); }, handover: proven });
    await act(async () => refused.hook().requestRestart(null, "0.3.0"));
    onTestFinished(() => act(() => errorAlerts.acknowledge()));
    expect(errorAlerts.getSnapshot()).toHaveLength(1);
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(messageText("en", "exit.daemonRestartFailed.title"));
    expect(errorAlerts.getSnapshot()[0]?.classification.kind).toBe("actionable");
  });

  it("never shuts the daemon down for a tab's quit, with the restart option or without", async () => {
    const restartDaemon = vi.fn(async () => {});
    const { hook } = mount({ restartDaemon, handover: proven });
    await act(async () => hook().requestQuit());
    expect(hook().exitConfirmOpen).toBe(false);
    expect(restartDaemon).not.toHaveBeenCalled();
  });

  it("leaves the restart to the shell where there is one", async () => {
    const restartDaemon = vi.fn(async () => {});
    const exit: ExitCapability = { register: () => () => {}, heartbeat: async () => {}, beginQuit: vi.fn(async () => {}), confirmQuit: vi.fn(async () => {}) };
    const requestPlannedStop = vi.fn(async () => {});
    let current!: ReturnType<typeof useAppExit>;
    const Host = () => {
      current = useAppExit({ getSessions: () => [], requestShutdown: async () => {}, requestPlannedStop, restartDaemon, checkHandover: async () => ({ known: true, sessions: [], shellTerminals: [], unreachedShellTerminals: [] }) });
      return null;
    };
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    onTestFinished(() => {
      act(() => root.unmount());
      container.remove();
    });
    act(() => root.render(createElement(PlatformProvider, { value: { kind: "tauri", host: BROWSER_HOST, exit } }, createElement(Host))));
    await act(async () => current.requestRestart(null, "0.3.0"));
    expect(requestPlannedStop).toHaveBeenCalledOnce();
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
    expect(restartDaemon).not.toHaveBeenCalled();
  });

  describe("asked as the daemon's alone, under a shell", () => {
    function mountUnderShell(restartDaemon: (target: string | null) => Promise<unknown>, handover: HandoverCheck) {
      const exit: ExitCapability = { register: () => () => {}, heartbeat: async () => {}, beginQuit: vi.fn(async () => {}), confirmQuit: vi.fn(async () => {}) };
      const requestPlannedStop = vi.fn(async () => {});
      const checkHandover = vi.fn(async () => handover);
      let current!: ReturnType<typeof useAppExit>;
      const Host = () => {
        current = useAppExit({ getSessions: () => [sessionOf("s", "c", "p", "S", "working")], requestShutdown: async () => {}, requestPlannedStop, restartDaemon, checkHandover });
        return null;
      };
      const container = document.body.appendChild(document.createElement("div"));
      const root = createRoot(container);
      onTestFinished(() => {
        act(() => root.unmount());
        container.remove();
      });
      act(() => root.render(createElement(PlatformProvider, { value: { kind: "tauri", host: BROWSER_HOST, exit } }, createElement(Host))));
      return { exit, requestPlannedStop, checkHandover, hook: () => current };
    }
    const clear: HandoverCheck = { known: true, sessions: [], shellTerminals: [], unreachedShellTerminals: [] };

    it("sends the daemon's restart, with the version it goes to, and neither relaunches the application nor stops the daemon", async () => {
      const restartDaemon = vi.fn(async () => {});
      const { exit, requestPlannedStop, checkHandover, hook } = mountUnderShell(restartDaemon, clear);
      await act(async () => hook().requestRestart("0.2.0", "0.3.0", { daemonOnly: true }));
      expect(checkHandover).toHaveBeenCalledExactlyOnceWith("0.2.0", "0.3.0");
      expect(restartDaemon).toHaveBeenCalledExactlyOnceWith("0.3.0");
      expect(exit.confirmQuit).not.toHaveBeenCalled();
      expect(requestPlannedStop).not.toHaveBeenCalled();
    });

    it("asks first when sessions would be interrupted, and sends the daemon's restart only once confirmed", async () => {
      const restartDaemon = vi.fn(async () => {});
      const { exit, hook } = mountUnderShell(restartDaemon, { ...clear, sessions: ["s"] });
      await act(async () => hook().requestRestart("0.2.0", "0.3.0", { daemonOnly: true }));
      expect(hook().exitConfirmOpen).toBe(true);
      expect(restartDaemon).not.toHaveBeenCalled();
      await act(async () => hook().confirmExit());
      expect(restartDaemon).toHaveBeenCalledExactlyOnceWith("0.3.0");
      expect(exit.confirmQuit).not.toHaveBeenCalled();
    });

    it("reports a refusal of the daemon's restart in the restart's words", async () => {
      const { hook, exit } = mountUnderShell(async () => { throw new CodedError("Shutting down.", "daemon_shutting_down", {}); }, clear);
      await act(async () => hook().requestRestart(null, "0.3.0", { daemonOnly: true }));
      onTestFinished(() => act(() => errorAlerts.acknowledge()));
      expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual([messageText("en", "exit.daemonRestartFailed.title")]);
      expect(exit.confirmQuit).not.toHaveBeenCalled();
    });

    it("leaves a later restart that is not asked as the daemon's alone to the shell", async () => {
      const restartDaemon = vi.fn(async () => {});
      const { exit, hook } = mountUnderShell(restartDaemon, clear);
      await act(async () => hook().requestRestart(null, "0.3.0", { daemonOnly: true }));
      await act(async () => hook().requestRestart(null, "0.3.0"));
      expect(restartDaemon).toHaveBeenCalledOnce();
      expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
    });
  });

  it("takes a request cut short by the exiting daemon, or timed out, as the restart under way, and says nothing", async () => {
    for (const code of ["connection_closed", "request_timed_out"]) {
      const { hook } = mount({ restartDaemon: async () => { throw new CodedError("gone", code, {}); }, handover: proven });
      await act(async () => hook().requestRestart(null, "0.3.0"));
      expect(errorAlerts.getSnapshot()).toHaveLength(0);
    }
  });

  it("asks for nothing a tab can do without that option", async () => {
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    onTestFinished(() => {
      act(() => root.unmount());
      container.remove();
    });
    let current!: ReturnType<typeof useAppExit>;
    const Host = () => {
      current = useAppExit({ getSessions: () => [] });
      return null;
    };
    act(() => root.render(createElement(PlatformProvider, { value: { kind: "browser", host: BROWSER_HOST } }, createElement(Host))));
    await act(async () => current.requestRestart(null, null));
    expect(current.exitConfirmOpen).toBe(false);
  });
});
