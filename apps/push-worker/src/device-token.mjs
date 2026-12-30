import { fromBase64Url, sha256, toBase64Url, utf8 } from "./encoding.mjs";

// Device tokens are stored encrypted under a Worker secret, so what the store holds addresses no phone by itself.
// The binding is authenticated with them: a sealed token copied to another binding does not open.

const importKey = (key, usage) => crypto.subtle.importKey("raw", fromBase64Url(key, 32), "AES-GCM", false, [usage]);

export const tokenDigest = (key, token) => sha256(utf8(`phone-v1\n${key}\n${token}`));

/** `digest` tells whether a token changed without opening the stored one. */
export async function sealToken(key, binding, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(binding) }, await importKey(key, "encrypt"), utf8(token));
  return { sealed: `${toBase64Url(iv)}.${toBase64Url(sealed)}`, digest: await tokenDigest(key, token) };
}

export async function openToken(key, binding, sealed) {
  const [iv, data] = sealed.split(".").map((part) => Uint8Array.from(atob(part.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0)));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: utf8(binding) }, await importKey(key, "decrypt"), data));
}
