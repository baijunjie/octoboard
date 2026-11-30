# Pi sign-in routes

> Goal: confirm Pi's sign-in routes beyond xAI from the Log in dialog end to end.
> Completion criteria: each route (Anthropic, OpenAI Codex, OpenAI, GitHub Copilot, Kimi, Meta, OpenRouter) run with a
> real account ends signed in and reads as signed in; the `TODO`s naming this milestone are gone.

## Implementation plan

- [ ] Run each route to the end and confirm the exit status 0 the flow takes for a completed sign-in once a page was shown, and that Pi prints its `Logged in to` line then.
- [ ] Confirm the sign-in reading reads each provider's saved credential as signed in, including after it expires and
      Pi refreshes it.
- [ ] Remove the `TODO`s naming this milestone.

## Notes for the developer

- **Development notes**: the browser-redirect routes need the browser to reach the daemon host's port; test them on a
  local daemon.
- **Reference docs**: `docs/agent-cli-reference.md` ("Pi", "Account sign-in"); `docs/product/logging-accounts-in.md`.
