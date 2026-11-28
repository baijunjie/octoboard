# Relay and push design

> Goal: a settled design for reaching a daemon without an SSH path of the user's own, and for notifying a phone that
> is not connected.
> Completion criteria: a design the user has confirmed, recorded in `docs/architecture.md`, stating the trust model,
> what runs where, what a relay can and cannot see, how a device is paired, how a push is triggered and what it
> carries, and what it costs to operate; followed by a development plan of its own for the implementation.

## Technical design

- [ ] **Relay**: how a phone reaches a daemon that it cannot reach over SSH, with the daemon still listening on
      loopback only.
- [ ] **Push**: how a session that starts waiting on the user reaches a suspended app through Apple's push service,
      given that today notifications are fired by a connected client.
- [ ] **Trust**: who holds which key, and what the operator of a relay or push service can read.
- [ ] **Operation**: who runs the service and what an open-source project's users do without it.

## Notes for the developer

- **Reusable capabilities**: the app's transport interface, which was kept independent of SSH so that another
  transport can be added behind it.
- **Development notes**: this milestone delivers a design only; nothing is implemented under it. The architecture doc
  states that reaching a daemon through a relay is a separate design, and that the daemon never listens beyond
  loopback.
- **Reference docs**: `docs/architecture.md` ("How another machine gets in"),
  `docs/product/who-can-reach-the-daemon.md`, `docs/product/notification-settings.md`.
