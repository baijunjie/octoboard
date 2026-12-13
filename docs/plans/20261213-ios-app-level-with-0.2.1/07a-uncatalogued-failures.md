# 07a Failures the app has no words for

> Goal: a daemon failure the app has no words for is said as the desktop says it, never by the daemon's English text
> inside a translated sentence.
> Completion criteria: everywhere the app words a daemon failure, an uncatalogued failure (or one nested in a catalogued
> one) is worded by the desktop's generic sentences, with the daemon's English only on a detail line; the app's tests
> cover the cases the desktop's do.

## Technical design

- [ ] The desktop's classification of a failure with no catalogue entry (`classifyError`) and its generic sentences,
  whole and in a summary, ported to the app's failure wording.
- [ ] A failure nested in a catalogued one, of a code the app has no words for, is worded by the generic sentence in
  the outer sentence's place, in the whole message and in its summary.
- [ ] The daemon's English text goes only on a detail line, as `docs/conventions/error-codes.md` requires.
- [ ] Docs that state the iOS app shows the daemon's own text for such failures describe the new behaviour.

## Notes for the developer

- **Reusable capabilities**: the app's daemon failure wording (`Localizer` and its error records) and the shared
  strings generator.
- **Development notes**: the desktop passes its generic sentence into `daemonMessage` as the `uncatalogued` callback;
  follow what that callback receives and returns.
- **Reference docs**: `docs/conventions/error-codes.md`, `docs/product/standing-session-notices.md` ("What it says"),
  `docs/structure/ios.md` ("Wording order").
