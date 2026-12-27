import { useEffect, useRef, useState } from "react";

import { isActionMenuOpen } from "../components/focus/menuFocus";
import { useLatest } from "../components/hooks/useLatest";
import { canTakeFocus } from "../components/focus/regionFocus";
import { focusAfterModalCloses, focusOpenDialog } from "../components/focus/modalFocus";
import { usePressedControl } from "../components/controls/usePressedControl";
import { useHost, usePlatform } from "../platform/react";
import { setKeyboardModality } from "../primitives";
import { matchesCommand } from "../shortcuts/store";
import { useWindowShortcut } from "../shortcuts/useWindowShortcut";
import { useUpdateStore } from "../updates/UpdatesProvider";
import type { SettingsNavigation, SettingsSectionId } from "./sections";
import type { OpenSettings } from "./settingsLauncher";
import { preloadLaunchAtLogin } from "./useLaunchAtLogin";
import { preloadMacosPermissions } from "./useMacosPermissions";

/**
 * Whether the settings dialog is open, and how to open it (on its first section, or at a given one with
 * `openSettingsAt`, optionally with the Add agent dialog in front, or on an account's sharing switch) and close it,
 * including from the native menu's Settings item (Cmd+,), or, where there is no native menu, from the page's own
 * handling of the same key as the user has bound it. That request is ignored while anything else holds the user's
 * attention: another modal (`otherModalOpen`), an open action menu, the settings themselves, or before the UI has
 * anything to show (`ready` is false), where it would otherwise pop the dialog up later, unasked. The native menu's
 * About item opens Settings on its About section the same way, and moves an open Settings there unless another modal or
 * an open action menu holds the user's attention. The tray update item opens the same section and checks manually
 * when no newer version is already known. Closing hands keyboard focus to `focusTerminal`, whatever the modal's
 * own focus restore would pick, unless a dialog is open under it (Settings was opened from one): focus then stays with
 * that dialog, which it is handed back to if the restore left it on `<body>` — to the control in it whose press opened
 * Settings, else the control it opens on. With no dialog under it and no session's
 * terminal to take focus, it goes back to the control whose press opened Settings while that is still there, else to
 * the window's fallback for focus left on `<body>` (`focusAfterModalCloses`).
 */
export function useSettingsDialog({
  ready,
  otherModalOpen,
  focusTerminal,
}: {
  ready: boolean;
  otherModalOpen: boolean;
  focusTerminal: () => void;
}): {
  settingsOpen: boolean;
  /** What the dialog was last asked for. */
  settingsNavigation: SettingsNavigation;
  openSettings: () => void;
  openSettingsAt: OpenSettings;
  closeSettings: () => void;
} {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<SettingsSectionId>();
  const [addAgent, setAddAgent] = useState(false);
  const [accessTab, setAccessTab] = useState<SettingsNavigation["accessTab"]>();
  const [account, setAccount] = useState<string>();
  const [nonce, setNonce] = useState(0);
  const { appMenu, statusItem, launchAtLogin, macosPermissions } = usePlatform();
  const host = useHost();
  const updates = useUpdateStore();
  // Whether Settings was open as of the last commit, which the close effect below compares against.
  const wasOpenRef = useRef(false);

  // The control whose press opened Settings. React Aria restores focus to what had it as Settings opened, which is not
  // that control when the press took no focus: a press without a pointer, or one on a control that never takes focus.
  const pressedControl = usePressedControl();
  const opener = useRef<HTMLElement | null>(null);
  const show = () => {
    if (!wasOpenRef.current) opener.current = pressedControl();
    setOpen(true);
  };

  // The dialog's launch-at-login row and permission rows wait on the system's answers; known ahead of the first opening,
  // they are there from the dialog's first render instead of sliding in.
  useEffect(() => {
    if (launchAtLogin) preloadLaunchAtLogin(launchAtLogin);
  }, [launchAtLogin]);
  useEffect(() => {
    if (macosPermissions) preloadMacosPermissions(macosPermissions);
  }, [macosPermissions]);

  // Acts on closing only: not on the first render, nor on opening.
  useEffect(() => {
    if (wasOpenRef.current && !open) {
      const openedBy = opener.current;
      opener.current = null;
      if (!otherModalOpen) {
        focusTerminal();
        // `focusTerminal` declines while no session is selected, and the window's declines for Settings opened from
        // the open drawer. Focus then goes back to the control that opened Settings, whether or not it held focus
        // before. When that control has gone (one in a dialog that closed as Settings opened), React Aria's restore
        // may still find what had focus; focus left on `<body>` once that restore is over goes to the window's
        // fallback, `focusAfterLoss`.
        if (!document.activeElement || document.activeElement === document.body) {
          if (canTakeFocus(openedBy)) openedBy.focus();
        }
        focusAfterModalCloses();
      } else {
        // A dialog is open under Settings: React Aria's focus restore returns to what had focus as Settings opened,
        // which is not the control whose press opened it after a press that took no focus. Focus left on `<body>` a
        // frame later goes to that dialog: to that control while it is still in the dialog, else to the control the
        // dialog opens on. The restore may come later than this frame, and leaves alone focus no longer on `<body>`.
        requestAnimationFrame(() => {
          if (!document.activeElement || document.activeElement === document.body) {
            focusOpenDialog(openedBy, { opening: true });
          }
        });
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  const openSettingsAt: OpenSettings = (target, options) => {
    setSection(target);
    setAddAgent(options?.addAgent ?? false);
    setAccessTab(options?.accessTab);
    setAccount(options?.account);
    setNonce((count) => count + 1);
    show();
  };

  // Read through a ref so the subscription is made once. `byKey` is the page's own handling of the key, which draws the
  // ring on what Settings focuses, as a keyboard handler that moves focus does (`docs/standards/ui-accessibility.md`,
  // "Focus"), and only once the dialog will open.
  const requestFromMenuRef = useLatest((byKey = false) => {
    if (!ready || open || otherModalOpen || isActionMenuOpen()) return;
    if (byKey) setKeyboardModality();
    show();
  });
  useEffect(() => appMenu?.onSettingsRequested(() => requestFromMenuRef.current()), [appMenu]);
  // The key is the native menu's where there is one, so the page leaves it alone there and it never fires twice.
  useWindowShortcut(
    (event) => matchesCommand("openSettings", event, host) || undefined,
    () => requestFromMenuRef.current(true),
    appMenu === undefined,
  );
  const requestAboutFromMenuRef = useLatest(() => {
    if (ready && !otherModalOpen && !isActionMenuOpen()) openSettingsAt("about");
  });
  useEffect(() => appMenu?.onAboutRequested?.(() => requestAboutFromMenuRef.current()), [appMenu]);

  const requestUpdatesRef = useLatest(() => {
    if (!ready || otherModalOpen || isActionMenuOpen()) return;
    openSettingsAt("updates");
    if (!updates?.getState().update) void updates?.check("manual");
  });
  useEffect(() => statusItem?.onUpdatesRequested?.(() => requestUpdatesRef.current()), [statusItem]);

  return {
    settingsOpen: open,
    settingsNavigation: { nonce, section, addAgent, account, accessTab },
    openSettings: show,
    openSettingsAt,
    closeSettings: () => {
      setSection(undefined);
      setAddAgent(false);
      setAccount(undefined);
      setAccessTab(undefined);
      setOpen(false);
    },
  };
}
