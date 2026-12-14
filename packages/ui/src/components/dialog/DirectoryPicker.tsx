import { CornerLeftUp, Folder, FolderX } from "lucide-react";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import { EmptyPanel } from "../panel/EmptyPanel";
import { FailureAlert } from "../alerts/FailureAlert";
import { PathText } from "../text/PathText";
import { useStickyHeadingFocus } from "../scroll/stickyHeadingFocus";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../announce/StatusAnnouncer";
import { StatusBadge } from "../status/StatusBadge";
import { CodedError } from "../../errors/codedError";
import { FadeOverflow } from "../text/FadeOverflow";
import { useStickyScrollFade } from "../scroll/scrollFade";
import { errorPresentation, type ErrorPresentation } from "../../errors/errorPresentation";
import { joinPhrases } from "../../i18n/joinPhrases";
import { useCurrentLanguage, useT } from "../../i18n/react";
import type { DirEntry } from "../../protocol";
import { display, isAbsoluteOrHome, parent, type PathStyle } from "../../format/hostPath";
import { useDaemon } from "../../store";
import { useHostPaths } from "../hooks/useHostPaths";
import { Dialog } from "./Dialog";
import { useRefocusIfLost } from "./dialogHooks";
import { FieldRow } from "../form/FieldRow";
import { useTrimmedField } from "../form/useTrimmedField";
import { raiseError } from "../alerts/raiseError";
import { useOptionalPlatform } from "../../platform/react";
import { useDaemonHostIsThisMachine } from "../host/useDaemonHostIsThisMachine";
import type { DirectoryPickerCapability } from "../../platform";
import { useLatest } from "../hooks/useLatest";
import { Button, Description, Input, ListBox, ListBoxItem, openingFocus } from "../../primitives";

/** The ids of the list's two entries that are not a directory. A real entry's id is its absolute
 * path, which neither of these can be. */
const PARENT_KEY = "..";
const EMPTY_KEY = "empty";

/** The parent-directory row's height, the 4px the list keeps above it for its focus ring included:
 * what the row occupies while it is pinned, and so where the fade starts. */
const PARENT_ROW_HEIGHT = 40;

/** The directory containing `path`, `~` once there is nothing above it. */
function ancestorOf(path: string, style: PathStyle): string {
  return parent(path, style) ?? "~";
}

/**
 * Browses directories through the daemon's `list_dir`, never the local filesystem directly — this
 * is the host role's job (`apps/daemon/PROTOCOL.md`), and a remote host has no local file dialog to fall
 * back to. Only directories are ever listed, each flagged with whether it is a git repository.
 *
 * Failure here is a normal path, not an edge case: a packaged application raises a macOS
 * file-access prompt per volume, and the user may decline it or leave it unanswered (see "Known
 * pitfalls of the Tauri / Rust approach" in docs/architecture.md), so a failed listing is handled by
 * what the picker has to show. With no listing yet the picker cannot do its job, so the failure of the
 * listing made as it opens is an Alert under the path field with the reason and Try again. A navigation
 * the user starts (Go, Try again, an entry, the parent row) that fails is a failure of their own action,
 * so it is the error alert dialog, with a listing standing or not, and the picker stays as it was.
 */
export function DirectoryPicker({
  title,
  initialPath,
  onPick,
  onClose,
}: {
  title: string;
  /** Starting path; `~` resolves to the host's home directory. */
  initialPath?: string;
  onPick: (path: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const { style } = useHostPaths();
  const [path, setPath] = useState(initialPath ?? "~");
  const pathField = useTrimmedField(path, setPath);
  const [entries, setEntries] = useState<DirEntry[]>();
  const [resolvedPath, setResolvedPath] = useState<string>();
  // Why the listing made as the picker mounted failed, and the path it asked for, until a listing
  // succeeds. A listing the user starts that fails is reported apart, and leaves this as it is.
  const [failure, setFailure] = useState<{ target: string; error: ErrorPresentation }>();
  // Whether Try again's listing is out: its button stays where it is, unavailable, rather than
  // taking a second press, and the failure stays shown until the listing answers.
  const [retrying, setRetrying] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  // Numbers the listings in the order they are asked for, and holds the number of the latest one
  // whose answer was taken. One can be held for long (a volume's file-access prompt left unanswered)
  // and answer after a newer one, and taking it then would show, and let "Select this directory"
  // pick, a directory the user has already left. A newer one that failed changed nothing, so an
  // older answer arriving after it is still taken. The opening listing's walk up to an ancestor
  // keeps the opening listing's number, so it never takes the place of the user's own navigation.
  const loads = useRef({ asked: 0, taken: 0 });
  const load = async (targetPath: string, initial = false, openingCall?: number): Promise<void> => {
    const call = openingCall ?? ++loads.current.asked;
    const take = () => {
      if (call < loads.current.taken) return false;
      loads.current.taken = call;
      return true;
    };
    try {
      const event = await request({ type: "list_dir", path: targetPath });
      if (!take()) return;
      setFailure(undefined);
      setResolvedPath(event.path);
      setEntries(event.entries);
      // Keeps the field in sync with what was actually resolved (e.g. `~` becoming the real home
      // directory), which is what lets "Select this directory" below simply compare the two rather
      // than needing its own notion of "has the user edited this since the last listing". A listing
      // the user has asked past since (one that failed or is still out) leaves the field with what
      // they asked for.
      if (call === loads.current.asked) setPath(event.path);
    } catch (err) {
      // A navigation the user started (Go, Try again, an entry) is a failure of their own action, with or without a
      // listing yet: it is reported apart from the picker, which keeps its listing or its first-listing Alert as they are,
      // and reported even when a newer listing has been taken since.
      if (!initial) {
        raiseError(err, { title: t("directoryPicker.navigationFailedTitle") });
        return;
      }
      if (!take()) return;
      // A starting path that does not exist yet (a default clone directory not yet created) would
      // leave nothing to navigate from, so the first listing walks up to the nearest ancestor that
      // lists. Only that failure does: a declined volume prompt or an unreadable directory is
      // shown as it is.
      if (targetPath !== "~" && err instanceof CodedError && err.code === "path_not_found") {
        return load(ancestorOf(targetPath, style), true, call);
      }
      setFailure({ target: targetPath, error: errorPresentation(err) });
    }
  };

  useEffect(() => {
    void load(path, true);
    // Only on mount — subsequent navigation calls `load` directly so the input field can be edited
    // freely without triggering a listing on every keystroke. `path`'s initial value is read once
    // via `useState`'s initializer above, so it is intentionally not a dependency here.
  }, []);

  // The path field takes focus once the picker's focus scope exists, rather than through the field's own
  // `autoFocus`: React focuses an `autoFocus` field as it inserts it, before react-aria has set up the scope around
  // it, and the dialog it opens from (a project's, an account's, Settings, the import dialog) keeps focus contained,
  // so it reads that focus as escaping and pulls it back to its Browse button, after which react-aria focuses the
  // picker's dialog itself. A layout effect here runs after the scope's own, in the same task, before any frame.
  const pathRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    pathRef.current?.focus();
  }, []);

  // Loading replaces the list, unmounting the entry that was pressed. The list itself is the
  // stable place to put focus back, so Tab carries on from the entries.
  useRefocusIfLost(() => listRef.current, [entries]);

  // The path field can be edited without re-listing (see above), so it can name a directory that
  // was never actually resolved — picking it would hand back something the user never saw listed.
  const canSelect = !!resolvedPath && path === resolvedPath;

  const footer = (
    <>
      <Button type="button" variant="secondary" onPress={onClose}>
        {t("common.cancel")}
      </Button>
      <Button type="button" disabled={!canSelect} onPress={() => resolvedPath && onPick(resolvedPath)}>
        {t("directoryPicker.select")}
      </Button>
    </>
  );

  return (
    <Dialog title={title} onClose={onClose} footer={footer} onSubmit={() => void load(path)}>
      <FieldRow>
        <Input ref={pathRef} {...openingFocus(true)} fullWidth variant="secondary" ltrValue label={t("directoryPicker.path")} placeholder={t("directoryPicker.pathExample")} {...pathField} />
        <Button type="submit" variant="secondary">
          {t("directoryPicker.go")}
        </Button>
      </FieldRow>
      {failure && (
        // The listing is asked for after the picker opened, so its failure announces itself; it may
        // come while the path field is still taking focus, so it waits that out.
        <FailureAlert
          announce
          announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS}
          title={t("directoryPicker.failed")}
          message={failure.error}
          pending={retrying}
          focusFallback={() => pathRef.current}
          onRetry={() => {
            setRetrying(true);
            void load(failure.target).finally(() => setRetrying(false));
          }}
        />
      )}
      {entries && (
        <DirectoryList
          listRef={listRef}
          entries={entries}
          showParent={!!resolvedPath && parent(resolvedPath, style) !== undefined}
          onOpen={(key) => void load(key === PARENT_KEY ? ancestorOf(resolvedPath ?? "/", style) : key)}
        />
      )}
    </Dialog>
  );
}

/** The framed list of a listing's directories. It is a component of its own so the fade's hook
 * mounts together with the list: `useStickyScrollFade` binds to the scroller once, and the list
 * only exists after the first listing. */
function DirectoryList({ listRef, entries, showParent, onOpen }: {
  listRef: React.RefObject<HTMLDivElement | null>;
  entries: DirEntry[];
  /** Whether the listing has a directory above it (anything but `/`). */
  showParent: boolean;
  /** Receives the activated entry's id: `PARENT_KEY` or a directory's path. */
  onOpen: (key: string) => void;
}): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const paths = useHostPaths();
  // The list scrolls on its own inside the dialog, which `Dialog`'s body fade does not reach. The
  // rows' focus ring and its offset fit within the `ListBox`'s own `p-1`, so the scroller does not
  // clip it. The parent-directory row stays pinned above the entries, so the fade is the overlay
  // kind that paints below it instead of a mask that would dim it.
  const { props: fade, wrap } = useStickyScrollFade({ ref: listRef, className: "max-h-72 overflow-y-auto", stickyHeadingHeight: showParent ? PARENT_ROW_HEIGHT : 0, stickySurface: "overlay" });
  const pinnedFocus = useStickyHeadingFocus(PARENT_ROW_HEIGHT);
  return (
    // The frame is this picker's own: it composes HeroUI's `ListBox` into a higher-level
    // browser and marks out the scrolling region within the dialog, an addition on top of
    // HeroUI rather than a redrawn default, so work that restores HeroUI's own look leaves it
    // alone. It sits outside the scroller so the scroll fade covers the rows, never the frame, and
    // is a flex column so the list shrinks with a short dialog body and its last rows stay
    // reachable rather than being cut off.
    <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-separator">
      {wrap(
        <ListBox
          {...fade}
          label={t("directoryPicker.subdirectories")}
          // An entry is only ever entered, never picked. Activating one (click, Enter) calls `onAction`.
          onAction={onOpen}
        >
          {showParent && (
            // Pinned at the list's top, opaque so the entries scrolling under it do not show
            // through. A shadow paints the 4px the list keeps above the row in the same colour,
            // beneath the focus ring's own shadow layers, so the entries do not pass through that
            // strip either and the ring stays whole. Of the sticky-heading props only the scroll
            // hold of the focus handlers and the exit fade apply here: the scroll margin is for a
            // heading's inner controls, and the marker registers this row with the shared scroll fade.
            <ListBoxItem
              {...pinnedFocus}
              data-marquee-scope
              id={PARENT_KEY}
              textValue={t("directoryPicker.parent")}
              label={t("directoryPicker.parent")}
              className={`sticky top-0 z-3 bg-overlay shadow-[0_-4px_0_0_var(--overlay)] ui-hovered:bg-default ${pinnedFocus.className}`}
            >
              <CornerLeftUp className="size-4 shrink-0 text-app-muted rtl:-scale-x-100" />
              <FadeOverflow className="min-w-0 flex-1 text-app-muted" titleWhenClipped={t("directoryPicker.parent")}>{t("directoryPicker.parent")}</FadeOverflow>
            </ListBoxItem>
          )}
          {entries.map((entry) => (
            // The name and the path under it are two labels, so each runs its own marquee rather
            // than the row being one marquee scope. The row is named by the directory's name and
            // its git badge, leaving the path out of the name; the path is its description. That
            // label already joins the name and the badge, so the badge adds no comma of its own.
            <ListBoxItem key={entry.path} id={entry.path} textValue={entry.name} label={entry.is_git_repo ? joinPhrases(language, [entry.name, "git"]) : entry.name}>
              {/* Centred on the name's 20px line rather than on the two-line row. */}
              <Folder className="mt-0.5 size-4 shrink-0 self-start text-app-muted" />
              <span className="flex min-w-0 flex-1 flex-col">
                <FadeOverflow dir="auto" className="min-w-0 text-foreground" titleWhenClipped={entry.name}>
                  {entry.name}
                </FadeOverflow>
                <Description className="flex min-w-0">
                  {/* HeroUI turns pointer events off on an item's description, which would leave
                      the path without its tooltip and marquee. */}
                  <PathText path={entry.path} shown={display(entry.path, paths)} className="pointer-events-auto min-w-0 flex-1" />
                </Description>
              </span>
              {entry.is_git_repo && <StatusBadge separated={false}>git</StatusBadge>}
            </ListBoxItem>
          ))}
          {entries.length === 0 && (
          // Inside the list, as an option that cannot be acted on: arrow keys skip it, and the
          // list is never left without an option, which a listbox needs. Its content is the shared
          // compact empty row, the form a nested list's nothing takes ("The compact row" in `docs/product/empty-states.md`),
          // so a message too long for the dialog wraps rather than being clipped; the option drops
          // its own padding and dimming, as the row carries the padding and its message is no
          // disabled control.
            <ListBoxItem id={EMPTY_KEY} disabled textValue={t("directoryPicker.empty")} className="p-0 ui-disabled:opacity-100">
              <EmptyPanel compact icon={FolderX} message={t("directoryPicker.empty")} />
            </ListBoxItem>
          )}
        </ListBox>,
      )}
    </div>
  );
}

/** Where the picker opens for the directory typed in a field: the typed path when it names a place (absolute, `~` or under
 * it), otherwise the home directory. */
export function pickerStart(value: string, style: PathStyle = "unix"): string {
  return isAbsoluteOrHome(value, style) ? value.trim() : "~";
}

/** The Browse button of a directory field and the picker it opens, which fills the field through `onPick`. The button
 * stands beside the field (in a `FieldRow` or a `TextInput`'s `trailing`). A native
 * picker is used only when the daemon shares the shell's filesystem. The fallback picker is
 * returned apart from the button: it goes beside the field's form, never inside the field (a `TextInput`'s `trailing`), whose
 * react-aria contexts the picker's own input would otherwise take over. `picking` is whether the picker is open,
 * for a field that must tell focus moving into the picker from the user leaving it. */
export function useDirectoryBrowse(
  value: string,
  onPick: (path: string) => void,
): {
  browseButton: (options?: { disabled?: boolean; focusOnPress?: boolean }) => React.ReactElement;
  /** Opens the picker as the Browse button does, for a field that offers it among other choices. */
  open: () => void;
  picker: React.ReactElement | null;
  picking: boolean;
} {
  const t = useT();
  const daemon = useDaemon();
  const { style } = useHostPaths();
  const platform = useOptionalPlatform();
  const native = useDaemonHostIsThisMachine() ? platform?.directoryPicker : undefined;
  const [pending, setPending] = useState<{
    value: string;
    daemon: typeof daemon;
    native: DirectoryPickerCapability | undefined;
    title: string;
    failureTitle: string;
    focus: HTMLElement | null;
  }>();
  const busy = useRef(false);
  const operation = useRef<{ pending: typeof pending; promise: Promise<string | undefined>; valid: boolean } | undefined>(undefined);
  const pick = useLatest(onPick);
  useEffect(() => {
    if (!pending) return;
    const valid = pending.value === value && pending.daemon === daemon && pending.native === native;
    if (!pending.native && !valid) {
      busy.current = false;
      setPending(undefined);
      return;
    }
    if (!pending.native) return;
    // Opening after the state commits lets a field's blur handler see `picking`. Keep the same
    // operation through an effect replay: a system dialog cannot be closed by an effect cleanup.
    if (operation.current?.pending !== pending) {
      operation.current = {
        pending,
        promise: Promise.resolve().then(() => pending.native!.pick({ title: pending.title, initialPath: pickerStart(pending.value, style) })),
        valid,
      };
    }
    const current = operation.current;
    if (!valid) current.valid = false;
    let active = true;
    const finish = () => {
      busy.current = false;
      setPending(undefined);
      if (current.valid && pending.focus?.isConnected) pending.focus.focus();
    };
    void current.promise.then(
      (path) => {
        if (!active) return;
        finish();
        if (current.valid && path !== undefined) pick.current(path);
      },
      (err: unknown) => {
        if (!active) return;
        finish();
        if (current.valid) raiseError(err, { title: pending.failureTitle });
      },
    );
    return () => {
      active = false;
    };
  }, [pending, value, daemon, native, pick, style]);
  const close = () => {
    busy.current = false;
    setPending(undefined);
  };
  const picking = !!pending;
  const open = () => {
    if (busy.current) return;
    busy.current = true;
    setPending({ value, daemon, native, title: t("dialog.chooseDirectory"), failureTitle: t("directoryPicker.navigationFailedTitle"), focus: document.activeElement instanceof HTMLElement ? document.activeElement : null });
  };
  return {
    browseButton: ({ disabled, focusOnPress } = {}) => (
      <Button type="button" variant="secondary" disabled={disabled} pending={picking} focusOnPress={focusOnPress} onPress={open}>
        {t("common.browse")}
      </Button>
    ),
    open,
    picker: pending && !pending.native ? (
      <DirectoryPicker
        title={t("dialog.chooseDirectory")}
        initialPath={pickerStart(value, style)}
        onPick={(picked) => {
          onPick(picked);
          close();
        }}
        onClose={close}
      />
    ) : null,
    picking,
  };
}
