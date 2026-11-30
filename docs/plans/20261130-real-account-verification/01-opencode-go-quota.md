# OpenCode Go quota

> Goal: confirm the parts of the OpenCode Go plan quota a real Go account has not yet shown.
> Completion criteria: a non-Go key, a used-up meter and the real monthly period read as the code expects; the `TODO`s
> naming this milestone are gone.

Already measured with a real Go account (OpenCode 1.19.0): the key is saved under `opencode-go` in `auth.json`, of type
`api`; the documented endpoint answers 200 with the documented `usage.rolling/weekly/monthly` meters; `percent` is the
share used; `resetsAt` carries milliseconds; a made-up key gets 401.

## Implementation plan

- [ ] Confirm a key Go does not cover gets the documented 403 `EntitlementError`.
- [ ] Confirm a used-up meter reads `rate-limited` with the shape the reading expects.
- [ ] Confirm the monthly window's length against the real paid period, replacing the fixed 30 days if the answer or
      the console gives it.
- [ ] Remove the `TODO`s naming this milestone.

## Notes for the developer

- **Development notes**: never print or log the key while checking; read the answer with a redacting tool.
- **Reference docs**: `docs/agent-cli-reference.md` ("OpenCode"); `docs/product/account-quota-readings.md`.
