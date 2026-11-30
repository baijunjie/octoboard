# Copilot paid quota

> Goal: confirm GitHub Copilot CLI's paid-plan quota against real paid accounts.
> Completion criteria: a paid account (Pro or Pro+, and a Business or Enterprise seat where available) shows the Plan
> window the CLI's `/usage` shows; the Session and Weekly limits show when the service reports them; an unlimited plan
> shows no Plan window; the `TODO`s naming this milestone are gone.

## Implementation plan

- [ ] Compare the real quota projection of a paid account with the one the reading was built from; adjust to any
      difference, including the reset fields.
- [ ] Find out which accounts get the Session and Weekly limits, and whether a reading that sends no prompt receives
      them; if it never does, drop those windows rather than keep them always empty.
- [ ] Check a Business or Enterprise seat for a pooled budget shape.
- [ ] Check a used-up budget with additional paid usage on, and with it off.
- [ ] Remove the `TODO`s naming this milestone.

## Notes for the developer

- **Reference docs**: `docs/agent-cli-reference.md` ("GitHub Copilot CLI", "Plan quota");
  `docs/product/account-quotas.md`.
