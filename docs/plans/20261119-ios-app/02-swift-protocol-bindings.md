# Swift protocol bindings

> Goal: the app's wire types are generated from the protocol's JSON Schema and obey the protocol's compatibility rules.
> Completion criteria: generated Swift types decode and encode recorded control and terminal messages in unit tests,
> including an unknown event, an unknown enum value and all three states of an update field; a check fails when the
> generated files no longer match `contracts/protocol/`.

## Technical design

- [x] A generator that reads the four schema files in `contracts/protocol/` (control input and output, terminal input
      and output) and writes Swift types for every request, reply and event.
- [x] Unknown event types and unknown fields are ignored when decoding.
- [x] A received enum keeps a value it does not know instead of failing: it maps to the fallback the protocol states,
      or is carried as unknown so that the app shows it neutrally and never acts on it.
- [x] Update fields are tri-state: absent leaves the value alone, `null` clears it, a value sets it. The generated
      types tell absent from `null`, which plain `Codable` optionals do not.
- [x] Instants are epoch milliseconds; wire paths are percent-encoded byte strings that are displayed decoded and sent
      back exactly as received.
- [x] The protocol generation the bindings were generated for is exposed as a constant, for the generation check at
      connection time.

## Implementation plan

- [x] The generator runs from a package script; generated files are committed and never edited by hand.
- [x] The verification scope treats the generated Swift files as a consumer of the protocol schema, so a schema change
      selects the iOS check.
- [x] Unit tests decode fixtures taken from the schema's own examples or from messages recorded from a daemon.

## Notes for the developer

- **Reusable capabilities**: the protocol's JSON Schema, which a daemon test renders from the wire types; the
  released-schema snapshot the daemon's compatibility guard holds the schema to.
- **Development notes**: wire types live only in the daemon's Rust types; the schema is the app's only source. The
  TypeScript UI's handling of received enums is the model for how an unknown value is typed.
- **Reference docs**: `apps/daemon/PROTOCOL.md` ("What every client implements", "Versions and compatibility"),
  `docs/conventions/protocol-and-contracts.md`, `docs/product/values-a-newer-daemon-sends.md`.
