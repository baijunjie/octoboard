#!/usr/bin/env node
// Puts a copy of the real Claude Code CLI, with no account, into the scratch home of an acceptance host, for the UI
// tests that open a session of it (`UITests/AcceptanceSkillsUITests.swift`).
//
//   node scripts/acceptance/claude.mjs <connection.json> <path to the claude executable>
//
// Run it after `fixtures.mjs`, which writes the shell profile this one adds to, and before the daemon first starts. The
// home must be a scratch one, as `fixtures.mjs` requires, and a home that has the CLI already is refused.
import { appendFileSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scratchHome } from "./fixtures.mjs";

/** Not a key of anything: it only takes the CLI past its sign-in screen. */
const PLACEHOLDER_KEY = "sk-ant-api03-acceptance-not-a-real-key-0000000000";
/** The discard port, where nothing listens: a turn started by mistake ends here, not at a provider. */
const NOWHERE = "http://127.0.0.1:9";

/** Copies the CLI at `executable` into `home` and has it open at its composer, its theme and placeholder key settled. */
export function installClaude(home, executable) {
  const profile = path.join(home, ".zshrc");
  if (!existsSync(profile)) throw new Error(`${home} has no fixtures yet: run fixtures.mjs first.`);
  const target = path.join(home, "bin", "claude");
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(realpathSync(executable), target, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
  chmodSync(target, 0o755);
  const state = {
    hasCompletedOnboarding: true,
    theme: "dark",
    // The CLI knows a key it was allowed to use by its last 20 characters.
    customApiKeyResponses: { approved: [PLACEHOLDER_KEY.slice(-20)], rejected: [] },
  };
  writeFileSync(path.join(home, ".claude.json"), JSON.stringify(state), { mode: 0o600, flag: "wx" });
  mkdirSync(path.join(home, ".claude"), { recursive: true, mode: 0o700 });
  // Without this its first start registers the scratch home's link handler for the whole Mac.
  const settings = { disableDeepLinkRegistration: "disable" };
  writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify(settings), { mode: 0o600, flag: "wx" });
  // The daemon takes the agents' environment from a login shell.
  appendFileSync(
    profile,
    `export ANTHROPIC_API_KEY=${PLACEHOLDER_KEY} ANTHROPIC_BASE_URL=${NOWHERE}
export ENABLE_CLAUDEAI_MCP_SERVERS=false CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1
`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    const [connection, executable, ...rest] = process.argv.slice(2);
    if (!connection || !executable || rest.length) {
      throw new Error("Usage: node scripts/acceptance/claude.mjs <connection.json> <path to the claude executable>");
    }
    const home = scratchHome(JSON.parse(readFileSync(connection, "utf8")).home);
    installClaude(home, executable);
    console.log(`Claude Code is ready under ${home}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
