import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import workerd from "workerd";
import { packageService } from "../scripts/package.mjs";

export async function native(t, service, fixture, { extraBindings = [], vars = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "octoboard-worker-runtime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = await packageService(service, root);
  let config = readFileSync(join(output, "service.capnp"), "utf8");
  const original = JSON.parse(readFileSync(join(output, "wrangler.jsonc"), "utf8")).vars;
  for (const [name, value] of Object.entries(vars)) {
    assert.equal(typeof original[name], "string", name);
    const binding = "(name=" + JSON.stringify(name) + ", text=";
    config = config.replace(binding + JSON.stringify(original[name]), binding + JSON.stringify(value));
  }
  for (const name of extraBindings) {
    const field = JSON.stringify(name);
    config = config.replace("bindings=[", "bindings=[(name=" + field + ", fromEnvironment=" + field + "), ");
  }
  // Retain the packaged service and binding graph. Inject the test handler and remove network access.
  const testConfig = config
    .replace("modules=[", 'modules=[(name="native-check.mjs", esModule=embed "native-check.mjs"), ')
    .replace('(name="storage", disk=(writable=true))', '(name="storage", disk=(writable=true)), (name="internet", network=(allow=[]))')
    .replace(/,\n[ \t]*sockets=[\s\S]+/, "\n);\n");
  assert.doesNotMatch(testConfig, /\bsockets=/);
  copyFileSync(new URL(fixture, import.meta.url), join(output, "native-check.mjs"));
  writeFileSync(join(output, "test.capnp"), testConfig);
  const storage = join(root, "storage");
  mkdirSync(storage);
  return (bindings) => {
    const result = spawnSync(workerd.default, ["test", "--directory-path=storage=" + storage, "test.capnp"], {
      cwd: output,
      env: bindings,
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, [result.stdout, result.stderr].join("\n"));
    assert.match(result.stderr + result.stdout, /\[ PASS \] app\b/);
  };
}
