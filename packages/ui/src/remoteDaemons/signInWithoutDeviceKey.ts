import type { RemoteDaemonEntry } from "../platform";

/** How `entry` signs in without this device's key, for one that signs in with a password or a pasted private key, or
 * whose key is installed: as it does, or as it did before the key (`deviceKey.previousAuth`), a password where that is
 * not recorded. What is asked for where the key is refused or lost, and what the entry goes back to once the key is
 * turned off. */
export function signInWithoutDeviceKey(entry: RemoteDaemonEntry): "password" | "keyText" {
  if (entry.auth === "device") return entry.deviceKey.previousAuth === "keyText" ? "keyText" : "password";
  return entry.auth === "keyText" ? "keyText" : "password";
}
