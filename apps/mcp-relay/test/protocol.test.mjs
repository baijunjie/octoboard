import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CHUNK, CLOSE, CREDIT, DATA, HEADER, MAX_CONTROL, MAX_STREAMS, OPEN, WINDOW, frame, origin, parse, route, zone } from "../src/protocol.mjs";
import { labelA } from "./relayTestSupport.mjs";

// packages/mcp-device/testdata/relay_cases.json is also exercised by the Rust relay and tunnel tests.
const cases = JSON.parse(readFileSync(new URL("../../../packages/mcp-device/testdata/relay_cases.json", import.meta.url), "utf8"));
const types = { OPEN, DATA, CREDIT, CLOSE };

test("the relay protocol matches the device limits, frames and origin rules", () => {
  assert.deepEqual({ chunk: CHUNK, header: HEADER, maxControl: MAX_CONTROL, maxStreams: MAX_STREAMS, window: WINDOW }, cases.limits);
  for (const { type, id, payload, wire } of cases.frames) {
    const tag = types[type];
    const bytes = Uint8Array.from(payload);
    assert.deepEqual(frame(tag, id, bytes), Uint8Array.from(wire), type);
    assert.deepEqual(parse(Uint8Array.from(wire)), { type: tag, id, payload: bytes }, type);
  }
  for (const { value, valid } of cases.origins) assert.equal(origin(value), valid, value);
});

test("a full frame preserves the entire binary payload", () => {
  const max = new Uint8Array(CHUNK).fill(101);
  assert.deepEqual(parse(frame(DATA, labelA, max)).payload, max);
});

test("frame parser refuses invalid lengths, tags and identifiers", () => {
  for (const malformed of [
    new Uint8Array(),
    new Uint8Array(HEADER - 1),
    frame(OPEN, labelA, Uint8Array.of(10)),
    frame(DATA, labelA),
    frame(DATA, labelA, new Uint8Array(CHUNK + 1)),
    frame(CLOSE, labelA.toUpperCase()),
    frame(CLOSE, labelA.slice(1)),
    frame(0, labelA),
    frame(255, labelA),
  ]) {
    assert.equal(parse(malformed), undefined);
  }
});

test("a DNS route occupies one label in its configured zone", () => {
  for (const { value, valid } of cases.zones) assert.equal(zone(value), valid, value);
  assert.ok(route(labelA + ".secure.mcp.test", "secure.mcp.test"));
  assert.equal(route(labelA + ".secure.mcp.test.extra", "secure.mcp.test"), false);
  assert.equal(route("more." + labelA + ".secure.mcp.test", "secure.mcp.test"), false);
});
