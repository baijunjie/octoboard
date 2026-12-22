# Website

The official website presents Octoboard, its developer's motivation, its downloads and its privacy policy, and links to
the documentation site for how-to guides. It is a static public site, separate from the application: visiting it does
not connect to a local daemon, open a real agent session, or require an account.

Its search indexing and agent-readable copies are described in `docs/product/website-search-indexing.md`, its
product preview in `docs/product/website-product-preview.md`, its download page and download links in
`docs/product/website-download-page.md`, and its privacy disclosures and analytics consent in
`docs/product/website-privacy.md`. The documentation site served under `/docs/` is described in
`docs/product/documentation-site.md`.

## Publishing

A push to `main` publishes the static site to GitHub Pages unless every file it changes is known to be outside what
generating the site reads: the daemon, the desktop app package (except the app icon, which the site's preview of the
app ships), `scripts/` other than `scripts/lib/`, the Rust workspace files, the repository's documentation (`docs/`) and
other Markdown, agent files, the other CI definitions and hooks, the brand assets and the license. Markdown in the
documentation site's app (`apps/docs/`) is not excluded: any change there publishes. A file outside those lists
publishes, so an input added outside those areas is never missed. Pushes to other branches publish nothing. The same publication can
be started manually, and a manual run publishes the selected revision to that same site; start one after changing the
repository's Pages settings or after a failed publication, which no push then retries by itself. Every published
release also starts a publication of `main`, so that the download links point at the new version (see
`docs/product/website-download-page.md`, "Where download links point").

Every publication also builds the documentation site and publishes it under `docs/` of the same site (see
`docs/product/documentation-site.md`), with the same origin and base path as the website. A publication whose website output already holds a
`docs/` path fails, since that path belongs to the documentation site.

Publication uses the origin and base path configured for the repository's GitHub Pages site, passed to generation
as `NUXT_PUBLIC_SITE_ORIGIN` and `NUXT_APP_BASE_URL`. An origin reported as `http` is changed to `https` before
generation, because Pages can report `http` until its certificate exists. An empty base path is `/`. Generation
without these values uses the origin `https://octoboard.dev` and the base path `/`.

The GitHub Pages custom domain is `octoboard.dev`. It is a repository setting, not a CNAME file, and a CNAME file
is ignored when publishing this way. `www.octoboard.dev` is the www variant of that domain. When DNS records for
both names exist, GitHub Pages redirects `www.octoboard.dev` to `octoboard.dev`.

## Pages and languages

The site has a homepage, a download page and a privacy page. Paths below are relative to the site's deployment root:

- English: `/`, `/download/` and `/privacy/`, without an `en` prefix.
- Other languages: `/<locale>/`, `/<locale>/download/` and `/<locale>/privacy/`.
- A language's route prefix is its language tag, the same tag that identifies it in page metadata: Simplified Chinese
  is `zh-CN`, Traditional Chinese `zh-TW`, Portuguese `pt`.
- The two Chinese languages were earlier published under `zh` and `zh-Hant`. Every page published there (`/zh/`,
  `/zh/download/`, `/zh/privacy/`, and the same under `/zh-Hant/`) is a redirect page to the same page under
  `zh-CN` or `zh-TW`, carrying the visitor's query and fragment along, in the shape of the fixed download addresses'
  pages (see "Fixed download addresses" in `docs/product/website-download-page.md`): in English, not indexed, with no
  canonical URL, and not in the sitemap. A language choice remembered under `zh` or `zh-Hant` is read as `zh-CN` or
  `zh-TW`. The documentation site keeps its former Chinese paths the same way (see "Addresses and languages" in
  `docs/product/documentation-site.md`).
- `/remote/` and `/<locale>/remote/`, under `zh` and `zh-Hant` too, are redirect pages of the same shape to the
  documentation site's direct SSH guide in that language (`zh` and `zh-Hant` to `zh-CN` and `zh-TW`), so links to
  the remote connections guide the site used to have keep working; they do not carry the query or fragment.

All 17 languages have complete website translations, including navigation, all 19 feature cards, preview
controls, the illustrative workflow, the remote connections overview, the developer's motivation, questions and answers, the download page, privacy
text, client error messages, and page metadata: Arabic, German, English, Spanish, French, Hindi, Indonesian, Italian,
Japanese, Korean, Portuguese, Russian, Thai, Turkish, Vietnamese, Simplified Chinese, and Traditional
Chinese. This coverage is specific to the website; the application's translation coverage is described in
`docs/product/language.md`, "What is translated so far", and the documentation site's in "Addresses and languages" in
`docs/product/documentation-site.md`.
The application fragments in the feature wall use the application's translations: their controls and labels follow
the website's language in all 17 languages.

English is the default. On a normal site page that opens in English, the site checks the remembered language after
the app mounts. If there is no remembered language, it matches the browser's preferred languages to the supported
languages and opens the matching version of the same page. Unknown language tags and English leave the page on its
default route. A page opened with a language prefix is not redirected. The language selector names each language in
that language and opens the corresponding version of the current page: switching from an inner page stays on that page. Arabic uses a right-to-left layout. Page URLs remain usable directly, including after a reload. The
site remembers language changes for one year in a same-site cookie.
The unlocalized static 404 page does not perform language matching.

In the header, the selected language's name fades where its single line is clipped. Hovering
anywhere on the language selector runs that name as a marquee with the timing described in
`docs/product/labels-and-tooltips.md`, "Names too long for their space". It immediately resets to its beginning
when the pointer leaves. The fade follows the name's own reading direction. Reduced motion leaves the name still.

## Homepage and navigation

The homepage uses Octoboard's original silver mechanical octopus, red eyes, and pixel wordmark on a dark surface.
The homepage and the introduction to the user guides present Octoboard as a lightweight, open-source workspace
for coordinating coding agents across projects. Users choose an agent to divide the work and track progress.
They can work directly in each agent's native terminal interface. The homepage's three-line heading brings together
the user's agents, terminal and workspace. The first screen links to the download page, GitHub repository and
preview section.

The page continues through the grouped feature wall, the product preview, one cross-project coordination
example, an overview of remote connections, the developer's motivation, local data and open-source information with
platform availability, and questions. These seven sections share a numbered heading, a short label marked by a red square, and a title. Section and
workflow-step numbers are prominent visual markers.

The first numbered section explains the division of work between the agents that carry out tasks and Octoboard
that coordinates them. It presents 19 feature cards in three groups, in this order:

- Accounts and usage (six cards): adding and organizing accounts and checking their sign-in status; switching
  accounts of the same agent and continuing the conversation, manually or automatically at the usage limit; new
  sessions picking an account that still has quota, and work that finds none waiting and resuming once quota
  recovers; usage and reset countdowns together, refreshed automatically; starting a usage window's countdown when it
  resets so the next reset does not slip later, at the cost of a little quota; and sharing skills, plugins and MCP
  servers across accounts of the same agent, with the caveat that some agents may keep part of it separate and some
  systems may need extra setup.
- Context and continuity (four cards): seeing how full a session's context is, where the agent reports it, and
  moving the next stage into a fresh session while earlier conversations stay available for review as long as their
  record is kept; letting an agent from another provider take over from a handoff record of the task, progress and
  remaining work; opening a stopped session in its agent's own desktop app, where that app is available; and one
  memory shared by every agent, where sessions save what they learn for later sessions to read whichever agent or
  account they use, every entry can be read, edited and deleted, and which stays off until turned on.
- Agents and projects (nine cards) begins with a coordinator assigning one request across projects, following
  progress and bringing the reports together. Native project sessions load each project's instructions, skills,
  hooks and MCP configuration. The extensions card covers configuring connectors, skills and plugins in one place
  so supported agents can share them while keeping their own user-level settings. Other cards cover seeing which
  sessions are working or waiting and opening them to intervene, and composing multiline messages with attachments and send
  controls. Scheduled tasks start sessions with a written prompt on a chosen schedule and show the next and
  recent runs. They can run by hand, and agents can propose changes for approval. Process monitoring shows the
  memory, ports and local web links of agent-started processes. Octoboard tries to stop processes that the user
  has not chosen to keep when a session ends. The last two cards cover keeping the computer awake, including its
  display where supported, and browsing project files and Git diffs beside a session.

Every card has a title, description and a focused visual, identified as illustrative sample data.
Eleven cards illustrate their features with wordless pixel art in the silver, black and red of the mechanical octopus
logo. A dial marks the start of a usage window, a railway switch shows a conversation continuing on another account,
and two mechanical claws pass a cartridge to illustrate an agent handoff. The other illustrations depict quota
recovery, shared account configuration, continuing in a fresh session or in the agent's own app, cross-project
coordination, project-specific configuration, extensions and keeping the computer awake.

Eight cards show details from the application. The account and usage views show sign-in states, remaining quota and
reset times. The memory view shows two entries with their summaries and who updated them and when. The sessions view
lists a waiting session above a working one. The message composer view shows the empty editor, the attachment button
and the send controls with **Send now** selected. The scheduled tasks view shows two tasks with their schedules, targets
and next runs. The process view shows a development server with its listening port and the Keep and Stop actions.
The code review view shows a Git diff.

These visuals are static presentations: they accept no pointer or keyboard interaction and are hidden from
assistive technology, which reads each card's title and description instead. Their accounts, tasks, files and
readings are fictional; they do not connect to a daemon, run commands or agents, read real files, or change stored
preferences. The application fragments load when approaching the viewport, with a loading placeholder until ready
and a localized error if startup fails or takes more than 20 seconds. The error directs visitors to refresh the
page to retry that illustration. They require JavaScript; the card titles, descriptions and other illustrations
remain readable without it. The separately embedded product preview retains
the interactions described in `docs/product/website-product-preview.md`, "Product preview".

Cards have the same width within each layout, with three columns on wide screens, two at widths of 1050 pixels or
less, and one at 600 pixels or less. Each card stacks its visual above its text.
Each group has a numbered heading and decorative icon. The feature wall, homepage Markdown and homepage structured
data present the same features in the same order.

The coordination introduction identifies the restaurant promotion as a cross-project example. The HTML page also
invites visitors to select a project in the illustration to inspect its assigned task and example report; the
Markdown copy keeps the case introduction without instructions for interacting with the diagram.

The workflow illustration places Octoboard's mascot and coordinating agent at the center of eight distinct
project-agent nodes: Promotion console, Store management console, Customer ordering website, Restaurant order API,
Mobile ordering app, Staff ordering tablet, Checkout register and Kitchen display. Every node identifies its agent
provider, concrete example project and directory. Codex handles Promotion console, Restaurant order API and Checkout
register; Claude Code handles Store management console, Mobile ordering app and Kitchen display; Grok Build handles
Customer ordering website and Staff ordering tablet. The nodes surround the coordinator on wide screens and form
two columns below it on small screens. Curved connections carry outgoing task signals and incoming report signals.

Selecting a node by pointer or keyboard highlights it and shows its directory, native project context, instructions,
Skills and hooks, assigned task, and report below the diagram. Promotion console at `apps/admin-web` is selected
initially.
Each project has its own development task and report in the example of adding a meal deal promotion to restaurant
ordering, checkout and operations software. Agents implement promotion controls for prices, dates and eligible
locations in Promotion console; listings, stock management and order redemption in Store management console;
browsing, ordering and order details in Customer ordering website; and promotion validation, pricing, stock
deductions and duplicate-order protection in Restaurant order API. Mobile ordering app gains browsing, ordering and
redemption-code features; Staff ordering tablet gains table orders, meal-deal add-ons and order synchronization;
Checkout register gains discount checks and redemption; and Kitchen display gains preparation tickets and
food-ready status updates. The reports describe the resulting capabilities for administrators, staff and customers.

The three stages below the illustration explain giving a goal to the coordinator, letting project agents work
within their own native project context, and following or intervening in their conversations. Each project agent
uses its native support for instructions, Skills, hooks, tools and permissions. The illustration is fixed sample
content: it does not show live activity, run agents, or submit work.

Section 05 explains why the developer created Octoboard, as a signed personal statement. Its opening expresses the
belief that people no longer need to write code themselves and can focus on the product they want to deliver.
Three subsections develop that position:

- Moving beyond the code editor: manual review and rewriting cannot keep pace with AI's output; the developer sees
  implementation becoming a black box as irreversible, considers AI's logic more complete than most programmers',
  and regards code conventions designed for human readers as less central when AI writes and maintains the code.
  The Simplified Chinese statement describes those conventions as gradually losing their meaning.
- Requirements and context: the developer sees unclear requirements, missing context and unstated assumptions as
  the main source of misunderstanding, making problem definition and shared context central to coordinating agents.
- Quality through testing: the developer regards thorough testing against real needs, including workflows, edge
  cases and failures, as the deciding quality standard, and reading code alone as insufficient.

The statement connects those beliefs to a workspace for coordinating agents, carrying context forward and following
delivery, then invites readers who share the belief that people need not write code themselves. It is signed with
the project's shared author name in every language; the author name is not translated. The same author identity is
used for the footer copyright and the privacy policy's operator. These are the developer's convictions and motivation,
not verified claims about AI performance or promises of fully autonomous development or guaranteed software quality.

Section 06 combines local data handling, the source repository and MIT License, and platform availability.
Its data-handling summary describes local application storage, no upload of code or conversations to Octoboard's
own servers, and configured agents and tools connecting to their providers. The open-source panel states that
Octoboard is free and open source under the MIT License.

The nine questions in section 07 cover setup, data handling, independent project sessions and subagents, providers,
direct participation, requirements and cost, remote hosts, concurrent edits, and returning to the original CLI, in
that order. The section's introductory label is separate from its questions heading. Each question can be expanded
or collapsed independently, with the first expanded initially; several answers can remain open at once. The plus
marker rotates into a cross when an answer opens and rotates back when it closes. Only collapsed question summaries
receive a hover background; an expanded question and its answer share a uniform background.

- Setup: existing project folders can be added in place. The default account uses the existing CLI configuration,
  and the agent continues loading project instructions, Skills, hooks and MCP servers. Additional accounts use
  separate configurations and can optionally share supported parts of the default configuration. An agent with
  the appropriate MCP tools configured can use them to control a browser or an iOS simulator.
- Data: application data stays local, and code and conversations are not uploaded to Octoboard's own servers.
  Visitors use their own accounts and subscriptions or configured services for Claude Code, Codex and Grok Build.
  Those tools manage credentials and native conversation records and send prompts, code and related context to the
  configured providers under those providers' policies. Collaboration also passes task descriptions, progress and
  relevant context to the participating agents.
- Independent sessions: each project runs a native session in its own directory, loading local configuration through
  its agent's own mechanisms while the coordinator organizes the work. A single conversation can mix project context;
  changing directories or using subagents alone does not guarantee loading the target project's full configuration,
  and loading behavior depends on the tool.
- Providers: the coordinator and each project can use Claude Code, Codex or Grok Build independently, retaining
  their own instructions and toolchains. Tasks, relevant context and reports pass between sessions. The answer
  explains choosing agents by the task and the project's tools, with the coordinator delegating work and bringing
  the results together.
- Participation: visitors can enter a project session to add context, adjust requirements or review code. Sessions
  started by the coordinator continue reporting results, open items and decisions needed back to it.
- Requirements and cost: visitors install and configure the agent CLIs themselves. Octoboard is free and open
  source under the MIT License; agents and model services follow the chosen providers' subscriptions or billing
  terms. Self-hosted model configurations remain usable when the chosen agent supports them.
- Remote hosts: agents run on a Linux server or another Mac or Windows PC, reached over SSH from a desktop app or
  browser.
- Parallel work: sessions share the project directory by default, so simultaneous edits to the same files can
  conflict. Users can ask agents to work in separate Git worktrees, giving changes separate working directories,
  and review those changes before merging.
- Portability: project files remain in their original folders. Available native conversation records can be resumed
  through the original CLI; an additional account requires using that account's configuration directory.

The primary action in the header, hero, and closing section is the same localized Download label and opens the
localized download page (see `docs/product/website-download-page.md`). The hero identifies macOS on Apple silicon and
Intel, Windows on x64 and arm64 and the Linux server on x86_64 and aarch64, all as beta. The closing section, under the slogan's
meaning, says that the macOS or Windows app can be downloaded or the Linux server installed with one command, shows
three platform links — macOS, Windows and Linux server, each with its icon — that open the download page at that
platform's tab, then the Download button, and a closing note that repeats the beta status beside the MIT License. Other
repository links open GitHub; the footer links to the developer's motivation at the localized homepage's
`#developer-intent`, to the documentation site's Choose how to connect page under the Remote connections label, to the
documentation site's home under the Docs label, and to the localized privacy page, explicitly names the MIT License in
its license link, provides the operator's email address, and ends with the analytics settings button described in
`docs/product/website-privacy.md`, "Analytics consent". Links into the documentation site open it in the website page's
language. The hero, open-source section and footer use icon-only GitHub
links with 44-by-44-pixel targets, accessible names and hover titles.

The footer forms a compact centered group: the wordmark and localized tagline, followed by navigation links and
copyright. Its navigation has an accessible name identifying it as footer navigation. On small screens, the wordmark
and tagline stack vertically.

The closing section displays the mascot beside the wordmark, with the localized brand slogan as text under the
wordmark, centered on the wordmark. Under that group, centered, is the sentence that states the slogan's two
meanings (see "Brand slogan"). Decorative graphics do not act as slide or pagination controls.

The floating header stays visible while scrolling. Its inline navigation links to the feature wall
(`#benefits`), product preview (`#product-preview`) and, labelled Docs, the documentation site's home in the page's
language, alongside language selection and the Download action. The inline links are hidden at widths of 1200 pixels
or less; the footer's Docs link stays. The header has a glass surface with edge refraction where supported and a sheen that follows
the pointer. Browsers without refraction support use blurred glass; those without backdrop blur use a more opaque
surface.

On the homepage, a separate page directory links to the overview (`#overview`), feature wall (`#benefits`), product
preview (`#product-preview`), coordination explanation (`#how-it-works`), remote connections (`#remote-connections`),
developer motivation (`#developer-intent`), local data and open source (`#local-workspace`), platform availability (`#platforms`), questions (`#questions`), and
closing download section (`#download`), in that order. Platform availability remains within the sixth numbered
section; its separate directory entry does not change the seven section numbers. Links leave space for the floating
header above their destination. Scroll position identifies the active destination, and reaching the page bottom
identifies the closing section.

At widths of 1440 pixels or more, the directory is a fixed side rail outside the main content, on the right for
left-to-right languages and the left for Arabic. It remains visible while scrolling and highlights the current
section. The feature entry expands to show the three feature-group links while the feature section is active or
its links have keyboard focus; the active group is highlighted as well.

At narrower widths, a page-directory button in the header opens a nonmodal second-level navigation menu. It shows
all section links and all three feature-group links. The button also identifies the current section, except at
700 pixels or less, where only the page-directory label remains. Long labels wrap. The directory does not block
interaction with the rest of the page or lock its scrolling, and keyboard focus is not trapped.

Opening the directory focuses its first link. Selecting a destination closes the menu and moves focus to that
region; Escape returns focus to the directory button. Clicking or moving focus outside closes it. Shift+Tab from
the first link returns to the button; Tab from the last link closes the menu and continues to the language selector.
If the window becomes narrow while a rail link has focus, focus moves to the directory button. If it becomes wide
while the open menu holds focus, the menu closes and focus moves to the current page section. Both directory
presentations have accessible page-directory names and identify the active links with `aria-current="location"`.

## Brand slogan

The brand slogan is "The Programming Terminator" in English. The sentence that states the slogan's two meanings
carries both readings of the pun: bringing programming to an end, and having capability that rivals the
Terminator. It states these two ideas without repeating the slogan as a prefix. It is not a pun on "terminal".
The slogan expresses a vision and a brand identity; it does not claim that fully autonomous development is
already implemented.

Every language has its own slogan, which keeps those meanings and uses the film's title in that language where one
is established (Brazilian Portuguese "O Exterminador", Thai "คนเหล็ก", Vietnamese "Kẻ hủy diệt"). Translations use
sentence case. Simplified Chinese is 编程终结者, not 编程界的终结者. Each language also has a sentence that states
the two meanings.

The slogan appears as the eyebrow above the homepage title, as text under the wordmark in the closing section, under
the wordmark on the share image, and in that language's homepage Markdown. The meaning sentence is shown under the
wordmark in the closing section, follows the slogan on the share image, and is included in that homepage
Markdown. The image's alt text includes both the slogan and the meaning sentence. On the website the slogan
remains localized text rather than part of the wordmark artwork.

## Remote connections

The fourth numbered homepage section gives a short overview — using the macOS or Windows app to work on a Linux server
or another computer through SSH, straight to that machine with no relay or cloud service — an SSH diagram, and a "Read
the setup guide" link to the documentation site's direct SSH guide in the page's language. The setup steps
themselves are in the documentation site (see "Pages and sidebar" in `docs/product/documentation-site.md`); the
application behavior is described in `docs/product/remote-daemons.md`.

## Platform availability

Platform availability appears within the local-data and open-source section, before the questions. Its five entries have
equal visual weight in a desktop row and become a compact list of icons and text on small screens, in the order macOS,
Windows, Linux, iOS, Android. The macOS, Windows and Linux entries use brighter text: macOS and Windows identify those
apps as beta, and Linux identifies a server in beta. The section introduction describes the macOS and Windows apps and
the Linux server as betas, describes reaching the Linux server over SSH from a desktop app or browser, and
identifies the iOS and Android apps as planned.
Linux is the server form (see `docs/product/server-form.md`), not a Linux desktop app. The site does not give an
availability date.

After the list, a note in the visitor's language says that each system's requirements, and a link to its installation
guide, are on the download page, followed by a Download link to the localized download page.

Status: not implemented — the iOS and Android apps. Each appears with a platform icon, the shared planned badge, and no
download or availability date. The homepage Markdown includes the same introduction, the same status for each row, the
note and its link.

## Motion and accessibility

The hero text and mascot enter with a short motion. On both mobile and desktop, the mascot's eight tentacles
swing independently, its body floats up and down and rocks from side to side, and its red eyes brighten and dim.
Red and silver pixel particles move through the surrounding space without covering content or intercepting
interaction. Sections reveal as they enter view, except the feature wall and the developer's motivation, whose
text remains visible without a reveal transition, including at high zoom. Question expansion and control state
changes also have visual transitions.

A control beside the mascot pauses and resumes the homepage's decorative animation, including the mascot, particles and
workflow signals. The mascot and particles pause when their area is offscreen or the page is in the background; workflow
signals do the same for the diagram. They resume when visible again unless the visitor has paused them. The workflow's
signals repeat along the connections rather than implying a real task's progress; selecting a project remains
available while motion is paused.

A reduced-motion preference disables decorative animations and transitions, hides the particles and motion
control, and leaves the content visible. The header keeps a static blurred glass surface without refraction or a
moving sheen. Without JavaScript, the pre-rendered homepage, download page and privacy content remain readable, and questions
can still be expanded and collapsed; section reveals never leave that content hidden. The diagram retains its
initial selection and, on wide screens, static connections. Selecting another node, the product preview and
opening the page-directory menu require JavaScript. The header provides a skip link to the main content, and
interactive controls, including questions and project nodes, show keyboard focus.

## Missing pages and errors

An unknown address receives a branded 404 page with the original mascot, an explanation, and a link back to the
homepage. The static GitHub Pages fallback is in English, works without JavaScript, and preserves the requested missing
address rather than replacing it with a different URL. A missing address under the documentation site's `/docs/` gets
this page too. Its return-home link opens the English homepage under the site's
deployment root. Its share image is the English one in `docs/product/website-search-indexing.md`, "Search indexing and
agent-readable copies".

Errors encountered within the running site use localized messages, distinguishing missing pages from other loading
errors. These error views also provide a return-home link. Error pages request exclusion from search indexing
and from following their links (`noindex, nofollow`). The static error route is not included in the
sitemap, and error pages do not link a Markdown copy, point at `llms.txt`, or carry structured data.
