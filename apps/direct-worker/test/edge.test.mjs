import assert from "node:assert/strict";
import { test } from "node:test";
import { response } from "../src/edge.mjs";

test("Retry-After always adds positive jitter bounded by the remaining window and five seconds", (t) => {
  let sample = 0;
  t.mock.method(Math, "random", () => sample);
  const delay = (seconds) => Number(response("limited", 429, seconds).headers.get("Retry-After"));
  for (const seconds of [1, 2, 5, 60, 3600, 86400]) {
    sample = 0;
    assert.equal(delay(seconds), seconds + 1);
    sample = 1 - Number.EPSILON;
    assert.equal(delay(seconds), seconds + Math.min(seconds, 5));
  }
  assert.equal(response("invalid", 403).headers.has("Retry-After"), false);
});
