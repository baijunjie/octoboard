import { useOptionalPlatform } from "../../platform/react";
import { useDaemon } from "../../store";

/** Whether the daemon's host is the machine this window is on, so that what the daemon opens there — the file manager,
 * a file's default application, the system terminal, a native picker — opens in front of the user: only the desktop
 * application's own window on its local daemon. A browser never counts, whatever its address: a loopback origin may be
 * an SSH forward to a daemon elsewhere, and a remote window of the desktop application reaches its daemon at a loopback
 * address too (`Daemon.isLocal` is false for it). */
export function useDaemonHostIsThisMachine(): boolean {
  const platform = useOptionalPlatform();
  const { isLocal } = useDaemon();
  return platform?.kind === "tauri" && isLocal === true;
}
