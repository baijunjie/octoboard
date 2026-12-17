import { windowKind, type PlatformAdapter } from "../platform";
import type { RemoteAccess } from "../protocol";

/** Whether Settings has the Access section: in the desktop application's own window, which configures this computer's
 * daemon, and in a remote daemon's window (`windowKind`), which shows that daemon's access read-only (the owner key it is
 * connected with may change none of it), for a daemon that offers remote access (`remoteAccess` is set). A browser never
 * has it: it reaches a daemon through the very access the section switches, the daemon would refuse its change anyway
 * (`remote_access_refused_to_browser`), and its platform adapter has none of the shell's capabilities, so the presence of
 * `remoteLogin` is what tells the local window from a browser. */
export function remoteAccessOffered(platform: PlatformAdapter, remoteAccess: RemoteAccess | null): boolean {
  return remoteAccess !== null && (platform.remoteLogin !== undefined || windowKind() === "remote");
}
