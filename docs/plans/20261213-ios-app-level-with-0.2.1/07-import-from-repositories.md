# 07 Importing from repositories

> Goal: Import takes a folder or a repository and imports the skills chosen from it, as the remote desktop window's
> does.
> Completion criteria: against a 0.2.1 Demo daemon, the source is inspected and the skills chosen are imported; against
> an older generation 7 daemon, the one-step path import still works; the app's tests cover both.

## Technical design

- [ ] The Import sheet's Source field takes a path or a repository, with Choose a folder through the daemon's
  directory listing.
- [ ] The source is inspected first (`inspect_extension_source`). The skills found are listed with Select all and
  "Import N skills", then imported with `import_extension_skills`.
- [ ] The notes that a source is also, or only, a marketplace lead to Add marketplace with the source filled in. The
  truncated notes are shown, and so is the notice for several imported.
- [ ] Below daemon version 0.2.1 (from `hello`), Import keeps the one-step path import.
- [ ] Add marketplace's source field and its Choose a folder follow the desktop's.

## Handoff

- The Import sheet's Source description (`settings.extensions.import.pathDescription`) already names a GitHub
  repository and a git URL, as the desktop's does, while the sheet still sends the source with `import_extension`; a
  daemon below 0.2.1 refuses a repository there. Below that version the one-step path import should not offer
  repositories in its description.

## Notes for the developer

- **Reusable capabilities**: the marketplace and import sheets, the daemon directory browser, and the feature checks
  read from `hello`.
- **Reference docs**: `docs/product/importing-skills-and-plugins.md`, `docs/product/skills-and-plugins-settings.md`
  ("The Import dialog", "The Add marketplace dialog"), `docs/structure/ios.md` ("Wire types").
