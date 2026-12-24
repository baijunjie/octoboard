# Plugin marketplaces and updates

How plugins are installed into Octoboard's library from a plugin marketplace, how a package's versions are kept, and
how packages are brought up to date. What the library is, and how its packages reach sessions, is in
`docs/product/skills-and-plugins.md`; the Settings section that manages them is in
`docs/product/skills-and-plugins-settings.md`.

## Marketplaces

A **marketplace** is a catalogue of plugins in the format of an agent that defines one. Marketplaces are only those the
user (or a console session, with the user's approval) added: none is preset. Octoboard reads them itself and never
records them in an agent's own configuration.

### Formats

Each agent's provider declares whether the agent defines a marketplace format; the formats are shown by the agent's
name:

| Format | Catalogue | Plugin manifest |
|---|---|---|
| Claude Code | `.claude-plugin/marketplace.json` | `.claude-plugin/plugin.json` |
| Codex | `.agents/plugins/marketplace.json` | `.codex-plugin/plugin.json` |

A marketplace is added in a chosen format, or with the format found from what the source holds; a source holding both
is read in the first of the registry's order (Claude Code's). Naming an agent that defines no format is refused.

### Adding a marketplace

The source is one of:

- **A folder** on the daemon's host, absolute or starting with `~`: read where it is, every time, so a change to the
  folder shows at once.
- **A git URL**: `https://`, `ssh://`, `file://`, or the scp-style `user@host:path`. `http://` and `git://`, which carry
  the repository unauthenticated, are refused.
- **A GitHub repository** written `owner/repo`, recorded as `https://github.com/owner/repo.git`.

A git repository is cloned shallow by the daemon with the user's own `git` into
`~/.octoboard/extensions/.marketplaces/<id>/`, without its `.git`; without `git` the add is refused, naming it. The
marketplace is named by its catalogue's `name`, which follows the rules of a package's name (see "Where a package comes
from" in `docs/product/skills-and-plugins.md`); a second marketplace of the same name, compared without regard to case,
is refused. Also refused: a folder that is not there or is a file, a source that is none of the forms above or holds no
catalogue of the format, a catalogue that cannot be read or has no `plugins` list, and a repository that cannot be
cloned (with `git`'s message).

### Refreshing a marketplace

Refreshing reads a marketplace's catalogue again: a git marketplace is cloned afresh, and its copy is replaced only once
the new one reads, so a failed refresh leaves the catalogue as last read. A marketplace records the commit last read (a
folder that is a git repository, as it is now) and when it was last refreshed.

### Removing a marketplace

Removing a marketplace forgets it and its copy. The plugins installed from it stay in the library, still named as from
that marketplace, with automatic updates turned off: they can no longer be updated.

The user can instead remove a marketplace **together with every plugin installed from it**. Each plugin then goes as
deleting it alone removes it: every stored version, its rules, and what its MCP servers were given, secrets and sign-ins
included. A plugin of the same name from another marketplace is not touched, nor is one that stayed in the library from
an earlier marketplace of the same name, nor the folder or repository the marketplace was read from.

The removal covers exactly the plugins the user confirmed. If one was installed or deleted since, from another window or
by an agent, nothing is removed and the user is asked to confirm again. If the plugins' files cannot be set aside, or the
library's records cannot be changed, the removal fails, the records stay as they were and the files are moved back.
Agents' tools only remove a marketplace alone.

Two things it does not promise, as deleting one plugin does not:

- If the daemon ends abruptly during the removal, or files cannot be moved back after a failure, plugins may stay listed
  with their files gone. Deleting them, or removing the marketplace with them again, clears them; an update does not
  bring the files back, so to keep one the user deletes it and installs it anew.
- Once the records are gone the removal has succeeded. Files, the marketplace's copy or stored secrets that cannot be
  removed after that are logged and may stay behind on the daemon's machine.

### What a marketplace offers

A marketplace lists its plugins in the catalogue's order, as last read (a folder marketplace as it is now), each with
its name, description and version where the catalogue, or for a plugin inside the marketplace the plugin's own
manifest, states them (for an entry that is the plugin's manifest, the entry alone: see "A catalogue entry as a
plugin's manifest" below), and whether it is installed. A plugin is **installable** when its source is one Octoboard
installs:

- a path inside the marketplace (`./…`, or the catalogue's `local` source);
- a GitHub repository (`github`) or a git URL (`url`), at the catalogue's `ref` or `sha` where it gives one;
- a folder inside a git repository (`git-subdir`).

Any other source — an npm or pip package, or a path or repository written so that it leads out of the marketplace or
names no git repository — is listed as not installable.

### A catalogue entry as a plugin's manifest

In the Claude Code format, a catalogue entry may carry plugin-manifest fields beside its name and source (`skills`,
`mcpServers`, `commands`, …), and a `strict` flag; `category` and `tags` are the catalogue's own and no manifest field.
The Codex format's entries carry none: only their name, source, description and version are read, and `strict` is not.

- **An entry with `"strict": false` is the plugin's whole manifest.** The installed copy is given a manifest built from
  the entry, at the plugin manifest path of the marketplace's format: the entry's name, its manifest fields, and its
  version where it is a valid one. It takes the place of the folder's own manifest, and the manifests of the other
  format are left out of the copy. The description and version the marketplace lists for the plugin, and the version
  an update is offered, are then the entry's alone, never the folder's manifest's; an entry stating no version is
  versioned by its git commit, as any plugin stating none is (see "Versions" below).
- **Any other entry** leaves the plugin's own manifest in charge. Only where the plugin's folder holds neither a plugin
  manifest nor a `SKILL.md` at its top does the installed copy get a manifest built from the entry as above (in the
  Codex format, the entry's name and valid version only), so that the folder installs as a plugin.

Only the installed copy is given the manifest: the marketplace's folder or clone is never written to.

## Installing a plugin

Installing fetches the plugin into the library as a package from that marketplace, named as the catalogue names it:
copied from a path inside the marketplace, or cloned (without its `.git`) from its repository, with a manifest built
from its catalogue entry where the entry calls for one (see "A catalogue entry as a plugin's manifest" above). It is
then checked as an import is (see "Importing one package" in `docs/product/importing-skills-and-plugins.md`), and
recorded with the default
rule and with automatic updates **off**. A plugin the library already holds from the same marketplace under that name
is refused; a plugin with the same name from another marketplace is not.

## Versions

A package's **version** is its manifest's `version`; for a plugin from a marketplace without one, the first 12
hexadecimal digits of the git commit it was fetched at (the marketplace's own, for a plugin inside a git marketplace or
a folder that is a git repository); else it has none.

Each version is stored in a directory of its own, so several sit side by side. One is **current**: the one sessions
launched from then on are given. The others are **kept for running sessions**: a session keeps the versions its launch
was given until it is archived. A version that is not current is removed, files and record, once every session it was
given to is archived (or its record is gone) and holds no process; an interrupted session keeps it, since a resume may
replay its first launch's role description, whose skill index names the version's files, and the conversation's history
names the files of the skills it loaded. This is looked at when an
update is installed, when a session's process ends, when a session is archived, and every hour.

There is no choosing or going back to an older version: turning automatic updates off keeps a package at its current
version.

## Updating

A package from a marketplace that is still added can be updated; a built-in package is updated with the application
(see "The built-in orchestration plugin" in `docs/product/skills-and-plugins.md`), and an imported one, or one whose
marketplace was removed, is never updated.

**An update checks and installs in one.** It reads the marketplace again and installs the version the marketplace
offers now (the catalogue's `version`, the plugin manifest's for a path inside the marketplace — for an entry that is
the plugin's manifest, the entry's, else the commit — or, for a git source the catalogue gives no version of, the
version a fetch would install), when that differs from the current one:

- the new version is installed beside the stored ones and made current, so sessions launched from then on are given it
  while running sessions keep theirs; a version still stored is made current again rather than fetched;
- a package that is up to date is left as it is, and so is one whose current version and the offered one both state no
  version: nothing tells them apart, so **a plugin with no version is always up to date** and never updates;
- the package's rules, and which of its skills and MCP servers are turned off, are kept, and so is what its MCP servers
  were given, by name (see "Configuring a plugin's MCP server" in `docs/product/skills-and-plugins.md`).

A check alone, which installs nothing, is offered to console sessions' tools (see
`docs/product/skill-and-plugin-tools.md`); in Settings, every Update (Update all, and Update now in a package's Versions dialog) checks and installs (see "Updating" in
`docs/product/skills-and-plugins-settings.md`).

### Automatic updates

Each package from a marketplace has its own **automatic updates** switch, off when installed. While it is on, the
daemon brings the package up to date by itself: at its start, then once a day of wall-clock time (a clock set back past
the last run counts as due). Each run reads every marketplace again, a failure being logged and leaving that one as last
read, and installs what each package with the switch on is offered; a failure of one package does not stop the others.
A daemon started only for the clean-up before uninstalling runs no update and removes no version (see "The Windows
uninstaller's clean-up" in `docs/product/clean-up-before-uninstalling.md`).
