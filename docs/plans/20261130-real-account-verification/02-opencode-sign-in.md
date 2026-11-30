# OpenCode sign-in

> Goal: confirm OpenCode's ChatGPT and GitHub Copilot sign-ins from the Log in dialog end to end.
> Completion criteria: each route, run from the Log in dialog with a real ChatGPT Plus/Pro and a real Copilot account,
> ends signed in with the credential OpenCode saves itself; the `TODO`s naming this milestone are gone.

## Implementation plan

- [ ] Run the ChatGPT headless route to the end; confirm the success line and exit status the flow waits for.
- [ ] Run the GitHub Copilot route to the end the same way.
- [ ] Confirm the sign-in reading reads each saved credential as signed in.
- [ ] Measure the device codes' lifetime and set the flow's wait to match if it differs from the declared one.
- [ ] Remove the `TODO`s naming this milestone.

## Notes for the developer

- **Development notes**: OpenCode 2 is driven the way 1.x is, its `auth login` menus unmeasured (see "Open" in
  [README.md](README.md)); confirm them when an account runs it.
- **Reference docs**: `docs/agent-cli-reference.md` ("OpenCode"); `docs/product/logging-accounts-in.md`.
