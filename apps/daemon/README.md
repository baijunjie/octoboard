# `octoboardd`

The Octoboard daemon: a headless Rust binary that runs the agent sessions and keeps all of Octoboard's data. It owns the
terminals and agent processes, receives the agents' hook callbacks, works on your repositories on behalf of the window,
and stores workspaces, projects, sessions and agent accounts in SQLite under `~/.octoboard`.

The desktop shell starts the daemon as a sidecar. For development you can run it in the foreground and
[connect the UI dev server](../../packages/ui/README.md#pointing-it-at-a-daemon). On a Linux server the release
binary also serves the UI. Both clients use the same [WebSocket and HTTP protocol](PROTOCOL.md).

## Build and run

This crate is a member of the repository's root Cargo workspace, alongside the desktop shell's Tauri crate. From the
repository root:

```sh
pnpm --filter @octoboard/daemon build:local  # Build the daemon without the browser UI.
target/debug/octoboardd             # Start it; it prints `octoboardd listening on 127.0.0.1:<port> with key <key>`.
pnpm test:rust                      # Run the Rust tests of both crates.
```

To serve the UI from the daemon, run these commands from the repository root.

```sh
pnpm install
pnpm --filter @octoboard/daemon... build
```

The `...` builds the UI package first; the binary is `target/release/octoboardd`. A plain `cargo build -p octoboardd`
embeds nothing and serves no UI. The desktop application's sidecar embeds it too, for remote access:
`pnpm --filter @octoboard/desktop build:daemon` writes the same `target/release/octoboardd` with the UI embedded,
building the UI first when `packages/ui/dist` holds no build. `cargo build -p octoboardd --features embedded-ui` embeds
whatever `packages/ui/dist` holds and fails when it holds no build. A build embedding the UI refuses while `VITE_DAEMON_KEY` or `VITE_DAEMON_PORT` is set in its
environment, since the UI build would bake it into the page the daemon serves; it cannot tell whether a `packages/ui/dist`
built earlier holds one.

A daemon started by hand uses your real `~/.octoboard` and refuses to start while another daemon holds it, such as the
installed application's. To point the UI's dev server at it, see [`packages/ui/README.md`](../../packages/ui/README.md).

A workspace-wide `cargo build` includes the desktop shell, which needs the sidecar built first.
The `pnpm test:rust` wrapper runs both crates' tests without that prerequisite.

The release build for a Linux server, statically linked against musl so that it runs on any distribution, is
`pnpm --filter @octoboard/desktop release --no-sign-update` on a Linux host of the architecture to build (it needs
`musl-gcc`, Debian and Ubuntu's `musl-tools`); it writes the archive every release publishes to
`target/linux-release/`. The [desktop scripts README](../desktop/scripts/README.md) describes it.

## Running in the background (Linux)

On a headless server the daemon runs on its own, as the owner's user, and binds its TCP listeners to `127.0.0.1`. Install the
released build, which carries the UI inside it, for your user:

```sh
curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh             # Into ~/.local/bin; run again to upgrade.
curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh -s -- --service  # Also install and start the user unit (--port N sets the daemon's own port).
```

or put a build of your own on the server (see "Build and run" above). Then:

```sh
octoboardd start                    # Start it in the background (on a port the system assigns, or --port N) and return.
octoboardd status                   # Print its pid and address; exits 3 when none runs.
octoboardd address                  # Print the browser address with its key; exits 3 when none runs.
octoboardd restart --if-safe        # Defer a restart that would or might interrupt work.
octoboardd stop                     # Stop it, which leaves every session interrupted; refuses over running work unless --force.
octoboardd --port 4000              # Run it in the foreground on that port, as a service does.
```

`start` refuses while another daemon uses the same `~/.octoboard`.

### Open the UI over SSH

1. Run `octoboardd address` on the server. It prints a private URL on standard output and an SSH forward on standard error.
2. On your computer, run that SSH command with the server's address in place of `<server>`. By default it forwards
   local port 3369 to the server's owner-only browser socket. For example, a user named `you` might run

   ```sh
   ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:3369:/home/you/.octoboard/browser.sock you@server
   ```

3. Leave SSH running and open the printed URL on your computer. The owner key in that URL normally survives restarts.
   Use `octoboardd address --rotate` to replace it and disconnect pages using the old key.

The browser socket works with the optional loopback browser port off. If you enable that port with
`octoboardd browser on`, the printed forward targets the port instead. On a shared host, another user can take
that port while the daemon is down. See [Browser access](../../docs/product/server-form.md#browser-access).

### Run as a service

Install with `--service` to set up the [systemd user unit](dist/systemd/octoboardd.service). Enable lingering
if the installer says it is off. This lets the service start at boot and keep running after logout, even on a
host where logind ends processes started from the login session.

On systemd 236 or later, session processes can run in separate `octoboard-holder-*.service` units. A compatible
daemon can take them over after a restart or crash. A holder that still runs a session inside the daemon's own
unit blocks a planned restart.

When upgrading, the installer tries `octoboardd restart --if-safe`. If it defers the restart, review the affected
work before running `octoboardd restart` interactively. An idle shell can close without a warning.
See [Upgrading](../../docs/product/installing-the-server-form.md#upgrading).

## Read next

- [The daemon on its own: its port and running as a service](../../docs/product/server-form.md),
  [its command line](../../docs/product/daemon-command-line.md),
  [planned restart and planned stop](../../docs/product/planned-restart-and-planned-stop.md),
  [who can reach it](../../docs/product/who-can-reach-the-daemon.md) and
  [the files it owns](../../docs/product/files-octoboard-owns.md)
- [The daemon's structure: modules, CLI modes, layering and shared helpers](../../docs/structure/daemon.md)
- [Architecture](../../docs/architecture.md) and the [documentation index](../../docs/README.md)

## Remote notifications (unreleased)

Without a configured service, remote notifications stay off. Local tests use a fake transport.
Before enabling live delivery, follow the
[service checks](../push-worker/README.md#production-with-workers-builds) and
[distribution instructions](../../docs/ios-testflight.md).

At startup the daemon looks in its data directory for `push-config.json`, a JSON object with exactly these fields:

- `origin` — the canonical lowercase HTTPS origin, without credentials, a path, a default port or a trailing slash.
- `topic` — the signed app's bundle identifier.
- `environment` — `sandbox` or `production`.
- `key_file` — the absolute path of a separate, owner-only regular file containing a 32-byte Ed25519 seed in
  unpadded base64url. Keep it outside shared configuration. This is the daemon's signing key, never an APNs key.

Keep both files in a private directory. A missing or invalid configuration, unsafe key or unreadable ledger leaves
the capability absent. Local diagnostics omit the values. No address is built in. An operator must authorize the
corresponding public key at the service. The daemon keeps a private ledger scoped to that key, origin, topic and
environment. Revoke existing subscriptions before changing them. On compromise remove the old public key at the
service immediately and invalidate its bindings there. Restart with a new key and pair again on the next eligible connection. Changing
the configuration alone cannot revoke old bindings. Alerts already submitted may still arrive.
