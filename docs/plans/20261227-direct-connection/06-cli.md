# Headless owner commands

> Goal: Manage the running daemon from a local or SSH terminal without a graphical session.
> Completion criteria: Linux service and background tests, desktop-host tests and scripted output fixtures pass.

## Technical design

- [ ] Offer the same octoboardd direct commands on Linux, macOS and Windows to the daemon's OS user.
      Use the existing authenticated running-daemon lookup. Never start an extra daemon or alter its
      supervisor. Report stopped, handover, wrong user, incompatible and unsupported hosts distinctly.
- [ ] Define `status`, `on`, `off`, `pair`, `list` and `revoke <device-id>` under that prefix.
      Use the same confirmations and effects as Access. Include a service address option on enablement.
      List stable IDs, names, timestamps and source. Say at `octoboardd address --rotate` that it
      covers browser and SSH access only.
- [ ] Render the short-lived invitation with the terminal QR style of `octoboardd connection`.
      Support explicit `pair --text` for the URI alone. Require explicit secret output when redirected.
      Keep existing SSH connection output unchanged. Warn about scrollback and recorded terminals.
- [ ] Support `--json` for single machine-readable results, diagnostics on stderr and nonzero failures.
      Require explicit confirmation for unattended changes. For scripted pairing return a pending handle
      and deadline, then require a separate approve or reject operation bound to the observed phone and
      matching code. Never auto-approve the first scanner or put invitation secrets in process arguments.

## Implementation plan

- [ ] Exercise terminal and pipe output, expiry, cancellation, invalid IDs, races and permission failures.
      Test systemd user service and background start, planned restart and SSH logout. Persist enabled state
      across starts, invalidate pending invitations and keep the daemon's existing lifetime rules.
      On desktop test against the application-managed daemon and its shutdown.

## Notes for the developer

Reuse CLI owner lookup, connection details and terminal QR rendering. See docs/product/daemon-command-line.md,
docs/product/server-form.md and docs/standards/daemon-processes-and-io.md.
