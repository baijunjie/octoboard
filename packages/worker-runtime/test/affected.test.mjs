import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { affected, changedMetadata } from "../scripts/affected.mjs";

const all = "direct,push,relay,ingress";
const workers = ["direct", "push", "relay"];

test("Coolify selects only the services consuming the changed files", () => {
  const cases = [
    [["apps/direct-worker/src/wire.mjs"], ["direct"]],
    [["apps/push-worker/deployment/vps.json"], ["push"]],
    [["apps/mcp-relay/wrangler.jsonc"], ["relay"]],
    [["apps/mcp-relay/ingress/Dockerfile"], ["ingress"]],
    [["apps/mcp-relay/src/protocol.mjs"], ["ingress", "relay"]],
    [["packages/worker-runtime/src/peer.mjs"], workers],
    [["packages/worker-runtime/transfer/service.mjs"], workers],
    [["packages/worker-runtime/scripts/linux.mjs"], workers],
    [["packages/worker-runtime/coolify/push.yaml"], ["push"]],
    [[
      "apps/mcp-relay/README.md",
      "apps/mcp-relay/ingress/hello.test.mjs",
      "apps/direct-worker/test/limits.test.mjs",
      "packages/worker-runtime/test/affected.test.mjs",
      "packages/ui/src/main.tsx",
    ], []],
    [[], []],
  ];
  for (const [paths, targets] of cases) assert.deepEqual(affected(paths, all).sort(), targets, paths.join(", "));
});

test("both sides of a moved file count while disabled services stay out of the rollout", () => {
  const renamed = ["apps/direct-worker/src/shared.mjs", "apps/push-worker/src/shared.mjs"];
  assert.deepEqual(affected(renamed, all).sort(), ["direct", "push"]);
  assert.deepEqual(affected(renamed, "push,ingress"), ["push"]);
});

test("a misspelled target cannot queue even an otherwise selected service", () => {
  assert.throws(() => affected(["apps/mcp-relay/src/index.mjs"], "relay,relayy"), /Unknown Coolify target: relayy/);
});

const lockfile = parse(readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8"));

function withNewIntegrity(importer, group, name) {
  const edited = structuredClone(lockfile);
  const { version } = edited.importers[importer][group][name];
  edited.packages[name + "@" + version.split("(")[0]].resolution.integrity = "sha512-disposable-build-input";
  return edited;
}

test("lockfile edits follow the dependencies used to build each service", () => {
  const cases = [
    [withNewIntegrity("apps/mcp-relay", "dependencies", "ws"), ["ingress"]],
    [withNewIntegrity("apps/direct-worker", "dependencies", "@noble/curves"), ["direct"]],
    [withNewIntegrity("packages/worker-runtime", "devDependencies", "esbuild"), workers],
    [withNewIntegrity("apps/mcp-relay", "devDependencies", "miniflare"), []],
    [withNewIntegrity("packages/ui", "dependencies", "react"), []],
  ];
  for (const [edited, targets] of cases) {
    assert.deepEqual(affected(["pnpm-lock.yaml"], all, lockfile, edited).sort(), targets);
  }
});

test("lockfile edits include changes to a transitive native build dependency", () => {
  const edited = structuredClone(lockfile);
  const { version } = edited.importers["packages/worker-runtime"].devDependencies.esbuild;
  const platform = "@esbuild/linux-x64";
  const platformVersion = edited.snapshots["esbuild@" + version].optionalDependencies[platform];
  edited.packages[platform + "@" + platformVersion].resolution.integrity = "sha512-disposable-build-input";
  assert.deepEqual(affected(["pnpm-lock.yaml"], all, lockfile, edited).sort(), workers);
});

test("shared metadata selects deploys for toolchain and workspace build changes", () => {
  const root = { packageManager: "pnpm@10.33.0", scripts: { lint: "eslint ." } };
  const workspace = { packages: ["apps/*", "packages/*"] };
  const cases = [
    ["package.json", root, { ...root, scripts: { lint: "eslint --cache ." } }, false],
    ["package.json", root, { ...root, packageManager: "pnpm@11.0.0" }, true],
    ["pnpm-workspace.yaml", workspace, { ...workspace, packages: ["apps/*", "packages/*", "tools/*"] }, true],
    ["pnpm-workspace.yaml", workspace, { ...workspace, overrides: { "website-only": "1.2.3" } }, false],
  ];
  for (const [path, before, after, changed] of cases) {
    assert.equal(changedMetadata(path, JSON.stringify(before), JSON.stringify(after)), changed, path);
  }
});

test("service manifests skip test dependencies and recognize deployed dependencies", () => {
  const relay = {
    dependencies: { ws: "8.23.3" },
    devDependencies: { miniflare: "4.0.0" },
  };
  const runtime = { devDependencies: { esbuild: "0.28.1" } };
  const cases = [
    ["apps/mcp-relay/package.json", relay, { ...relay, devDependencies: { miniflare: "5.0.0" } }, false],
    ["apps/mcp-relay/package.json", relay, { ...relay, dependencies: { ws: "8.23.4" } }, true],
    ["packages/worker-runtime/package.json", runtime, { devDependencies: { esbuild: "0.28.2" } }, true],
  ];
  for (const [path, before, after, changed] of cases) {
    assert.equal(changedMetadata(path, JSON.stringify(before), JSON.stringify(after)), changed, path);
  }
});
