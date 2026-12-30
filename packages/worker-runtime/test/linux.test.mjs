import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { linuxBinary } from "../scripts/linux.mjs";

const { devDependencies: { workerd } } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

for (const [arch, platform] of [["amd64", "64"], ["arm64", "arm64"]]) {
  test("the pinned Linux artifact for " + arch + " is verified before extraction", async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "octoboard-worker-download-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response("incorrect bytes"));
    await assert.rejects(linuxBinary(arch, directory), /integrity mismatch/i);
    const artifact = "workerd-linux-" + platform;
    assert.equal(fetch.mock.callCount(), 1);
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, "https://registry.npmjs.org/@cloudflare/" + artifact + "/-/" + artifact + "-" + workerd + ".tgz");
    assert.equal(options.redirect, "error");
    assert.deepEqual(readdirSync(directory), []);
  });
}

test("an unsupported Linux architecture cannot select a download", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unsupported architecture reached the network"));
  await assert.rejects(linuxBinary("riscv64"), /select arm64 or amd64/i);
  assert.equal(fetch.mock.callCount(), 0);
});
