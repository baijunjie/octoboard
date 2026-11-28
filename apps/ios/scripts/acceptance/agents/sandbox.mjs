// Starts a built octoboardd under a scratch home that holds no login, for the release acceptance checks
// that need a real agent process but no model turn. Nothing of the user's is linked or copied in: the home has no
// keychain and no credential file, the sandbox refuses every read and write below the real home, every connection
// that leaves this machine, and the command that opens a browser.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** Not a key of anything: it only takes Claude Code past its sign-in screen. */
const FAKE_KEY = "sk-ant-api03-acceptance-not-a-real-key-0000000000";
/** The discard port, where nothing listens: a turn fails here instead of reaching a provider. */
const NOWHERE = "http://127.0.0.1:9";

export function profile(home, realHome) {
  const quoted = (path) => JSON.stringify(path);
  return `(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote ip "localhost:*"))
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote unix-socket (subpath ${quoted(home)})))
(allow network-bind network-inbound (local unix-socket (subpath ${quoted(home)})))
(deny file-read* file-write* (subpath ${quoted(realHome)}))
(allow file-read-metadata)
(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/security"))
`;
}

/** Every symbolic link and credential-like file below `directory`, which has to be empty before a start. */
export function leaks(directory) {
  return readdirSync(directory, { recursive: true })
    .map((entry) => join(directory, entry))
    .filter((path) => lstatSync(path).isSymbolicLink() || /(auth\.json|\.credentials\.json|Keychains)$/.test(path));
}

function sandboxed(home, command, args, options = {}) {
  return ["/usr/bin/sandbox-exec", ["-f", join(home, "sandbox.sb"), command, ...args], options];
}

export async function startDaemon({ root, daemon, claude }) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const home = realpathSync(root);
  for (const directory of ["bin", "tmp", ".claude", "project"]) mkdirSync(join(home, directory), { recursive: true });
  cpSync(realpathSync(daemon), join(home, "bin/octoboardd"));
  cpSync(realpathSync(claude), join(home, "bin/claude"));
  for (const name of ["octoboardd", "claude"]) chmodSync(join(home, "bin", name), 0o755);
  writeFileSync(join(home, "sandbox.sb"), profile(home, homedir()));
  writeFileSync(
    join(home, ".zshrc"),
    `export PATH=${home}/bin:/usr/bin:/bin:/usr/sbin:/sbin
export ANTHROPIC_API_KEY=${FAKE_KEY} ANTHROPIC_BASE_URL=${NOWHERE}
export ENABLE_CLAUDEAI_MCP_SERVERS=false CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1
`,
  );
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      theme: "dark",
      customApiKeyResponses: { approved: [FAKE_KEY.slice(-20)], rejected: [] },
    }),
  );
  writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ disableDeepLinkRegistration: "disable" }));

  const env = {
    HOME: home,
    USER: userInfo().username,
    LOGNAME: userInfo().username,
    SHELL: "/bin/zsh",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: join(home, "tmp"),
    LANG: "en_US.UTF-8",
    TERM: "xterm-256color",
  };
  const found = leaks(home);
  if (found.length) throw new Error(`the scratch home is not clean: ${found.join(", ")}`);
  const run = (command, args) => spawnSync(...sandboxed(home, command, args, { env, encoding: "utf8" }));
  // An address, not a name, and a positive control beside each refusal.
  const refused = {
    network: run("/usr/bin/nc", ["-z", "-G", "2", "1.1.1.1", "443"]).status !== 0,
    realHome: run("/bin/ls", [homedir()]).status !== 0,
    browser: run("/usr/bin/open", ["-Ra", "Finder"]).status !== 0,
    keychain: run("/usr/bin/security", ["list-keychains"]).status !== 0,
    control: run("/bin/ls", [home]).status === 0,
  };
  if (Object.values(refused).includes(false)) throw new Error(`the sandbox does not hold: ${JSON.stringify(refused)}`);
  run("/usr/bin/git", ["init", "-q", join(home, "project")]);

  const child = spawn(...sandboxed(home, join(home, "bin/octoboardd"), [], { env, cwd: home }));
  child.stderr.resume();
  const line = await new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).once("line", resolve);
    child.once("exit", (code) => reject(new Error(`octoboardd ended with ${code}`)));
  });
  const [, port, key] = line.match(/127\.0\.0\.1:(\d+) with key (\S+)$/);
  return { home, port, key, refused, pid: child.pid, exited: new Promise((resolve) => child.once("exit", resolve)) };
}
