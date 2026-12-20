# Octoboard desktop application

The desktop application for macOS and Windows: a Tauri 2 shell around the Octoboard interface. It opens the window and,
on macOS, the native menu, starts the `octoboardd` daemon as a sidecar, keeps running behind a menu bar icon (in the
notification area on Windows) when you choose that, and installs its own updates. The interface itself is [`packages/ui/`](../../packages/ui/README.md), bundled into the application at
build time; it talks to the daemon ([`apps/daemon/`](../daemon/README.md)) only over the daemon's own protocol.

Both are in beta. On macOS it runs on macOS 11 or later, and the release build is one universal bundle for Apple
silicon and Intel. On Windows it runs on Windows 10 version 21H2 or later, and the release build is an NSIS installer per
architecture, `Octoboard_<version>_x64-setup.exe` and `Octoboard_<version>_arm64-setup.exe` (for Windows 11 on Arm, built
natively), each of which installs per user and downloads
Microsoft Edge WebView2 if it is missing. The Windows installer is not
code-signed yet, so Microsoft Defender SmartScreen may show "Windows protected your PC" on a downloaded copy; "More
info", then "Run anyway" installs it. Installing it as a user is described in the
[root README](../../README.md#installing-on-windows).

## Develop

Run these commands from the repository root on macOS or Windows.

```sh
pnpm install
pnpm --filter @octoboard/desktop build:daemon
pnpm --filter @octoboard/desktop tauri dev
```

`tauri dev` starts Vite on port 5174 and opens the desktop window. It uses the sidecar already in
`src-tauri/binaries/`. Rerun `build:daemon` after daemon changes. To refresh the UI served by the sidecar to
browsers as well, run `pnpm --filter @octoboard/desktop build:tauri`. A regular dev window loads its UI from Vite.

The desktop app and a standalone daemon share `~/.octoboard` by default. Quit any running instance before testing
against that directory. The Rust tests run from the repository root with `pnpm test:rust` and need no sidecar.

## Build and install

Run these scripts from `apps/desktop/`.

- `pnpm build:app` — builds the macOS application without Developer ID signing for local verification.
- `pnpm install:macos` — builds, signs and installs the application locally. Put `APPLE_SIGNING_IDENTITY` (a signing
  certificate in your keychain) in the gitignored repository-root `.env.secret`, copy
  [`.env.local.example`](../../.env.local.example) to `.env.local` and set `OCTOBOARD_INSTALL_DIR` to an absolute
  directory, quit any running Octoboard, then run it. It needs Xcode 26 selected as the developer directory.
- `pnpm release:version <version> --notes-file <path>` — prepare and push a version from the clean main checkout.
  By default CI publishes the signed and notarized macOS app, Windows installers and Linux server archives.
  Use `--platforms` to select a subset. The notes path is relative to the repository root, or absolute.
  Add `--dry-run` to preview the release without changing files or refs.
- `pnpm release` and `pnpm publish-release` — build and publish a signed release manually.

How each script works, the release signing modes and the tag-driven release are in
[`scripts/README.md`](scripts/README.md).

## Read next

- [What the application does from launch to quit](../../docs/product/application-lifecycle.md) and [in-app
  updates](../../docs/product/in-app-updates.md)
- [The shell's structure: directories, IPC surface and where new code goes](../../docs/structure/desktop.md)
- The [documentation index](../../docs/README.md)
