# Internationalization in code conventions

How code produces text the user reads. How copy is worded and translated is the
`knowledge-i18n-copy` skill; coded daemon failures are `docs/standards/error-codes.md`. Paths are under
`packages/ui/src/i18n/` unless they say otherwise.

## General principles

- **Every string the user reads is a catalog message, and English is the source.** Text in code ships untranslated.
- **A sentence is one message.** Word order, particles and cases differ by language, so code never assembles one.

## What is translated, and where it lives

- **Every string the user reads in `packages/ui` is a message in `messages/en.ts` and in every catalog registered in
  `CATALOGS`**: labels, tooltips, accessible names, toasts, notifications and the native menu's labels.
- **Text the desktop shell writes with no UI to word it is in the shell's native catalogs**
  (`apps/desktop/src-tauri/localizations/<tag>.json`; the Windows installer's own text is an NSIS `LangString` in
  `windows/installer-hooks.nsh`), with the same terms as the UI's catalogs; they have no plural selection, so a count is
  worded as a label form (`More: {count}`) in every language.
- **A language is identified everywhere by its tag in `languages.ts`** (Chinese is `zh-CN` and `zh-TW`); only the macOS
  bundle maps them to Apple's identifiers, in `apps/desktop/scripts/native-localizations.mjs`.
- **Only what the user reads in Octoboard's own UI is translated.** Text aimed at an agent (a console session's
  instructions, tool descriptions and replies, launch prompts) stays English and is not catalog copy, and a report
  page's content is not localized; see `docs/product/language.md`, "What follows the language".
- **A provider's own copy (`provider.<id>.*`) lives in that provider's presentation module, not in the core catalogs**
  (`docs/standards/provider-neutral-core.md`).
- **A HeroUI part given no visible text gets a catalog message of your own.** It may hardcode an English string
  (`Tag.RemoveButton` "Remove tag", `CloseButton` "Close"), which both ships untranslated and shadows the name
  react-aria would supply; pass your message over it. React-aria's built-in
  names have no hi, id, th or vi text and fall back to English, so pass a catalog message through its own prop
  (`incrementAriaLabel`, `aria-label`) wherever react-aria would supply a name.

## Looking messages up

- **A component looks a message up through `useT()`** (`react.tsx`); the module-level `t()` (`language.ts`) is only for
  text built outside render, such as code outside React or a notification raised from an effect, which reads the
  language at that moment. A component rendering with `t()` keeps the old language after the user switches, with no
  error.
- **A helper that returns display text takes the `Translate` function as its first parameter** (`statusLabel(t, status)`
  in `sessions/sessionLabel.ts`); a module-level table (options, menu items, rows) stores a `PlainMessageKey` and looks
  it up at render, never text resolved when the module loads.
- **Markup inside a sentence goes through `<Message id params>`**, so the translation decides where it goes.
- **Anything that depends on a count is a plural message selected by `count`**, never `count === 1 ? ... : ...` or an
  `s` appended after a placeholder; a message with a second number words that one without agreement, as a label form
  (`Removed: {removed}`).
- **Two whole sentences in one paragraph are joined by `common.sentenceSeparator`**, never a hard-coded space: the
  separator is the language's (none after 。), and VoiceOver drops a text node that is only whitespace, so the space
  belongs to the text node of the sentence after it (`<Message>` keeps a separator between two placeholders out of a
  node of its own where it can). A state said in one breath elsewhere is a `.sentence` message of its own, not two
  messages joined.
- **Case-insensitive comparison of text the daemon also folds uses `toLowerCase()`**, never `toLocaleLowerCase()`
  (project and agent tags, account names, anything the daemon deduplicates with Rust's `to_lowercase()`). Under a
  Turkish locale `I` folds to `ı`, and the UI and daemon then disagree on duplicates. Locale-aware forms are for
  comparisons that concern only the user's own language, as `ConfirmDialog`'s typed word does.

## Keys

- **A change of meaning rewrites the message in every catalog in the same change**, the iOS app's own
  (`apps/ios/App/Localizable.xcstrings`) included, unlike the skill's "Changing existing copy" (a new key, the old one
  left): every catalog is in the repository and changes together, so nothing outside is matched by key. The key changes
  with the message only where it says what the message says (such as `othersActive` for a sentence now about sessions
  waiting), so it does not go on naming something else; a key naming the message's place or role stays. Polish keeps the
  key. A new key is also for the uses of a shared key that change, moved to it while the other uses keep the original.

## Placeholders and numbers

- **Global placeholders (`{appName}`, the product names, `{osName}`, the platform words) are filled by `format` and
  `<Message>`; a caller never passes them.**
- **A word a language's vocabulary in `src/i18n/platformTerms.ts` provides is used through its placeholder, never
  written out** (Japanese and Korean `{appWindow}`, with a form such as `{appWindowWith}` where the sentence needs
  one): the vocabulary differs between the daemon host's systems, and a literal word is right on only one of them.
- **A number, date or measurement enters a message through a placeholder**, formatted by `format` (numbers) or `Intl`
  and the helpers in `src/format/`.
