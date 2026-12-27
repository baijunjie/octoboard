# Settings → Access

> Goal: Let the owner manage Direct from the main window, owner remote window and owner browser.
> Completion criteria: Gallery and interaction tests cover all three surfaces, denials and independent switch combinations.

## Implementation plan

- [ ] Add Direct connection, initially off. In the browser expose only this Access group. In remote
      windows keep the other groups read-only and adjust the page introduction. Gate by authenticated
      capability, including a Linux target. Keep controls unavailable if capability is absent.
- [ ] Confirm enablement with target, command authority, network disclosure and consequences. Show service
      status, self-hosted origin and a fresh short-lived QR on activation. On revisiting require explicit
      issuance. Mask on dismissal, cancellation, disconnect, expiry or use. Never include it in SSH Copy.
- [ ] Confirm the requesting phone and matching code. Warn on disable and per-device revocation, name
      affected connections and restore focus. Render the [roster and notice](../../../contracts/direct/v1/management.json) consistently,
      including source and time, with a persistent review path after transient notifications disappear.
- [ ] Split Access into tabs so Direct has one of its own. Keep the shared key and its rotation with browser and SSH
      access only, named for them, and never mention that key on the Direct tab. Test all eight
      switch combinations, stale writes, pending states, simultaneous windows, disconnected services,
      keyboard operation, announcements, localization, narrow layouts and aligned controls.

## Notes for the developer

Reuse RemoteAccessSection, AccessSwitchRow, shared dialog and error components. Keep data on the daemon
protocol. See docs/product/remote-access-settings.md, docs/product/remote-daemons.md,
docs/standards/ui.md, docs/standards/ui-components.md, docs/standards/ui-code.md,
docs/standards/ui-accessibility.md and docs/standards/desktop-shell.md.
