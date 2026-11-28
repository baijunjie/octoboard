import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { installClaude } from "./acceptance/claude.mjs";

test("the copied CLI starts from the home's own shell with a placeholder key and an address on this machine", (t) => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "octoboard-acceptance-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const program = path.join(home, "program");
  writeFileSync(program, '#!/bin/sh\necho "$ANTHROPIC_API_KEY $ANTHROPIC_BASE_URL"\n');

  assert.throws(() => installClaude(home, program), /run fixtures.mjs first/);
  assert.equal(existsSync(path.join(home, "bin/claude")), false);

  const profile = path.join(home, ".zshrc");
  writeFileSync(profile, `export PATH="${home}/bin:/usr/bin:/bin"\n`);
  installClaude(home, program);
  const { stdout } = spawnSync("/bin/sh", ["-c", `. "${profile}"; claude`], { env: { HOME: home }, encoding: "utf8" });
  const [key, address] = stdout.trim().split(" ");
  assert.match(key, /not-a-real-key/);
  assert.equal(new URL(address).hostname, "127.0.0.1");
  const state = JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf8"));
  assert.ok(key.endsWith(state.customApiKeyResponses.approved[0]));

  assert.throws(() => installClaude(home, program), { code: "EEXIST" });
  assert.equal(readFileSync(profile, "utf8").match(/ANTHROPIC_API_KEY/g).length, 1);
});
