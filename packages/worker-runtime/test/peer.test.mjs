import assert from "node:assert/strict";
import { test } from "node:test";
import { fromSocket } from "../src/peer.mjs";

function request(ip, init = {}) {
  const input = new Request("https://service.example.test/v1", init);
  if (ip !== undefined) Object.defineProperty(input, "cf", { value: { clientIp: ip } });
  return input;
}

test("the socket peer supplies a normalized address without a port", () => {
  for (const [peer, address] of [
    ["192.0.2.37:51001", "192.0.2.37"],
    ["[2001:DB8:0:0:0:0:0:37]:51001", "2001:db8::37"],
    ["[::ffff:192.0.2.37]:51002", "192.0.2.37"],
  ]) {
    const sanitized = fromSocket(request(peer, { headers: { "CF-Connecting-IP": "203.0.113.9" } }));
    assert.equal(sanitized?.headers.get("CF-Connecting-IP"), address, peer);
  }
});

test("forwarded headers cannot establish the peer without valid socket metadata", () => {
  for (const peer of [undefined, null, "unknown", "service.example.test:51001", "192.0.2.37", "192.0.2.37:65536", "192.0.2.37:0", "300.0.2.37:51001", "...:80", "192..:80", "192.0.2.37:51001, 203.0.113.1"]) {
    const sanitized = fromSocket(request(peer, {
      headers: { "CF-Connecting-IP": "203.0.113.9", "X-Forwarded-For": "203.0.113.9" },
    }));
    assert.equal(sanitized, null, String(peer));
  }
});

test("sanitizing a request preserves the service authority, method, authentication and content", async () => {
  const sourceHeaders = {
    "CF-Connecting-IPv6": "2001:db8::9",
    Forwarded: "for=203.0.113.9;proto=http",
    "True-Client-IP": "203.0.113.9",
    "X-Forwarded-For": "203.0.113.9",
    "X-Forwarded-Proto": "http",
    "X-Real-IP": "203.0.113.9",
  };
  const body = JSON.stringify({ action: "status" });
  const input = request("192.0.2.37:51001", {
    method: "POST", body, headers: { ...sourceHeaders, Authorization: "Bearer test-key", "Content-Type": "application/json" },
  });
  const sanitized = fromSocket(input);
  assert.equal(sanitized?.url, input.url);
  assert.equal(sanitized.method, "POST");
  assert.equal(sanitized.headers.get("Authorization"), "Bearer test-key");
  assert.equal(sanitized.headers.get("Content-Type"), "application/json");
  assert.equal(await sanitized.text(), body);
  for (const name of Object.keys(sourceHeaders)) assert.equal(sanitized.headers.get(name), null, name);
});

test("the transport boundary preserves WebSocket upgrades", () => {
  const input = request("192.0.2.37:51001", { headers: { Connection: "Upgrade", Upgrade: "websocket" } });
  const sanitized = fromSocket(input);
  assert.equal(sanitized?.headers.get("Connection"), "Upgrade");
  assert.equal(sanitized.headers.get("Upgrade"), "websocket");
});
