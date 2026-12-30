import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { argv, env } from "node:process";
import { parse } from "yaml";

const runtime = "packages/worker-runtime";
const mcp = "apps/mcp-relay";
const workers = { direct: "apps/direct-worker", push: "apps/push-worker", relay: mcp };
const targets = [...Object.keys(workers), "ingress"];

export function changedMetadata(path, previous, current) {
  function inputs(text) {
    if (path.endsWith("package.json")) {
      const { packageManager, engines, type, dependencies, optionalDependencies, devDependencies } = JSON.parse(text);
      if (path === "package.json") return { packageManager, engines };
      return { type, dependencies, optionalDependencies, tools: path === runtime + "/package.json" ? devDependencies : undefined };
    }
    const settings = parse(text);
    // Resolution changes also update the lockfile, which records the packages each target uses.
    delete settings.overrides;
    delete settings.patchedDependencies;
    return settings;
  }
  return !isDeepStrictEqual(inputs(previous), inputs(current));
}

function matches(target, path) {
  if (/\.(?:md|test\.mjs)$/.test(path)) return false;
  if (path === "pnpm-workspace.yaml" || path === "package.json" || path === runtime + "/coolify/" + target + ".yaml") return true;
  if (target === "ingress") return path === mcp + "/package.json" || path.startsWith(mcp + "/ingress/") || path === mcp + "/src/protocol.mjs";
  const app = workers[target];
  return path === runtime + "/package.json" || (target === "direct" && path === app + "/package.json")
    || path.startsWith(app + "/src/") || path === app + "/wrangler.jsonc" || path === app + "/deployment/vps.json"
    || path.startsWith(runtime + "/src/") || path.startsWith(runtime + "/transfer/")
    || ["/Dockerfile", "/Dockerfile.dockerignore", "/scripts/package.mjs", "/scripts/linux.mjs", "/scripts/config.mjs"]
      .some((file) => path === runtime + file);
}

// A workspace lockfile also records unrelated desktop, website and test-only upgrades.
// Follow the production imports and the portable build tools through pnpm v9 snapshots.
function dependencies(lock, target) {
  if (lock.lockfileVersion !== "9.0") throw new Error("Unsupported pnpm lockfile");
  const result = new Map();
  const visit = (name, version) => {
    const id = name + "@" + version;
    if (result.has(id)) return;
    const snapshot = lock.snapshots[id];
    const pkg = lock.packages[id.split("(")[0]];
    if (!snapshot || !pkg) throw new Error("Cannot resolve deployment dependency " + id);
    result.set(id, { pkg, snapshot });
    for (const group of [snapshot.dependencies, snapshot.optionalDependencies]) {
      for (const [child, ref] of Object.entries(group ?? {})) visit(child, ref);
    }
  };
  const add = (deps) => {
    for (const [name, { version }] of Object.entries(deps ?? {})) visit(name, version);
  };
  if (target === "ingress") {
    add(lock.importers[mcp]?.dependencies);
    add(lock.importers[mcp]?.optionalDependencies);
  } else {
    const tools = lock.importers[runtime];
    add(tools?.dependencies);
    add(tools?.optionalDependencies);
    add(tools?.devDependencies);
    if (target !== "relay") {
      add(lock.importers[workers[target]]?.dependencies);
      add(lock.importers[workers[target]]?.optionalDependencies);
    }
  }
  return result;
}

export function affected(paths, enabled, previous, current) {
  const active = new Set(enabled.split(",").map((value) => value.trim()));
  for (const target of active) if (!targets.includes(target)) throw new Error("Unknown Coolify target: " + target);
  return targets.filter((target) => active.has(target) && (paths.some((path) => matches(target, path))
    || (paths.includes("pnpm-lock.yaml") && !isDeepStrictEqual(dependencies(previous, target), dependencies(current, target)))));
}

if (import.meta.main) {
  const [, , changed, baseline] = argv;
  const versions = (file) => [join(baseline, file), file].map((path) => readFileSync(path, "utf8"));
  const paths = readFileSync(changed, "utf8").split("\0").filter((path) => {
    if (path === "pnpm-workspace.yaml" || path === "package.json" || [runtime, workers.direct, mcp].some((dir) => path === dir + "/package.json")) {
      try {
        return changedMetadata(path, ...versions(path));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return true;
      }
    }
    return Boolean(path);
  });
  const locks = paths.includes("pnpm-lock.yaml") ? versions("pnpm-lock.yaml").map((text) => parse(text)) : [];
  console.log(JSON.stringify(affected(paths, env.COOLIFY_TARGETS, ...locks)));
}
