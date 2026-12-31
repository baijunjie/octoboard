import React, { createContext, useContext, useEffect, useRef, useState } from "react";

import { raiseError } from "../components/alerts/raiseError";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { settle } from "../components/hooks/settle";
import { useHeldGuard, useLeaveGuard } from "../components/dialog/UnsavedChanges";
import { useStableHandler } from "../components/hooks/useLatest";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import type { RemoteDaemonConnectOutcome, RemoteDaemonEntry, RemoteDaemonEntryInput, RemoteDaemonKeyGiveUp, RemoteDaemonHandedOutcome, RemoteDaemonStatus, RemoteDaemonsCapability } from "../platform";
import { reportKeyRemoval } from "./deviceKeyRemoval";
import { signInWithoutDeviceKey } from "./signInWithoutDeviceKey";
import { devicesWithKey, useKeyLoans } from "./useKeyLoans";
import { useLaunchNotice } from "./useLaunchNotice";
import { useRemoteDaemonConnect } from "./useRemoteDaemonConnect";
import type { useRemoteDaemons } from "./useRemoteDaemons";

/** The outcomes that ask the owner something, as against the failures, which are only reported. */
const QUESTIONS: ReadonlySet<RemoteDaemonConnectOutcome["outcome"]> = new Set([
  "secret_needed",
  "host_key_unknown",
  "device_key_refused",
  "device_key_elsewhere",
  "device_key_offered",
  "octoboardd_not_found",
  "no_daemon",
  "application_not_running",
  "generation_mismatch",
  "restart_would_interrupt",
]);

/** What the Remote devices page's sidebar and content area share. */
export interface RemoteDevicesState {
  direct: RemoteDaemonsCapability["direct"];
  switchToSsh: (entry: RemoteDaemonEntry) => void;
  paired: (id: string) => Promise<void>;
  entries: RemoteDaemonEntry[];
  entriesRead: boolean;
  statuses: RemoteDaemonStatus[];
  /** Whether a launch left `entry` unconnected for a version mismatch, and nothing holds a connection to it. */
  leftBehind: (entry: RemoteDaemonEntry) => boolean;
  /** The device the content area shows, if any is saved; none while a new one is being added. */
  selectedId: string | undefined;
  /** A new device's form is in the content area. */
  adding: boolean;
  select: (id: string) => void;
  startAdd: () => void;
  cancelAdd: () => void;
  /** Saves a new device or changes one, which signs in with the key of the device `lentBy` until it has its own; a new one
   * is then the one shown. Resolves with what the shell wants agreed to first (`confirmed`), if anything. */
  save: (entry: RemoteDaemonEntryInput, confirmed: string | undefined, lentBy: string | null) => Promise<RemoteDaemonKeyGiveUp | undefined>;
  /** The device whose key `entry` signs in with until it has its own, if the user chose one. */
  lenderOf: (entry: RemoteDaemonEntry) => RemoteDaemonEntry | undefined;
  /** The id of the entry being connected, one at a time. */
  connecting: string | undefined;
  /** Whether the shell holds a connection to `entry` (a window, or the browser). */
  held: (entry: RemoteDaemonEntry) => boolean;
  /** Connects, or brings the connected one forward. */
  connect: (entry: RemoteDaemonEntry) => void;
  askRemove: (entry: RemoteDaemonEntry) => void;
  /** Turns this computer's key on or off for `entry`; turning it off where a key is installed asks first. Resolves once
   * the shell has answered, or at once where it asks. */
  setDeviceKey: (entry: RemoteDaemonEntry, enabled: boolean) => Promise<void>;
}

const RemoteDevicesContext = createContext<RemoteDevicesState | undefined>(undefined);

export function useRemoteDevices(): RemoteDevicesState {
  const state = useContext(RemoteDevicesContext);
  if (!state) throw new Error("useRemoteDevices outside RemoteDevicesProvider");
  return state;
}

/**
 * What the Remote devices page of the application's own window keeps, which has no daemon behind it: the connection
 * being made, the new device's form, the Remove confirmation, the confirmation that turns an installed key of this
 * computer's off, and every question and failure of a connection
 * (`useRemoteDaemonConnect`): the password, the host key to confirm, a changed host key, every failure, and the version
 * mismatch, whether the connection was started from the page or away from it (a menu's saved daemon), which the shell
 * hands over once it has something to show (`onHandedOver`). Its dialogs are drawn over whatever the window shows. It
 * stays mounted while the page is not shown, since a connection goes on when the page is left. What the user asks for
 * shows the page (`onShow`: the shell's request for it, `onPageRequested`, which asks before it replaces a form with
 * changes not saved), but what a connection asks or reports on its own (`onAttention`), and a hand-over, shows it only
 * while no form holds such changes: otherwise the dialog opens over the window, with the page and the device it shows
 * left as they are. The version mismatches a launch left behind are announced by one system notification, whose click
 * hands them over likewise (`useLaunchNotice`). A hand-over selects the device (`onSelect`) under the same condition.
 * What is handed over waits while a connection is under way or a dialog of the page is open, and is shown one at a
 * time once the list has been read; one for an entry that is no longer saved is dropped, and so is a question for an entry that has been connected since (a
 * failure is still shown). Choosing another device or a new one's form while a form holds changes asks first
 * (`useLeaveGuard`); the window keeps which device is selected and whether the new device's form is open
 * (`selectedId`, `adding`), so that every way of showing a device ends the form with it. The list itself
 * is read by the window (`list`), which the page's history entries name devices by. The entries' secrets never come to
 * the page: the password typed here goes with the connect request and is dropped. Removing a device, saving it, once
 * the owner has agreed in the form, as one its key cannot serve, and turning its key off each take this computer's key
 * back from the server, in the shell; where the key's line could not be removed there, the owner is told which line stays (`reportKeyRemoval`),
 * and the removal, the save or the switch has been done all the same. A new device can sign in with the key of a saved one
 * until it has its own, which this window alone remembers (`useKeyLoans`). The sidebar (`RemoteDevicesSidebar`)
 * and the content area (`RemoteDevicePage`) read this through `useRemoteDevices`.
 */
export function RemoteDevicesProvider({ capability, list, selectedId, adding, onShow, onAttention, onSelect, onAdd, onCancelAdd, children }: {
  capability: RemoteDaemonsCapability;
  list: ReturnType<typeof useRemoteDaemons>;
  /** The device the window selects while the page shows. */
  selectedId: string | undefined;
  /** A new device's form is in the content area. */
  adding: boolean;
  /** The page was asked for. */
  onShow: () => void;
  /** A connection has something to tell or ask the owner, or the shell handed something over: shows the page where that
   * replaces nothing the user is working on. */
  onAttention: () => void;
  /** A device was chosen: shows it, which ends a new device's form. */
  onSelect: (id: string) => void;
  /** A new device's form was asked for. */
  onAdd: () => void;
  onCancelAdd: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const t = useT();
  const { entries, entriesRead, statuses, leftBehind, reload } = list;
  const loans = useKeyLoans(entries);
  const { connecting, connect, resume, switchToSsh, idle: connectIdle, dialogs } = useRemoteDaemonConnect(capability, reload, loans, onAttention);
  const guard = useHeldGuard();
  const leaveForm = useLeaveGuard();
  // Counts what ends or replaces the form of a new device, however it ends, so that a save that is answered after it
  // selects nothing.
  const addEpoch = useRef(0);
  useEffect(() => {
    addEpoch.current++;
  }, [adding]);
  const [removing, setRemoving] = useState<RemoteDaemonEntry>();
  const [turningKeyOff, setTurningKeyOff] = useState<RemoteDaemonEntry>();
  const [handed, setHanded] = useState<RemoteDaemonHandedOutcome[]>([]);
  const idle = connectIdle && removing === undefined && turningKeyOff === undefined;

  // Held by a window, which the shell brings forward, or for the browser, which it opens again: neither needs a
  // password.
  const held = (entry: RemoteDaemonEntry) => statuses.some((status) => status.id === entry.id);
  // What the shell hands over, or the launch's notice, waits its turn and shows the page.
  const handOver = useStableHandler((items: RemoteDaemonHandedOutcome[]) => {
    setHanded((waiting) => [...waiting, ...items]);
    onAttention();
  });
  useLaunchNotice(capability, list, handOver);
  useEffect(() => capability.onPageRequested(onShow), [capability, onShow]);
  useEffect(() => capability.onHandedOver(handOver), [capability, handOver]);
  useEffect(() => {
    if (!idle || !entriesRead || handed.length === 0) return;
    const [next, ...rest] = handed;
    setHanded(rest);
    const entry = entries.find((one) => one.id === next.id);
    if (!entry || (QUESTIONS.has(next.outcome.outcome) && held(entry))) return;
    // The device is shown unless that would replace a form with changes not saved; its dialog opens over the window all
    // the same.
    if (!guard?.isDirty()) onSelect(entry.id);
    resume(entry, next.outcome);
  }, [idle, entriesRead, entries, statuses, handed]);

  // Choosing the device already shown, or asking for the form already open, replaces nothing and asks nothing.
  const select = useStableHandler((id: string) => {
    if (!adding && id === selectedId) onSelect(id);
    else leaveForm(() => onSelect(id));
  });
  const startAdd = useStableHandler(() => {
    if (adding) return;
    leaveForm(onAdd);
  });

  // Said wherever a key is taken back while another device has one, which may be for the same server.
  const othersKeepKeys = (entry: RemoteDaemonEntry) => (devicesWithKey(entries).some((one) => one.id !== entry.id) ? t("common.sentenceSeparator") + t("remoteDaemons.lentKey.othersKeep") : "");

  const state: RemoteDevicesState = {
    direct: capability.direct,
    switchToSsh,
    paired: async (id) => {
      const epoch = addEpoch.current;
      await reload();
      if (adding && epoch === addEpoch.current) onSelect(id);
    },
    entries,
    entriesRead,
    statuses,
    leftBehind: (entry) => !held(entry) && leftBehind.some((one) => one.id === entry.id),
    selectedId: adding ? undefined : selectedId,
    adding,
    select,
    startAdd,
    cancelAdd: onCancelAdd,
    lenderOf: loans.lenderOf,
    save: async (entry, confirmed, lentBy) => {
      const epoch = addEpoch.current;
      const saved = await capability.save(entry, confirmed);
      if ("keyGiveUp" in saved) return saved.keyGiveUp;
      loans.lend(saved.entry.id, lentBy);
      // The new device is selected once the list holds it, so that nothing else is shown, and recorded, in between.
      await reload();
      // Told last, so that its alert does not stand over the form's question about the key, which closes once this ends.
      reportKeyRemoval(t, saved.keyRemoval);
      if (entry.id !== null || epoch !== addEpoch.current) return undefined;
      // Not through the guard: the form that is saved is the one that goes, and it holds nothing once saved.
      onSelect(saved.entry.id);
      return undefined;
    },
    connecting,
    held,
    connect: (entry) => connect(entry, held(entry)),
    askRemove: setRemoving,
    setDeviceKey: async (entry, enabled) => {
      // Taking an installed key back is confirmed first; nothing else the switch does changes the server.
      if (!enabled && entry.auth === "device") {
        setTurningKeyOff(entry);
        return;
      }
      await settle(
        async () => reportKeyRemoval(t, await capability.setDeviceKey(entry.id, enabled)),
        (error) => raiseError(error, { title: t("remoteDaemons.deviceKey.failedTitle") }),
        () => void reload(),
      );
    },
  };

  return (
    <RemoteDevicesContext.Provider value={state}>
      {children}
      {removing && (
        <ConfirmDialog
          lending="local"
          title={t("remoteDaemons.removeTitle")}
          errorTitle={t("remoteDaemons.removeFailedTitle")}
          subject={<Message id="remoteDaemons.removeSubject" params={{ name: <InlineReference dir="auto" wrap>{removing.name}</InlineReference> }} />}
          message={t("remoteDaemons.removeMessage") + (removing.direct ? t("common.sentenceSeparator") + t("remoteDaemons.direct.removeKeys") : "") + (removing.auth === "device" ? t("common.sentenceSeparator") + t("remoteDaemons.removeMessage.deviceKey") + othersKeepKeys(removing) : "")}
          confirmLabel={t("common.remove")}
          destructive
          resetKey={removing.id}
          onConfirm={async () => {
            const removal = await capability.remove(removing.id);
            setRemoving(undefined);
            reportKeyRemoval(t, removal);
            reload();
          }}
          onCancel={() => setRemoving(undefined)}
        />
      )}
      {turningKeyOff && (
        <ConfirmDialog
          lending="local"
          title={t("remoteDaemons.deviceKey.turnOff.title")}
          errorTitle={t("remoteDaemons.deviceKey.failedTitle")}
          subject={<Message id="remoteDaemons.deviceKey.turnOff.subject" params={{ name: <InlineReference dir="auto" wrap>{turningKeyOff.name}</InlineReference> }} />}
          message={t(signInWithoutDeviceKey(turningKeyOff) === "keyText" ? "remoteDaemons.deviceKey.turnOff.message.keyText" : "remoteDaemons.deviceKey.turnOff.message") + othersKeepKeys(turningKeyOff)}
          confirmLabel={t("remoteDaemons.deviceKey.turnOff.confirm")}
          destructive
          resetKey={turningKeyOff.id}
          onConfirm={async () => {
            const removal = await capability.setDeviceKey(turningKeyOff.id, false);
            setTurningKeyOff(undefined);
            reportKeyRemoval(t, removal);
            reload();
          }}
          onCancel={() => setTurningKeyOff(undefined)}
        />
      )}
      {dialogs}
    </RemoteDevicesContext.Provider>
  );
}
