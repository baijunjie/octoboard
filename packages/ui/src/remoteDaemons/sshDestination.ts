/** An entry's SSH destination and the SSH paths the form and alerts name, kept the same as the shell's. */

/** The SSH port a blank port stands for, which the form's placeholder shows, and that of connection details that carry
 * none. The shell's default is the same (`ssh_config::resolve`). */
export const DEFAULT_SSH_PORT = 22;

/** The private key file a blank path stands for, which the form's placeholder shows. The shell's default is the same
 * (`DEFAULT_KEY_FILE` in `ssh.rs`). */
export const DEFAULT_KEY_FILE = "~/.ssh/id_ed25519";

/** The folder SSH keeps its keys in, and the user's SSH configuration, the same in every language. */
export const SSH_FOLDER = "~/.ssh";
export const SSH_CONFIG = "~/.ssh/config";

/** The user the shell signs in as: the one the SSH configuration gives where the entry leaves its own blank. */
export function signedInUser(entry: { user: string; signsInAs?: string }): string {
  return entry.signsInAs || entry.user;
}

/** `user@host` for the entry's destination as it is saved, or the host alone where the user is left to the SSH config. */
export function userAtHost(entry: { user: string; host: string }): string {
  return entry.user ? `${entry.user}@${entry.host}` : entry.host;
}

/** `host:port`, or the host alone where the port is left to the SSH config. */
export function hostAndPort(entry: { host: string; port: number | null }): string {
  return entry.port === null ? entry.host : `${entry.host}:${entry.port}`;
}

/** The largest TCP port. */
const MAX_PORT = 65535;

/** The port `text` holds, surrounding spaces aside, or `undefined` when it is not a whole number from 1 to 65535 (0
 * would let the system choose). */
export function parsePort(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return undefined;
  const port = Number(trimmed);
  return port >= 1 && port <= MAX_PORT ? port : undefined;
}

/** `host` as it is saved: trimmed, and with the brackets a bracketed IPv6 address was typed in taken off, since a name
 * lookup cannot read them. */
export function savedHost(host: string): string {
  const trimmed = host.trim();
  return /^\[[^\]]*\]$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
}

/** Whether `host` ends in a port, `name:22` or `[address]:22`, which belongs in the SSH port field. A bare IPv6 address
 * (several colons) and a bracketed one with no port are hosts. */
export function hostCarriesPort(host: string): boolean {
  const trimmed = host.trim();
  if (trimmed.startsWith("[")) return /^\[[^\]]*\]:/.test(trimmed);
  return (trimmed.match(/:/g)?.length ?? 0) === 1;
}
