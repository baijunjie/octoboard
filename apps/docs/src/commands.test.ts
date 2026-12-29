import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { FALLBACK_LANGUAGE, LANGUAGES } from "@octoboard/ui/languages";
import appConfig from "../../../config/app.json" with { type: "json" };
import { loadWithEnv } from "../moduleTestSupport.ts";

const commandsModule = fileURLToPath(new URL("./commands.ts", import.meta.url));
type Loaded = { commands: Record<string, string>; downloads: Record<string, string>; productName: string };
const load = (env?: Record<string, string | undefined>) => loadWithEnv(commandsModule, ["commands", "downloads", "productName"], env) as unknown as Loaded;

for (const [deployment, env, website] of [
  ["default website", undefined, `${new URL(appConfig.websiteUrl).origin}/`],
  ["custom origin and base path", { NUXT_PUBLIC_SITE_ORIGIN: "https://example.com", NUXT_APP_BASE_URL: "product" }, "https://example.com/product/"],
] as const) {
  test(`the install command and downloads follow the ${deployment}, while releases stay on the repository`, () => {
    const { commands, downloads, productName } = load(env);
    assert.equal(commands.install, `curl --proto '=https' --tlsv1.2 -fsSL ${website}install.sh | sh`);
    assert.deepEqual(downloads, {
      macos: `${website}download/macos/`,
      windows: `${website}download/windows/`,
      "windows-arm64": `${website}download/windows-arm64/`,
      "linux-x86_64": `${website}download/linux-x86_64/`,
      "linux-aarch64": `${website}download/linux-aarch64/`,
      releases: `${appConfig.repositoryUrl}/releases`,
    });
    assert.equal(productName, appConfig.name);
    assert.equal(commands.defaultPort, String(appConfig.defaultBrowserPort));
  });
}

test("every listener the Tailscale and UU Remote guides start binds loopback alone, around the default port", () => {
  const { tunnel } = loadWithEnv(commandsModule, ["tunnel"]) as unknown as { tunnel: Record<string, string> };
  const port = appConfig.defaultBrowserPort;
  assert.match(tunnel.visitorForward, /^socat TCP-LISTEN:\d+,bind=127\.0\.0\.1,/);
  assert.ok(tunnel.visitorForward.startsWith(`socat TCP-LISTEN:${port},`));
  assert.ok(tunnel.visitorForwardWindows.includes(`listenaddress=127.0.0.1 listenport=${port} `));
  assert.equal(tunnel.serveBrowserPort, `tailscale serve --tcp=${port} tcp://127.0.0.1:${port}`);
  for (const command of Object.values(tunnel)) assert.equal(/funnel/i.test(command), false, command);
});

test("the example local ports of the guides are not the browser port, and every relay they start binds loopback alone", () => {
  const { tunnel, sshAccess } = loadWithEnv(commandsModule, ["tunnel", "sshAccess"]) as unknown as { tunnel: Record<string, string>; sshAccess: Record<string, string> };
  const port = String(appConfig.defaultBrowserPort);
  assert.notEqual(tunnel.exampleLocalPort, port);
  assert.notEqual(sshAccess.mappedPort, port);
  assert.match(tunnel.visitorForwardAny, /^socat TCP-LISTEN:<local port>,bind=127\.0\.0\.1,/);
  assert.ok(tunnel.visitorForwardWindowsAny.includes("listenaddress=127.0.0.1 listenport=<local port> "));
  assert.ok(sshAccess.checkPasswordOffMapped.includes(`-p ${sshAccess.mappedPort} `));
  assert.ok(sshAccess.checkPasswordOffMapped.endsWith("@127.0.0.1"));
});

test("every command-line translation shows the same external MCP commands and connection examples", () => {
  const { commands } = load();
  const management = {
    mcpOn: "octoboardd mcp on",
    mcpOff: "octoboardd mcp off",
    mcpStatus: "octoboardd mcp status",
    mcpCreate: 'octoboardd mcp token create "My app"',
    mcpList: "octoboardd mcp token list",
    mcpRevoke: "octoboardd mcp token revoke <id>",
  };
  for (const [key, command] of Object.entries(management)) assert.equal(commands[key], command);
  for (const language of LANGUAGES) {
    const directory = language === FALLBACK_LANGUAGE ? "" : `${language}/`;
    const page = readFileSync(new URL(`./content/docs/${directory}command-line.mdx`, import.meta.url), "utf8");
    for (const key of Object.keys(management)) {
      assert.ok(page.includes(`| <code dir="ltr">{commands.${key}}</code> |`), `${language} omits ${key}`);
    }
    for (const key of ["local", "remote", "header", "forward", "reverse", "caddy", "nginx", "cloudflare"]) {
      assert.ok(page.includes(`{mcp.${key}}`), `${language} omits the ${key} example`);
    }
    assert.doesNotMatch(page, /obmcp_[0-9a-f]{64}/i, language);
  }
});

test("MCP connection examples preserve the token header and forward only to the loopback MCP listener", () => {
  const { mcp } = loadWithEnv(commandsModule, ["mcp"]) as unknown as { mcp: Record<string, string> };
  const local = new URL(mcp.local);
  const remote = new URL(mcp.remote);
  assert.equal(local.hostname, "127.0.0.1");
  assert.ok(local.port);
  assert.notEqual(local.port, String(appConfig.defaultBrowserPort));
  assert.equal(remote.protocol, "https:");
  for (const url of [local, remote]) {
    assert.equal(url.pathname, "/mcp");
    assert.equal(url.search, "");
    assert.equal(url.username, "");
    assert.equal(url.password, "");
  }
  assert.equal(mcp.header, "Authorization: Bearer <token>");
  assert.doesNotMatch(Object.values(mcp).join("\n"), /obmcp_[0-9a-f]{64}/i);

  for (const [direction, command] of [["-L", mcp.forward], ["-R", mcp.reverse]] as const) {
    assert.ok(command.startsWith("ssh "));
    assert.ok(command.includes(` ${direction} ${local.host}:${local.host} `));
  }
  assert.ok(mcp.caddy.includes(`handle ${local.pathname} {`));
  assert.ok(mcp.caddy.includes(`reverse_proxy ${local.host} {`));
  assert.match(mcp.caddy, /header_up Host \{upstream_hostport\}/);
  assert.doesNotMatch(mcp.caddy, /header_up\s+[-+]?Authorization\b/i);
  assert.ok(mcp.nginx.includes(`location = ${local.pathname} {`));
  assert.ok(mcp.nginx.includes(`proxy_pass ${local.origin};`));
  assert.match(mcp.nginx, /proxy_set_header Host \$proxy_host;/);
  assert.doesNotMatch(mcp.nginx, /proxy_set_header\s+Authorization\b/i);
  assert.ok(mcp.cloudflare.includes(`path: ^${local.pathname}$`));
  assert.ok(mcp.cloudflare.includes(`service: ${local.origin}\n`));
  assert.ok(mcp.cloudflare.includes(`httpHostHeader: ${local.host}`));
});

test("the file that turns off password sign-in sorts before the system's own drop-ins, is the one the commands write, and is the one the undo commands remove", () => {
  const { sshAccess } = loadWithEnv(commandsModule, ["sshAccess"]) as unknown as { sshAccess: Record<string, string> };
  // sshd takes the first value it reads for a setting; macOS ships 100-macos.conf and Ubuntu cloud images 50-cloud-init.conf.
  const dropInFile = sshAccess.writeDropIn.split("sudo tee ").pop()!;
  const name = dropInFile.split("/").pop()!;
  assert.ok(dropInFile.startsWith("/etc/ssh/sshd_config.d/"));
  for (const system of ["100-macos.conf", "50-cloud-init.conf"]) assert.ok(name < system, `${name} < ${system}`);
  assert.ok(name.startsWith(sshAccess.dropInPrefix));
  assert.ok(sshAccess.writeDropIn.includes(sshAccess.noPassword));
  assert.ok(sshAccess.writeDropIn.endsWith(`sudo tee ${dropInFile}`));
  assert.ok(sshAccess.undoMac.startsWith(`sudo rm ${dropInFile}\n`));
  assert.ok(sshAccess.undoLinux.startsWith(`sudo rm ${dropInFile}\n`));
  assert.ok(sshAccess.undoMac.endsWith(sshAccess.restartMac));
  assert.ok(sshAccess.undoLinux.endsWith(sshAccess.reloadLinux));
});

// The fixture is held to the daemon's command line by `the_one_letter_options_are_exactly_the_ones_the_docs_list` in
// `apps/daemon/src/cli/mod.rs`.
test("the one-letter options the docs list are the daemon's, each beside its long form", () => {
  const { shortOptions } = loadWithEnv(commandsModule, ["shortOptions"]) as unknown as { shortOptions: readonly (readonly string[])[] };
  const quoted = JSON.parse(readFileSync(new URL("../../../apps/daemon/testdata/docs_short_options.json", import.meta.url), "utf8")) as { short_options: string[][] };
  assert.deepEqual(shortOptions, quoted.short_options);
  for (const [short, long] of shortOptions) {
    assert.match(short, /^-[A-Za-z]$/);
    assert.match(long, /^--[a-z]+(-[a-z]+)*$/);
  }
  assert.equal(new Set(shortOptions.map(([short]) => short)).size, shortOptions.length, "one long form per short form");
});

// The facts "Your system stays as it was" quotes are copies of what the daemon, the install script and the desktop
// application decide, which the docs read from none of them: each is held here to what decides it. What a Rust source
// decides is quoted in a fixture beside it, which that package's own test holds to the source; the rest is read as it
// stands. Each read names its file in full, so the verify scope's scan sees it (`scripts/verify/scope.mjs`).
const read = (url: URL) => readFileSync(url, "utf8");
const loadSystem = () => loadWithEnv(commandsModule, ["system"]).system as Record<string, string>;
const daemonQuoted = JSON.parse(read(new URL("../../../apps/daemon/testdata/docs_uninstall_command.json", import.meta.url))) as {
  cli_name: string;
  uninstall_options: string[];
  confirmation_word: string;
};
const desktopQuoted = JSON.parse(read(new URL("../../../apps/desktop/src-tauri/testdata/docs_system_paths.json", import.meta.url))) as {
  command_line_dirs: { system: string; user: string };
  clean_up_log_name: string;
};

test("the options of the daemon's uninstall command that the docs quote are the options it has", () => {
  const system = loadSystem();
  assert.deepEqual(
    [...daemonQuoted.uninstall_options].sort(),
    [system.uninstallYes, system.uninstallDryRun, system.uninstallKeepChanges, system.uninstallForce].sort(),
  );
  assert.equal(system.cliName, daemonQuoted.cli_name);
  assert.equal(system.uninstall, `${system.cliName} uninstall`);
  assert.equal(system.uninstallWord, daemonQuoted.confirmation_word);
});

test("the install script has the uninstall option and the install-folder option the docs quote", () => {
  const system = loadSystem();
  const script = read(new URL("../../../apps/web/public/install.sh", import.meta.url));
  assert.match(script, new RegExp(`^\\s*${system.binDirOption}\\)`, "m"));
  const option = /--uninstall$/.exec(system.uninstallScript);
  assert.ok(option, system.uninstallScript);
  assert.match(script, new RegExp(`^\\s*${option[0]}\\)`, "m"));
});

test("the folders and the log the docs name are the desktop application's: its identifier's folders, its links, the clean-up's own log", () => {
  const system = loadSystem();
  const { identifier } = JSON.parse(read(new URL("../../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url))) as { identifier: string };
  assert.equal(system.appDataMac, `~/Library/Application Support/${identifier}`);
  assert.equal(system.appDataWindows, `%APPDATA%\\${identifier}`);
  assert.equal(system.appLocalDataWindows, `%LOCALAPPDATA%\\${identifier}`);
  assert.equal(system.cliDir, desktopQuoted.command_line_dirs.system, "the link's first place");
  assert.equal(system.cliFallbackDir, desktopQuoted.command_line_dirs.user, "the link's second place");
  // The log is the one the application writes, in the data directory's logs folder, and the one the installer's words
  // send the user to.
  const log = desktopQuoted.clean_up_log_name;
  assert.equal(system.uninstallLogWindows, `${system.dataDirWindows}\\logs\\${log}`);
  const hooks = read(new URL("../../../apps/desktop/src-tauri/windows/installer-hooks.nsh", import.meta.url));
  assert.ok(hooks.includes(`$PROFILE\\.octoboard\\logs\\${log}`));
});
