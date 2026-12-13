# 07b Recovery guidance and the prefilled issue report

> Goal: the iOS app classifies a daemon failure as the desktop does, says the remedy of one the user can resolve, and
> treats every failure with no remedy as unexpected, whose Report issue opens a prefilled, privacy-cleaned issue.
> Completion criteria: for every code, the app's classification (remedy, cause only, acknowledged notice, unexpected)
> and the guidance it shows match the desktop's; Report issue opens the issue form prefilled as the desktop's is, with
> the same cleaning; the app's tests cover the cases the desktop's tests cover. (user)

## Technical design

- [ ] The desktop's per-code failure records that classification reads (its recovery, cause-only and
  acknowledged-notice facts) reach the app through the generated daemon code catalogue.
- [ ] The desktop's classification (`classifyError`, with its special cases) ported, so a failure with no remedy is
  unexpected whatever its code, and the disk-space and access remedies apply wherever the desktop applies them.
- [ ] The remedy of an actionable failure is shown where the desktop shows its recovery guidance.
- [ ] The desktop's issue report (its privacy cleaning of paths, user names, secrets and record names, and its body
  format) ported, so Report issue opens a prefilled issue with the prefilled guidance; the bare address only where a
  prefilled one cannot be built.

## Notes for the developer

- **Reusable capabilities**: the daemon code catalogue generator, the app's failure wording (`DaemonWording`,
  `DaemonErrorWording`, `SystemFailureCause`) and its alert text with Report issue, all from the failures milestone.
- **Development notes**: until this milestone lands, the app treats only an uncatalogued failure as unexpected and
  Report issue opens the bare issue address; both are marked transitional in the docs and code, naming this doc.
- **Reference docs**: `docs/conventions/error-codes.md`, `docs/structure/ios.md` ("Wording order"); the desktop's
  errors and issue report modules.
