import { windowKind, type PlatformAdapter } from "../platform";
import type { RemoteAccess } from "../protocol";

/** Direct management is advertised separately for this authenticated connection. Browsers never
 * receive the desktop or remote window's SSH and browser settings, even when both are advertised. */
export function remoteAccessOffered(platform: PlatformAdapter, remoteAccess: RemoteAccess | null, direct = false): boolean {
  return direct || remoteAccess !== null && (platform.remoteLogin !== undefined || windowKind() === "remote");
}
