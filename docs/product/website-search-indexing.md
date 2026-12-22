# Website search indexing

## Search indexing and agent-readable copies

Search indexing, live retrieval by agents, and use of the pages for model training are allowed.
`robots.txt` at the deployment root allows the whole site and does not disallow the Markdown copies.
It sets `Content-Usage` to `train-ai=y` and `Content-Signal` to `search=yes, ai-input=yes, ai-train=yes`,
and names two sitemaps by absolute URL: the website's `sitemap.xml`, and the documentation site's own sitemap index at
`docs/sitemap-index.xml` under the deployment root (see "Search indexing" in `docs/product/documentation-site.md`).

The published host does not send `X-Robots-Tag`, `Link`, or `Vary`, and it does not negotiate
`Accept: text/markdown`. A Markdown copy is its own URL. The response is not marked `noindex`, so the
copy can be indexed beside its HTML page.

`sitemap.xml` lists each homepage and download URL once, for every language (34 URLs), and nothing else; the privacy page is not
listed (see below), and neither are the fixed download addresses (see `docs/product/website-download-page.md`, "Fixed
download addresses"). Each entry carries an
alternate for every language and an `x-default` alternate. The language value is the BCP-47 tag identified in
`docs/product/website.md`, "Pages and languages": each language's tag, which is also its route prefix
(Simplified Chinese `zh-CN`, Traditional Chinese `zh-TW`).
`x-default` is the unprefixed English URL of that page. Every listed URL ends with a slash. Entries carry no `lastmod`
and no image entries. The standalone product preview is not listed and requests `noindex`. The error page is not listed;
see `docs/product/website.md`, "Missing pages and errors". Neither are the redirect pages in "Pages and languages" in
`docs/product/website.md`. `sitemap.xml` is the website's only sitemap: it has no sitemap index and no per-language
sitemap, and it lists no documentation site page. It references an XSL stylesheet published at `__sitemap__/style.xsl` under the deployment
root, so a browser opening it shows its entries as a table.

The privacy page, in every language, asks not to be indexed: it carries `<meta name="robots" content="noindex, follow">`
and is not in the sitemap, and its head names no canonical URL and no hreflang alternates. It stays reachable and linked
from the footer. Its head does not link its Markdown copy as an alternate, so search engines are not pointed at it from
this page. The copy itself stays published and listed in the agent-readable files below; the published host cannot mark
it `noindex`.

Each other HTML content page, in every language, has an absolute canonical URL with a trailing slash, and
hreflang alternates for the HTML versions, also with trailing slashes. `x-default` is again the
unprefixed English URL of that page. Those alternates use the same BCP-47 tags as the sitemap, and the
HTML page adds one tag that repeats an existing URL: `zh` is the Simplified Chinese page, the same URL as `zh-CN`. The
redirect pages in "Pages and languages" in `docs/product/website.md` are not among the alternates.
The sitemap does not include `zh`. Portuguese uses `pt` in both the HTML alternates and the sitemap.

Each localized homepage SEO title names Claude Code and Codex and highlights lightweight coordination.
The description covers cross-project work in an open-source workspace, the agents' native terminal interfaces,
the macOS and Windows apps and the Linux server. It names Claude Code, Codex, Grok Build, Antigravity CLI,
GitHub Copilot CLI, OpenCode, Qwen Code and Pi. Each language's download page has its own SEO title, naming the download of Octoboard for macOS, Windows and Linux, and SEO
description, offering the macOS or Windows app or the Linux server installed with one command, free and open source
under the MIT License. These localized titles and descriptions
are used in the HTML metadata, social metadata, structured data and agent-readable page listings. The visible homepage
headings and share-image text retain their own wording.

Open Graph locale is `language_TERRITORY`. The current page uses `og:locale`; every other language uses
`og:locale:alternate`. The values are `ar_AR`, `de_DE`, `en_US`, `es_ES`, `fr_FR`, `hi_IN`, `id_ID`,
`it_IT`, `ja_JP`, `ko_KR`, `pt_BR`, `ru_RU`, `th_TH`, `tr_TR`, `vi_VN`, `zh_CN`, and `zh_TW`. A value
such as `zh_Hans` is not left on the page. `og:type` is `website`, `og:site_name` is the application
name, and `og:url` is the canonical URL. `og:title` and `og:description` are that page's localized SEO
title and description.

Each language has one share image, 1200 by 630, at the deployment root as `og-image-<route code>.png`. The route code is
the URL code in `docs/product/website.md`, "Pages and languages", so Simplified Chinese is `og-image-zh-CN.png`. The image shows the mascot published as `logo.png` at the deployment root, the pixel wordmark published as
`wordmark.png` at the deployment root, that language's brand slogan drawn as text under the wordmark, followed by the
localized sentence that states the slogan's two meanings (see `docs/product/website.md`, "Brand slogan"), the three
lines of the homepage title about agents, the terminal and a shared workspace, and the published hostname
`octoboard.dev`. The meaning sentence wraps into at most three lines. The
wordmark, the slogan, the meaning sentence and the title lines share one start edge. Those lines are the title on the
homepage, not the SEO title sentence. Arabic places the mascot on the right and aligns the text to that inner edge.
Neither the mascot nor the wordmark is mirrored.

`og:image` and `twitter:image` are the absolute URL of that language's image. `og:image:width` is 1200 and
`og:image:height` is 630. `twitter:card` is `summary_large_image`. `og:image:alt` is the application name,
an em dash, that language's brand slogan, an em dash, the sentence that states its two meanings,
an em dash, then the three homepage title lines joined with spaces, with a space on each side of each dash.
The download and privacy pages use the same image and the same alt text as that language's homepage. The unlocalized 404
page uses the English image and the same alt text as the English homepage. It is not a separate card.
An error within the running site does not set a share image.
Indexing exclusions for the 404 page and that error are in `docs/product/website.md`, "Missing pages and errors".

The content pages also link `rel="alternate"` with type `text/markdown` to that page's Markdown
file, and `rel="describedby"` to the absolute URL of `llms.txt`. Each of them carries one JSON-LD graph.

The graph always includes a person and a website. The person is the origin plus `#identity`, with the operator name and
email in `docs/product/website-privacy.md`, "Privacy disclosures", and its URL is the deployment root. The website is
that language's homepage URL plus `#website`: the homepage URL, the application name, the homepage SEO description, and
that page's language, published by the person.

A homepage also includes an FAQ page and a software application. The FAQ page is that page's canonical
URL plus `#webpage`, about the software application. It contains the nine questions and, as part of that page, an item
list of all 22 localized feature titles, in feature-wall order. The software application is the origin plus
`#app` on every language. Its category is `DeveloperApplication`, its operating system is `macOS, Windows, Linux`, and
its URL is the deployment root, the English homepage, not the localized homepage. Its download URLs are the four fixed
download addresses, as absolute URLs, in the order macOS, Windows, Linux x86_64, Linux aarch64 (see
`docs/product/website-download-page.md`, "Fixed download addresses"). It names the repository and the MIT
license linked from the site. Its image is the mascot file `logo.png` at the deployment root, not the
share image and not the brand artwork. It lists every language the website publishes, using the BCP-47
tags. It has no description, no feature list, no offer, no install URL, and no rating. The benefit titles stay on that
page's FAQ page, not on the shared application entry. Availability is described in `docs/product/website.md`,
"Platform availability".

A download page has a web page entry at that page's canonical URL plus `#webpage`, about the software application,
and the same software application entry as a homepage. It has no FAQ page.

A privacy page has a web page entry at that page's own URL plus `#webpage`. It does not include
the FAQ page or the software application.

Agent-readable files are published at the deployment root and are crawlable:

- One Markdown file per content page. The English homepage is `index.md`, the download page `download.md` and the
  privacy page `privacy.md`. Another language's homepage is `<route code>.md`, so Simplified Chinese is `zh-CN.md`. Its
  other pages use the same filenames within the locale directory, such as `zh-CN/download.md`.
- `llms.txt`, in English. Its notes state that Octoboard is free and open source under the MIT License, and cover
  the supported systems and processors (macOS on Apple silicon and Intel, Windows on x64, and on arm64 once a release
  carries its installer, as the homepage's platform line says too, the Linux server on x86_64 and aarch64), beta status, each platform's availability, the pointer to the download page, the newest macOS and
  Windows downloads (with the arm64 Windows installer's link once a release carries one), each followed by a link to that app's English installation guide on the documentation site, the
  Linux server's description, supported architectures, install command under its "Install on the server" heading,
  archive links, and links to the documentation site's English Linux server guide and direct SSH guide (as on the
  download page's Linux panel, without the panel's title), a link to the documentation site's English home, the link to
  all releases, local data handling,
  all 22 feature descriptions, the nine questions and answers, the support email, and the
  repository. Platform availability is described in `docs/product/website.md`, "Platform availability".
  It then lists every language and links to each language's full-content bundle and to non-English homepage
  Markdown. The page list links to the three English pages with their SEO titles and descriptions, including the
  English homepage. The file also links to the all-language bundle and `sitemap.md`, directing
  readers to a single-language bundle unless they need all languages. When a download falls back to the releases
  page, the notes list its name and use the single all-releases link for that destination.
- `llms-full.txt` contains every language and all three pages. English comes first, then the other languages in the
  order in `docs/product/website.md`, "Pages and languages". Each language's homepage comes first, followed by its
  privacy page and download page. Each part gives the page's SEO title, the HTML URL as its source, the SEO description, and the Markdown body.
  Its opening product summary is in English.
- `llms-full-<route code>.txt` contains only that language's homepage, privacy page and download page, in that order,
  with the same per-page information as the all-language bundle. All 17 languages have a bundle, including `llms-full-en.txt` for
  English and `llms-full-zh-CN.txt` for Simplified Chinese. Each bundle opens with the product name, the homepage's SEO
  description in that language, and the canonical site origin.
- `sitemap.md` lists every Markdown URL with that page's localized SEO title, grouped by language: English, the
  unprefixed pages, first under the heading Root, then each other language under its route code.

Each page file states `Canonical:` and then that page's HTML URL. A link from one of these copies to
another page of the site points at the Markdown file. Links into the documentation site point at its HTML pages, which
have no Markdown copies. Links that leave the site — the downloads, the releases page, the repository, the license, the
GitHub privacy statement, and email — stay on those targets.

The Markdown carries the page's localized wording in the same section order. The homepage copy's remote connections
overview ends with its link to the documentation site's direct SSH guide in that language. The homepage copy
includes the coordination walkthrough and each project's task and report, then the seven preview scene names and
sample-data explanation, followed by all six feature groups with their 22 titles and descriptions. It also states
that Octoboard is free and open source under the MIT License. The developer's motivation
follows the remote connections overview in the homepage Markdown, including its title, opening, three subsections,
the role of native terminals and MCP tools, product purpose, invitation, and byline. The embedded application's
sample screens are omitted. The homepage copy gives the systems and beta status where the hero does, links the download page's Markdown after the platform
availability note, and ends with the closing section's Download heading, its sentence and a link to the download page's
Markdown, then the closing note. The download page copy gives the page's heading and introduction, then for macOS and
Windows a heading, a link to the newest download, the requirements and the link to that system's installation guide,
then the Linux server's heading and panel text with the install command as a shell code block under its "Install on
the server" heading, the archive links and the links to the Linux server guide and the direct SSH guide, and last
the link to all releases; the guide links name the documentation site's pages in that language. It omits the tabs, the
Copy button and the terminal demonstration. The workflow is
identified as an illustration. The copies omit the header, the footer, decorative art, the labels and numbers that mark
a section, the scroll cue, the MIT badge, and interactive controls. The brand slogan stays, and the homepage Markdown
also includes the sentence that states the slogan's two meanings. The privacy page's introductory line and the
workflow's participant labels stay.
