import { test } from "node:test";
import { native } from "./native.mjs";

test("workerd enforces the socket peer quota after restart and releases it at expiry", async (t) => {
  const run = await native(t, "fixture", "./workerd.mjs", { extraBindings: ["CHECK_PHASE"] });

  for (const phase of ["first", "restart", "expired"]) {
    run({ PROBE_MODE: "on", PROBE_KEY: "temporary-test-key", CHECK_PHASE: phase });
  }
});
