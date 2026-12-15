import { useEffect, useRef, useState } from "react";

import type { UnsavedChangesGuard } from "../components/dialog/unsavedChangesGuard";
import { useLatest } from "../components/hooks/useLatest";
import type { CodedError } from "../errors/codedError";
import { isDaemonRefusal } from "../errors/codes";
import { isReloading } from "../platform/reloadPage";
import { usePlatform } from "../platform/react";
import type { Session, ShellTerminal } from "../protocol";
import { isLive, sessionRunsSomething } from "../sessions/sessionStatus";
import { reportDaemonRestartFailure } from "../updates/restartFailure";
import { reportDaemonExit, reportExitFailure } from "./exitFailure";

/** How long `doQuit` waits for `begin_quit`, and for `shutdown`'s or `planned_stop`'s `ack`, before giving up on it. The
 * daemon drops the serving future as soon as it starts stopping, so the ack usually never arrives at all — that
 * is the expected case, not a failure, since the whole point of asking is that the process is about
 * to be gone regardless. Without this bound, a quit requested while the control socket is dead (no
 * reconnect left to retry it) would wait on a request that can now only time out on its own much
 * later, or never settle at all, leaving the exit confirmation dialog wedged with no way out. */
const SHUTDOWN_TIMEOUT_MS = 2000;

/** How long a restart waits for the daemon to say which sessions and shell terminals it would interrupt, before it
 * asks as if it could not say. */
export const HANDOVER_CHECK_TIMEOUT_MS = 2000;

/** What the daemon says a restart into an update would not carry over: the ids of the running sessions and shell
 * terminals whose process holder is outside the range the update's daemon adopts, whose version is unknown, or that
 * have no holder. */
export interface HandoverCheck {
  /** Whether the daemon judged against a floor and version it could read. When not (the update gave none), the lists
   * hold everything running rather than what would be interrupted, and the answer proves nothing. */
  known: boolean;
  sessions: readonly string[];
  /** The shell terminals the daemon runs, whose busy state the page knows. */
  shellTerminals: readonly string[];
  /** The shell terminals of a holder the daemon has not reached, which it does not run: whether one is busy is not
   * known. */
  unreachedShellTerminals: readonly string[];
}

/** What an open restart confirmation says beyond the sessions it names. */
export interface RestartDetail {
  /** The daemon's answer could not be had or proved nothing, so the confirmation says what may be interrupted rather
   * than what will be. */
  uncertain: boolean;
  /** How many sessions the daemon listed that this window does not hold (so there is no object to name). */
  unnamedSessions: number;
  /** How many shell terminals the daemon said it could not reach, those of a holder it has not linked to: they are not
   * registered with it, so whether one is busy is not known. A listed terminal this window does not hold is not one of
   * these: the daemon runs it, and it counts as busy. */
  unreachedTerminals: number;
}

const NO_RESTART_DETAIL: RestartDetail = { uncertain: false, unnamedSessions: 0, unreachedTerminals: 0 };

/** Settles with `promise`'s outcome, or with `undefined` when it rejects or takes longer than `ms`. */
async function withinTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(resolve, ms))]);
}

/** Sends the restart of the daemon this page is served by and returns the daemon's refusal of it, if it gave one. The
 * daemon exits as it starts restarting, so its answer usually never comes, and a request cut short by that (the
 * connection closing), or not answered in time, is the restart under way, not a failure: only a refusal the daemon itself
 * gave (`isDaemonRefusal`) is one. */
async function sendDaemonRestart(send: () => Promise<unknown>): Promise<CodedError | undefined> {
  const refusal = send().then(
    () => undefined,
    (error: unknown) => (isDaemonRefusal(error) ? error : undefined),
  );
  return Promise.race([refusal, new Promise<undefined>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS))]);
}

/** What holds a quit up: sessions in the middle of something (at work, or waiting for the user), and shell terminals
 * running something, which the quit would end. An idle or exited shell does not count. */
export interface QuitHolders {
  sessions: boolean;
  terminals: boolean;
}

/** What holds a quit up among `sessions` and `terminals`; a quit asks for confirmation when either does. A
 * session idle but running in the background holds it up too, as the quit would end that
 * work, a service nobody waits on (a standing task) included. One at its prompt with nothing left running is in the middle of nothing that is reported, so it does
 * not, though the quit still ends it and leaves it interrupted and resumable like the rest; one whose child
 * sessions are working holds it up only through those sessions. The daemon's `holds_quit`
 * (`apps/daemon/src/coordinator/stop_check.rs`) applies the same rule for `octoboardd stop`; the cases in
 * `apps/daemon/testdata/quit_holders_cases.json`, which a test of each runs, keep the two in step. */
export function quitHolders(sessions: readonly Session[], terminals: readonly ShellTerminal[] = []): QuitHolders {
  return {
    sessions: sessions.some((s) => sessionRunsSomething(s) || s.status === "waiting_user"),
    terminals: terminals.some((terminal) => terminal.state === "running" && terminal.busy),
  };
}

/** What a restart asks about: the sessions it names, what holds it up among them and the terminals, and what it says
 * beyond them. */
export interface RestartConfirmation {
  holders: QuitHolders;
  sessions: Session[];
  detail: RestartDetail;
  keepsRest: boolean;
}

/** What a restart would interrupt, given the daemon's `answer` (undefined where it gave none in time) and the window's
 * `sessions` and `terminals`. With a proven answer, every running session it lists, whatever it is doing, and its busy
 * shell terminals (one this window does not hold counts as busy) and those it could not reach; the sessions it lists
 * that this window does not hold are kept as a count. Without one (no answer, or one that proves nothing), every
 * session with a running process and every busy shell terminal, as what may be interrupted, with the terminals it could
 * not reach where an answer said so. The daemon's `impact_of` (`apps/daemon/src/coordinator/handover_check.rs`) applies
 * the same rule for the command line; the cases in `apps/daemon/testdata/restart_impact_cases.json`, which a test of
 * each runs, keep the two in step. */
export function restartConfirmation(
  answer: HandoverCheck | undefined,
  sessions: readonly Session[],
  terminals: readonly ShellTerminal[],
): RestartConfirmation {
  if (!answer?.known) {
    const mayEnd = sessions.filter((s) => isLive(s.status));
    const holders = { sessions: mayEnd.length > 0, terminals: quitHolders([], terminals).terminals };
    // An answer that proves nothing still says which terminals the daemon could not reach.
    const unreachedTerminals = answer ? answer.unreachedShellTerminals.length : 0;
    return { holders, sessions: mayEnd, detail: { ...NO_RESTART_DETAIL, uncertain: true, unreachedTerminals }, keepsRest: false };
  }
  const listedSessions = sessions.filter((s) => answer.sessions.includes(s.id));
  const listedTerminals = terminals.filter((terminal) => answer.shellTerminals.includes(terminal.id));
  const unnamedSessions = answer.sessions.length - listedSessions.length;
  // A terminal the daemon lists that this window does not hold may be busy, so it counts as busy.
  const unheldTerminals = answer.shellTerminals.length - listedTerminals.length;
  const unreachedTerminals = answer.unreachedShellTerminals.length;
  // A listed terminal at its prompt is ended by the restart too but does not ask on its own, so nothing could be
  // said about the rest.
  const keepsRest = unreachedTerminals === 0 && listedTerminals.every((terminal) => terminal.state !== "running" || terminal.busy);
  const holders = {
    sessions: listedSessions.length + unnamedSessions > 0,
    terminals: unheldTerminals > 0 || quitHolders([], listedTerminals).terminals,
  };
  return { holders, sessions: listedSessions, detail: { uncertain: false, unnamedSessions, unreachedTerminals }, keepsRest };
}

/** Whether a quit or restart that would end what `confirmation` says asks the user first. */
export function confirmationAsks(confirmation: RestartConfirmation): boolean {
  return confirmation.holders.sessions || confirmation.holders.terminals || confirmation.detail.unreachedTerminals > 0;
}

interface UseAppExitOptions {
  /** The window's guard of changes not saved: a quit or a restart asks about them first, once the heartbeat has told the
   * shell the window is alive and before it asks about sessions, bringing the window forward to show the question; a
   * browser tab closed or reloaded while any are held gets the browser's own warning. */
  unsaved?: UnsavedChangesGuard;
  /** Current sessions, read fresh each time a quit is requested rather than once at mount — omit
   * entirely where there is no daemon connection to ask about them at all (the startup screens),
   * which skips the confirmation step unconditionally. */
  getSessions?: () => Session[];
  /** Current shell terminals, read fresh the same way; a busy one holds the quit up too. */
  getShellTerminals?: () => ShellTerminal[];
  /** Sends `shutdown` to the daemon before confirming a quit. Omit together with `getSessions`
   * when there is nothing to shut down. */
  requestShutdown?: () => Promise<unknown>;
  /** Sends `planned_stop` to the daemon before confirming a restart: it hands every terminal over to its holder and
   * exits, interrupting nothing. */
  requestPlannedStop?: () => Promise<unknown>;
  /** Asks the daemon what a restart into an update with this holder floor and version (`null` for none known: an
   * answer that is everything running, and not known) would interrupt. Without it, or when it fails or takes too long,
   * a restart asks about everything that may be interrupted. */
  checkHandover?: (holderFloor: string | null, targetVersion: string | null) => Promise<HandoverCheck>;
  /** The update already installed and waiting for a restart, read fresh when the shell's Restart App is chosen: the
   * relaunch then runs that version, so the daemon is asked what it would not carry over into the update's range
   * (`null` for either end this window never saw). Without one the relaunch is into this build. */
  getInstalledUpdate?: () => { holderFloor: string | null; version: string | null } | undefined;
  /** Sends `restart_daemon`, which restarts the daemon this page is served by into the update it installed (`targetVersion`
   * is its version, `null` where unknown). Where there is no shell to relaunch (a browser tab) it is what a confirmed
   * restart does in place of the shell's, after the same confirmation; with a shell, the shell's way is always taken. It
   * is called only once the restart is going ahead. */
  restartDaemon?: (targetVersion: string | null) => Promise<unknown>;
}

export interface UseAppExitResult {
  /** Whether the confirmation that sessions or shell terminals are still running is open. */
  exitConfirmOpen: boolean;
  /** What the open confirmation is about, as it was when the quit was asked for. */
  exitHolders: QuitHolders;
  /** The sessions an open restart confirmation names as the ones to be interrupted (or that may be, see
   * `exitRestartDetail`); empty for a quit's, which ends every session alike. */
  exitInterrupted: Session[];
  /** Whether an open restart confirmation can say that everything else keeps running: the daemon proved what it
   * interrupts, and every shell terminal it listed as running is busy, so the confirmation counts it, with none
   * unreached. `false` when the daemon could not say, or when a listed terminal at its prompt would end unmentioned. */
  exitKeepsRest: boolean;
  /** What an open restart confirmation says beyond `exitInterrupted`. Nothing of it for a quit's. */
  exitRestartDetail: RestartDetail;
  /** Whether the open confirmation is about a restart rather than a quit. */
  exitRestarts: boolean;
  /** Whether the open restart confirmation is of the daemon alone (`requestRestart`'s `daemonOnly`), not of the app. */
  exitRestartsDaemon: boolean;
  /** Call when the user cancels the dialog above. */
  closeExitConfirm: () => void;
  /** Call when the user confirms the dialog above. */
  confirmExit: () => Promise<void>;
  /** Asks for a restart rather than a quit (a quit is only ever asked for by the shell's gestures, Cmd+Q, the app
   * menu and the menu bar icon's Quit among them); once confirmed the application relaunches instead of ending, which
   * is how an installed update takes effect. `holderFloor` and `targetVersion` are the update's (see
   * `AvailableUpdate`). The restart hands the sessions over to the new daemon rather than ending them, so it asks, and
   * the user can cancel there, only when the daemon says some session, busy shell terminal or unreachable shell
   * terminal would be interrupted, or cannot say and something running may be (see `checkHandover`). With
   * `daemonOnly` it is the daemon alone that restarts (`restartDaemon`), under a shell too: for a window whose daemon
   * elsewhere installed an update, which relaunching this application would not run. */
  requestRestart: (holderFloor: string | null, targetVersion: string | null, options?: { daemonOnly?: boolean }) => Promise<void>;
  /** Asks for a quit from a control of the window's own, as the shell's quit gestures do, confirmation included. */
  requestQuit: () => Promise<void>;
  /** Restarts the application at once, asking nothing about what it would interrupt (changes not saved are asked about, as
   * for any quit): for a window whose daemon is gone or cannot be talked to, which
   * has nothing to say about what a restart would interrupt, and whose sessions the shell's planned stop leaves to their
   * holders all the same. Nothing where there is no shell to relaunch. Resolves to whether the restart is under way:
   * false where there is no shell, where the question about changes not saved is open (what Discard goes on with is not
   * reported), or where the shell refused it, which raises an alert saying so. */
  restartNow: () => Promise<boolean>;
}

/**
 * Owns the whole quit sequence: registering this webview as the one handling the exit flow (and re-pinging that same
 * registration on every gesture handled thereafter, which is what keeps the Rust side's force-quit debounce from arming
 * against a webview that is actually still alive), listening for an `exit-requested` event (fired for every way to quit
 * — Cmd+Q, the app menu, the menu bar icon's Quit, the Dock icon's own Quit — that the Rust side cannot itself ask the
 * user about; the window's close button is one too unless the user has chosen to run in the background, in which case
 * it hides the window; on macOS a system logout, restart or shutdown is handled by the shell itself and never asks),
 * asking about changes not saved first (`unsaved`) and then for confirmation when a session or a busy shell terminal holds
 * the quit up (see `quitHolders`; bringing the
 * window to the front to do so), and the `begin_quit`-`shutdown`-`confirm_quit` sequence that actually ends the process (or,
 * for a restart the UI asks for itself, the `planned_stop`-then-`confirm_quit` one that relaunches it). With
 * `getSessions` and `requestShutdown` omitted it quits straight away, which is what a screen with no daemon behind it
 * needs.
 */
export function useAppExit(options: UseAppExitOptions = {}): UseAppExitResult {
  const { kind, exit, nativeWindow } = usePlatform();
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [exitHolders, setExitHolders] = useState<QuitHolders>({ sessions: false, terminals: false });
  const [exitInterrupted, setExitInterrupted] = useState<Session[]>([]);
  const [exitKeepsRest, setExitKeepsRest] = useState(false);
  const [exitRestartDetail, setExitRestartDetail] = useState<RestartDetail>(NO_RESTART_DETAIL);
  const [exitRestarts, setExitRestarts] = useState(false);
  const [exitRestartsDaemon, setExitRestartsDaemon] = useState(false);
  // Read through a ref rather than closed over directly: the listener-registration effect below
  // runs once (mount/unmount only), so `request`/`doQuit` must look up the latest sessions and
  // callbacks at call time instead of capturing whatever they were when the effect first ran.
  const optionsRef = useLatest(options);

  // Set from the moment a quit starts shutting the daemon down, which exits on purpose then.
  const quittingRef = useRef(false);
  // Counts the requests, so one waiting on the daemon's answer gives way to a gesture that arrived meanwhile.
  const requestCount = useRef(0);

  // Set once the shell has reported its daemon gone for good: there is nothing left to ask about or to stop, so Restart
  // App is `restartNow`, as the notice's own Restart is.
  const daemonGoneRef = useRef(false);

  // The version of the update a restart that is being confirmed goes to, for the restart that follows the confirmation.
  const restartTarget = useRef<string | null>(null);
  // Whether the restart that is being confirmed restarts the daemon alone (see `requestRestart`).
  const restartDaemonOnly = useRef(false);

  const doQuit = async (restart: boolean): Promise<void> => {
    const { restartDaemon } = optionsRef.current;
    if (!exit || (restart && restartDaemonOnly.current)) {
      // Without a shell that owns the process there is no quit, and a daemon this page merely connects to must not be
      // shut down by it; a restart of a daemon that updated itself is the one thing a page may ask for. A restart of the
      // daemon alone is that too, whatever shell there is.
      if (!restart || !restartDaemon) return;
      const refusal = await sendDaemonRestart(() => restartDaemon(restartTarget.current));
      if (refusal !== undefined) reportDaemonRestartFailure(refusal);
      return;
    }
    quittingRef.current = true;
    const { requestShutdown, requestPlannedStop } = optionsRef.current;
    const stop = restart ? requestPlannedStop : requestShutdown;
    // A quit leaves its intent with the shell first, so that one cut short is finished at the next start; a restart's
    // planned stop is not a quit and leaves none. Bounded, and never in the way of the quit.
    if (!restart) await withinTimeout(exit.beginQuit(), SHUTDOWN_TIMEOUT_MS);
    if (stop) await withinTimeout(stop(), SHUTDOWN_TIMEOUT_MS);
    try {
      await exit.confirmQuit({ restart });
    } catch (err) {
      // Quitting must not depend on this succeeding, but a quit that silently does nothing is
      // worse than one that says why, so the failure is surfaced rather than swallowed.
      quittingRef.current = false;
      reportExitFailure(restart, err);
    }
  };

  /** What a restart would interrupt, read once the daemon has answered (see `restartConfirmation`). */
  const interruptedByRestart = async (holderFloor: string | null, targetVersion: string | null): Promise<RestartConfirmation> => {
    const { getSessions, getShellTerminals, checkHandover } = optionsRef.current;
    const answer = checkHandover && (await withinTimeout(checkHandover(holderFloor, targetVersion), HANDOVER_CHECK_TIMEOUT_MS));
    // Read after the answer, which can take a while.
    return restartConfirmation(answer, getSessions?.() ?? [], getShellTerminals?.() ?? []);
  };

  /** What a gesture does once nothing it would lose is unasked: asks about the sessions and shell terminals the quit or
   * restart would end, or goes ahead. */
  const confirmOrGoAhead = async (restart: boolean, holderFloor: string | null, targetVersion: string | null, daemonOnly: boolean): Promise<void> => {
    const requestId = ++requestCount.current;
    restartTarget.current = targetVersion;
    restartDaemonOnly.current = daemonOnly;
    // A restart always asks the daemon what it would interrupt, whatever a quit would ask about: an incompatible
    // holder ends an idle session as much as a busy one.
    const { holders, sessions, detail, keepsRest } = restart && optionsRef.current.getSessions
      ? await interruptedByRestart(holderFloor, targetVersion)
      : {
        holders: quitHolders(optionsRef.current.getSessions?.() ?? [], optionsRef.current.getShellTerminals?.() ?? []),
        sessions: [],
        detail: NO_RESTART_DETAIL,
        keepsRest: false,
      };
    if (requestId !== requestCount.current) return;
    if (confirmationAsks({ holders, sessions, detail, keepsRest })) {
      setExitHolders(holders);
      setExitInterrupted(sessions);
      setExitKeepsRest(keepsRest);
      setExitRestartDetail(detail);
      // The latest gesture decides what the open confirmation is about: a quit asked for while a restart is
      // being confirmed turns it into a quit.
      setExitRestarts(restart);
      setExitRestartsDaemon(restart && daemonOnly);
      setExitConfirmOpen(true);
      // A quit from outside the window (the Dock icon's own Quit, the menu bar icon's) leaves it
      // wherever it was, hidden in the background or behind another app, where the dialog would go
      // unseen. Best effort: the dialog opens whether or not the window can be raised.
      await nativeWindow?.bringToFront().catch(() => {});
      return;
    }
    await doQuit(restart);
  };

  const request = async (restart: boolean, holderFloor: string | null = null, targetVersion: string | null = null, daemonOnly = false): Promise<void> => {
    if (!exit && !(restart && optionsRef.current.restartDaemon)) return;
    // Re-invoking `frontend_exit_heartbeat` here, on every quit gesture this webview actually
    // receives (not only when the user cancels the dialog), is what clears the Rust side's
    // `FORCE_QUIT_WINDOW` debounce: it is itself proof this webview is alive and answering, so
    // the next gesture should wait for it rather than treat this one as a wedge. A wedged webview
    // never reaches this line at all, so the debounce stays armed and the escape hatch in
    // `should_let_quit_through` (`apps/desktop/src-tauri/src/exit.rs`) still fires for it.
    await exit?.heartbeat().catch(() => {});
    // Changes not saved are asked about next, before the sessions: what the user answers there decides whether this
    // gesture goes on at all. The gesture's promise settles when it has gone on (or, asked, once the question is up),
    // since what goes on after Discard has nobody left to report to.
    const { unsaved } = optionsRef.current;
    // A restart of the daemon alone reloads no page and relaunches nothing, so what this window holds unsaved is kept.
    if (!unsaved || (restart && daemonOnly)) return confirmOrGoAhead(restart, holderFloor, targetVersion, daemonOnly);
    let going: Promise<void> | undefined;
    const outcome = unsaved.run(() => {
      going = confirmOrGoAhead(restart, holderFloor, targetVersion, daemonOnly);
    });
    // A quit from outside the window leaves it wherever it was, where the question would go unseen.
    if (outcome === "asked") await nativeWindow?.bringToFront().catch(() => {});
    await going;
  };

  const requestRestart = (holderFloor: string | null, targetVersion: string | null, options?: { daemonOnly?: boolean }) => request(true, holderFloor, targetVersion, options?.daemonOnly ?? false);
  const requestQuit = () => request(false);
  // No planned stop from the page: its daemon is gone or not talked to, and the shell makes the planned stop itself.
  const restartWithoutAsking = async (): Promise<boolean> => {
    if (!exit) return false;
    requestCount.current++;
    quittingRef.current = true;
    try {
      await exit.confirmQuit({ restart: true });
      return true;
    } catch (err) {
      quittingRef.current = false;
      reportExitFailure(true, err);
      return false;
    }
  };
  // It asks about changes not saved first, as `request` does; asked, it is not under way, and what Discard goes on with
  // reports its own failure.
  const restartNow = async (): Promise<boolean> => {
    const { unsaved } = optionsRef.current;
    if (!exit || !unsaved) return restartWithoutAsking();
    let going: Promise<boolean> | undefined;
    const outcome = unsaved.run(() => {
      going = restartWithoutAsking();
    });
    // A restart from outside the window's own controls (the daemon-exit notice) may be raised over a window hidden in the
    // background, where the question would go unseen.
    if (outcome === "asked") await nativeWindow?.bringToFront().catch(() => {});
    return (await going) ?? false;
  };

  const confirmExit = async (): Promise<void> => {
    await doQuit(exitRestarts);
    setExitConfirmOpen(false);
  };

  // Registration (and the listener-leak protection that goes with it) is the adapter's; this only
  // hands it what to call.
  useEffect(
    () =>
      exit?.register({
        onQuitRequested: () => void request(false),
        // The relaunch runs the installed update where there is one, else this build, whose daemon is the one bundled
        // with it and adopts the holders of this build's range.
        onRestartRequested: () => {
          // The heartbeat first, as `request` does: it clears the shell's force-quit debounce, so a second Restart App
          // does not take the escape hatch while the question about changes not saved is open.
          if (daemonGoneRef.current) return void exit.heartbeat().catch(() => {}).then(() => restartNow());
          const installed = optionsRef.current.getInstalledUpdate?.();
          void (installed ? request(true, installed.holderFloor, installed.version) : request(true, __OCTOBOARD_HOLDER_FLOOR__, __OCTOBOARD_VERSION__));
        },
        onDaemonExited: (detail) => {
          // The daemon going away is the quit's own doing, which needs neither a notice nor the
          // window.
          if (quittingRef.current) return;
          daemonGoneRef.current = true;
          reportDaemonExit(detail, () => void restartNow());
          // A window hidden in the background would leave the notice unseen; a visible one is left
          // where it is, so a crash does not take the focus from whatever the user is doing.
          void (async () => {
            if (nativeWindow && !(await nativeWindow.isVisible())) await nativeWindow.bringToFront();
          })().catch(() => {});
        },
      }),
    // Registration happens once; `request`/`doQuit` read live state through `optionsRef`.
    [],
  );

  // A browser tab closed or reloaded while changes are not saved gets the browser's own warning; the shell's own reload and
  // a window it closes cannot be asked about. A reload the page started itself (after a daemon restart) is not asked
  // about: it is the page that is about to be replaced by its own.
  const { unsaved } = options;
  useEffect(() => {
    if (!unsaved || kind !== "browser") return;
    const warn = (event: BeforeUnloadEvent) => {
      if (isReloading() || !unsaved.isDirty()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved, kind]);

  const closeExitConfirm = (): void => {
    // Nothing to tell the Rust side here: `request` above already pinged the debounce-clearing
    // heartbeat on the way into this dialog, and that is what matters for the next gesture — a
    // cancel does not need a signal of its own.
    setExitConfirmOpen(false);
  };

  return {
    exitConfirmOpen,
    exitHolders,
    exitInterrupted,
    exitKeepsRest,
    exitRestartDetail,
    exitRestarts,
    exitRestartsDaemon,
    closeExitConfirm,
    confirmExit,
    requestRestart,
    requestQuit,
    restartNow,
  };
}
