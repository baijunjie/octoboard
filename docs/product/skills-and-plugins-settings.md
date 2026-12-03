# The Skills and plugins section of Settings

Settings' **Skills and plugins** section, between **Memory** and **Git** (see `docs/product/settings.md`), manages
Octoboard's library of skills and plugins (see `docs/product/skills-and-plugins.md`) and the plugin marketplaces it
installs from (see `docs/product/plugin-marketplaces-and-updates.md`). The UI's words never call a skill or plugin a
"package" or the library a "library": each thing is named by its kind, and "skills and plugins" where both are meant.

A paragraph under the heading says that skills and plugins are given to the sessions their rules match, and that a
change reaches new and restarted sessions while running sessions keep what they were launched with.

## The tab strip and its actions

One underline tab strip runs across the section, with three tabs, **Skills**, **Plugins** and **Marketplace**, and at
its end three icon actions:

- **Support by agent**: opens the support table (see "The Support by agent dialog" below).
- On the Skills and Plugins tabs, **Update all** (see "Updating" below); on the Marketplace tab, **Refresh all
  marketplaces**, which reads every marketplace's catalogue again while every marketplace row's Refresh icon turns with
  it.
- **Add**, a menu: **Import a folder or zip archive** (see "The Import dialog" below) and **Add marketplace** (see "The
  Add marketplace dialog" below).

Under the strip, a search field filters the tab shown: the Skills and Plugins tabs by name and description, the
Marketplace tab by name and source, each word of the query found anywhere, without regard to case. A search matching
nothing says so, and the message is announced. The section opens on Skills.

Settings' own search finds the section as one block (see "What a query matches" in
`docs/product/searching-settings.md`).

## The Skills and Plugins tabs

What is installed, grouped by where it came from, each group under a heading with its count: **Built in**, **Imported**,
**From marketplaces**; an empty group is left out. The **Skills** tab lists every skill: each standalone skill, and
each skill a plugin holds. The **Plugins** tab lists the plugins.

A row holds, on its first line, the name and its badges, then on one line where it came from (built in, imported, from
the named marketplace, or from a removed marketplace) and its description, each clipped on its own with its full text as
a tooltip. Under that, for a standalone skill or a plugin: "Updates automatically" where its automatic updates are on,
and its rules, one a line (sessions · console · agents), or that it has no rules and so reaches no session. At the row's
end are its switch and its menu. Pressing the row opens its files (see "The Files dialog" below).

- **Badges**: a standalone skill's and a plugin's version; a plugin's number of skills; for a plugin's skill, a badge
  naming its plugin; **Disabled** for a package turned off, and for a plugin's skill turned off or whose plugin is off;
  and a small spinner while the package is being updated.
- **The switch** (named "Enable" with the name) turns a standalone skill or a whole plugin on or off, and on a plugin's
  skill row that skill alone. While a plugin is off, its skills' switches show off and cannot be changed, saying that
  the plugin is off. A failure is an error alert.
- **The menu** of a standalone skill or a plugin: **Rules**; **Update**, for a package from a marketplace still added
  (unavailable while it is being updated); **Versions**, except for an imported package, which has only the version it
  was imported with; and **Delete**, except for a built-in package. A plugin's skill has no menu, no version and no rules
  line: those are its plugin's, on the plugin's row.

With nothing installed, the tab says so and offers **Import** and **Marketplace** (which shows the Marketplace tab).
While the list is loading it says so; a listing that failed shows the failure with **Try again**.

## The Marketplace tab

The marketplaces added, and nothing else, in one list under the heading **Added marketplaces** with its count. A row
has the marketplace's name with its format (the agent's name) as a badge, then its source and a short status: how many
of its plugins are not installed, that all are installed, that it offers none, or, in the danger colour, that its
catalogue could not be listed. At its end are **Refresh**, which reads its catalogue again with its icon turning
meanwhile, and a menu with **Remove**, which asks first (see "Confirmations" below). Pressing the row opens its plugins
(see "The Plugins of a marketplace dialog" below).

With no marketplace added, the tab says so and offers **Add marketplace**.

## Updating

Update always checks the marketplace and installs what it offers, in one; nothing in the section only checks (see
"Updating" in `docs/product/plugin-marketplaces-and-updates.md`).

- **Update all** reads every marketplace again and installs the newer version of every package of a marketplace still
  added that is offered one, all at once. Its icon turns while it works, and pressing it again meanwhile does nothing; a
  package already being updated from its menu or its Versions dialog is left to that update. It ends with a notice of
  how many skills and plugins it updated, or that all are up to date; each failure is an error alert of its own, and
  when everything it tried failed no notice is given.
- **Update** in a package's menu, and **Update now** in its Versions dialog, update that one package and end with a
  notice: updated to its new version, or that it is up to date. One update of a package runs at a time, wherever it was
  started.

## The Import dialog

A path field for a folder or a zip archive on the daemon's host, with **Browse**. In the desktop application's window of
its own daemon, Browse is a menu offering the system's folder dialog and its open dialog for a zip archive; elsewhere
(a browser, a window of a daemon on another machine) Browse picks a folder through the daemon's directory listing, and
an archive's path is typed. The field's description says how a skill is told from a plugin. **Import** imports it; a
refusal (see "Importing a skill or plugin" in `docs/product/skills-and-plugins.md`) is an error alert over the dialog,
which keeps the path. Once imported, the dialog closes, the section shows the Skills or Plugins tab for what was
imported, and a notice names it.

## The Add marketplace dialog

A field for the source — a folder on the daemon's host (Browse picks one), a git URL, or a GitHub repository written
`owner/repo` — and a **Format** choice: **Detect automatically**, or each agent that defines a marketplace format, by
its name. **Add** adds it; a refusal is an error alert over the dialog, which keeps what was typed. Once added, the
dialog closes and the section shows the Marketplace tab.

## The Plugins of a marketplace dialog

Every plugin the marketplace offers, installed or not: its name, its version as a badge, and its description. An
installed plugin is marked **Installed**; any other has **Install**, which is unavailable, saying why, for a plugin
whose source Octoboard does not install from. Installing holds that plugin's button pending, one install at a time,
and the dialog cannot be closed meanwhile; a refusal is an error alert. Once installed, the dialog closes, the section
shows the Plugins tab, and a notice names the plugin. A catalogue still being read says so; one that could not be read
shows the failure with **Try again**, which also updates the marketplace's row; one offering no plugin says so.

## The Files dialog

A package's files, read only, as the current version holds them: the list, and the picked file beside it (under it in
a narrow window), headed by its path and size. A text file is shown as text, a recognised image (an SVG included) as
the image, and anything else as the file viewer shows a file it cannot display. A file larger than 512 KiB shows only
its start, and says so. The first file is picked as the dialog opens.

- **A plugin's files** are in sections: the plugin's own files outside its skills' folders first, then one section per
  skill, each file listed by its path within its section.
- **A standalone skill's files** are one list.
- **A plugin's skill**, opened from its row on the Skills tab, gets a dialog of that skill alone: titled as a skill's,
  naming the skill and its plugin, listing only the files of the skill's folder, with its `SKILL.md` picked.

Nothing in a package can be changed here.

## The Rules dialog

Edits a package's rules (see "Assignment rules" in `docs/product/skills-and-plugins.md`), titled as a skill's or a
plugin's. It says that the package is given to every session one of the rules matches, and that changes reach new and
restarted sessions only. Each rule is a card with a **Console** choice (every console, or one; a console that is gone
is shown as a deleted console until changed), a **Sessions** choice (console and project sessions, console sessions,
project sessions) and an **Agents** choice (every agent, or chosen agents, with a checkbox for each agent Settings
lists), and a Remove button. With no rules, the dialog says the package then reaches no session. **Add rule** adds a rule
matching console and project sessions of every console and every agent, and is unavailable at the most rules a package
can have. A rule of chosen agents with none chosen is held at Save with a message under its agents.

- **Save** replaces the package's rules at once and closes the dialog.
- The rules are read as the dialog opens: it says while they are read, or that they could not be, with **Try again**;
  Save waits until they are known. Until the first edit, the dialog follows changes made elsewhere.
- **A change made elsewhere while editing** (in another window, by a console session's tool, or by deleting a console a
  rule names) is not overwritten: the dialog keeps the edits, says the rules were changed elsewhere, holds Save, and
  offers **Reload**, which drops the edits for the current rules.

## The Versions dialog

Titled **Versions**, it lists the package's stored versions, newest first, the current one marked **Current** and the
others marked as kept for running sessions (see "Versions" in `docs/product/plugin-marketplaces-and-updates.md`); a
version that states none says so. For a package from a marketplace still added it has the **Update automatically**
switch, whose description says new versions are installed at daemon start and once a day, and **Update now** (see
"Updating" above). A built-in package's dialog says instead that it comes with the app and is updated with it; one whose
marketplace was removed says it can no longer be updated. An imported package has no Versions dialog.

## The Support by agent dialog

A table of what each agent Settings lists, in Settings' order, takes of the library: **Skills**, **Plugin MCP servers**
and **Whole plugins**, each **Native**, **Fallback** or **Not supported**, as each agent's provider declares it (see
"Support by agent" in `docs/product/skills-and-plugins.md`). A note under the table says what native and the fallback
mean, and that a whole plugin's hooks, agents and commands have no fallback.

## Confirmations

- **Delete** asks first, titled as a skill's or a plugin's deletion: it names the package, says it is deleted with every
  version it holds and that sessions launched from then on are no longer given it, and its button is destructive.
- **Remove** of a marketplace asks first: it names the marketplace and says the plugins installed from it stay but can
  no longer be updated, and its button is destructive.

A failure of either is an error alert over the confirmation.
