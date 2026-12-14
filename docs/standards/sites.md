# Site conventions

The rules for the two static sites: the Nuxt website (`apps/web/`) and the Starlight documentation site (`apps/docs/`).
Placement and the shared entry points are in `docs/structure/web.md` and `docs/structure/docs.md`; how copy is worded and
translated is in the `knowledge-i18n-copy` skill. Paths are relative to the site's directory unless they start with
`apps/`, `packages/`, `scripts/` or `docs/`.

## General principles

- None beyond [P2](principles.md) and [P3](principles.md) for the website.
- **The documentation site keeps Starlight's own components and look.** The accent comes only from the
  `--sl-color-accent*` tokens in `src/styles/theme.css`, which may also carry narrow readability fixes (a minimum width
  for table cells, say), and the header changes only through the `SiteTitle` override
  (`src/components/SiteTitle.astro`).

## Website

- **The website imports from `@octoboard/ui` only the subpaths its `exports` map names, and hosts the React preview in
  an iframe; it never imports UI components.** The website is a separate build with a different framework, and the
  `exports` map is the contract between the two.
- **Links to the documentation site are built with `docsPath` from `docsPages` (`seo/site-seo.ts`), never hard-coded.**
- **A feature app view (`packages/ui/src/website-preview/features/`) that reuses an application message also shows
  what that message refers to** (a row "below", a chosen option), or uses a message that points at nothing outside
  itself: the view is a still picture, and a reference to a missing part reads as a broken one in every language.
- **An icon is a local SVG in `app/assets/icons/` drawn by `SiteIcon.vue`, from one of the sources
  `docs/structure/web.md` lists; a new source adds its licence or attribution file to `public/licenses/`.**

## Documentation site

### Quoted values and names

- **A command, value or address a page quotes comes only from `src/commands.ts`**, never written out in the page, so one
  change reaches every page and language. The rule covers what Octoboard itself decides (its commands, port, addresses,
  its data paths, the folders it suggests); a name another program defines (an agent's `CLAUDE.md` or `/status`, the
  system's `PATH`, `git status`) is written in the page, as a technical value.
- **A value `src/commands.ts` copies from the daemon or the UI names its source in a comment**, and is taken from a
  shared source where one exists (`config/app.json`, as the default port is), so whoever changes the source finds the
  copy.
- **The product name in a page body is `{productName}`**, never the literal name.
- **A UI name cited from the app is the catalog's text in that language, set in bold with `<strong>`, never `**…**`,**
  in every language: Markdown emphasis next to CJK text parses only with spaces around it, which the Chinese copy rules
  forbid. Alt text takes no markup; it quotes a name in the language's quotation marks instead. A catalog message with a
  platform placeholder (`{systemSettings}`, `{settingsApp}`, `{trash}`, `{menuBarIcon}`, ...) reads differently on each
  system, so it is resolved for each operating system the sentence describes: the term each system takes is in
  `packages/ui/src/platform/host.ts`, each language's word for it in `packages/ui/src/i18n/platformTerms.ts`. A menu or
  settings path is written `A › B` from the catalog's own names.
- **A technical value (an address, path, command, port, `127.0.0.1`) is `<code dir="ltr">`, not a backtick span**,
  inside Asides, lists and tables too, so it keeps its order inside a right-to-left paragraph of the Arabic pages.

### Pages, snippets and links

- **A sidebar entry takes its page's title, and a group's label is translated in `sidebar.ts` per language tag.** No
  per-entry label override is kept: it would drift from the page's own title.
- **Copy several guides share goes in `src/snippets/<language>/`**, imported by each guide of that language. A language
  that translates a guide adds its own copy of the snippets that guide imports; it never imports another language's.
- **Where prose refers to another guide by its title, the title links to that guide.** Where a link does not fit (a
  heading, a code block), the prose names the method in plain words instead of the bare title.
- **In a translated page, an anchor uses the target heading's slug in that language**: Starlight derives a heading's id
  from its text, so an English fragment copied into a translation is a broken link (it is right only where that language
  has no translation of the target page). Retitling a heading changes the anchors to it.

### Features pages

- **A Features page separates what the feature does from why it is designed that way.** After the opening paragraph and
  the lead screenshot come "What it does" (the feature's behaviour, rules, values and limits, closing with its Limits
  aside or "Its limits" point where it has limits), then "Why it works this way", the how-to sections ("How to use it",
  or sections named for each task) and "Next"; a translation uses the same headings in its language on every page. A
  caution that applies only to one how-to section's steps stays in that section.
- **"Why it works this way" holds only design choices a reader would not expect or could take for a defect**: a
  deliberate restriction, a trade-off, a difference from how the agent's own program or a common tool behaves, which
  computer something runs on, what is never read, stored or sent. Each point states the choice and its reason. A point
  that only describes what the feature does, or a choice whose reason the product docs do not give, belongs in "What it
  does", and a page with no qualifying choice has no "Why it works this way" section: a reason invented for ordinary
  behaviour buries the ones that matter.

### Screenshots

- **A page's screenshot is a capture of a UI state gallery scenario** listed in `screenshots/<group>.mjs` and written by
  `pnpm --filter @octoboard/docs screenshots`, never a hand-made or hand-edited image; a translated page shows the
  English capture and translates only the alt text and the caption.
- **Alt text describes only what the image shows**, in the page's language.
- **A capture shows what the text describes and nothing that distracts from it:** no stress-test data (long
  right-to-left or CJK names, fixture file names), no tooltip over the control the text names, no cut-off key content.
  Where no scenario shows the state cleanly, a scenario is added for it.
- **A page shows a capture with `<Screenshot id alt />`, never a Markdown image:** the component sizes it to the UI's
  real size, which a Markdown image does not.

### Look and feel

- **The UI conventions bind the site in part:** the contrast thresholds of `docs/standards/ui.md` (held as
  references, "Conformance level and exceptions"), and the pointer target size (24 by 24 CSS pixels, "Pointer target
  size") and text direction rules ("Text direction") of `docs/standards/ui-accessibility.md` apply to the site's own
  styling and markup; their component rules are for `packages/ui`.
