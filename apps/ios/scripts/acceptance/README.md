# Acceptance hosts

A scratch machine for checking the iOS app against a real daemon: `octoboardd` under a home of its own, reached through
a loopback SSH server that takes a throwaway password, a throwaway key and whatever keys the app adds to that home's
`authorized_keys`. Nothing of it touches the login user's home, SSH configuration, keychain or daemon.

| File | What it is |
|---|---|
| `host.mjs` | Starts a host and gives it commands |
| `ssh-host/` | The SSH server, on `russh`. It runs only the commands the app sends (`src/commands.rs`) |
| `link.mjs` | The loopback port in front of the SSH server, which can be taken down, brought back and slowed |
| `slow-link.mjs` | Checks the daemon's side of the slow-link items: replies and uploads at the top of their limits, in the parts the app uses |
| `ssh-check.mjs` | Checks a running host's SSH server with the system's `ssh` client, given nothing of the user's |
| `claude.mjs` | Puts the real Claude Code CLI, with no account, into a home `fixtures.mjs` has filled, before its daemon first starts |
| `sandbox.mjs` | The sandbox the daemon and every command run in: files below the host's directory, the network on loopback alone |

## Build

Both builds are offline and run one after the other. The daemon opens the endpoint the app connects to only when it
embeds a UI; the app never reads that UI, so where `packages/ui/dist` holds no build a placeholder does:

```sh
mkdir -p packages/ui/dist
[ -f packages/ui/dist/index.html ] || printf '<!doctype html><title>Placeholder</title>\n' > packages/ui/dist/index.html
node scripts/verify/heavy.mjs cargo build --locked --offline -j 1 -p octoboardd --features embedded-ui
node scripts/verify/heavy.mjs cargo build --locked --offline -j 1 \
  --manifest-path apps/ios/scripts/acceptance/ssh-host/Cargo.toml --target-dir target/acceptance
```

## Run

```sh
cd apps/ios/scripts/acceptance
node host.mjs start --name a --root <scratch directory> \
  --octoboardd ../../../../target/debug/octoboardd --ssh-host ../../../../target/acceptance/debug/acceptance-ssh-host
```

It prints the path of the host's `connection.json`, readable by its owner alone: `name`, `sshPort`, `user`, `password`,
`privateKeyFile`, `encryptedKeyFile` (the same key encrypted with `passphrase`), `passphrase`, `hostKeyFingerprint`,
`home`, `octoboardd`, `daemonPort` and `daemonKey`. Pass that path around, never what the file holds. `--application`
lays the daemon out and starts it as the desktop application does; `--no-daemon` starts none, for a home that is to be
filled first. The scratch directory cannot lie below `/Users`.

`node host.mjs <connection.json> <command>` then takes:

| Command | Effect |
|---|---|
| `daemon start`, `daemon stop` | The daemon alone |
| `daemon refresh` | Reads the port and key again, after the app started the daemon |
| `remote-access on`, `remote-access off` | Allow apps to connect over SSH of an `--application` daemon |
| `connection-link` | What `octoboardd connection` prints for this host |
| `ssh down`, `ssh up` | Drops every connection and stops listening; listens again on the same port |
| `throttle <down kbit/s> <up kbit/s> <latency ms>`, `throttle off` | The speed of the link, shared by its connections |
| `host-key renew` | Another host key on the same port |
| `endpoint remove` | Takes the daemon's owner endpoint away, until the daemon starts again |
| `status` | Whether the daemon and the port are up, with the connections and bytes so far |
| `stop` | Ends everything; the directory is left to be deleted |

A host's directory is deleted after `chmod -R u+w`, since the daemon keeps its git hooks read-only.

## Released daemons

`--octoboardd` takes a released daemon as well. Take `octoboardd` out of the release's
`Octoboard_<version>_universal.app.tar.gz` without installing the app, once the archive's digest matches the one GitHub
gives, its `.sig` verifies against the updater key in `apps/desktop/src-tauri/tauri.conf.json` at the release's tag, and
`codesign --verify --strict` accepts the binary.

## Slow links

`node slow-link.mjs <connection.json> --uploads` takes under two minutes on a fresh host whose home has a `codex` in
`bin`; without `--uploads` it needs no session. Its control sends an image in one frame over the same link and expects
the daemon to drop it, which shows the link is slow enough for the rest to mean something. It speaks to the daemon
directly.

For the app itself, `node slow-link.mjs <connection.json> --prepare` leaves the project that the UI tests for slow links
open and, where the home has that `codex`, a session with an image and a file to attach. Give these tests a host of their
own as `OCTOBOARD_ACCEPTANCE_A`, since its session shows up in the others' way. The upload test picks both from the
simulator, so use one made for the run (`xcrun simctl create`) and put them there first, `upload.png` in the photo library
and `upload.bin` in On My iPhone of Files:

```sh
xcrun simctl addmedia <simulator> <host directory>/upload.png
xcrun simctl launch <simulator> com.apple.DocumentsApp   # makes the folder below
cp <host directory>/upload.bin "<container of group.com.apple.FileProvider.LocalStorage>/File Provider Storage/"
```

`xcrun simctl get_app_container <simulator> com.apple.DocumentsApp groups` lists the containers. Boot the simulator with
`xcrun simctl boot`, without the Simulator app, which shares the Mac's clipboard with it.

## Tests

`node --test link.test.mjs`, and `cargo test` in `ssh-host/` for the command list. `node ssh-check.mjs <connection.json>`
checks a running host end to end over SSH, on a host started without `--application`. The UI tests that use a host are
`UITests/ConnectionAcceptanceUITests.swift`; a password or key they type can show in the log of `xcodebuild`, so write
that log to a file only its owner reads and delete it with the host's directory.
