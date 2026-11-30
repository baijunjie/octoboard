# Qwen subscription sign-in

> Goal: confirm Qwen Code's subscription sign-in from the Log in dialog end to end.
> Completion criteria: with a real Qwen Plus or Pro subscription, the route ends signed in, the account's own
> `settings.json` selects the subscription, and a session on the account runs on it; an account without the plan gets
> the no-subscription refusal; the `TODO`s naming this milestone are gone.

## Implementation plan

- [ ] Run the route to the end and confirm the activation writes to the account's `settings.json`, honouring its
      configuration directory.
- [ ] Confirm the refusal for an account with no Plus or Pro plan.
- [ ] Measure the device code's lifetime and set the flow's wait to match if it differs from the default.
- [ ] Remove the `TODO`s naming this milestone.

## Notes for the developer

- **Reference docs**: `docs/agent-cli-reference.md` ("Qwen Code", "Sign-in"); `docs/product/logging-accounts-in.md`.
