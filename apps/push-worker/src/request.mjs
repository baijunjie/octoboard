import { fromBase64Url, sha256, utf8 } from "./encoding.mjs";
import { CLOCK_WINDOW, MAX_BODY_BYTES } from "./limits.mjs";

const SCHEME = "octoboard-push-v1";

/** The bytes a request's signature covers. `contracts/push/v1-vectors.json` pins them for every end. */
export async function signedBytes({ origin, path, timestamp, nonce, body }) {
  return utf8([SCHEME, origin, path, timestamp, nonce, await sha256(body)].join("\n"));
}

/** The request's body, or `null` once it proves longer than allowed, without reading the rest. */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Checks who signed a request and that it is recent. Whether the key may do what it asks, and whether the nonce was
 * used before, is for the state to decide.
 */
export async function authenticate(request, { origin, path, now }) {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return { error: "too_large" };
  const key = request.headers.get("octoboard-key");
  const timestamp = request.headers.get("octoboard-timestamp");
  const nonce = request.headers.get("octoboard-nonce");
  const publicKey = fromBase64Url(key, 32);
  const signature = fromBase64Url(request.headers.get("octoboard-signature"), 64);
  if (!publicKey || !signature || !fromBase64Url(nonce, 16) || !/^[1-9]\d{0,11}$/.test(timestamp ?? "")) return { error: "unauthorized" };
  if (Math.abs(Number(timestamp) - now) > CLOCK_WINDOW) return { error: "stale_timestamp" };

  const body = await readBody(request);
  if (!body) return { error: "too_large" };
  let valid = false;
  try {
    const verifier = await crypto.subtle.importKey("raw", publicKey, "Ed25519", false, ["verify"]);
    valid = await crypto.subtle.verify("Ed25519", verifier, signature, await signedBytes({ origin, path, timestamp, nonce, body }));
  } catch {
    // A key that is no point on the curve is refused like a wrong signature.
  }
  return valid ? { signer: { key, nonce, timestamp: Number(timestamp) }, body } : { error: "unauthorized" };
}
