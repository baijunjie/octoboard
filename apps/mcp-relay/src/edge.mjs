import { KEY, origin, zone } from "./protocol.mjs";

export function configured(env) {
  return env.RELAY_MODE === "on" && origin(env.RELAY_ORIGIN) && zone(env.RELAY_ZONE)
    && KEY.test(env.INGRESS_KEY ?? "") && KEY.test(env.AUTHORITY_KEY ?? "") && env.INGRESS_KEY !== env.AUTHORITY_KEY;
}

export const refuse = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

function authenticated(request, secret) {
  const value = request.headers.get("authorization") ?? "";
  if (!/^Bearer [0-9a-f]{64}$/.test(value)) return false;
  const encoder = new TextEncoder();
  return crypto.subtle.timingSafeEqual(encoder.encode(value.slice(7)), encoder.encode(secret));
}

export default {
  async fetch(request, env) {
    if (!configured(env)) return refuse(503);
    const url = new URL(request.url);
    const base = "https:" + env.RELAY_ORIGIN.slice(4);
    if (request.method !== "GET" || request.url !== base + url.pathname
      || request.headers.get("upgrade")?.toLowerCase() !== "websocket"
      || ["origin", "cookie", "sec-websocket-protocol"].some((key) => request.headers.has(key))) return refuse(400);
    const match = /^\/v1\/(device|ingress)\/([0-9a-f]{32})$/.exec(url.pathname);
    const role = url.pathname === "/v1/authority" ? "authority" : match?.[1];
    if (!role) return refuse(404);
    try {
      if (role === "device") {
        if (request.headers.has("authorization")) return refuse(403);
        const key = request.headers.get("cf-connecting-ip");
        if (!key || !(await env.ADMISSIONS.limit({ key })).success
          || !(await env.ADMISSIONS.limit({ key: "device:" + match[2] })).success) return refuse(429);
      } else if (!authenticated(request, role === "authority" ? env.AUTHORITY_KEY : env.INGRESS_KEY)) return refuse(403);
      // Reconstruct the private hop. Never pass either operator credential
      // or an incoming routing header to the object.
      return await env.RELAY.getByName("v1").fetch(base + "/v1", {
        headers: { Upgrade: "websocket", "Relay-Role": role, "Relay-Label": match?.[2] ?? "" },
        redirect: "manual",
      });
    } catch {
      return refuse(503);
    }
  },
};
