import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BINARY_SIZE, installCodex, LARGE_SIZE, makeFixtures, scratchHome } from "./acceptance/fixtures.mjs";

/** A new directory of this test's own, removed when it ends. */
function scratch(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "octoboard-acceptance-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("only a directory below a temporary root, and not the user's own home, is a scratch home", (t) => {
  const root = scratch(t);
  const [temporary, elsewhere] = ["temporary", "elsewhere"].map((name) => path.join(root, name));
  const [home, own] = ["home", "own"].map((name) => path.join(temporary, name));
  for (const dir of [home, own, elsewhere]) mkdirSync(dir, { recursive: true });
  const options = { own, roots: [temporary] };
  assert.equal(scratchHome(home, options), home);
  for (const refused of [own, temporary, elsewhere, root]) assert.throws(() => scratchHome(refused, options), /not a scratch home/);
  for (const unnamed of [undefined, "", "home"]) assert.throws(() => scratchHome(unnamed, options), /names no home/);
});

test("the repositories hold the changes the tests open, and a home that has them is left alone", (t) => {
  const home = scratch(t);
  makeFixtures(home);
  const git = (dir, ...args) => {
    const env = { HOME: home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" };
    const { status, stdout, stderr } = spawnSync("git", args, { cwd: path.join(home, "projects", dir), env, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return stdout.trimEnd().split("\n");
  };
  const status = (dir) => git(dir, "status", "--porcelain", "--branch");
  assert.deepEqual(status("library"), ["## main"]);
  assert.deepEqual(status("behind"), ["## main...origin/main [behind 1]"]);
  assert.deepEqual(status("ahead"), ["## main...origin/main [ahead 1]"]);
  assert.deepEqual(status("branches"), ["## main"]);
  assert.deepEqual(git("branches", "log", "--format=%s", "main..topic"), ["Add two files", "Edit the shared file"]);
  assert.deepEqual(status("conflict"), ["## main", "UU guide.md", "UU logo.svg"]);
  assert.deepEqual(status("mono").slice(1).sort(), [
    " M app/edited.txt",
    "?? app/untracked.bin",
    "?? app/untracked.md",
    "?? app/untracked.svg",
    "R  app/large.txt -> app/renamed-large.txt",
    "R  app/leaving.md -> shared/left.md",
    "R  app/leaving.svg -> shared/left.svg",
    "R  app/link -> app/renamed-link",
    "R  app/unchanged.md -> app/renamed.md",
    "R  app/unchanged.png -> app/renamed.png",
    "R  app/unchanged.svg -> app/renamed.svg",
    "R  app/unchanged.txt -> app/renamed.txt",
    "R  shared/arriving.md -> app/arrived.md",
    "R  shared/arriving.svg -> app/arrived.svg",
  ]);
  assert.equal(readFileSync(path.join(home, "projects/mono/app/untracked.bin")).length, BINARY_SIZE);
  assert.equal(readFileSync(path.join(home, "projects/mono/app/renamed-large.txt")).length, LARGE_SIZE);

  const readme = path.join(home, "projects/library/README.md");
  writeFileSync(readme, "kept");
  assert.throws(() => makeFixtures(home), /exists already/);
  assert.equal(readFileSync(readme, "utf8"), "kept");
});

test("the copied CLI is the program given, and is not copied over one that is there", (t) => {
  const home = scratch(t);
  const program = path.join(home, "program");
  writeFileSync(program, "#!/bin/sh\necho copied\n");
  installCodex(home, program);
  assert.equal(spawnSync(path.join(home, "bin/codex"), { encoding: "utf8" }).stdout, "copied\n");
  assert.equal(spawnSync(path.join(home, "bin/qwen")).status, 1);
  const trusted = `[projects.${JSON.stringify(path.join(home, "projects/library"))}]\ntrust_level = "trusted"\n`;
  assert.equal(readFileSync(path.join(home, ".codex/config.toml"), "utf8"), trusted);
  assert.throws(() => installCodex(home, program), { code: "EEXIST" });
});
