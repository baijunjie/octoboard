import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { validDaily } from "./budget.mjs";
import { endpoint, validOrigin } from "./origin.mjs";
import { encode, parseAdmission, Refusal, utf8 } from "./wire.mjs";

export function response(error, status, delay) {
  const headers = { "Cache-Control": "no-store" };
  if (delay) headers["Retry-After"] = String(delay + 1 + Math.floor(Math.random() * Math.min(5, delay)));
  return Response.json({ v: 1, error }, { status, headers });
}
export const disabled = () => response("disabled", 503, 3600);
export const unavailable = () => response("limited", 429, 90);
export const serviceMode = (env) => env.DIRECT_MODE ?? "off";
export const settings = (env) => ["on", "drain"].includes(serviceMode(env)) && validOrigin(env.DIRECT_ORIGIN)
  && /^[0-9a-f]{64}$/.test(env.DIRECT_RATE_KEY ?? "") && validDaily(env.DIRECT_DAILY);

// Normalize compressed IPv6 before grouping rotating interface addresses.
export function prefixes(ip) {
  if (!ip || !/^[a-fA-F0-9:.]+$/.test(ip)) throw new Refusal();
  if (!ip.includes(":")) return [new URL("https://" + ip).hostname];
  const host = new URL("https://[" + ip + "]").hostname.slice(1, -1);
  const [left, right] = host.split("::").map((part) => part ? part.split(":") : []);
  const words = right ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return [words.slice(0, 4).join(":"), words.slice(0, 3).join(":")];
}

export async function upgrade(request, env, now) {
  if (serviceMode(env) === "off") return disabled();
  if (!settings(env)) return unavailable();
  const url = new URL(request.url);
  const target = endpoint(env.DIRECT_ORIGIN);
  if (url.origin !== new URL(target).origin) return response("invalid", 403);
  if (url.pathname !== "/v1") return response("incompatible", 400);
  const auth = request.headers.get("authorization");
  if (request.method !== "GET" || request.url !== target || request.headers.has("cookie")
    || request.headers.get("upgrade")?.toLowerCase() !== "websocket") return response("invalid", 400);
  let source, wide, a;
  try {
    [source, wide] = prefixes(request.headers.get("cf-connecting-ip"));
    a = parseAdmission(auth, env.DIRECT_ORIGIN, now);
  } catch (error) {
    return error instanceof Refusal ? response(error.message, error.status, error.delay) : response("invalid", 400);
  }
  if (serviceMode(env) === "drain" && a.role === "computer") return disabled();
  try {
    for (const [limiter, key, delay] of [[env.BURST, source, 10], [env.MINUTE, source, 60], [env.WIDE, wide, 60]]) {
      if (key && !(await limiter.limit({ key })).success) return response("limited", 429, delay);
    }
    const hash = (prefix) => encode(hmac(sha256, utf8(env.DIRECT_RATE_KEY), utf8(prefix)));
    return await env.DIRECT.getByName("v1").fetch(target, {
      headers: { Upgrade: "websocket", Authorization: auth, "Direct-Source": hash(source), ...(wide && { "Direct-Wide": hash(wide) }) }, redirect: "manual",
    });
  } catch {
    return unavailable();
  }
}
