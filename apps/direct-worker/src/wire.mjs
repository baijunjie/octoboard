import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";

export const utf8 = (text) => new TextEncoder().encode(text);
export const encode = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const digest = (text) => encode(sha256(utf8(text)));
const expired = (end, now, max) => end - now <= -30000 || end - now > max;
export class Refusal extends Error {
  constructor(error = "invalid", status = 400) {
    super(error);
    this.status = status;
    // A host with a skewed clock can keep sending fresh but expired proofs.
    if (status === 401 && error === "expired") this.delay = 60;
  }
}

function check(ok, error, status) {
  if (!ok) throw new Refusal(error, status);
}

function decode(value, size) {
  check(typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value));
  const bytes = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  check((!size || bytes.length === size) && encode(bytes) === value);
  return bytes;
}

function publicKey(value) {
  const bytes = decode(value, 32);
  const point = ed25519.Point.fromBytes(bytes, false);
  check(!point.is0() && point.isTorsionFree() && encode(point.toBytes()) === value);
  return bytes;
}

function fields(record, names) {
  const keys = names.split(" ");
  check(Object.keys(record).length === keys.length && keys.every((name) => Object.hasOwn(record, name)));
}

function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(value) && value >= min && value <= max);
}

// All accepted strings and member names are ASCII and numbers are safe integers.
export function canonical(value) {
  return JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item);
}

function verify(purpose, { signature, ...record }, key) {
  const bytes = decode(signature, 64);
  // The library checks a cofactored equation. Require a prime-order R as well.
  publicKey(encode(bytes.subarray(0, 32)));
  const message = utf8("octoboard-direct/v1/" + purpose + "\0" + canonical(record));
  check(ed25519.verify(bytes, message, key, { zip215: false }), "invalid", 403);
}

export function parseAdmission(header, origin, now) {
  check(/^Direct [A-Za-z0-9_-]{1,1024}$/.test(header));
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(decode(header.slice(7)));
  const a = JSON.parse(text);
  fields(a, "v role mode origin room client nonce expires_at signature");
  check(canonical(a) === text);
  check(a.v === 1, "incompatible");
  check(a.mode === "pair" || a.mode === "reconnect");
  check((a.role === "computer" || a.role === "client") && a.origin === origin && a.room !== a.client, "invalid", 403);
  integer(a.expires_at);
  check(!expired(a.expires_at, now, 60000), "expired", 401);
  decode(a.nonce, 32);
  decode(a.room, 32);
  decode(a.client, 32);
  decode(a.signature, 64);
  return a;
}

export function admission(header, origin, now) {
  const a = parseAdmission(header, origin, now);
  const room = publicKey(a.room);
  const client = publicKey(a.client);
  verify("admission", a, a.role === "computer" ? room : client);
  return a;
}

function offer(body, pair) {
  fields(body, "kind max_version identity challenge fingerprint candidates signature mac");
  integer(body.max_version, 1, 65535);
  publicKey(body.identity);
  decode(body.challenge, 32);
  decode(body.fingerprint, 32);
  if (pair) decode(body.mac, 32);
  else check(body.mac === null);
  check(Array.isArray(body.candidates) && [1, 2].includes(body.candidates.length));
  let previous = 0;
  for (const candidate of body.candidates) {
    fields(candidate, "ip port");
    integer(candidate.port, 1024, 65535);
    const size = decode(candidate.ip).length;
    check([4, 16].includes(size) && size > previous);
    previous = size;
  }
}

export function signal(text, session, role, now) {
  // Count syntactic members before JSON.parse collapses duplicates, including escaped names.
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|:|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/g) ?? [];
  check(!tokens.some((token) => token[0] !== '"' && /[.eE]/.test(token)));
  let members = 0;
  const record = JSON.parse(text, (_, value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) members += Object.keys(value).length;
    return value;
  });
  check(members === tokens.filter((token) => token === ":").length);
  fields(record, "context role body signature");
  const { context, body } = record;
  fields(context, "v mode room origin deadline attempt invitation");
  check(context.v === 1, "incompatible");
  check(record.role === role && role === (session.phase % 2 ? "computer" : "client"));
  check(session.phase < 4 && body.kind === (session.phase < 2 ? "offer" : "proof"));
  check(context.room === session.room && context.mode === session.mode && context.origin === session.origin);
  check(digest(context.attempt) === session.attempt);
  integer(context.deadline);
  check(context.deadline <= session.proof && !expired(context.deadline, now, 42000), "expired");
  if (session.mode === "pair") decode(context.invitation, 32);
  else check(context.invitation === null);
  const hash = digest(canonical(context));
  check(!session.phase || session.context === hash);
  decode(body.signature, 64);
  if (body.kind === "offer") offer(body, session.mode === "pair");
  else {
    if (Object.hasOwn(body, "lan")) {
      fields(body, "kind exchange signature lan");
      check(role === "computer" && decode(context.attempt, 32).slice(0, 8).every((b, i) => b === "OB-LAN01".charCodeAt(i)));
      decode(body.lan, 22);
    } else {
      fields(body, "kind exchange signature");
    }
    decode(body.exchange, 32);
  }
  verify("signal", record, publicKey(role === "computer" ? session.room : session.client));
  session.context = hash;
  session.until = Math.min(session.until, context.deadline + 30000);
  session.phase++;
}
