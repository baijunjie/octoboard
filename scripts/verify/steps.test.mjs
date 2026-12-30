import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planScope } from "./scope.mjs";
import { checkSteps, DAEMON_NODE_TESTS_GLOB } from "./steps.mjs";

const steps = (files) => checkSteps(planScope(files));
const labels = (files) => steps(files).map((step) => step.label);

test("affected consumers are combined without unrelated checks, light steps first", () => {
  assert.deepEqual(labels(["scripts/verify/lock.mjs"]), ["identity check", "provider-neutral core", "registered writes", "verify lint", "verify tests", "ui lint", "ui type check", "docs lint", "docs type check", "ui tests", "docs build", "docs tests"]);
  const combined = labels(["packages/ui/src/App.tsx", "apps/desktop/scripts/bundle.mjs"]);
  assert.ok(combined.includes("ui tests"));
  assert.ok(combined.includes("desktop script tests"));
  assert.ok(!combined.includes("rust tests"));
  assert.ok(!combined.includes("web type check"));
});

test("any Rust change runs the combined Rust checks, since the tests always cover the workspace", () => {
  const pair = [["cargo", "fmt", "--all", "--", "--check"], ["pnpm", "clippy:rust"], ["pnpm", "test:rust"]];
  for (const file of ["apps/daemon/src/main.rs", "apps/desktop/src-tauri/src/lib.rs", "packages/direct/src/lib.rs", "packages/mcp-device/src/lib.rs", "apps/mcp-authority/src/store.rs", "Cargo.lock"]) {
    assert.deepEqual(steps([file]).filter((step) => /rust/.test(step.label)).map((step) => step.cmd), pair, file);
  }
  assert.deepEqual(labels(["packages/ui/src/App.tsx"]).filter((label) => /rust/.test(label)), []);
});

test("a daemon or device dependency change runs the node tests beside the daemon's scripts as a light step, and a change elsewhere does not", () => {
  for (const file of ["apps/daemon/src/adapter/pi/extension.js", "apps/daemon/src/adapter/opencode/plugin.test.mjs", "apps/daemon/src/main.rs", "packages/mcp-device/src/key.rs"]) {
    const step = steps([file]).find((item) => item.label === "daemon node tests");
    assert.deepEqual(step?.cmd, ["node", "--test", DAEMON_NODE_TESTS_GLOB], file);
    assert.ok(!step.heavy, file);
  }
  for (const file of ["apps/mcp-authority/src/store.rs", "packages/ui/src/App.tsx", "apps/desktop/src-tauri/src/lib.rs", "scripts/verify/steps.mjs", "apps/daemon/README.md"]) {
    assert.ok(!labels([file]).includes("daemon node tests"), file);
  }
});

// The step's pattern is what runs these files: a `node:test` file of the daemon that it does not match is run by nothing.
test("the daemon's node tests step matches every node test file the daemon tracks, and there is one", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "apps/daemon"], { cwd: root, encoding: "utf8" }).split("\0").filter((file) => /\.test\.[cm]?js$/.test(file));
  assert.ok(tracked.length > 0, "the daemon tracks no node test; the step and this test are stale");
  assert.equal(DAEMON_NODE_TESTS_GLOB, "apps/daemon/src/**/*.test.mjs");
  for (const file of tracked) assert.match(file, /^apps\/daemon\/src\/(?:.+\/)?[^/]+\.test\.mjs$/, `${file} is not matched by ${DAEMON_NODE_TESTS_GLOB}`);
});

test("an iOS change checks only the app, and a change to the UI's catalogs selects the app's checks", () => {
  const ios = steps(["apps/ios/App/OctoboardApp.swift"]);
  assert.deepEqual(ios.map((step) => step.label), ["identity check", "provider-neutral core", "registered writes", "ios lint", "ios script tests", "ios swift lint", "ios tests"]);
  assert.deepEqual(ios.at(-1).cmd, ["pnpm", "--filter", "@octoboard/ios", "test"]);
  assert.ok(ios.at(-1).heavy && !ios.slice(0, -1).some((step) => step.heavy));
  assert.deepEqual(labels(["apps/ios/README.md"]), []);
  for (const file of ["packages/ui/src/i18n/messages/de.ts", "packages/ui/src/providers/codex.ts"]) assert.ok(labels([file]).includes("ios tests"), file);
  assert.ok(!labels(["packages/ui/src/App.tsx"]).includes("ios tests"));
});

test("Direct checks its scripts, iOS and the Rust workspace when the transport or its packaging inputs change", () => {
  const direct = steps(["packages/direct/src/path.rs"]).slice(3);
  assert.deepEqual(direct.map((step) => step.label), ["direct lint", "rustfmt check", "ios lint", "ios script tests", "ios swift lint", "rust clippy", "rust tests", "ios tests"]);
  assert.equal(direct[0].cmd.at(-1), "packages/direct/scripts");
  for (const file of ["packages/direct/scripts/build.mjs", "packages/ui/scripts/generate-licenses.mjs", "apps/ios/project.yml"]) {
    const selected = labels([file]);
    assert.ok(selected.includes("direct lint") && selected.includes("rust tests") && selected.includes("ios tests"), file);
  }
  assert.ok(checkSteps({ mode: "release" }).find((step) => step.label === "application lint").cmd.includes("packages/direct/scripts"));
});

test("Direct contracts use the workspace install and run independently of unrelated clients", () => {
  const direct = steps(["contracts/direct/v1/vectors.test.mjs"]).slice(3);
  assert.deepEqual(direct.map((step) => step.label), ["direct contract dependencies", "direct contract lint", "direct contract tests"]);
  assert.deepEqual(direct[0].cmd, ["pnpm", "--filter", "@octoboard/direct-contracts", "check:install"]);
  assert.equal(direct[1].cmd.at(-1), "contracts/direct");
  assert.deepEqual(direct[2].cmd, ["pnpm", "--filter", "@octoboard/direct-contracts", "test"]);
  assert.ok(labels(["contracts/direct/v1/management.json"]).includes("rust tests"));
  assert.ok(labels(["contracts/protocol/control-output.schema.json"]).includes("direct contract tests"));
});

test("portable packages are checked independently and share checks for the runtime", () => {
  const folders = { direct: "direct-worker", push: "push-worker", relay: "mcp-relay" };
  for (const [service, folder] of Object.entries(folders)) {
    const selected = steps(["apps/" + folder + "/deployment/vps.json"]);
    const check = selected.find((step) => step.label === service + " portable package");
    assert.deepEqual(check?.cmd, ["node", "packages/worker-runtime/scripts/package.mjs", service, "--check"]);
    assert.deepEqual(selected.filter((step) => step.label.endsWith("portable package")), [check]);
    assert.ok(selected.some((step) => step.label === "worker runtime tests"));
  }
  const shared = labels(["packages/worker-runtime/src/entry.mjs"]);
  for (const check of ["worker runtime lint", "worker runtime tests", "direct portable package", "push portable package", "relay portable package"]) {
    assert.ok(shared.includes(check), check);
  }
  assert.ok(!shared.includes("application UI tests"));
});

test("MCP relay changes select its lint and tests and omit unrelated clients", () => {
  for (const file of ["apps/mcp-relay/ingress/server.mjs", "apps/mcp-relay/src/index.mjs", "apps/mcp-relay/test/index.test.mjs"]) {
    const checks = steps([file]);
    assert.deepEqual(checks.map((step) => step.label), [
      "identity check", "provider-neutral core", "registered writes", "worker runtime lint", "worker runtime tests",
      "MCP relay lint", "MCP relay tests", "relay portable package",
    ], file);
    assert.equal(checks.find((item) => item.label === "MCP relay lint").cmd.at(-1), "apps/mcp-relay");
    assert.deepEqual(checks.find((item) => item.label === "MCP relay tests").cmd, ["pnpm", "--filter", "@octoboard/mcp-relay", "test"]);
  }
});

test("web builds precede output tests", () => {
  const web = labels(["apps/web/app/app.vue"]);
  assert.ok(web.indexOf("web build") < web.indexOf("web tests"));
});

test("a docs change checks only the docs: lint of the package, its type check, its build, then its tests as heavy steps", () => {
  const docs = steps(["apps/docs/astro.config.ts"]);
  assert.deepEqual(docs.map((step) => step.label), ["identity check", "provider-neutral core", "registered writes", "docs lint", "docs type check", "docs build", "docs tests"]);
  const [, , , lintStep, typecheck, build, tests] = docs;
  assert.ok(lintStep.cmd.includes("eslint") && lintStep.cmd.at(-1) === "apps/docs");
  assert.deepEqual(typecheck.cmd, ["pnpm", "--filter", "@octoboard/docs", "typecheck"]);
  assert.deepEqual(build.cmd, ["pnpm", "--filter", "@octoboard/docs", "build"]);
  assert.deepEqual(tests.cmd, ["pnpm", "--filter", "@octoboard/docs", "test"]);
  assert.ok(build.heavy && tests.heavy && !typecheck.heavy && !lintStep.heavy);
  assert.deepEqual(labels(["apps/docs/README.md"]), []);
});

test("a docs build precedes the docs tests, which read its output", () => {
  const docs = labels(["apps/docs/astro.config.ts"]);
  assert.ok(docs.indexOf("docs build") < docs.indexOf("docs tests"));
});

test("a docs page also checks the website, whose SEO test reads the docs' content directory", () => {
  const selected = labels(["apps/docs/src/content/docs/index.md"]);
  for (const label of ["docs lint", "docs build", "docs tests", "web lint", "web build", "web tests"]) assert.ok(selected.includes(label), label);
});

test("a change to the language list the docs build their locales from checks the docs as well as the UI", () => {
  for (const file of ["packages/ui/src/i18n/languages.ts", "packages/ui/package.json"]) {
    const selected = labels([file]);
    for (const label of ["ui tests", "docs lint", "docs type check", "docs build"]) assert.ok(selected.includes(label), `${file}: ${label}`);
  }
  assert.ok(!labels(["apps/web/app/app.vue"]).includes("docs build"));
});

test("--full lists every consumer's steps, light steps before heavy ones", () => {
  const full = checkSteps({ mode: "full" });
  assert.deepEqual(full.map((step) => step.label), [
    "identity check", "provider-neutral core", "registered writes", "verify lint", "verify tests", "ui lint", "ui type check", "web lint", "web type check", "web locales", "docs lint",
    "docs type check", "desktop lint", "desktop script tests", "daemon node tests", "direct lint", "rustfmt check", "ios lint", "ios script tests", "ios swift lint", "worker runtime lint", "worker runtime tests", "MCP relay lint", "MCP relay tests", "relay portable package", "push lint", "push tests", "push portable package",
    "direct contract dependencies", "direct contract lint", "direct contract tests", "direct portable package", "direct worker lint", "direct worker tests", "ui tests", "web build",
    "web tests", "docs build", "docs tests", "rust clippy", "rust tests", "ios tests",
  ]);
  const firstHeavy = full.findIndex((step) => step.heavy);
  assert.ok(full.slice(firstHeavy).every((step) => step.heavy));
});

test("every lint step writes its cache outside the working tree, which verify requires to stay clean", () => {
  const plans = [checkSteps({ mode: "full" }), checkSteps({ mode: "release" })].flat().filter((step) => step.cmd.includes("eslint"));
  assert.ok(plans.length > 0);
  for (const step of plans) {
    const at = step.cmd.indexOf("--cache-location");
    assert.ok(step.cmd.includes("--cache") && at > 0, step.label);
    assert.match(step.cmd[at + 1], /^node_modules\//, step.label);
  }
});

test("UI reruns remain narrowed and release checks exclude website and gallery suites", () => {
  const ui = steps(["packages/ui/src/App.tsx"]).find((step) => step.label === "ui tests");
  assert.deepEqual(ui.rerun(["packages/ui/src/a/X.test.tsx"]), [["pnpm", "--filter", "@octoboard/ui", "test", "src/a/X.test.tsx"]]);
  const release = checkSteps({ mode: "release" });
  assert.deepEqual(release.map((step) => step.label), ["identity check", "provider-neutral core", "registered writes", "direct contract dependencies", "direct contract lint", "direct contract tests", "application lint", "application type check", "desktop script tests", "daemon node tests", "rustfmt check", "application UI tests", "rust clippy", "rust tests", "windows cross-check"]);
  assert.ok(release.find((step) => step.label === "application lint").cmd.includes("**/src/gallery/**"));
  assert.ok(release.find((step) => step.label === "application lint").cmd.includes("**/src/fixtures/**"));
  assert.ok(release.find((step) => step.label === "application type check").cmd.includes("typecheck:app"));
  assert.ok(release.find((step) => step.label === "application UI tests").cmd.includes("test:app"));
  assert.ok(release.slice(release.findIndex((step) => step.label === "application UI tests")).every((step) => step.heavy));
});

test("the UI build runs only for the scope that names it", () => {
  assert.ok(labels(["packages/ui/vite.config.ts"]).includes("ui build"));
  assert.ok(!labels(["packages/ui/src/App.tsx"]).includes("ui build"));
});

test("release groups together run every release check with identical commands and no macOS tests moved to Linux", () => {
  const all = checkSteps({ mode: "release" });
  const frontend = checkSteps({ mode: "release", group: "frontend" });
  const native = checkSteps({ mode: "release", group: "native" });
  const windows = checkSteps({ mode: "release", group: "windows" });
  const commands = (items) => [...new Set(items.map((step) => JSON.stringify(step.cmd)))].sort();
  assert.deepEqual(commands([...frontend, ...native, ...windows]), commands(all));
  assert.deepEqual(frontend.map((step) => step.label), ["identity check", "provider-neutral core", "registered writes", "direct contract dependencies", "direct contract lint", "direct contract tests", "application lint", "application type check", "application UI tests"]);
  assert.deepEqual(native.map((step) => step.label), ["identity check", "provider-neutral core", "registered writes", "desktop script tests", "daemon node tests", "rustfmt check", "rust clippy", "rust tests"]);
  assert.deepEqual(windows.map((step) => step.label), ["identity check", "provider-neutral core", "registered writes", "windows cross-check"]);
  assert.throws(() => checkSteps({ mode: "release", group: "unknown" }), /Unknown release check group/);
});

test("the complete release plan cross-checks all crates for Windows, a heavy step no hosted group runs", () => {
  const step = checkSteps({ mode: "release" }).find((item) => item.label === "windows cross-check");
  assert.deepEqual(step.cmd, ["pnpm", "check:windows"]);
  assert.equal(step.heavy, true);
  for (const group of ["frontend", "native"]) {
    assert.ok(!checkSteps({ mode: "release", group }).some((item) => item.cmd.includes("check:windows")), group);
  }
  assert.ok(!checkSteps({ mode: "full" }).some((item) => item.cmd.includes("check:windows")));
});
