# 03 The @ picker's order and the folder itself

> Goal: the composer's `@` picker lists what the desktop's lists, in the desktop's order.
> Completion criteria: sessions come before files, and a walked-into folder offers itself as a mention; the app's
> tests cover both.

## Technical design

- [ ] Sessions are listed before files.
- [ ] Once a directory has been listed, a "This folder" row (`composer.mention.thisFolder`) inserts that directory's
  chip.
- [ ] "In the iOS app" in `docs/product/message-composer.md` no longer contradicts the desktop's picker.

## Notes for the developer

- **Reusable capabilities**: the mention picker and its view, and the composer's chips.
- **Reference docs**: `docs/product/composer-mentions-and-skills.md`, `docs/product/message-composer.md`.
