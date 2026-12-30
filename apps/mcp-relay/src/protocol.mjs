// Per-stream credits bound both frame count and bytes. OPEN in the
// opposite direction confirms the device installed its stream reader.
export const OPEN = 1;
export const DATA = 2;
export const CREDIT = 3;
export const CLOSE = 4;
export const WINDOW = 4;
export const CHUNK = 16 * 1024;
export const HEADER = 33;
export const MAX_STREAMS = 8;
export const MAX_CONTROL = 2048;
export const ID = /^[a-f0-9]{32}$/;
export const KEY = /^[a-f0-9]{64}$/;

export function frame(type, id, bytes) {
  const data = new Uint8Array(HEADER + (bytes?.length ?? 0));
  data[0] = type;
  data.set(new TextEncoder().encode(id), 1);
  if (bytes) data.set(bytes, HEADER);
  return data;
}

export function parse(bytes) {
  if (bytes.length < HEADER || bytes.length > HEADER + CHUNK) return;
  const type = bytes[0];
  if (type < OPEN || type > CLOSE || (type === DATA) !== (bytes.length > HEADER)) return;
  const id = new TextDecoder().decode(bytes.subarray(1, HEADER));
  if (ID.test(id)) return { type, id, payload: bytes.subarray(HEADER) };
}

export function origin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "wss:" && url.origin === value && !url.username && !url.password
      && !url.hostname.endsWith(".") && !url.hostname.includes(":") && !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname);
  } catch {
    return false;
  }
}

export function zone(value) {
  return typeof value === "string" && value.length <= 220 && value.includes(".")
    && value.split(".").every((part) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
    && origin("wss://" + value);
}

export function route(host, suffix) {
  return typeof host === "string" && host.slice(32) === "." + suffix && ID.test(host.slice(0, 32));
}
