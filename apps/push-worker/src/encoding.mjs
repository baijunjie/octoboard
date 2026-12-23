// Unpadded base64url, the encoding of every key, nonce, signature and digest on the wire.

export function toBase64Url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** The bytes of `text`, or `null` when it is not the one canonical encoding of exactly `length` bytes. */
export function fromBase64Url(text, length) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]+$/.test(text) || text.length !== Math.ceil(length * 4 / 3)) return null;
  const bytes = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
  // The last character can carry spare bits; a second spelling of the same bytes would be a second nonce or key.
  return toBase64Url(bytes) === text ? bytes : null;
}

export const utf8 = (text) => new TextEncoder().encode(text);

export const sha256 = async (bytes) => toBase64Url(await crypto.subtle.digest("SHA-256", bytes));

export const randomId = () => toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
