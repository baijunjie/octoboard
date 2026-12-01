// Loads a module that reads its persisted preference as it is evaluated, the way the window of a remote daemon does.
import { onTestFinished, vi } from "vitest";

/**
 * Evaluates what `load` imports afresh in the window of the daemon `identity` names: the modules are reset and the
 * identity is handed to the new copy of `persistedPreference` before `load` runs, as the entry does before anything
 * else loads. The identity and the modules are put back when the test ends.
 */
export async function loadInRemoteWindow<T>(identity: string, load: () => Promise<T>): Promise<T> {
  vi.resetModules();
  const { setPreferenceDaemonIdentity } = await import("../preferences/persistedPreference");
  setPreferenceDaemonIdentity(identity);
  onTestFinished(() => {
    setPreferenceDaemonIdentity(undefined);
    vi.resetModules();
  });
  return load();
}
