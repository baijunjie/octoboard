# Devices, QR and the SSH transport

> Goal: the app keeps a list of devices, adds one by scanning the connection details' QR code, and opens an
> authenticated protocol connection to that device's daemon over SSH.
> Completion criteria: scanning the QR code shown by a desktop daemon with remote access on, and the one printed by
> `octoboardd connection` on a server, each adds a device; connecting receives the daemon's `hello` and shows the device
> as connected with the daemon's version; a second connect logs in with the device key without asking for a password;
> two devices stay connected at the same time; every failure listed below shows its own message. Scanning is verified
> on a real device. Unit tests cover the QR parser, the `address --json` outcomes and the generation check.

## Technical design

- [x] **Device**: a saved remote daemon, with the fields the desktop application's saved daemon has (name, user, host,
      port, pinned host key fingerprint, `octoboardd` path). The list supports add, edit, remove and connect.
- [x] **Adding by QR**: the system data scanner reads `octoboard+ssh://<user>@<host>:<port>?fingerprint=…&octoboardd=…&name=…`.
      Values are percent-decoded, an IPv6 host is bracketed, unknown fields are ignored, and `fingerprint`,
      `octoboardd` and `name` may each be absent. The same text can be pasted or the fields typed by hand.
- [x] **Host key**: checked against the fingerprint from the QR; with none, the user confirms the key at the first
      connection and it is pinned. A changed key refuses the connection.
- [x] **Authentication**: password, keyboard-interactive answered with the password, and public key. A password is
      held in memory for one connection's reconnects only and never stored. Keyboard-interactive is dropped: SwiftNIO
      SSH has no such method (see "Keyboard-interactive sign-in" under "Open" in the plan's README).
- [x] **Several devices at once**: each device's connection is independent of the others; any number of saved devices
      can be connected at the same time, and the list shows each one's connection state.
- [x] **Device key**: after the first login the app makes an Ed25519 pair for that device, keeps the private key in
      the Keychain, readable only on this device while it is unlocked and never synced, and appends the public key to
      the host's authorized keys, tagged as the desktop application tags its own. Removing a device removes its
      private key.
- [x] **Finding `octoboardd`**: the path from the QR, else the locations the desktop application probes, with commands
      written for the remote shell (POSIX, cmd or PowerShell).
- [x] **Owner key**: read with `octoboardd address --json` over each new SSH connection and never stored. Exit statuses
      map to distinct outcomes: no daemon (offer to start it), no owner endpoint (remote access is off, or a build
      without the UI), endpoint cannot be reached, the desktop application is not running, and any other failure.
- [x] **Generation check**: a daemon of another protocol generation is refused, showing both versions, without
      reconnecting.
- [x] **Protocol connections**: each HTTP or WebSocket connection runs over one `octoboardd proxy` exec, with a
      loopback `Host`, no `Origin` header and the owner key in the query string.
- [x] **Reconnecting**: after a drop the app reconnects with the desktop remote window's backoff and waits longer after
      an authentication or host key refusal; a rotated owner key is read again.

## Implementation plan

- [x] The transport is a package of its own behind an interface the rest of the app uses to open a control or terminal
      connection, so that later milestones and a future relay do not depend on SSH.
- [x] Tests of the connection flow run against a scripted SSH endpoint or recorded exchanges, not a live host.

## Notes for the developer

- **Reusable capabilities**: the desktop shell's remote module is the reference implementation of every step here
  (tunnel, SSH authentication, device keys, locating `octoboardd`, the outcomes); the UI's connection-details parser is
  the reference for the QR text; Citadel for SSH; VisionKit's data scanner for the QR.
- **Development notes**: the daemon refuses any `Host` that is not loopback and any request carrying `Origin`; check
  what the chosen WebSocket client sends before building on it. Off the local network the `.local` host in a QR does
  not resolve, so the host must stay editable. The camera permission needs its usage string.
- **Reference docs**: `apps/daemon/PROTOCOL.md` ("Who may connect", "`octoboardd proxy`, `address --json` and
  `connection`"), `docs/product/remote-daemons.md`, `docs/product/who-can-reach-the-daemon.md`,
  `docs/product/remote-access-settings.md`, `docs/product/daemon-command-line.md`,
  `docs/product/remote-devices-page.md`, `docs/architecture.md` ("How another machine gets in").
