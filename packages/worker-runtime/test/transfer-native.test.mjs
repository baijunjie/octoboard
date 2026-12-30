import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import workerd from "workerd";

const config = String.raw`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name="transfer", worker=(
      compatibilityDate="2026-09-21",
      modules=[(name="transfer.mjs", esModule=embed "transfer.mjs")],
      durableObjectStorage=(localDisk="state"),
      durableObjectNamespaces=[
        (className="CloudReplica", uniqueKey="transfer-test-cloud", enableSql=true),
        (className="VpsReplica", uniqueKey="transfer-test-vps", enableSql=true)
      ],
      bindings=[
        (name="CLOUD", durableObjectNamespace="CloudReplica"),
        (name="VPS", durableObjectNamespace="VpsReplica"),
        (name="TRANSFER_PHASE", fromEnvironment="TRANSFER_PHASE")
      ]
    )),
    (name="state", disk=(writable=true)),
    (name="internet", network=(allow=[]))
  ]
);
`;

async function checkTransfer(t, phases) {
  const directory = mkdtempSync(join(tmpdir(), "octoboard-transfer-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  await build({
    entryPoints: [fileURLToPath(new URL("./transfer-workerd.mjs", import.meta.url))],
    outfile: join(directory, "transfer.mjs"),
    bundle: true,
    format: "esm",
    external: ["cloudflare:workers"],
  });
  writeFileSync(join(directory, "test.capnp"), config);
  const state = join(directory, "state");
  mkdirSync(state);

  for (const phase of phases) {
    const result = spawnSync(workerd.default, ["test", "--directory-path=state=" + state, "test.capnp"], {
      cwd: directory,
      env: { TRANSFER_PHASE: phase },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, [phase, result.stdout, result.stderr].join("\n"));
    assert.match(result.stderr + result.stdout, /\[ PASS \] transfer\b/);
  }
}

test("SQLite replicas retain authority through a restart between stage and cutover", async (t) => {
  await checkTransfer(t, ["prepare", "cutover"]);
});

test("SQLite rejects inconsistent authenticated ledger contents with matching coverage", async (t) => {
  await checkTransfer(t, ["inconsistent"]);
});
