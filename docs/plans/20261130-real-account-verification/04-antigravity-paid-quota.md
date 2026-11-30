# Antigravity paid quota

> Goal: confirm Antigravity CLI's Pro and Ultra quota windows against a real paid account.
> Completion criteria: a Pro or Ultra account shows each model group's five-hour and weekly windows as the CLI's `/usage`
> shows them; the `TODO`s naming this milestone are gone.

## Implementation plan

- [ ] Read a paid account's JSON `/usage` and confirm the five-hour bucket's `window` name and that the five-hour limit
      is per model group; adjust the reading to any difference.
- [ ] Confirm whether a bucket ever carries `remaining_amount` in place of `remaining_fraction`, and read it if so.
- [ ] Record the shape of `/credits` on a paid account, for a later decision on showing AI credits.
- [ ] Remove the `TODO`s naming this milestone.

## Notes for the developer

- **Reference docs**: `docs/agent-cli-reference.md` ("Plan quota on Google AI Pro and Ultra, and AI credits");
  `docs/product/account-quotas.md`.
