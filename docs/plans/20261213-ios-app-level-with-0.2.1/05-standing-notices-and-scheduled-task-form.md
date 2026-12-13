# 05 Standing notice summaries and the scheduled task form

> Goal: the standing notice banner and the scheduled task form match the desktop's.
> Completion criteria: the banner shows a notice's summary, offers Details only where there is more, and is announced
> as the desktop announces it; the form's order matches the desktop's; the app's tests cover both.

## Technical design

- [ ] The banner shows the notice's summary, and a nested failure by its summary.
- [ ] Details is offered only for a lone notice with a remedy or details.
- [ ] The whole message is announced, remedy and details included. The close button is described by the summary
  shown.
- [ ] The scheduled task form: the prompt, then Archive automatically, then Advanced at the end of the card.

## Handoff

- The New scheduled task screen holds its clock once, so a used-up account's note and countdown in its account
  picker stay as they were when it opened; refresh it every 30 s as the edit screen does.

## Notes for the developer

- **Reusable capabilities**: the standing notice banner and its announcer; the scheduled task form.
- **Development notes**: an announcement spoken once keeps a route back to its text (`docs/conventions/ui-accessibility.md`).
- **Reference docs**: `docs/product/standing-session-notices.md`, `docs/product/scheduled-tasks-page.md`.
