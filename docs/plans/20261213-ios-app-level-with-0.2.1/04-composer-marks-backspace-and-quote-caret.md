# 04 The composer's leading marks, Backspace and Quote caret

> Goal: the composer's live Markdown, Backspace and Quote behave as the desktop's now do.
> Completion criteria: the app's tests cover every rule below; "In the iOS app" in `docs/product/message-composer.md`
> lists only differences that remain.

## Technical design

- [ ] Leading marks are drawn or hidden whatever the caret's position:
  - a list mark once its space is typed;
  - a heading's `#`s hidden once their space is typed;
  - `>` hidden once a space or text follows it; a lone `>` stays plain.
- [ ] The caret never rests inside leading marks.
- [ ] Lazy continuation lines are drawn outside the quote.
- [ ] Setext rules: `- ` or a lone `-` under a line of text keeps that text plain while the field is focused, inside
  quotes too.
- [ ] Backspace:
  - takes one level from a nested quote;
  - turns `>d` into `> ` rather than deleting the character;
  - takes away heading marks;
  - joins a quote's later line;
  - handles a fenced block's first line;
  - all as on the desktop.
- [ ] Quote: a caret at the end of the composer's text, or an empty composer, moves to the end of what is written; a
  caret elsewhere stays where it was.

## Notes for the developer

- **Reusable capabilities**: the composer's live Markdown styling, its list and quote editing, and the session
  composer's Quote.
- **Development notes**: blank lines between blocks are added by the daemon, so sending needs no change.
- **Reference docs**: `docs/product/message-composer.md` ("Markdown as it is typed", "Lists and quotes continue on a
  new line", "Text from elsewhere"), `docs/product/terminal-copy-paste-and-selection.md`.
