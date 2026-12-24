import { Bot, BotOff, FolderPlus, MessageSquarePlus, Plus, SquareTerminal } from "lucide-react";
import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";

import "@xterm/xterm/css/xterm.css";
import type { NoAgentReason } from "../agents/agents";
import { EmptyPanel } from "../components/panel/EmptyPanel";
import { PATH_VAR_PARAMS } from "../components/text/literalParams";
import { focusTopBar } from "../components/focus/regionFocus";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { useFocusHandoff } from "../components/focus/useFocusHandoff";
import { ringForAutomaticFocus } from "../input/lastInput";
import { useLatest } from "../components/hooks/useLatest";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import { liveAnnouncerProps, ProgressCircle } from "../primitives";
import { SessionQueueLine } from "../composer/SessionQueueLine";
import { type Session } from "../protocol";
import { sessionDisplayTitle } from "../sessions/sessionLabel";
import { hasNoProcess, holdsPendingLink, isLive } from "../sessions/sessionStatus";
import { dismissStandingNotice, useAccountSwitchHeld, useDaemon } from "../store";
import { standingNoticeKey } from "../store/standingNotices";
import type { ViewedFile } from "../viewer/viewedFile";
import type { QuoteBlock } from "../components/host/quoteTarget";
import { appendToComposer, focusComposer, quoteIntoComposer } from "../composer/composerDrafts";
import { composerTakesInput } from "../composer/composerInput";
import { pastedPath } from "./pastedPath";
import type { TerminalController } from "./TerminalController";
import { SessionHistoryView } from "./history/SessionHistoryView";
import { TerminalEditMenu } from "./TerminalEditMenu";
import { TerminalSurface } from "./TerminalSurface";
import { TerminalCover } from "./TerminalCover";
import { dropUploads, useDropProgress } from "./dropUploads";
import { TerminalNoticeBar, TerminalNoticeSlot } from "./TerminalNoticeBar";
import { StandingNoticeBanner, useSessionWarnings, useShownStandingNotices, useStandingNoticeAnnouncement } from "./StandingNoticeBanner";
import { useAnnouncedOnArrival } from "./useAnnouncedOnArrival";
import { useAnnouncedOnRise } from "./useAnnouncedOnRise";
import { useHeldWhileHidden } from "./useHeldWhileHidden";
import { useAnnouncedWhilePending } from "./useAnnouncedWhilePending";
import { usePendingFocus } from "./usePendingFocus";
import { useTerminalController } from "./useTerminalController";
import { useTerminalReconnect } from "./useTerminalReconnect";
import type { HoveredTerminalLink } from "./links/terminalLinks";

/** The longest the loading state covers a connected terminal still waiting for its first output. */
export const LOADING_LIMIT_MS = 10_000;

/** Read once, when the controller is built: one object for every render. */
const AGENT_TERMINAL_OPTIONS = { shiftEnterNewline: true };

interface TerminalPaneProps {
  /** The session whose terminal should be shown, or `undefined` when none is selected or its record is gone
   * (`noSelection` tells which). */
  session?: Session;
  /** Resumes a session; resolves to whether it was accepted. */
  onResume: (sessionId: string) => Promise<boolean>;
  /** A resume of `session` is in flight: its process is being started. */
  resuming?: boolean;
  /** A modal dialog is open over the window, which hides the pane from assistive technology: the
   * no-process bar's sentence is written once it has closed and its focus move has been spoken. */
  modalOpen?: boolean;
  /** False while a maximized or floating panel makes the agent area inert, the archive view covers the pane
   * (`behindArchive`), or the pane is hidden with `display: none` behind another view: a status region's text is lost
   * then, even in a live announcer, so the pane's sentences are held until it is exposed again, and said once then. */
  exposed?: boolean;
  /** Adds a project when the current console already has a console session but no projects. */
  onAddProject?: () => void;
  /** Offers session creation for the current console and focus scope. */
  newSession?: { message: string; label: string; onPress: () => void };
  /** No agent is both added and installed, so creating a session cannot be offered; `reason` says
   * whether the user has to add one or install one. */
  noAgents?: NoAgentReason;
  /** Opens Settings on the Add agent dialog, for the empty state that asks the user to add an agent. */
  onAddAgent: () => void;
  /** A docked pane beside the terminal is easing, which resizes the terminal every frame. The
   * terminal keeps its size until the ease ends, then fits once: a refit per frame rebuilds
   * xterm's dimension styles each time, which costs a full restyle in WebKit. */
  resizing?: boolean;
  /** Shows a file a path in the output named, in the file viewer, at its line if the path gave one. Without it a
   * click on a file path does nothing: a file is never opened on the host from a click. */
  onViewFile?: (file: ViewedFile) => void;
  /** Shows a session as selecting it in the sidebar would: the history of an archived session links
   * to its owner with it. */
  onSelectSession?: (session: Session) => void;
  /** Where focus goes when what held it inside the pane goes away (the history's owner link, Reconnect, a
   * creation action, the live terminal when the session does, the pane turning inert under the archive view), in
   * place of the pane's own terminal, which a panel or the archive view covering the agent area can leave out of reach. */
  restoreFocus?: () => void;
  /** Whether no session is selected. A missing `session` is then the user's own choice (a console
   * with none to show); otherwise it is a selected session whose record went away. */
  noSelection?: boolean;
  /** The archive view is open over the pane: the whole pane is inert, so Tab from the view cannot reach it. */
  behindArchive?: boolean;
  /** The composer shows the queue entry in its toolbar while it is on. */
  composerOn?: boolean;
  /** The banner of the session's collapsed Questions card, drawn first in the top slot. */
  questionsBanner?: React.ReactNode;
  /** The expanded Questions card, drawn first in the top slot, at the panel cards' top edge, with the bars below it. */
  questionsCard?: React.ReactNode;
  ref?: React.Ref<TerminalPaneHandle>;
}

export interface TerminalPaneHandle {
  /** Puts keyboard focus on the terminal, or on what the pane offers in its place — the cover's
   * Reconnect, the pending cover's region, or the empty state's creation action — since the terminal's
   * Tab belongs to the agent and this is how the keyboard reaches any of them. With nothing to focus
   * it goes to the top bar, except from `<body>`, which is left alone (`focusTerminal`). */
  focus: () => void;
  /** Hands focus on from what is going away or inert in the pane, as `focus` does for focus meant for the terminal,
   * but also from `<body>`: with no session shown, to the empty state's action, else the top bar. */
  handOff: () => void;
  /** Why the session shown cannot take a quote into its input now, if it cannot; `input` with none shown. Its composer,
   * while that takes the input (`composerTakesInput`), always can. */
  quoteBlock: () => QuoteBlock | undefined;
  /** Writes `text` into the input of the session shown as a block quote, without sending it: at the end of its
   * composer's text while that takes the input, else into its terminal's input. */
  quote: (text: string) => void;
  /** The project of the session shown, for paths added as context; none for a console session or with none shown. */
  project: () => string | undefined;
  /** Whether the session shown cannot take a path added as context now: its terminal takes no input, while its
   * composer does not take the input instead. */
  contextBlocked: () => boolean;
  /** Writes `path` into the input of the session shown, without sending it: at the end of its composer's text, on a
   * line of its own, while that takes the input, else into its terminal's input. */
  addContext: (path: string) => void;
  /** Puts focus in the composer of the session shown, while that takes the input; returns whether it did. */
  focusComposer: () => boolean;
}

/**
 * React boundary around `TerminalController`: one controller instance for the life of the
 * component (not per session — see the controller's own doc comment for why session/socket/status
 * /focus must change together), mounted into a plain `div` it owns directly rather than through
 * React's own DOM diffing, since xterm.js manages that subtree itself.
 */
export function TerminalPane({
  session,
  onResume,
  resuming = false,
  modalOpen = false,
  exposed: exposedProp = true,
  onAddProject,
  newSession,
  noAgents,
  onAddAgent,
  resizing = false,
  onViewFile,
  onSelectSession,
  restoreFocus,
  noSelection = false,
  behindArchive = false,
  composerOn = false,
  questionsBanner,
  questionsCard,
  ref,
}: TerminalPaneProps): React.ReactElement {
  const t = useT();
  // The archive view over the pane makes it inert as a whole, as a panel over the agent area does.
  const exposed = exposedProp && !behindArchive;
  const { terminalUrl, terminalReconnectDelay, store } = useDaemon();
  const containerRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const coverRef = useRef<HTMLDivElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<TerminalController | undefined>(undefined);
  const [painted, setPainted] = useState(false);
  // Where the OSC 8 link hover goes: the tooltip holds the state itself, so hovering does not render the pane.
  const setLinkRef = useRef<((link: HoveredTerminalLink | undefined) => void) | undefined>(undefined);
  // With no session the terminal is covered and inert and cannot take focus, so focus asked for it
  // goes to the top bar wherever it is now, except on `<body>`: `refocusIfLost` asks at mount, and
  // launching the app must not pull focus onto a control.
  const hasSessionRef = useLatest(session !== undefined);
  // An archived session's terminal is covered by its history and inert, so focus asked for the
  // terminal goes to the history's scrolling region instead, or while there is none (loading, no
  // messages, a failed read) to its first control below the header (the header's owner link is not
  // where the terminal's focus belongs), the history itself, then the bar's Reopen.
  const isArchived = session?.status === "archived";
  const archivedRef = useLatest(isArchived);
  const historyRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  // A live session whose process the daemon cannot reach (`holder_link`) has its terminal covered
  // and inert, and focus asked for it goes to the cover's region, which says why.
  const livePending = session !== undefined && holdsPendingLink(session);
  const pendingRef = useLatest(livePending);
  const focusTerminal = useCallback(() => {
    if (pendingRef.current) coverRef.current?.focus();
    else if (archivedRef.current) {
      const history = historyRef.current;
      (
        history?.querySelector<HTMLElement>("[role=region][tabindex]") ??
        history?.querySelector<HTMLElement>(":is(input, button):not(header *)") ??
        history?.querySelector<HTMLElement>("section[tabindex]") ??
        barRef.current?.querySelector<HTMLElement>("button")
      )?.focus();
    } else if (hasSessionRef.current) controllerRef.current?.focus();
    else if (document.activeElement !== document.body) focusTopBar();
  }, [hasSessionRef, archivedRef, pendingRef]);
  // With no session shown, focus lands on the empty state's action when one is offered, else on the top bar.
  const focusEmptyStateOrTopBar = () => {
    const action = emptyRef.current?.querySelector("button");
    if (action) action.focus();
    else focusTopBar();
  };
  const focusPane = () => {
    const button = coverRef.current?.querySelector("button");
    if (button) {
      button.focus();
      return;
    }
    // The empty state's action button is this region's only control while it is offered,
    // so focus asked for the terminal goes there rather than out to the top bar — it is what
    // F6 lands on, which `App` makes the region a stop for. Not from `<body>`, as
    // `focusTerminal` has it: `refocusIfLost` asks at mount, and launching must not pull focus
    // onto a control.
    const action = emptyRef.current?.querySelector("button");
    if (action && document.activeElement !== document.body) action.focus();
    else focusTerminal();
  };
  // Where focus goes when what held it in the pane is gone, for the effects below that hand it on, `useFocusHandoff` and the handle's `handOff`.
  // Without a session `focusTerminal` leaves `<body>` alone, as the app's launch must not pull focus onto a
  // control, and focus can still be inside the pane (the terminal turning inert under it); a handoff
  // moves it on either way.
  const noSession = session === undefined;
  const handOffFocus = () => {
    (restoreFocus ?? focusPane)();
    if (!noSession) return;
    const active = document.activeElement;
    if (active === document.body || (rootRef.current?.contains(active) && !emptyRef.current?.contains(active))) focusEmptyStateOrTopBar();
  };
  // The session going away turns the terminal inert, and focus inside it would then fall to `<body>`
  // with no event; it is handed on first. Where the user cleared the selection, with the modality the
  // input left, as the history's switch below does; where the selected session's record went away by
  // itself, with the ring following the last input, as `useFocusHandoff` does.
  useLayoutEffect(() => {
    if (!noSession || !rootRef.current?.contains(document.activeElement)) return;
    if (!noSelection) ringForAutomaticFocus();
    handOffFocus();
  }, [noSession]);
  // The session on screen turning archived makes the terminal inert under focus, which falls to
  // `<body>` with no event; it goes to the history first.
  useLayoutEffect(() => {
    if (isArchived && rootRef.current?.contains(document.activeElement)) focusTerminal();
  }, [isArchived, focusTerminal]);
  // An account switch holds the session: the terminal is covered and inert for its whole length, so
  // no key reaches the process, and focus that was in it goes back once it is released.
  const switchHeld = useAccountSwitchHeld(session);
  const switching = switchHeld && !isArchived;
  const focusWasInTerminalRef = useRef(false);
  const held = useFocusHandoff(handOffFocus);
  const historyFocusedRef = useRef(false);
  // The archive view opening turns the pane inert under focus, which falls to `<body>` with no event until the
  // view takes focus itself; it goes there at once.
  useLayoutEffect(() => {
    if (behindArchive && rootRef.current?.contains(document.activeElement)) handOffFocus();
  }, [behindArchive]);

  // None while an account switch holds the session: its socket stays open, but no input is to reach the process.
  const quoteSessionId = session && !isArchived && !switching ? session.id : undefined;
  // The session whose composer, while on, takes what is written into its input: a composer reaches no process, so an
  // account switch does not hold it.
  const composerSessionId = session && !isArchived ? session.id : undefined;
  const projectId = session?.project_id ?? undefined;
  useImperativeHandle(ref, () => {
    const toComposer = (): string | undefined => (composerSessionId !== undefined && composerTakesInput(store, composerSessionId) ? composerSessionId : undefined);
    return {
      focus: focusPane,
      handOff: handOffFocus,
      quoteBlock: () => {
        if (toComposer() !== undefined) return undefined;
        return quoteSessionId !== undefined && controllerRef.current ? controllerRef.current.quoteBlock(quoteSessionId) : "input";
      },
      quote: (text) => {
        const composer = toComposer();
        if (composer !== undefined) quoteIntoComposer(store, composer, text);
        else if (quoteSessionId !== undefined) controllerRef.current?.quote(text, quoteSessionId);
      },
      project: () => (composerSessionId !== undefined ? projectId : undefined),
      contextBlocked: () => toComposer() === undefined && (quoteSessionId === undefined || controllerRef.current?.inputSessionId !== quoteSessionId),
      addContext: (path) => {
        // A path with whitespace is quoted as a dropped file's is, since an agent splits a bare one at the space.
        const written = pastedPath(path);
        const composer = toComposer();
        if (composer !== undefined) appendToComposer(store, composer, written);
        else if (quoteSessionId !== undefined) controllerRef.current?.writeInput(written, quoteSessionId);
      },
      focusComposer: () => {
        const composer = toComposer();
        return composer !== undefined && focusComposer(store, composer);
      },
    };
  }, [focusTerminal, restoreFocus, noSession, quoteSessionId, composerSessionId, projectId]);
  const noProcess = session ? hasNoProcess(session.status) : false;
  // A starting session's agent is still being launched, so there is no process to connect to and
  // nothing saved to show. The pane waits, covered, for the status that says it is up, and
  // attaches then.
  const isStarting = session?.status === "starting";
  // Whether the session's socket should currently be up at all, per the session's own stored
  // status rather than the controller's last-known socket outcome — a reattach can land on
  // `not_running` by losing a race against the session genuinely ending, so only the authoritative
  // `Session` record decides between offering Resume (truly without a process) and Reconnect (still live,
  // just not connected right now).
  const sessionIsLive = session ? isLive(session.status) && !isStarting : false;

  // Keyed on the id alone, so a status change does not produce a new callback.
  const attachedId = session?.id;
  const attachCurrent = useCallback(
    (userInitiated: boolean) => {
      const controller = controllerRef.current;
      if (!controller || attachedId === undefined) return;
      controller.attach(attachedId, terminalUrl(attachedId), userInitiated);
    },
    [attachedId, terminalUrl],
  );

  // Before `useTerminalReconnect`, which reads what it found as the suspension ends.
  const { coverHasFocus, focusReturned } = usePendingFocus({
    pending: livePending,
    rootRef,
    coverRef,
    focusTerminal,
    focusAfterTap: restoreFocus ?? focusTopBar,
  });
  const { status, onStatusChange, resetAttempts, attemptsSpent, trouble, canReconnect, reconnectNow } = useTerminalReconnect({
    controllerRef,
    initialStatus: "closed",
    targetId: session?.id,
    live: !noProcess && sessionIsLive,
    suspended: livePending,
    recoveredWithUser: focusReturned,
    attach: attachCurrent,
    terminalReconnectDelay,
  });
  useTerminalController({
    controllerRef,
    containerRef,
    setLinkRef,
    resizing,
    onStatusChange,
    onPaintedChange: setPainted,
    inputHeld: livePending,
    project: session?.project_id,
    viewFile: onViewFile,
    takesAttachments: true,
    options: AGENT_TERMINAL_OPTIONS,
  });
  const syncSession = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    // A session without a process is resumed by the caller before it is ever attached to directly (selecting
    // an interrupted one, or reopening an archived one) — the daemon has no process to
    // connect the terminal socket to for a session with no running process
    // (`apps/daemon/PROTOCOL.md`), only the output its last one left. Once the resume's
    // `session_upserted` broadcast flips the status, this effect re-runs and attaches for real.
    if (session && isStarting) {
      // Nothing to connect to yet, and the broadcast that ends it re-runs this effect, which
      // attaches for real. The screen is cleared: it may hold the session shown before.
      resetAttempts();
      controller.detach({});
      return;
    }
    if (session && isArchived) {
      // The history view stands in for the screen, so no saved output is loaded behind it, and
      // nothing typed reaches the terminal to reopen the session: the Reopen button does.
      resetAttempts();
      controller.detach({});
      return;
    }
    if (!session || noProcess) {
      // `detach` loads the saved screen once when the process is gone, then keeps that snapshot.
      // Whatever attempts were spent belonged to the process that is gone.
      resetAttempts();
      controller.detach({
        keepScreenFor: session?.id,
        savedOutputUrl: session ? terminalUrl(session.id) : undefined,
      });
      return;
    }
    if (livePending) {
      // The daemon cannot reach the process, so nothing is attached and no attempt is spent: the
      // hook attaches once when it can. A screen of another session is cleared; this session's own
      // output stays under the cover.
      if (controller.currentSessionId !== session.id) controller.detach({ keepScreenFor: session.id });
      return;
    }
    // Only skip when a connection to this exact session is already in flight or open — any other
    // status for this same session id means selecting it (again) should attach for real, not no-op.
    const alreadyAttached =
      controller.currentSessionId === session.id &&
      (controller.currentStatus === "connecting" || controller.currentStatus === "open");
    if (alreadyAttached) return;
    // A broadcast for the session already selected, whose automatic attempts are spent, is not a
    // reason to attach again: that would flip the cover back to reconnecting and pull focus to the
    // terminal on every status update. Only the user's Reconnect (`reconnectNow`) retries then.
    if (controller.currentSessionId === session.id && attemptsSpent()) return;
    attachCurrent(true);
  }, [session, noProcess, isArchived, isStarting, livePending, attachCurrent, terminalUrl, resetAttempts, attemptsSpent]);
  // A focus handoff can run in this commit's layout effects. Bind the controller first, so the
  // input's focus report belongs to the session now shown rather than the previous socket.
  useLayoutEffect(syncSession, [syncSession]);
  // The controller is built in a passive mount effect. Its first attachment follows that mount;
  // later session changes have already been synchronized before focus is handed on.
  useEffect(syncSession, []);

  // Selecting another session, or none, replaces the history, and focus in it falls to `<body>` (a
  // sidebar row's or a rail avatar's press leaves focus where it was). The user made that move, so
  // focus goes where focus meant for the terminal goes — the new history, a live session's terminal,
  // or, with none selected, the empty state's action or the top bar — with the modality the selecting input left.
  // `held`, which hands focus on for a control that went away by itself, follows the last input too, but cannot tell
  // the two apart, so this runs first, as a layout effect, and leaves it nothing to do; where nothing there takes
  // focus, `held` still moves it to the top bar. Not when the selected session's record went away: nobody selected
  // that, and `held` hands focus on, the ring following the last input. The flag goes while no history is shown or it
  // is inert (resuming, or under the archive view), as focus can leave it then without a blur.
  useLayoutEffect(() => {
    if (!historyFocusedRef.current || document.activeElement !== document.body) return;
    historyFocusedRef.current = false;
    if (session === undefined && !noSelection) return;
    handOffFocus();
  }, [session?.id]);
  useLayoutEffect(() => {
    if (!isArchived || resuming || behindArchive) historyFocusedRef.current = false;
  }, [isArchived, resuming, behindArchive]);

  useLayoutEffect(() => {
    if (switching) focusWasInTerminalRef.current = rootRef.current?.contains(document.activeElement) ?? false;
    else if (focusWasInTerminalRef.current) {
      focusWasInTerminalRef.current = false;
      if (document.activeElement === document.body) focusTerminal();
    }
  }, [switching, focusTerminal]);

  // A reopen that is refused ends with the session still archived and its history no longer
  // inert; focus that fell to `<body>` while it was goes back to the history.
  const wasResumingRef = useRef(false);
  useLayoutEffect(() => {
    const ended = wasResumingRef.current && !resuming;
    wasResumingRef.current = resuming;
    if (ended && archivedRef.current && document.activeElement === document.body) focusTerminal();
  }, [resuming, archivedRef, focusTerminal]);

  // What covers the terminal, in this order. A process the daemon cannot reach comes first of all, over
  // the socket's own state and the old output: nothing on screen is live, and no button is offered, as
  // the daemon alone retries. A switch of the session's account comes next, as its process going down
  // and coming back up is no trouble with the connection. A connection in trouble comes after it,
  // over any old output as well: a terminal that is not connected has nothing live to show, and the
  // disconnected state carries the Reconnect. Otherwise, from selecting a session until its first
  // output is on screen, the blank terminal is covered. The cover shows whether it is waiting
  // for the process or loading the first frame. An agent that stays silent does not keep it up forever: once the socket has been open
  // for `LOADING_LIMIT_MS` the bare terminal is shown. The count only runs while the socket is
  // open, so the limit never uncovers a terminal that is not connected (a first connect that
  // hangs, a manual Reconnect under way, a resume still starting the process).
  const awaitingOutput = session !== undefined && !painted && (resuming || !noProcess);
  // The session whose wait ran out. It is cleared during render (which queues no update) once nothing is awaited or
  // another session is shown, so a later wait, or a return to that session while it reconnects, starts afresh; a timer
  // for the session left behind that fires after the switch is cleared the same way.
  const [expiredFor, setExpiredFor] = useState<string>();
  if (expiredFor !== undefined && (!awaitingOutput || expiredFor !== session?.id)) setExpiredFor(undefined);
  useEffect(() => {
    if (!awaitingOutput || status !== "open" || !session) return;
    const id = session.id;
    const timer = setTimeout(() => setExpiredFor(id), LOADING_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [awaitingOutput, session?.id, status]);
  const loading = awaitingOutput && expiredFor !== session?.id;
  // The bar offering to resume a session without a process or reopen an archived one.
  const noProcessBar =
    session && noProcess && !resuming && !switching
      ? session.status === "archived"
        ? { sessionId: session.id, sentence: t("terminal.archived"), action: t("sidebar.session.reopen") }
        : { sessionId: session.id, sentence: t("terminal.notRunning"), action: t("terminal.resume") }
      : undefined;
  // The bar over a session whose dropped files are uploading (a window that reads them itself uploads them to the daemon),
  // with the way to stop: it shares the slot of the bar below, which a session with a process never needs.
  const uploading = useDropProgress(session?.id);
  const uploadBar = uploading && !noProcessBar ? uploading : undefined;
  const uploadSentence = uploadBar && t("terminal.dropUploading", { index: uploadBar.index, total: uploadBar.total, name: isolate(uploadBar.name) });
  // A sentence that arrives or changes under a modal (selecting an interrupted session on an account
  // whose sharing change did not finish asks first), or while the pane is not exposed (a panel or the
  // archive view over it), would be written into a hidden region, and closing the modal or the cover
  // moves focus over it, so it waits for that and the focus move (`useHeldWhileHidden`).
  const barSaid = useHeldWhileHidden(noProcessBar?.sentence ?? uploadSentence, modalOpen || !exposed);
  const pendingCover = livePending && session ? { label: sessionDisplayTitle(t, session), title: t("terminal.holderPending.title"), body: t("terminal.holderPending.body") } : undefined;
  const pendingSaid = useAnnouncedWhilePending(session?.id, livePending, t("terminal.holderPending.sentence"), coverHasFocus);
  const coverText = pendingCover
    ? pendingCover.title
    : switching
      ? t("terminal.switchingAccount")
      : trouble
        ? t(trouble === "disconnected" ? "terminal.disconnected" : "terminal.reconnecting")
        : loading
          ? t(resuming ? "terminal.resuming" : isStarting ? "terminal.starting" : "terminal.loading")
          : undefined;

  // The mark of a rebuilt display is drawn in the title bar beside the session's title; the pane
  // speaks it when the flag turns on under an open session, not for one that is shown with it.
  // A rise under a pending cover waits for it to go, and for the cover that follows it (the loading
  // one, until the first paint) to go too, so that it overwrites neither of their sentences.
  const [afterPending, setAfterPending] = useState(false);
  const covered = coverText !== undefined;
  useLayoutEffect(() => {
    const next = livePending || (covered && afterPending);
    if (next !== afterPending) setAfterPending(next);
  }, [livePending, covered]);
  const recoveredSaid = useAnnouncedOnRise(session?.id, session?.screen_inexact === true, t("terminal.recovered.title"), livePending || afterPending || !exposed);
  // The cover's and the pending sentences are lost the same way while the pane is not exposed, a live
  // announcer included, so they are held until it is exposed too.
  // Exposing the area usually moves focus into the pending cover, whose description reads the same copy.
  const notOnCover = () => !coverHasFocus();
  const coverSaid = useHeldWhileHidden(livePending ? pendingSaid.immediate : coverText, !exposed, { stillDue: notOnCover });
  // The session's standing notices (`Session.standing_notices`), less those dismissed in this window: a banner in the
  // top slot, each spoken once as it arrives for the session on screen, as the recovered display is, and held while the
  // pane is out of reach or covered by a process the daemon cannot reach.
  // The messages that wait on the input box are shown with them, and spoken by `SessionQueueLine`.
  const standingNotices = useShownStandingNotices(session);
  const warnings = useSessionWarnings(session);
  const newestNotice = standingNotices[standingNotices.length - 1];
  const noticeSaid = useAnnouncedOnArrival(
    session?.id,
    session ? standingNotices.map((notice) => standingNoticeKey(session.id, notice)) : [],
    useStandingNoticeAnnouncement(newestNotice),
    livePending || !exposed,
  );
  const pendingDelayedSaid = useHeldWhileHidden(pendingSaid.delayed, !exposed, { stillDue: notOnCover });

  return (
    // `data-escape-scope`: one of the origins `usePaneToggles`'s capture-phase Escape listener
    // closes a drawer for — xterm.js holds keyboard focus here most of the time and would otherwise
    // swallow the key before that listener's own bubble-phase alternative ever saw it.
    <TerminalSurface
      ref={rootRef}
      data-escape-scope
      data-region="terminal"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      containerRef={containerRef}
      setLinkRef={setLinkRef}
      padding="session-terminal-inset py-2"
      inert={!session || isArchived || switching || livePending}
      rootInert={behindArchive}
      covered={covered}
      editMenu={session && !isArchived && <TerminalEditMenu key={session.id} quote sessionId={session.id} controllerRef={controllerRef} contextTargetRef={containerRef} />}
    >
      {session && isArchived && (
        // Under the cover, which a resume raises over it; inert meanwhile, so what is hidden is
        // out of reach too.
        <div
          ref={historyRef}
          onFocus={(event) => { historyFocusedRef.current = true; held.onFocus(event); }}
          onBlur={(event) => {
            if (document.activeElement !== event.target) historyFocusedRef.current = false;
            held.onBlur(event);
          }}
          inert={resuming}
          className="contents"
        >
          <SessionHistoryView key={session.id} session={session} onSelectSession={onSelectSession} restoreFocus={restoreFocus ?? focusTerminal} exposed={exposed} />
        </div>
      )}
      {coverText !== undefined && (
        <TerminalCover
          ref={coverRef}
          rootRef={rootRef}
          held={held}
          text={coverText}
          disconnected={trouble === "disconnected"}
          canReconnect={canReconnect}
          onReconnect={reconnectNow}
          pending={pendingCover}
        />
      )}
      {/* The cover's text is spoken from a status region that is mounted empty and written after
          its first delay (`StatusAnnouncer`). The loading and reconnecting covers are hidden from
          assistive technology; the disconnected one and the pending one are not, so that the button
          and the focusable region stay reachable, and browsing meets their message a second time. */}
      <StatusAnnouncer text={coverSaid} />
      {!session && (
        // `held`: a creation button goes away when its list gains content, from this window
        // or another, and a focused element that is removed leaves focus on `<body>`. It is the
        // same handoff the cover's button uses, which can never be on screen at the same time.
        <div ref={emptyRef} {...held} className="absolute inset-0 flex items-center justify-center-safe bg-panel">
          {noAgents ? (
            noAgents === "add" ? (
              <EmptyPanel icon={Bot} message={t("agents.noneAdded")} description={t("agents.addPrompt")} action={{ label: t("agents.addAction"), onPress: onAddAgent }} />
            ) : (
              <EmptyPanel icon={BotOff} message={<Message id="agents.noneFound" params={PATH_VAR_PARAMS} />} description={<Message id="welcome.toolsHint" params={PATH_VAR_PARAMS} />} />
            )
          ) : newSession ? (
            <EmptyPanel
              icon={MessageSquarePlus}
              message={newSession.message}
              description={t("terminal.noSessions.description")}
              action={{ ...newSession, icon: Plus }}
            />
          ) : onAddProject ? (
            <EmptyPanel
              icon={FolderPlus}
              message={t("sidebar.noProjects")}
              description={t("terminal.noProjects.withAgent.description")}
              action={{ label: t("sidebar.console.addProject"), icon: FolderPlus, onPress: onAddProject }}
            />
          ) : (
            <EmptyPanel icon={SquareTerminal} message={t("terminal.empty")} description={t("terminal.empty.description")} />
          )}
        </div>
      )}
      {/* Floats over the terminal rather than covering it: a session that has just ended keeps its
          last output on screen (`TerminalController.detach`), and that output is what says why. Its
          sentence is spoken from a status region that stays mounted while the bar comes and goes (the
          pane never opens on a session without a process); the visible sentence is hidden from assistive
          technology so nothing is said twice, and the button stays reachable. */}
      <StatusAnnouncer text={barSaid} />
      {/* Written after an attended wait, so they may arrive with an unrelated modal open, which hides
          the rest of the window from assistive technology: marked live announcers, they stay heard. */}
      <div {...liveAnnouncerProps()}>
        <StatusAnnouncer text={pendingDelayedSaid} />
        <StatusAnnouncer text={recoveredSaid} clearAfterRead />
        <StatusAnnouncer text={noticeSaid} clearAfterRead />
      </div>
      <TerminalNoticeSlot>
        {noProcessBar && (
          <TerminalNoticeBar
            ref={barRef}
            sentence={noProcessBar.sentence}
            action={noProcessBar.action}
            variant="primary"
            onPress={() => onResume(noProcessBar.sessionId)}
          />
        )}
      </TerminalNoticeSlot>
      {/* Along the top, which keeps clear the last rows, where an agent's input box and cursor are. A stop of the F6 cycle
          (`uploads`) while it shows, since the terminal keeps Tab; focus on Cancel is handed back to the terminal when the
          bar goes (`held`).
          Two exceptions to the usual forms, both for a notice that stays on one line: the progress is a small ring inside
          the sentence, which is hidden from assistive technology and spoken once for each file by `barSaid`, not a
          `ProgressBar` read as it moves; and the file's name is plain monospace text that fades where it is clipped
          (`FadeOverflow`), not an `InlineReference` chip, which cannot fade or stay on the line. */}
      <TerminalNoticeSlot edge="top" cardFirst={questionsCard != null}>
        {/* The expanded Questions card comes first, at the panel cards' top edge, the bars below it stacking under it as usual. */}
        {questionsCard}
        {/* The banner of a collapsed Questions card, first in the slot: a stop of the F6 cycle (`questions`, the region
            the card is too) while it shows, focus on its button handed back to the terminal when it goes (`held`). */}
        {questionsBanner != null && (
          <div data-region="questions" {...held} className="contents">
            {questionsBanner}
          </div>
        )}
        {/* The banner of the items to note in the session: a stop of the F6 cycle (`notices`) while it shows, focus on
            one of its controls handed back to the terminal when it goes (`held`). */}
        {session && warnings.length > 0 && (
          <div data-region="notices" {...held} className="contents">
            <StandingNoticeBanner
              session={session.id}
              warnings={warnings}
              onDismiss={(dismissed) => dismissed.forEach(({ key }) => dismissStandingNotice(store, key))}
            />
          </div>
        )}
        {uploadBar && session && (
          <div data-region="uploads" {...held} className="contents">
            <TerminalNoticeBar
              compact
              sentence={(
                <>
                  <span className="me-2 shrink-0"><ProgressCircle label={uploadSentence ?? ""} value={uploadBar.fraction === undefined ? undefined : uploadBar.fraction * 100} indeterminate={uploadBar.fraction === undefined} trackClassName="size-4" /></span>
                  <Message id="terminal.dropUploading" params={{ index: uploadBar.index, total: uploadBar.total, name: <FadeOverflow as="span" dir="ltr" titleWhenClipped={uploadBar.name} className="min-w-0 flex-1 font-mono text-foreground">{uploadBar.name}</FadeOverflow> }} />
                </>
              )}
              action={t("common.cancel")}
              actionLabel={t("terminal.dropUploadCancel")}
              variant="secondary"
              onPress={() => dropUploads.cancel(session.id)}
            />
          </div>
        )}
        {session && !isArchived && <SessionQueueLine session={session.id} held={held} deferred={livePending || !exposed} composerOn={composerOn} />}
      </TerminalNoticeSlot>
    </TerminalSurface>
  );
}
