// The commands, values and website addresses the guides quote, not translated. Most are quoted only here; the website
// writes its own copies of the few it also shows, which have to match: the install command (`installCommand` in
// `apps/web/seo/downloads.ts`) and the download addresses (the redirect pages of `downloadPagePath` there, and
// `releasesUrl`), which `webParity.test.ts` checks. The default port and the website address come from the same
// settings the website and the daemon read (`config/app.json`, and the website's deployment address through
// `site.config.ts`), so the docs cannot quote another port or script address than the site serves. The default port is
// the browser port's, 3369 until the owner sets another; the daemon's own port is one the system assigns, which no page quotes.
import appConfig from "../../../config/app.json" with { type: "json" };
import site from "../site.config.ts";

const port = appConfig.defaultBrowserPort;
const tailscaleExample = "100.101.102.103";
const signInUser = "<you>";
const loopback = "127.0.0.1";
const keyQuery = "/?key=";
const exampleLocalPort = "4000";
const signInServer = "<server>";
const signInPort = "<port>";
const signInTarget = `${signInUser}@${signInServer}`;
const websiteUrl = `${site.origin}${site.websiteBase}`;

export const productName = site.productName;

// External MCP uses the URL returned by apps/daemon/src/mcp/external/mod.rs.
// The port in apps/daemon/PROTOCOL.md is an example. The OS chooses the actual port.
const mcpHost = `${loopback}:49237`;
const mcpSite = "mcp.example.com";
const mcpPath = "/mcp";
export const mcp = {
  local: `http://${mcpHost}${mcpPath}`,
  header: "Authorization: Bearer <token>",
  remote: `https://${mcpSite}${mcpPath}`,
  forward: `ssh -N -o ExitOnForwardFailure=yes -L ${mcpHost}:${mcpHost} alex@server.example.com`,
  reverse: `ssh -N -o ExitOnForwardFailure=yes -R ${mcpHost}:${mcpHost} alex@server.example.com`,
  caddy: `${mcpSite} {
    handle ${mcpPath} {
        reverse_proxy ${mcpHost} {
            header_up Host {upstream_hostport}
        }
    }
    respond 404
}`,
  nginx: `location = ${mcpPath} {
    proxy_pass http://${mcpHost};
    proxy_set_header Host $proxy_host;
    proxy_read_timeout 90s;
}`,
  cloudflare: `ingress:
  - hostname: ${mcpSite}
    path: ^${mcpPath}$
    service: http://${mcpHost}
    originRequest:
      httpHostHeader: ${mcpHost}
  - service: http_status:404`,
};

export const commands = {
  // `--proto '=https' --tlsv1.2` keeps curl on https and a current TLS version while it fetches the script.
  install: `curl --proto '=https' --tlsv1.2 -fsSL ${websiteUrl}install.sh | sh`,
  // The same script with `--service`, which installs, enables and starts a systemd user service.
  installService: `curl --proto '=https' --tlsv1.2 -fsSL ${websiteUrl}install.sh | sh -s -- --service`,
  // How a reader signs in to a server from their own computer, before anything is installed.
  signIn: `ssh ${signInTarget}`,
  // The same command filled in for a user `alex` and a host at `192.168.1.20`, and the command that prints a Mac account's
  // short name, which is the user name SSH takes.
  signInExample: "ssh alex@192.168.1.20",
  whoami: "whoami",
  start: "octoboardd start",
  stop: "octoboardd stop",
  stopForce: "octoboardd stop --force",
  status: "octoboardd status",
  // apps/web/public/install.sh selects the beta channel with --beta.
  installBeta: `curl --proto '=https' --tlsv1.2 -fsSL ${websiteUrl}install.sh | sh -s -- --beta`,
  // Desktop release with Direct support, independent of the latest stable release.
  directExampleVersion: "0.3.0-beta.1",
  testFlight: "https://testflight.apple.com/",
  // Interactive commands from apps/daemon/src/cli/direct/mod.rs and pairing.rs.
  directStatus: "octoboardd direct status",
  directOn: "octoboardd direct on",
  directPair: "octoboardd direct pair",
  directPairText: "octoboardd direct pair --text",
  directList: "octoboardd direct list",
  directOff: "octoboardd direct off",
  directRevoke: "octoboardd direct revoke <device-id>",
  // External access commands from apps/daemon/src/cli/external_mcp.rs.
  mcpOn: "octoboardd mcp on",
  mcpStatus: "octoboardd mcp status",
  mcpCreate: 'octoboardd mcp token create "My app"',
  mcpList: "octoboardd mcp token list",
  mcpRevoke: "octoboardd mcp token revoke <id>",
  mcpOff: "octoboardd mcp off",
  address: "octoboardd address",
  browserOn: "octoboardd browser on",
  browserOff: "octoboardd browser off",
  browserStatus: "octoboardd browser status",
  connection: "octoboardd connection",
  tailscaleExample,
  tailscaleSignIn: `ssh alex@${tailscaleExample}`,
  update: "octoboardd update",
  updateCheck: "octoboardd update --check",
  updateRollback: "octoboardd update --rollback",
  restart: "octoboardd restart",
  help: "octoboardd --help",
  commandHelp: "octoboardd <command> --help",
  version: "octoboardd --version",
  // How PowerShell runs the copy the Windows app installs, which is on no PATH: in the per-user install directory the
  // installer uses (`nsis.installMode` in `apps/desktop/src-tauri/tauri.windows.conf.json`).
  windowsStatus: `& "$env:LOCALAPPDATA\\${site.productName}\\octoboardd.exe" status`,
  binDir: "~/.local/bin",
  server: signInServer,
  defaultPort: String(port),
  linger: 'loginctl enable-linger "$USER"',
  host: "--host",
  sshPort: "--ssh-port",
  connectionScheme: "octoboard+ssh://",
  fingerprintCommandWindows: 'ssh-keygen -lf "$env:ProgramData\\ssh\\ssh_host_ed25519_key.pub"',
  fingerprintCommand: "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub",
  authorizedKeys: "~/.ssh/authorized_keys",
  localhost: "localhost",
} as const;

// The one-letter forms of the octoboardd options people type, each beside its long form, as `--help` lists them. They
// are the daemon's own (the `short` of each option in `apps/daemon/src/cli/`), taken by the commands people run that
// take the long form.
export const shortOptions = [
  ["-v", "--version"],
  ["-p", "--port"],
  ["-f", "--force"],
  ["-y", "--yes"],
  ["-n", "--dry-run"],
] as const;

// The Tailscale app from the App Store keeps its command inside the app, so it is run by this path.
const macCli = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

// The commands of the guides that reach a host's browser entry through Tailscale or UU Remote instead of SSH. Every host
// serves the browser on its browser port, already a loopback TCP port, so only the computer a reader browses from needs a
// relay. Every listener here binds 127.0.0.1 only.
export const tunnel = {
  installSocatMac: "brew install socat",
  installSocatLinux: "sudo apt install socat",
  checkListener: `lsof -nP -iTCP:${port} -sTCP:LISTEN`,
  // A line `lsof` prints for the relay, shown as an example of what to look for; its other columns vary.
  checkListenerExample: `socat  4321  you  5u  IPv4  0x1234  0t0  TCP 127.0.0.1:${port} (LISTEN)`,
  checkListenerWindows: `netstat -ano | findstr :${port}`,
  // The same two checks for a local port the reader picked, which only a UU Remote mapping, the relay and the Windows
  // forward take.
  checkListenerLocal: "lsof -nP -iTCP:<local port> -sTCP:LISTEN",
  checkListenerLocalWindows: "netstat -ano | findstr :<local port>",
  serveBrowserPort: `tailscale serve --tcp=${port} tcp://127.0.0.1:${port}`,
  serveBrowserPortOff: `tailscale serve --tcp=${port} off`,
  serveStatus: "tailscale serve status",
  // What `tailscale serve status` lists once the port is shared, for a Mac named `my-mac` on a tailnet named
  // `tail1234`. Tailscale words it, so the guide says "something like".
  serveStatusExample: `tcp://my-mac.tail1234.ts.net:${port} (tailnet only)\n|-- tcp://127.0.0.1:${port}`,
  macCli,
  // The three commands again for the Tailscale app from the App Store, whose command is only inside the app, and for a
  // host port other than the browser port's default.
  serveBrowserPortMac: `${macCli} serve --tcp=${port} tcp://127.0.0.1:${port}`,
  serveBrowserPortOffMac: `${macCli} serve --tcp=${port} off`,
  serveStatusMac: `${macCli} serve status`,
  serveBrowserPortAny: "tailscale serve --tcp=<host port> tcp://127.0.0.1:<host port>",
  serveBrowserPortAnyMac: `${macCli} serve --tcp=<host port> tcp://127.0.0.1:<host port>`,
  serveBrowserPortOffAny: "tailscale serve --tcp=<host port> off",
  serveBrowserPortOffAnyMac: `${macCli} serve --tcp=<host port> off`,
  linuxOperator: 'sudo tailscale set --operator="$USER"',
  visitorForward: `socat TCP-LISTEN:${port},bind=127.0.0.1,reuseaddr,fork TCP:<host>:<host port>`,
  // The same forward filled in for a Mac host named `my-mac` on the tailnet, whose host port is its browser port.
  visitorForwardExample: `socat TCP-LISTEN:${port},bind=127.0.0.1,reuseaddr,fork TCP:my-mac:${port}`,
  visitorForwardAny: "socat TCP-LISTEN:<local port>,bind=127.0.0.1,reuseaddr,fork TCP:<host>:<host port>",
  visitorForwardWindows: `netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=${port} connectaddress=<host IP> connectport=<host port>`,
  visitorForwardWindowsAny:
    "netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=<local port> connectaddress=<host IP> connectport=<host port>",
  visitorForwardWindowsOff: `netsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=${port}`,
  visitorForwardWindowsOffAny: "netsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=<local port>",
  host: "<host>",
  hostIp: "<host IP>",
  hostPort: "<host port>",
  localPort: "<local port>",
  // An example local port other than the browser port, for a reader whose port is taken.
  exampleLocalPort,
  rotate: "octoboardd address --rotate",
  loopback,
  addressStart: `http://${loopback}:${port}/`,
  // What follows the port in the browser address (the key that signs the browser in), and the address of a UU Remote
  // mapping whose local port is the example 4000, which the UU Remote guide shows (`exampleLocalPort`).
  keyQuery,
  portOption: "--port",
  mappedAddressExample: `http://${loopback}:${exampleLocalPort}${keyQuery}…`,
} as const;

// The guide "Connect over SSH" for a host on another network: the SSH port a host listens on, an example local port for
// a UU Remote mapping to it, and the steps that turn off password sign-in. 22 is SSH's own default port (and the app's
// default, the form's `SSH port`). The example port must not be the browser port (`defaultPort`), which a reader may
// also map. The file's `010-` prefix is deliberate: sshd takes the first value it reads for a setting, and the system's
// own files come later (macOS ships `100-macos.conf`, Ubuntu cloud images `50-cloud-init.conf`, which may say
// `PasswordAuthentication yes`). The two lines are sshd's own option names. On macOS sshd is restarted by launchd
// (`com.openssh.sshd`), on Linux by systemd (the unit is `ssh` on Debian and Ubuntu, `sshd` on most others). On Windows
// the OpenSSH Server reads `C:\ProgramData\ssh\sshd_config`, whose default ends with a `Match Group administrators`
// block, so the line goes above any `Match` line.
const mappedPort = "2222";
const dropInPrefix = "010-";
const dropInFile = `/etc/ssh/sshd_config.d/${dropInPrefix}no-password.conf`;
const noPassword = "PasswordAuthentication no";
const noKeyboardInteractive = "KbdInteractiveAuthentication no";
const writeDropIn = `printf '${noPassword}\\n${noKeyboardInteractive}\\n' | sudo tee ${dropInFile}`;
const restartMac = "sudo launchctl kickstart -k system/com.openssh.sshd";
const reloadLinux = "sudo systemctl reload ssh";
// The key pair a public-address connection signs in with, and the command that adds its public half to the host while
// both computers are on the same network (macOS and Linux ship `ssh-copy-id`; Windows has none). It is also the file a
// blank key file path of the Remote devices form stands for, the same as `DEFAULT_KEY_FILE` in
// `packages/ui/src/remoteDaemons/sshDestination.ts` and in the shell's `ssh.rs`.
const keyFile = "~/.ssh/id_ed25519";

export const sshAccess = {
  port: "22",
  mappedPort,
  dropInPrefix,
  noPassword,
  writeDropIn,
  checkConfig: "sudo sshd -t",
  restartMac,
  reloadLinux,
  reloadLinuxAlt: "sudo systemctl reload sshd",
  undoMac: [`sudo rm ${dropInFile}`, restartMac].join("\n"),
  undoLinux: [`sudo rm ${dropInFile}`, reloadLinux].join("\n"),
  windowsConfig: "C:\\ProgramData\\ssh\\sshd_config",
  // The OpenSSH Server's own program, which Windows PowerShell runs by this path (it is on no PATH).
  checkConfigWindows: '& "$env:WINDIR\\System32\\OpenSSH\\sshd.exe" -t',
  restartWindows: "Restart-Service sshd",
  keygen: "ssh-keygen -t ed25519",
  keyFile,
  copyId: `ssh-copy-id -i ${keyFile}.pub ${signInTarget}`,
  // Refuses the key so only the password could sign in; `-p` makes it test the port the app uses, which for a UU Remote
  // mapping is the mapping's local port on the computer the reader works from. The expected answer is
  // `Permission denied (publickey)`.
  checkPasswordOff: `ssh -p ${signInPort} -o PubkeyAuthentication=no ${signInTarget}`,
  checkPasswordOffMapped: `ssh -p ${mappedPort} -o PubkeyAuthentication=no ${signInUser}@${loopback}`,
  permissionDenied: "Permission denied (publickey)",
  // The longer answer some distributions (RHEL, Fedora) give for the same refusal.
  permissionDeniedLong: "Permission denied (publickey,gssapi-keyex,gssapi-with-mic)",
  // The placeholders of `checkPasswordOff`, which the guide asks the reader to replace.
  userPlaceholder: signInUser,
  portPlaceholder: signInPort,
  serverPlaceholder: signInServer,
  // The main sshd file, for a system that has no `sshd_config.d` folder.
  sshdConfig: "/etc/ssh/sshd_config",
  // Where a Windows host keeps the public keys that may sign in: an administrator account's file, and any other
  // account's (`apps/desktop/src-tauri/src/remote/authorized_keys.rs`, `docs/product/this-computers-key-on-remote-hosts.md`).
  authorizedKeysWindowsAdmin: "%ProgramData%\\ssh\\administrators_authorized_keys",
  authorizedKeysWindowsUser: "~\\.ssh\\authorized_keys",
  // What `sshd -t` says on Ubuntu 22.10 and later, where SSH starts on demand, until the folder exists; it is not a
  // settings error. Not run on such a machine.
  privilegeSeparation: "Missing privilege separation directory: /run/sshd",
  mkdirRunSshd: "sudo mkdir -p /run/sshd",
} as const;

// The website's fixed download addresses, each leading to the newest file, and the repository's releases page.
export const downloads = {
  macos: `${websiteUrl}download/macos/`,
  windows: `${websiteUrl}download/windows/`,
  "windows-arm64": `${websiteUrl}download/windows-arm64/`,
  "linux-x86_64": `${websiteUrl}download/linux-x86_64/`,
  "linux-aarch64": `${websiteUrl}download/linux-aarch64/`,
  releases: `${site.repositoryUrl.replace(/\/$/, "")}/releases`,
} as const;

// Context and continuity group: where a handoff writes the package the receiving session reads. Copied from the
// daemon's `handoff_dir()` (`apps/daemon/src/paths.rs`, `data_dir().join("handoff")`).
export const handoff = {
  packageDir: "~/.octoboard/handoff/",
} as const;

// Accounts and usage group: the folders the Add account form suggests first for each agent. Copied from what the form
// computes: `nextConfigDir` (`packages/ui/src/settings/accounts/agentAccounts.ts`) numbers the provider's usual
// config directory (`providerConfigDir` in `packages/ui/src/agents/providers.ts`, the provider's `default_config_dir`).
export const accountFolders = {
  claude: "~/.claude-1",
  codex: "~/.codex-1",
  grok: "~/.grok-1",
} as const;

// What "Your system stays as it was" quotes: where the things a feature adds outside the product's own folders are, and
// the product's own folders. Copied from the daemon's `data_dir()` (`apps/daemon/src/paths.rs`), the desktop
// application's identifier (`identifier` in `apps/desktop/src-tauri/tauri.conf.json`, which names its folders), the
// mark it gives a device key's line (`apps/desktop/src-tauri/src/`), the name and the two locations of its command-line
// link (`/usr/local/bin`, and `~/.local/bin` where that is refused: `apps/desktop/src-tauri/src/command_line/macos.rs`),
// the daemon's uninstall command, its options and the word it asks for (`apps/daemon/src/cli/uninstall.rs`), the
// install script's uninstall option, which hands over to that command, and its install-folder option
// (`apps/web/public/install.sh`), and the file the Windows uninstaller's clean-up lists what it left in
// (`apps/desktop/src-tauri/src/system_changes/headless.rs`, `apps/desktop/src-tauri/windows/installer-hooks.nsh`).
export const system = {
  dataDir: "~/.octoboard",
  dataDirWindows: "%USERPROFILE%\\.octoboard",
  removeDataDir: "rm -rf ~/.octoboard",
  appDataMac: "~/Library/Application Support/dev.octoboard.desktop",
  appDataWindows: "%APPDATA%\\dev.octoboard.desktop",
  appLocalDataWindows: "%LOCALAPPDATA%\\dev.octoboard.desktop",
  keyMark: `${productName} on <this computer's name>`,
  cliName: "octoboardd",
  cliDir: "/usr/local/bin",
  cliFallbackDir: "~/.local/bin",
  uninstall: "octoboardd uninstall",
  uninstallWord: "REMOVE",
  uninstallYes: "--yes",
  uninstallDryRun: "--dry-run",
  uninstallKeepChanges: "--keep-changes",
  uninstallForce: "--force",
  binDirOption: "--bin-dir",
  uninstallLogWindows: "%USERPROFILE%\\.octoboard\\logs\\uninstall-clean-up.log",
  uninstallScript: `curl --proto '=https' --tlsv1.2 -fsSL ${websiteUrl}install.sh | sh -s -- --uninstall`,
} as const;

// The variables a scheduled task's script gets in its environment, and the values `OCTOBOARD_TRIGGER` takes
// (`apps/daemon/src/coordinator/scheduled_tasks/script.rs`).
export const scheduledTasks = {
  taskIdVariable: "OCTOBOARD_TASK_ID",
  runIdVariable: "OCTOBOARD_RUN_ID",
  triggerVariable: "OCTOBOARD_TRIGGER",
  projectDirVariable: "OCTOBOARD_PROJECT_DIR",
  triggerScheduled: "scheduled",
  triggerCatchUp: "catch_up",
  triggerRunNow: "run_now",
};
