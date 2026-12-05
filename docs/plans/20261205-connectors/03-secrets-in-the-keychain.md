# Connector secrets in the system keychain

> Goal: a connector's environment and header values can be secrets kept in the system keychain, with only a reference
> in `octoboard.db`, and are put into the launch when the connector is given.
> Completion criteria: daemon tests (with the keychain behind a test double) show a secret stored, referenced, given to
> a launch, replaced and removed with its connector; the database never holds the value; the wire never carries it back,
> only whether it is set.

## Technical design

- [ ] A secret value kind beside plain text and `${VAR}`: setting it stores the value in the system keychain (macOS
  Keychain, Windows Credential Manager, Linux Secret Service) under an Octoboard-owned entry, and the connector keeps
  only the reference.
- [ ] Reading a connector over the protocol shows a secret as set or not set, never its value.
- [ ] A launch reads the secret when it gives the connector; a secret that cannot be read leaves the connector out of
  that launch and is logged.
- [ ] Deleting a connector, or replacing or clearing a secret, removes the keychain entry.

## Implementation plan

- [ ] Add keychain storage to the platform layer for each system, behind one interface the library uses.
- [ ] Extend the connector definition and its create and update requests with secret values.
- [ ] Read secrets in the launch's connector conversion from
  [02-launch-injection-and-precedence.md](02-launch-injection-and-precedence.md).

## Notes for the developer

- **Reusable capabilities**: the platform layer already reads the system keychain for agents' credentials; storing an
  entry of Octoboard's own there is new.
- **Development notes**: OS-specific code lives only in the platform layer (the daemon's layering tests enforce it);
  the uninstall clean-up should list the keychain entries Octoboard created.
- **Reference docs**: `docs/structure/daemon.md` ("Dependency direction"), `docs/conventions/daemon-processes-and-io.md`,
  `docs/product/files-octoboard-owns.md`, `docs/product/clean-up-before-uninstalling.md`.
