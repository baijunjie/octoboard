import assert from "node:assert/strict";
import { test } from "node:test";
import edge from "../src/edge.mjs";
import { authorityKey, binding, deviceBurst, ingressKey, labelA, labelB, origin, startRelay, zone } from "./relayTestSupport.mjs";

const authorityPath = "/v1/authority";
const ingressPath = "/v1/ingress/" + labelA;
const devicePath = "/v1/device/" + labelA;

test("relay starts closed when disabled, misconfigured or control credentials overlap", async (t) => {
  for (const bindings of [
    { RELAY_MODE: "off" }, { RELAY_ORIGIN: "ws://relay.mcp.test" }, { RELAY_ZONE: "localhost" },
    { AUTHORITY_KEY: "" }, { INGRESS_KEY: authorityKey }, { RELAY_MONTH_MAX_BYTES: "NaN" },
  ]) {
    await t.test(JSON.stringify(bindings), async (t) => {
      const relay = await startRelay(t, { bindings });
      const result = await relay.request(authorityPath, { Authorization: "Bearer " + authorityKey });
      assert.equal(result.status, 503);
      assert.equal(result.headers.get("Cache-Control"), "no-store");
      assert.equal(await result.text(), "");
    });
  }
});

test("only precise routes and WebSocket upgrades on the configured origin are accepted", async () => {
  const env = {
    RELAY_MODE: "on", RELAY_ORIGIN: origin.replace("https:", "wss:"), RELAY_ZONE: zone,
    AUTHORITY_KEY: authorityKey, INGRESS_KEY: ingressKey,
    RELAY: { getByName: () => assert.fail("invalid request reached the Durable Object") },
  };
  // Exercise the Worker directly. A transport-specific HTTP upgrade refusal
  // cannot satisfy a Worker validation assertion.
  for (const [path, headers, status] of [
    [authorityPath + "?key=x", {}, 400], [authorityPath, { Origin: origin }, 400],
    [authorityPath, { Cookie: "session=x" }, 400], [authorityPath, { "Sec-WebSocket-Protocol": "test" }, 400],
    [authorityPath, { Upgrade: "h2c" }, 400],
    ["/v1/device/" + labelA.toUpperCase(), {}, 404], ["/v1/device/127.0.0.1:80", {}, 404],
    ["/v1/connect", {}, 404],
  ]) {
    const response = await edge.fetch(new Request(origin + path, { headers: { Upgrade: "websocket", ...headers } }), env);
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  assert.equal((await edge.fetch(new Request(origin + authorityPath, { method: "POST", headers: { Upgrade: "websocket" } }), env)).status, 400);
  assert.equal((await edge.fetch(new Request("https://other.mcp.test" + authorityPath, { headers: { Upgrade: "websocket" } }), env)).status, 400);
});

function postMcp(relay, path) {
  return relay.worker.fetch(origin + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer obmcp_compat_" + "4".repeat(64),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
}

async function assertRefused(result, status) {
  assert.equal(result.status, status);
  assert.equal(result.webSocket, null);
  assert.equal(result.headers.get("Cache-Control"), "no-store");
  assert.equal(result.headers.get("Location"), null);
  assert.equal(await result.text(), "");
}

test("the relay refuses direct MCP HTTP requests and obsolete device routes", async (t) => {
  // A stale label binding must not restore the retired routes.
  const relay = await startRelay(t, { bindings: { COMPAT_DEVICES: labelA } });
  await relay.authority();
  await assertRefused(await postMcp(relay, "/mcp"), 400);
  await assertRefused(await postMcp(relay, "/" + labelA + "/mcp"), 400);
  await assertRefused(await relay.request("/v1/compatibility/" + labelA), 404);
});

test("old HTTPS relay settings leave both HTTP and WebSocket admission closed", async (t) => {
  const relay = await startRelay(t, {
    bindings: { RELAY_MODE: "compatibility", COMPAT_DEVICES: labelA },
  });
  await assertRefused(await relay.request("/v1/compatibility/" + labelA), 503);
  await assertRefused(await relay.request(devicePath), 503);
  await assertRefused(await relay.request(authorityPath, { Authorization: "Bearer " + authorityKey }), 503);
  await assertRefused(await postMcp(relay, "/" + labelA + "/mcp"), 503);
});

test("authority and ingress keys are disjoint and role headers from the request cannot change admission", async (t) => {
  const relay = await startRelay(t);
  for (const [path, key] of [[authorityPath, ingressKey], [ingressPath, authorityKey], [devicePath, ingressKey], [authorityPath, "3".repeat(64)]]) {
    assert.equal((await relay.request(path, { Authorization: "Bearer " + key })).status, 403, path);
  }
  assert.equal((await relay.request(authorityPath)).status, 403);
  assert.equal((await relay.request(ingressPath)).status, 403);
  assert.equal((await relay.request(devicePath, { "Relay-Role": "authority" })).status, 503);
  assert.equal((await relay.request(ingressPath, { Authorization: "Bearer " + ingressKey })).status, 503);
  const authority = await relay.authority();
  const candidate = await relay.request(devicePath, { "Relay-Role": "authority", "Relay-Label": labelB });
  assert.equal(candidate.status, 101);
  const { webSocket } = candidate;
  webSocket.accept();
  const received = authority.read();
  webSocket.send(JSON.stringify(binding(labelA)));
  assert.deepEqual(JSON.parse(await received).binding, binding(labelA));
});

test("device admission requires source information before consulting the limiter", async () => {
  const env = {
    RELAY_MODE: "on", RELAY_ORIGIN: origin.replace("https:", "wss:"), RELAY_ZONE: zone,
    AUTHORITY_KEY: authorityKey, INGRESS_KEY: ingressKey,
    ADMISSIONS: { limit: () => assert.fail("limiter consulted without a source") },
    RELAY: { getByName: () => assert.fail("device without source reached the Durable Object") },
  };
  const response = await edge.fetch(new Request(origin + devicePath, { headers: { Upgrade: "websocket" } }), env);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("registration limits follow the source and the device independently", async () => {
  const counts = new Map();
  const env = {
    RELAY_MODE: "on", RELAY_ORIGIN: origin.replace("https:", "wss:"), RELAY_ZONE: zone,
    AUTHORITY_KEY: authorityKey, INGRESS_KEY: ingressKey,
    ADMISSIONS: {
      limit({ key }) {
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return { success: count <= deviceBurst };
      },
    },
    RELAY: { getByName: () => ({ fetch: () => new Response(null, { status: 204 }) }) },
  };
  const request = (source, label) => edge.fetch(new Request(origin + "/v1/device/" + label, {
    headers: { Upgrade: "websocket", "CF-Connecting-IP": source },
  }), env);
  for (let n = 1; n <= deviceBurst; n++) {
    assert.equal((await request("192.0.2." + n, labelA)).status, 204);
  }
  assert.equal((await request("198.51.100.1", labelA)).status, 429);
  assert.equal((await request("198.51.100.1", labelB)).status, 204);

  const shared = "198.51.100.2";
  for (let n = 1; n <= deviceBurst; n++) {
    const label = n.toString(16).padStart(32, "0");
    assert.equal((await request(shared, label)).status, 204);
  }
  const refused = await request(shared, labelB);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("Cache-Control"), "no-store");
  assert.equal((await request("198.51.100.3", labelB)).status, 204);
});

test("device admission honors the configured source rate limit", async (t) => {
  const relay = await startRelay(t);
  // Routes pass through edge admission before checking authority availability.
  const headers = { "CF-Connecting-IP": "192.0.2.99" };
  const admissions = await Promise.all(Array.from({ length: deviceBurst + 1 }, () => relay.request(devicePath, headers)));
  assert.equal(admissions.filter(({ status }) => status === 503).length, deviceBurst);
  assert.equal(admissions.filter(({ status }) => status === 429).length, 1);
});
