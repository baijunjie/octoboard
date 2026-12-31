/** A random token of 32 hexadecimal digits, to name something this window made so that nothing else's name collides
 * with it. Not `crypto.randomUUID`, which needs a secure context, and the desktop webview's page is not reliably counted
 * as one (see `DaemonClient`'s request ids). */
export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
