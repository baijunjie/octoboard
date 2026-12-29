# Documentation site structure (`apps/docs/`)

Starlight (Astro 7) builds `@octoboard/docs` as a static site in the application's 17 languages. Its guides cover
a first cross-project task, system changes, installation, the command line, individual features and remote access.
It has no backend and never connects to `octoboardd`. It is served under `/docs/` of the website's address and is deployed in the
same GitHub Pages deployment as the website ([`web.md`](web.md)), which links into it and keeps only summaries of this
content. [`apps/docs/README.md`](../../apps/docs/README.md) holds the commands and the deployment settings a developer
needs to build and preview it; what the site offers a reader (addresses, languages, the fallback to English) is in
`docs/product/documentation-site.md`.

Paths in this doc that do not start with `apps/` or `packages/` are relative to `apps/docs/`.

## Why a separate app at `/docs/`

- **A separate Starlight site rather than more Nuxt pages.** The website is built for marketing pages (no sidebar, search
  or per-topic pages), and the docs do not need to match its look, so a documentation framework replaces building
  navigation, search and a table of contents into it. Starlight was chosen over VitePress, Docus and Docusaurus for its
  built-in internationalization: it lays out right-to-left languages (Arabic) and, for a page a language does not have
  yet, shows the English page marked as untranslated, where VitePress would need a complete page set per language.
- **Served from the website's own Pages site, not a subdomain.** One repository has one Pages site and a subdomain
  would need a second repository. `.github/workflows/website.yml` builds both with the same origin and base path and
  uploads one output, with the docs' build copied into `docs/` of the website's, so the website's domain, HTTPS and base
  path handling apply to the docs unchanged. A change to this app (Markdown pages included) deploys the site, and
  `release.yml` starts the deployment after each publication.
- **One root `404.html`.** Pages serves only the root one, so a missing address under `/docs/` shows the website's 404
  page. The docs still build a 404 page of their own, once and at their root, and `src/routeData.ts` drops the language
  alternates Starlight gives it.
- **The docs' sitemap is not merged into the website's.** The website's `robots.txt` (`robotsTxt` in
  `apps/web/seo/site-seo.ts`) names the docs' own `sitemap-index.xml`.

## Directory map

| Path | Role |
|---|---|
| `astro.config.ts`, `site.config.ts` | The Astro and Starlight configuration (locales, sidebar, custom CSS, the title component, the route middleware, the redirect integration). `site.config.ts` reads the website's deployment variables (`NUXT_PUBLIC_SITE_ORIGIN`, `NUXT_APP_BASE_URL`) at build time with the website's own defaults (the `websiteUrl` of `config/app.json`, and `/`), so one deployment configures both sites, and derives the base path, `<website base>docs/`; `astro.config.ts` takes the site icon by its deployed address under the website's base, since Starlight puts its own base path in front of any address that is not a full URL |
| `locales.ts`, `sidebar.ts` | The Starlight locale table, built from the application's language list (`@octoboard/ui/languages`; English is the unprefixed root locale and the fallback, so a page a language lacks shows the English page at that language's address, marked as untranslated; every other language's path segment is its tag, as on the website, so Simplified Chinese is `zh-CN`), and the sidebar layout: groups name their pages one by one, a group's label is translated there (keyed by language tag), and a page's entry takes the page's own title |
| `redirects.ts` | The Astro integration that writes, after the build, a redirect page at every former address under the retired Chinese path segments (`zh/`, `zh-Hant/`, now `zh-CN/`, `zh-TW/`), so a link or search result that still names a former address arrives at the same page; the page is unlocalized, not indexed, and carries the visitor's query and fragment on. A copy of the website's table (`retiredLocaleCodes`) and page template (`redirectPage`) |
| `src/commands.ts` | Commands, addresses and values quoted in the guides. `commands`, `shortOptions` and `downloads` cover installation and the CLI, `tunnel` and `sshAccess` cover remote connections, `mcp` holds connection examples shared by the localized command references, and `system` covers paths and removal. Feature pages use `handoff`, `accountFolders` and `scheduledTasks` for the package directory, suggested account folders and script environment. |
| `src/content.config.ts`, `src/routeData.ts` | The content collection (a page's id keeps its locale directory's spelling, so `zh-TW/` is not lower-cased into a locale that does not exist) and the Starlight route middleware |
| `siteTitle.ts` | The localized site title: `docsWords` (the word for "Docs" in each language) and `docsTitles` (the whole title per language, with `{name}` for the product name), from which `astro.config.ts` builds Starlight's per-locale `title` |
| `src/components/Screenshot.astro` | A guide's screenshot, `<Screenshot id alt />`: imports `src/assets/features/<id>.png` and draws it with `astro:assets` at its width over the manifest entry's `scale` (so a capture shows at the UI's real size and is never enlarged, shrinking only to the column), with the 2x file as the sharper `srcset` candidate. It reads the entries' `scale` from the group manifests through `screenshots/entries.mjs`, which imports none of the capture tooling |
| `src/components/SiteTitle.astro`, `src/styles/theme.css` | The header title (the website's logo and pixel wordmark imported by their paths from `apps/web/public/` so the build bundles them, then the language's word for "Docs" from `docsWords`, in a `<site-title-fit>` custom element that scales the lockup down to fit the header's title column) and the theme (the website's accent red, also for the dark theme's accent text; the light theme's is darkened for contrast) |
| `src/content/docs/` | English pages live at the root. Each translation uses the same path under its language tag, as in `ja/index.mdx`. Pages import the product name and quoted commands, values and website addresses from `src/commands.ts`. |
| `src/content/docs/index.mdx`, `first-collaboration.mdx`, `your-system.mdx` | Start here links to the introduction, a guided comparison across two projects and a guide to system changes and cleanup, in that order. |
| `src/content/docs/install/`, `src/content/docs/command-line.mdx` | Installation groups the guides by operating system and ends with the `octoboardd` command reference. |
| `src/content/docs/features/` | The 22 feature guides appear in six groups ahead of the remote connection guides. `sidebar.test.ts` checks navigation order, translation coverage and that every feature page appears once. |
| `src/snippets/<language>/` | MDX copy several guides of one language share, written once per language outside the content collection. The three desktop connection guides share `remote-host.mdx` and `remote-login.mdx`. Each guide passes its own host and port instructions to `remote-login.mdx` through the `address` prop. The introduction and installation guides share `agent-install-links.mdx` |
| `screenshots/` | Each sidebar feature group has a manifest module that default-exports its captures. The modules in sidebar order are `collaboration.mjs`, `decisions.mjs`, `projects.mjs`, `context.mjs`, `accounts.mjs` and `automation.mjs`. |
| `screenshots/entries.mjs` | Declares `GROUPS` and documents and validates entries for both the build and the capture script. The default scale is 2. Terminal captures use 1 because the GPU renderer doubles glyph sizes at 2 in headless Chromium. Clipping adds 24 pixels of transparent margin by default, or use `padding: 0` at the window edge. |
| `screenshots/manifest.mjs` | Loads the groups, filters entries by ID pattern and builds the gallery frame address. Frames use `input=mouse` so steps do not leave keyboard focus rings. A `hover` entry moves the pointer onto its target before capture. The matching `.d.mts` files type the manifest and entries for tests. |
| `scripts/screenshots.mjs` | `pnpm --filter @octoboard/docs screenshots`: loads each entry's UI state gallery scenario in English at the entry's `scale` (2 by default), in the light theme, refuses an unknown scenario, a width or height the scenario does not exist in, a failed frame or a `[data-gallery-failure]` overlay, and writes `src/assets/features/<id>.png`. A clipped entry is captured alone over a transparent background (`isolate` hides the rest of the page and clears the backgrounds and shadows of the ancestors that reach beyond the clip, `omitBackground`), so its rounded corners show nothing of the window or a modal's backdrop; a floating layer the entry names in `keep` (a tooltip drawn in its own portal) is the only thing outside the clip that stays. It uses the gallery sweep's helpers for the dev server, the browser, loading a frame and the run's lifecycle (`packages/ui/scripts/gallery-browser.mjs`) and its heavy-step lock (`scripts/verify/lock.mjs`) |
| `src/assets/features/` | The committed screenshots the script writes, one PNG per manifest entry; the `Screenshot` component imports a page's images from here so Astro optimizes them (with `sharp`, a dependency of this package). Regenerate them with the command above after a UI change; never edit one by hand |
| `*.test.ts`, `screenshots/manifest.test.ts`, `scripts/screenshots.test.ts`, `moduleTestSupport.ts`, `scripts/screenshotsTestSupport.mjs` | The Node tests (`pnpm --filter @octoboard/docs test`, which globs `*.test.ts`, `scripts/*.test.ts`, `screenshots/*.test.ts` and `src/**/*.test.ts`): the deployment settings, the locale table, the title table (`siteTitle.test.ts`), the redirect pages, the screenshot manifest (`screenshots/manifest.test.ts`) and capture script (`scripts/screenshots.test.ts`, run against a fake browser, dev server and heavy-step slot that `scripts/screenshotsTestSupport.mjs` stands in), the quoted commands, `webParity.test.ts` (below) and `buildOutput.test.ts` (the built site; skips itself until a build exists) |

## Dependency direction

- The site reads the language list from `@octoboard/ui/languages` and the product name, repository address and default
  browser port from `config/app.json`. The test `src/docsLinks.test.ts` also reads `DOCS_LINKS` from
  `@octoboard/ui/docs-links` (`packages/ui/src/format/docsLinks.ts`). For sections the app links to, it checks that
  the English heading supplies the anchor and each translation puts the same ID on a span just before the heading.
- The docs read two images from the website (`apps/web/public/logo-640.png`, `wordmark.png`) and take its icon
  (`favicon.png`) by its deployed address instead of keeping copies; they import no website code into the Astro build. The few things the website also decides are
  copied here (the deployment settings in `site.config.ts`, the redirect page and the retired path segments in
  `redirects.ts`, the install command and the download addresses in `src/commands.ts`, the word for "Docs" in each language in `siteTitle.ts`, feature grouping, order and labels in `sidebar.ts`), and `webParity.test.ts` imports the website's modules (`apps/web/site.config.ts`,
  `seo/downloads.ts`, `seo/redirect-pages.ts`, `seo/site-seo.ts`) to compare them. It also compares the sidebar's
  guide paths and order within each group against `featureGroups` in `apps/web/seo/page-outline.ts` and checks the
  translated Docs, Features and subgroup labels against `apps/web/i18n/locales/*.json`.
- The website links to docs pages by their path (`docsPages` in `apps/web/seo/site-seo.ts`); a website test reads this
  app's `src/content/docs/` to check that every such page exists in every language. These cross-package reads are
  in `scripts/verify/scope.mjs` (`DOCS_READS_WEB`, `WEB_READS_DOCS` declared by hand; `DOCS_IMPORTS_FROM_UI` derived
  from this app's sources by `scripts/verify/ui-imports.mjs`), which selects the docs checks when one of those files
  changes.
- `src/commands.test.ts` checks the CLI's short options and uninstall command against `apps/daemon/testdata/docs_short_options.json` and `docs_uninstall_command.json` (`DOCS_READS_DAEMON`). It also checks installation and cleanup details against `apps/web/public/install.sh` (`DOCS_READS_WEB`) and the shell's `testdata/docs_system_paths.json`, `tauri.conf.json` and `windows/installer-hooks.nsh` under `apps/desktop/src-tauri/` (`DOCS_READS_NATIVE`). Each Rust crate tests its own fixtures against its implementation.
- The screenshot script imports `packages/ui/scripts/gallery-browser.mjs` and `scripts/verify/lock.mjs`, and its
  manifest module imports the first for the wildcard matcher; both are named in `DOCS_RUNS_UI_GALLERY`, which selects
  the docs checks when either changes. The script needs the UI package's Playwright and Vite (resolved from `packages/ui`, whose
  dev server it starts), so it runs only where the UI package's dependencies are installed, and it reads the gallery's
  scenarios from the served gallery rather than importing them.

## Where new code goes

- A page: `src/content/docs/<path>` in English, its translation at the same path under the language's directory; a
  language without it shows the English page. List the page in `sidebar.ts`, whose groups name their pages one by one,
  and, when the website links to it, in `docsPages` in `apps/web/seo/site-seo.ts` (which then needs the page in every
  language).
- A screenshot: an entry in `screenshots/<group>.mjs` (the group of the feature's sidebar subgroup), then run
  `pnpm --filter @octoboard/docs screenshots --only <id>` and show it in the page with `<Screenshot id="<id>" alt="…" />`.
- A command, address or value a page quotes: `src/commands.ts`, not the page.
- Copy several guides of one language share: `src/snippets/<language>/`, imported by each guide of that language.
- A new language: its row comes from `@octoboard/ui/languages` through `locales.ts`; the sidebar's translated group
  labels in `sidebar.ts` are typed per language.
- Anything the website also decides: the copy goes here and the comparison into `webParity.test.ts`.

## Shared entry points

| Need | Entry point |
|---|---|
| The commands, addresses and values a page quotes | `src/commands.ts` |
| Where the docs are served (origin, base path) | `site.config.ts` |
| Locale table | `locales.ts` |
| Sidebar groups and their translated labels | `sidebar.ts` |

Checks: `pnpm --filter @octoboard/docs typecheck` (`astro check`), `build` and `test`, and the repository's lint over
`apps/docs`; `pnpm verify` runs them in that order when the app is in scope.
