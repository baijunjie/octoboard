# Importing skills and plugins

How a skill or plugin gets into Octoboard's library from a source the user names: a folder or a zip archive on the
daemon's host, or a git repository. What the library is, and how its packages reach sessions, is in
`docs/product/skills-and-plugins.md`; installing from a plugin marketplace is in
`docs/product/plugin-marketplaces-and-updates.md`. Settings imports through its Import dialog (see "The Import dialog"
in `docs/product/skills-and-plugins-settings.md`), a console session through `import_extension` (see
`docs/product/skill-and-plugin-tools.md`).

## Sources

A source is one of:

- **A folder or a zip archive** on the daemon's host, absolute or starting with `~`.
- **A git URL**: `https://`, `ssh://`, `file://`, or the scp-style `user@host:path`. `http://` and `git://`, which carry
  the repository unauthenticated, are refused.
- **A GitHub repository** written `owner/repo`, or **a folder inside one** written `owner/repo/<path>`.
- **A GitHub page**: `https://github.com/owner/repo` is the repository's git URL; in
  `https://github.com/owner/repo/tree/<ref>/<path>`, the first segment after `tree/` is the branch or tag to take, and
  the rest, which may be left out, the folder.

Anything else is refused as a path that is not absolute.

**A git source is cloned** shallow by the daemon, with the user's own `git` (at the branch or tag where the source names
one), as a marketplace's repository is; without `git` the import is refused, naming it, and a repository that cannot
be cloned is refused with `git`'s message. A folder the source names that the repository does not hold, or that leads
out of it through a link, is refused as not found.

**A clone is kept for ten minutes** from when it was made, for the same repository and branch or tag, so that looking at
a source and then importing from it clone it once: every request on that source in that time uses it. It is removed
once the time is up and no request still uses it, and at the daemon's start.

**A package imported from a git source is an imported package** like one from a folder: it keeps the version it was
imported with and is never updated.

## Importing one package

An import takes a source and makes it one package:

- **What it is.** A `plugin.json` at the package's top, in `.claude-plugin/` or in `.codex-plugin/` makes a plugin; else
  a `SKILL.md` at its top makes a standalone skill. Where the folder or archive has neither but holds a single folder
  at its top, that folder is the package. Anything else is refused as neither a skill nor a plugin; so is a source that
  only holds a plugin marketplace's catalogue.
- **Its name** is the manifest's `name` (a skill's, from its `SKILL.md` front matter), else the folder's or archive's
  name; for a git source, the name of the folder it names in the repository, else the repository's. **Its version** is
  the manifest's `version`, else none.
- **A name already taken** by an imported package is refused; nothing is overwritten. The other package has to be
  deleted first.
- **Refused as unsafe**: an archive entry that would land outside the package (an absolute path, a `..`, a name with a
  backslash or starting with a drive such as `C:`, a link leading out), or anything but a file, a directory or a link
  to a file inside the package.
- **Size limits**: at most 64 MiB and 10,000 files and directories, unpacked.
- A file that is no readable zip archive, a manifest that cannot be read, or a name or version that breaks the rules
  of "Where a package comes from" in `docs/product/skills-and-plugins.md` is refused too. A refused import leaves
  nothing behind.

The new package is recorded with the default rule (see "Assignment rules" in `docs/product/skills-and-plugins.md`).

## Looking at what a source holds

Before importing, a client can ask what a source holds, in any of the forms above. The answer is one of:

- **One package**: the source, or the folder inside the repository it names, is a package as an import takes it; the
  answer names its kind, name and description.
- **The skills it holds**: otherwise, every folder below its top holding a `SKILL.md` and no plugin manifest, each with
  its path below the top, its name and its description, sorted by path. The search goes at most six folders deep (a
  skill's own folder counted), never into a hidden folder, a `node_modules` folder or another skill, and never through
  a link; the skills inside a plugin's folder are listed. A skill whose `SKILL.md` cannot be read is left out.
- **Whether it is a plugin marketplace** one could add: its top holds the catalogue of a marketplace format (see
  "Formats" in `docs/product/plugin-marketplaces-and-updates.md`) and the source is one a marketplace can be added from,
  a folder or a git repository at its top (not a folder inside a repository, not a branch or tag named, never a zip
  archive). A source that is only a marketplace is answered with no package and no skills.

**The search is bounded**: it looks at no more than 20,000 entries and runs no longer than 10 seconds, and lists at
most the first 500 skills by path. Where any of these cuts it short, the answer says it is not complete and lists what
was found, which may be nothing. A source that is no package, holds no skill and is no marketplace, its search not
cut short, is refused as neither a skill nor a plugin.

## Importing several skills from a source

The skills chosen from a source's listing, named by their paths below its top, are imported each as a standalone skill
package of its own, as an import makes one, a git source's kept clone being used again. It is all or nothing: every
skill is checked before any is installed, the first refusal refuses the whole import, and a failure to install one
takes back those installed by then. Refused besides as an import is: no skill named; a path holding no `SKILL.md`; a
path with a `..` or that is no folder inside the source; a path not there; and a name the library's imported packages
already hold, or that two of the chosen skills share, compared without regard to case.
