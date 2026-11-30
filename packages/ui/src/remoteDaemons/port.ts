/** The SSH port when nothing names one: a new entry's, and that of connection details that carry none. */
export const DEFAULT_SSH_PORT = 22;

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
