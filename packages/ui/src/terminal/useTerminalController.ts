import { useEffect, useRef, type RefObject } from "react";

import { reportExternalLinkFailure } from "../components/text/ExternalLink";
import { useLatest } from "../components/hooks/useLatest";
import { useResizeDrag } from "../components/panel/resizeDrag";
import { useT } from "../i18n/react";
import { useOctoboardTheme } from "../preferences/theme";
import { usePlatform } from "../platform/react";
import type { ViewedFile } from "../viewer/viewedFile";
import { takesMessageImages } from "../agents/providers";
import { useDaemon } from "../store";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { openPathInDefaultApplication } from "../components/host/openPathInDefaultApplication";
import { revealPathTarget } from "../components/host/revealPathTarget";
import { useDaemonHostIsThisMachine } from "../components/host/useDaemonHostIsThisMachine";
import { openPathTarget } from "./links/openPathTarget";
import { pathLinkKindOf } from "./links/pathLinks";
import type { HoveredTerminalLink } from "./links/terminalLinks";
import { dropFilesHandler } from "./droppedFiles";
import { programCopyHandler } from "./osc52";
import { pasteImageHandlers } from "./pastedImage";
import { terminalFontSize } from "./terminalFontSize";
import { terminalScrollSpeed } from "./terminalScrollSpeed";
import { TerminalController, type TerminalControllerOptions, type TermStatus } from "./TerminalController";
import { useTerminalFileDrop } from "./useTerminalFileDrop";

/**
 * The one `TerminalController` of a terminal view, built when the view mounts into `containerRef` and
 * disposed when it goes, with what keeps it in step with the view: links, clipboard and path links
 * (read from the latest render, as the controller is built once), a fit when the container resizes,
 * a single fit when `resizing` ends, the input's label in the UI language, the colour theme and the font size
 * (unless `options` fixes one).
 *
 * `controllerRef` is the caller's, so that `useTerminalReconnect` can read the controller before
 * this hook has built it (that hook makes the `onStatusChange` this one needs). Attaching is the
 * caller's: the view decides when and to what.
 */
export function useTerminalController({
  controllerRef,
  containerRef,
  setLinkRef,
  resizing,
  shown = true,
  onStatusChange,
  onPaintedChange,
  inputHeld = false,
  project,
  viewFile,
  takesAttachments = false,
  options,
}: {
  controllerRef: RefObject<TerminalController | undefined>;
  /** The element xterm mounts in. */
  containerRef: RefObject<HTMLElement | null>;
  /** Where the OSC 8 link hover goes: the tooltip holds the state itself, so hovering does not render the view. */
  setLinkRef: RefObject<((link: HoveredTerminalLink | undefined) => void) | undefined>;
  /** The panel is easing in size: the view keeps its size until the ease ends, then fits once. */
  resizing: boolean;
  /** Whether the view can be fitted. A hidden one has no size, and fits when it is shown. */
  shown?: boolean;
  /** Read once, when the controller is built: a later change of the callback is not followed. */
  onStatusChange: (status: TermStatus) => void;
  /** Read once, like `onStatusChange`. */
  onPaintedChange?: (painted: boolean) => void;
  /** Whether the controller's input is held from the start, for a view that mounts with its process out of
   * reach; read once, like `onStatusChange`. Later changes are `useTerminalReconnect`'s. */
  inputHeld?: boolean;
  /** The project the paths in the output are asked about, which the controller built once does not otherwise follow. */
  project: string | null | undefined;
  /** Shows a file a path in the output named. Without it a click on a file path does nothing: a file is never opened on
   * the host from a click. */
  viewFile?: (file: ViewedFile) => void;
  /** Whether the terminal's process takes files as paths (an agent session's terminal): an image pasted into it is saved
   * on the daemon and its path pasted where the session's agent takes images (`takesMessageImages`), rather than pasted
   * as the clipboard's text, empty or not (a shell), and files dropped on it are uploaded there where the window cannot
   * give their paths (`useTerminalFileDrop`). Read once, when the controller is built. */
  takesAttachments?: boolean;
  /** Read once, when the controller is built. */
  options?: Omit<TerminalControllerOptions, "host">;
}): void {
  const t = useT();
  const { request, store } = useDaemon();
  const { links, clipboard, host, kind: platformKind } = usePlatform();
  const { style: pathStyle } = useHostPaths();
  const { resolved: colorTheme } = useOctoboardTheme();
  const fontSize = terminalFontSize.useValue();
  const scrollSpeed = terminalScrollSpeed.useValue();
  const dragging = useResizeDrag();
  const holdingSize = resizing || dragging;
  const resizingRef = useLatest(holdingSize);
  const pendingFitRef = useRef(false);
  // Whether the session's agent takes a pasted image file's path as an attached image, as its provider declares; a
  // session the store no longer holds takes none.
  const takesImages = (sessionId: string): boolean => {
    const state = store.getState();
    const session = state.sessions.get(sessionId);
    return session !== undefined && takesMessageImages(state.providers, session.agent);
  };
  const latest = useLatest({ t, request, project: project ?? undefined, viewFile, takesImages });
  // Read once with the controller: the window and its daemon do not change under it.
  const hostActions = useDaemonHostIsThisMachine();
  // What the controller's theme currently is: the construction below reads it for the initial
  // value, and the `colorTheme` effect further down both reads and updates it. One ref rather than
  // two so the two can never claim different things about the same instance.
  const appliedColorThemeRef = useRef(colorTheme);

  useEffect(() => {
    const controller = new TerminalController(
      {
        onStatusChange,
        onPaintedChange,
        openLink: links && ((url) => links.open(url).catch((cause: unknown) => reportExternalLinkFailure(latest.current.t, url, cause))),
        onLinkHover: (link) => setLinkRef.current?.(link),
        copyToClipboard: programCopyHandler(clipboard, () => latest.current),
        pasteImage: takesAttachments ? pasteImageHandlers(
          () => latest.current,
          clipboard?.readImage?.bind(clipboard),
          // The desktop shell reads its clipboard without asking; a browser may ask, which a key press must not.
          platformKind === "tauri",
        ) : undefined,
        dropFiles: takesAttachments ? dropFilesHandler(() => ({ ...latest.current, attachmentLimits: store.getState().attachmentLimits })) : undefined,
        // A path is checked and read on the daemon's host, whichever it is, but opened or revealed there only in the
        // desktop app's own window on its local daemon: anywhere else a file opens in the viewer and a folder is a link
        // only when it has a README or index file for the viewer to show.
        pathLinks: {
          pathStyle,
          probe: async (paths) => {
            const reply = await latest.current.request({ type: "probe_path_links", project: latest.current.project, paths });
            return reply.links.map(({ kind: received, view, viewer_only }) => {
              const kind = pathLinkKindOf(received);
              return { kind: hostActions || kind !== "directory" || view ? kind : "none", view, viewerOnly: viewer_only };
            });
          },
          open: (target, onHost) =>
            openPathTarget({
              target,
              onHost,
              hostActions,
              project: latest.current.project,
              request: latest.current.request,
              viewFile: latest.current.viewFile,
            }),
          ...(hostActions && {
            reveal: (target) => revealPathTarget({ path: target.path, project: latest.current.project, request: latest.current.request }),
            openDefault: (target) => openPathInDefaultApplication({ path: target.path, project: latest.current.project, request: latest.current.request }),
          }),
        },
      },
      appliedColorThemeRef.current,
      { ...options, host },
    );
    controllerRef.current = controller;
    if (inputHeld) controller.holdInput(true);
    if (containerRef.current) controller.mount(containerRef.current);
    const resizeObserver = new ResizeObserver(() => {
      // xterm clears its renderer on resize and repaints a frame later. Hold the grid through
      // continuous layout changes so intermediate sizes do not expose a cleared canvas.
      if (resizingRef.current) {
        pendingFitRef.current = true;
        return;
      }
      pendingFitRef.current = false;
      controller.fit();
      controller.syncSize();
    });
    if (containerRef.current) resizeObserver.observe(containerRef.current);
    return () => {
      resizeObserver.disconnect();
      controller.dispose();
      controllerRef.current = undefined;
    };
    // One controller for the life of the view; what changes while it lives comes through `latest`, bar the
    // callbacks and options documented as read once.
  }, []);

  useTerminalFileDrop({ controllerRef, containerRef, uploads: takesAttachments });

  // Only views whose containers changed need a catch-up fit; floating panes leave the agent alone.
  const wasResizingRef = useRef(false);
  useEffect(() => {
    const ended = wasResizingRef.current && !holdingSize;
    wasResizingRef.current = holdingSize;
    if (!ended || !shown || !pendingFitRef.current) return;
    pendingFitRef.current = false;
    controllerRef.current?.fit();
    controllerRef.current?.syncSize();
  }, [holdingSize]);

  // Names the terminal's input in the UI language; it follows a language change in place, as
  // xterm only names the input once, when it opens.
  const inputLabel = t("terminal.input");
  useEffect(() => {
    controllerRef.current?.setInputLabel(inputLabel);
  }, [inputLabel]);

  // Recolours the running terminal in place rather than recreating it — the instance above is
  // mount-only, and `setColorTheme` is exactly the escape hatch for a change that must still reach
  // it. Skipped when `colorTheme` already matches what the controller has: without this check, the
  // constructor's own initial theme and this effect's first run (which land in the same task as
  // `mount()`'s `term.open()`) would apply the identical colours twice, the second time via
  // `setColorTheme`, which drives a theme-service and renderer refresh — the same class of operation
  // `TerminalController.mount()` defers `fit`/`reset` around because xterm throws from its own
  // scheduled work when they run in that task.
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || colorTheme === appliedColorThemeRef.current) return;
    appliedColorThemeRef.current = colorTheme;
    controller.setColorTheme(colorTheme);
  }, [colorTheme]);

  // Redraws the running terminal at the user's font size, fitting it anew; a size the controller already has (the one
  // it was built with) changes nothing. A view built at a fixed size (`options.fontSize`) does not follow it.
  const fixedFontSize = options?.fontSize !== undefined;
  useEffect(() => {
    if (!fixedFontSize) controllerRef.current?.setFontSize(fontSize);
  }, [fontSize]);

  // Every terminal scrolls at the user's scroll speed, a fixed-size view too.
  useEffect(() => {
    controllerRef.current?.setScrollSpeed(scrollSpeed);
  }, [scrollSpeed]);
}
