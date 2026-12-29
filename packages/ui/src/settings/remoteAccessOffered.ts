import { windowKind, type PlatformAdapter } from "../platform";
import type { AccessVia, HostInfo, RemoteAccess } from "../protocol";
import { knownValues } from "../values/knownValue";

const isAccessVia = knownValues<AccessVia>({ local: true, ssh: true, browser: true, direct: true });

interface AccessContext {
  platform: PlatformAdapter;
  remoteAccess: RemoteAccess | null;
  accessVia?: HostInfo["access_via"];
}

/** The listener, not the window, determines which change would close this connection.
 * Older daemons never advertised remote management. */
export function accessControls({ platform, remoteAccess, accessVia }: AccessContext) {
  const local = windowKind() !== "remote" && platform.kind !== "browser";
  // A standalone daemon can serve its browser UI on the launch port.
  const via = accessVia === undefined && local ? "local" : accessVia;
  const manage = isAccessVia(via);
  return {
    local,
    network: remoteAccess !== null && (windowKind() === "remote" || (manage && (accessVia !== undefined || platform.remoteLogin !== undefined))),
    direct: manage,
    directSwitch: manage && via !== "direct",
    ssh: manage && via !== "ssh" && remoteAccess?.remote_setting !== false,
    browser: manage && via !== "browser",
    rotate: manage && (via === "local" || via === "direct"),
  };
}

export function remoteAccessOffered(platform: PlatformAdapter, remoteAccess: RemoteAccess | null, direct = false, accessVia?: HostInfo["access_via"]): boolean {
  return direct || accessControls({ platform, remoteAccess, accessVia }).network;
}
