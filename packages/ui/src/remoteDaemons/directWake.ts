import type { RemoteConnectionCapability } from "../platform";

/** A throttled background timer says nothing about sleep. Probe on actual
 * visibility, lifecycle and network changes, leaving backoff to the shell. */
export function watchDirectWake(connection: Pick<RemoteConnectionCapability, "retryNow">): () => void {
  const visible = () => {
    if (document.visibilityState === "visible") void connection.retryNow().catch(() => {});
  };
  const network = (navigator as Navigator & { connection?: EventTarget }).connection;
  document.addEventListener("visibilitychange", visible);
  document.addEventListener("resume", visible);
  window.addEventListener("pageshow", visible);
  window.addEventListener("online", visible);
  network?.addEventListener("change", visible);
  return () => {
    document.removeEventListener("visibilitychange", visible);
    document.removeEventListener("resume", visible);
    window.removeEventListener("pageshow", visible);
    window.removeEventListener("online", visible);
    network?.removeEventListener("change", visible);
  };
}
