import { remoteDaemonName, windowKind } from "../platform";
import { usePlatform } from "../platform/react";
import { useDaemonStore } from "../store";

/** A loopback browser URL and the daemon's initial local-host record do not identify the target. */
export function useDirectHost() {
  const platform = usePlatform();
  const name = useDaemonStore((s) => s.hosts?.get("local")?.name);
  const address = useDaemonStore((s) => s.remoteAccess?.server_addresses?.[0]);
  if (windowKind() === "remote") return { local: false, name: remoteDaemonName() };
  if (platform.kind !== "browser") return { local: true, name: undefined };
  return { local: false, name: [name, address].find((value) => value?.trim() && value.trim() !== "This machine") };
}
