// Read-only checks for affected consumers; tests, builds and Rust lint acquire the machine-wide heavy slot.
import path from "node:path";
import { ALL_PACKAGES, RUST_PACKAGES } from "./scope.mjs";

const VERIFY_TESTS = { label: "verify tests", cmd: ["node", "--test", "scripts/**/*.test.mjs"] };
// The `node:test` files beside the JavaScript the daemon compiles in and an agent's CLI loads in its own process (an
// extension, a plugin), which no Rust test runs. They take about a second each and build nothing, so the step is light
// and a quick run keeps it.
export const DAEMON_NODE_TESTS_GLOB = "apps/daemon/src/**/*.test.mjs";
const DAEMON_NODE_TESTS = { label: "daemon node tests", cmd: ["node", "--test", DAEMON_NODE_TESTS_GLOB] };
const PUSH_TESTS = { label: "push tests", cmd: ["node", "--test", "apps/push-worker/test/*.test.mjs"] };
const PROVIDER_NEUTRAL_CHECK = { label: "provider-neutral core", cmd: ["node", "scripts/verify/provider-neutral.mjs"] };
const REGISTERED_WRITES_CHECK = { label: "registered writes", cmd: ["node", "scripts/verify/registered-writes.mjs"] };
const IDENTITY_CHECK = { label: "identity check", cmd: ["node", "scripts/sync-identity.mjs", "--check"] };
const pnpm = (label, args, extra = {}) => ({ label, cmd: ["pnpm", ...args], ...extra });
// The cache lives under `node_modules` like the root `pnpm lint`'s: a cache file in the repository
// root would be an untracked file, which `workingTree()` counts, so it would fail the run that wrote it.
// Each step keeps its own file, so steps linting different paths do not evict each other's entries.
const lint = (label, targets, ignore = []) => pnpm(label, ["exec", "eslint", "--cache", "--cache-strategy", "content", "--cache-location", `node_modules/.cache/eslint/verify-${label.replaceAll(" ", "-")}`, "--max-warnings", "0", "--no-warn-ignored", ...ignore.flatMap((pattern) => ["--ignore-pattern", pattern]), ...targets]);
const uiTestFiles = (files) => files.length === 0 ? [] : [
  ["pnpm", "--filter", "@octoboard/ui", "test", ...files.map((file) => path.relative("packages/ui", file))],
];

const checkPackage = (service) => ({ label: service + " portable package", cmd: ["node", "packages/worker-runtime/scripts/package.mjs", service, "--check"] });
const DIRECT_WORKER_STEPS = [
  checkPackage("direct"),
  lint("direct worker lint", ["apps/direct-worker"]),
  pnpm("direct worker tests", ["--filter", "@octoboard/direct-worker", "test"]),
];

const DIRECT_CONTRACT_STEPS = [
  pnpm("direct contract dependencies", ["--filter", "@octoboard/direct-contracts", "check:install"]),
  lint("direct contract lint", ["contracts/direct"]),
  pnpm("direct contract tests", ["--filter", "@octoboard/direct-contracts", "test"]),
];

// Light steps come first, heavy ones last, so a cheap failure does not wait for a long suite.
const lightFirst = (steps) => [...steps.filter((step) => !step.heavy), ...steps.filter((step) => step.heavy)];
// The Rust crates are checked together: the test and clippy scripts cover the workspace.
const RUST_STEPS = [
  { label: "rustfmt check", cmd: ["cargo", "fmt", "--all", "--", "--check"] },
  pnpm("rust clippy", ["clippy:rust"], { heavy: true }),
  pnpm("rust tests", ["test:rust"], { heavy: true }),
];

// The `cargo xwin` cross-check of the workspace for Windows. It runs only in the local release plan, as its own
// group: the hosted `native` group's macOS runner has no cargo-xwin, and `quality.yml` checks Windows natively.
const WINDOWS_STEP = pnpm("windows cross-check", ["check:windows"], { heavy: true });
export const RELEASE_GROUPS = ["frontend", "native", "windows"];

export function checkSteps(scope) {
  if (scope.mode === "release") {
    const frontend = [
      ...DIRECT_CONTRACT_STEPS,
      lint("application lint", ["packages/ui", "packages/direct/scripts", "apps/desktop/scripts", "scripts/lib/env.mjs", "scripts/lib/git.mjs", "scripts/lib/windows-toolchain.mjs", "scripts/verify/environment.mjs"], ["**/src/gallery/**", "**/src/fixtures/**", "**/src/website-preview/**", "**/scripts/gallery*", "**/scripts/wkbench/**"]),
      pnpm("application type check", ["--filter", "@octoboard/ui", "typecheck:app"]),
      pnpm("application UI tests", ["--filter", "@octoboard/ui", "test:app"], { heavy: true }),
    ];
    const native = [
      pnpm("desktop script tests", ["--filter", "@octoboard/desktop", "test"]),
      DAEMON_NODE_TESTS,
      ...RUST_STEPS,
    ];
    if (scope.group && !RELEASE_GROUPS.includes(scope.group)) throw new Error(`Unknown release check group: ${scope.group}`);
    const groups = { frontend, native, windows: [WINDOWS_STEP] };
    return lightFirst([IDENTITY_CHECK, PROVIDER_NEUTRAL_CHECK, REGISTERED_WRITES_CHECK, ...(scope.group ? groups[scope.group] : Object.values(groups).flat())]);
  }
  const packages = scope.mode === "full" ? ALL_PACKAGES : scope.packages;
  const steps = scope.mode === "unread" ? [] : [IDENTITY_CHECK, PROVIDER_NEUTRAL_CHECK, REGISTERED_WRITES_CHECK];
  if (packages.includes("verify")) steps.push(lint("verify lint", ["scripts", "eslint.config.mjs"]), VERIFY_TESTS);
  if (packages.includes("ui")) steps.push(
    lint("ui lint", ["packages/ui"]),
    pnpm("ui type check", ["--filter", "@octoboard/ui", "typecheck"]),
    pnpm("ui tests", ["--filter", "@octoboard/ui", "test"], { heavy: true, rerun: uiTestFiles }),
  );
  if (packages.includes("web")) steps.push(
    lint("web lint", ["apps/web"]),
    pnpm("web type check", ["--filter", "@octoboard/web", "typecheck"]),
    pnpm("web locales", ["--filter", "@octoboard/web", "check:locales"]),
    // The SEO test reads generated output, so building the website is part of its verification.
    pnpm("web build", ["--filter", "@octoboard/web", "build"], { heavy: true }),
    pnpm("web tests", ["--filter", "@octoboard/web", "test"], { heavy: true }),
  );
  if (packages.includes("docs")) steps.push(
    lint("docs lint", ["apps/docs"]),
    pnpm("docs type check", ["--filter", "@octoboard/docs", "typecheck"]),
    pnpm("docs build", ["--filter", "@octoboard/docs", "build"], { heavy: true }),
    // One test reads the generated output, so the build precedes the tests.
    pnpm("docs tests", ["--filter", "@octoboard/docs", "test"], { heavy: true }),
  );
  if (packages.includes("desktop")) steps.push(
    lint("desktop lint", ["apps/desktop/scripts"]),
    pnpm("desktop script tests", ["--filter", "@octoboard/desktop", "test"]),
  );
  // Every daemon change runs them, not only one to the scripts and their tests: the step costs seconds, and a narrower
  // rule would have to name each directory a provider keeps such a script in.
  if (packages.includes("daemon")) steps.push(DAEMON_NODE_TESTS);
  if (packages.includes("direct")) steps.push(lint("direct lint", ["packages/direct/scripts"]));
  if (RUST_PACKAGES.some((name) => packages.includes(name))) steps.push(...RUST_STEPS);
  // The app's tests build it and run on a simulator; the script fails, naming what to install, without Xcode.
  if (packages.includes("ios")) steps.push(
    lint("ios lint", ["apps/ios"]),
    pnpm("ios script tests", ["--filter", "@octoboard/ios", "test:scripts"]),
    pnpm("ios swift lint", ["--filter", "@octoboard/ios", "lint:swift"]),
    pnpm("ios tests", ["--filter", "@octoboard/ios", "test"], { heavy: true }),
  );
  if (packages.includes("worker-runtime")) steps.push(
    lint("worker runtime lint", ["packages/worker-runtime"]),
    pnpm("worker runtime tests", ["--filter", "@octoboard/worker-runtime", "test"]),
  );
  if (packages.includes("mcp-relay")) steps.push(
    lint("MCP relay lint", ["apps/mcp-relay"]),
    pnpm("MCP relay tests", ["--filter", "@octoboard/mcp-relay", "test"]),
    checkPackage("relay"),
  );
  if (packages.includes("push")) steps.push(lint("push lint", ["apps/push-worker"]), PUSH_TESTS, checkPackage("push"));
  if (packages.includes("direct-contracts")) steps.push(...DIRECT_CONTRACT_STEPS);
  if (packages.includes("direct-worker")) steps.push(...DIRECT_WORKER_STEPS);
  if (scope.builds?.includes("ui")) steps.push(pnpm("ui build", ["--filter", "@octoboard/ui", "build"], { heavy: true }));
  return lightFirst(steps);
}
