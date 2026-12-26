# Mentions and skills in the message composer

The two pickers the message composer's editor opens as the user types (see `docs/product/message-composer.md`): the `@`
picker, which puts a file, a directory or another session into the message as a chip, and the picker of the agent's
skills. How a chip shows and what it sends is in "Chips" in `docs/product/message-composer.md`. Both work the same in
a written answer in the Questions card (see "The written field" in `docs/product/questions-card.md`).

## On iOS

In a message or a written answer, the same triggers open a bottom sheet with a title, Cancel and a search field.
The sheet opens at medium height where available and expands to full height. Search filters the grouped list.
Opening a folder puts its path in search, even for a name containing spaces. Edit or clear that path to go back.
Pick **This folder** to mention the open folder. Tapping a result or submitting search with a first result acts on
that row.

Searching and browsing leave the draft alone. Picking a file, the current folder, a session or a skill replaces the
original word and returns the caret after the insertion. Cancel or swipe down to leave the draft unchanged. Returning
to the same word does not immediately reopen the sheet. If the draft changed while the sheet was open, the choice
is discarded.

The sections below describe the desktop interaction and the matching and insertion rules shared by both clients.

## Mentioning a file or a session with @

Typing `@` at the start of the text or after whitespace opens a picker above the editor, filtered by what
follows the `@` up to the caret; an `@` inside a word, as in an email address, opens none. The picker lists, under a
heading each, sessions, then the files and directories of the session's project (none for a console session).

- **Sessions** are every unarchived session other than this one whose title as shown contains the text, ignoring
  case: those of the same project first, then those of the same console, then those of other consoles, the most
  recently started first within each, at most 30, each with where it is. With none matching, the Sessions heading is
  left out; a console session's picker, which lists no files, says that no session matches.
- **Files and directories** are asked of the daemon 150 ms after the last keystroke. With nothing after the `@`, the
  picker offers the entries of the project's top directory, directories first; with text ending in `/` (`src/`), the
  directory it names itself, shown with its `/` (`src/`) and a faded note at its right that it is the folder itself,
  then its entries, directories first. The directory itself is offered only once it has been listed, so a path still
  being typed offers none, nor does one typed with a `%` escape. It counts toward the at most 30 listed, and an empty
  directory offers itself with the note that there are no matching files below it. Otherwise the text is matched against
  whole paths relative to the project's root: the entries of the directory named before the last `/` (the top directory
  where there is no `/`), every file of the project, and every directory above one of those files. A path matches where
  the text's characters all appear in it in order, ignoring case, across its directories (`cmp/menpk` finds
  `composer/MentionPicker.tsx`). The best matches come first — characters at the start of a directory's or the file's
  name, at the start of a word within a name (after `-`, `_`, `.`, a space, or a capital following a small letter),
  within the file's own name and in runs rank higher, characters skipped between them lower — then the shorter path,
  then in path order. The project's files are searched for once while the picker stays open, with the search Find in
  files' file-name filter runs (see `docs/product/finding-in-files.md`); where that search stops short of all of them, a
  file-name search for what follows the last `/` is added. At most 30 are listed. While a search is under way the last
  results stay, with a note that files are being searched; a failed search says that project files could not be
  searched, and none found that there are no matching files. A directory that cannot be listed, such as one whose name
  is still being typed, lists nothing and is no failure.

The Up and Down arrows move through the choices, Enter or Tab picks the one moved to, and Escape closes the picker
until another `@` is begun; a press picks a choice too, and leaving the editor closes the picker. A picked choice
replaces what was typed from the `@` to the end of its word (the next whitespace or chip), as one step to undo, with
the caret after it:

- **a file** inserts its chip, followed by a space unless whitespace follows already, and the picker closes;
- **a directory** inserts `@`, its path relative to the project's root and a `/`, as text, with no space after it: the
  picker stays open and lists that directory's entries, so the user walks down into it. A directory whose path holds
  whitespace, an `@` or a `%`, which would not read back as the mention of its entries, inserts its chip instead, as a
  file does;
- **the directory walked into**, the first of the files, inserts that directory's chip, followed by a space, and the
  picker closes: the way to mention a directory itself;
- **a session** inserts its chip, followed by a space unless whitespace follows already, and the picker closes.

## Picking one of the agent's skills

Typing the skill prefix of the session's agent opens a picker of that agent's skills above the editor, in place of
the `@` picker:

| Agent | Prefix | Where it opens the picker |
|---|---|---|
| Claude Code | `/` | only as the first character of the text other than whitespace |
| Codex | `$` | at the start of the text or after whitespace |

Other agents have no skill prefix, and typing `/` or `$` in their sessions opens nothing. The text after the prefix up
to the caret, which holds no whitespace, filters the list, ignoring case: the skills whose name starts with it first,
then those whose name contains it, each group in name order. For example, typing `$project-init` in a Codex session
can find both `$create:project-init` and `$toolkit:project-init`. Picking either inserts its full name.
What is listed for each agent is in `docs/product/session-skills.md`.

The picker shows the skills under one heading, **Skills**. Each row holds an icon, the prefix and the skill's name, and
its description, where it has one, faded at the right. The skills are asked of the daemon once each time the picker
opens, and again after a reconnect, not at each keystroke; while the answer is on its way what the previous opening
listed stays. Where no skill is listed, a note says why: the skills are being loaded, no skill matches, or the skills
could not be listed, the last for any failure, a timeout included. The note reaches screen readers as the `@` picker's
does, a failure as an alert.

Keys, the pointer, Escape and leaving the editor work as in the `@` picker (see "Mentioning a file or a session with
@" above). A picked skill replaces what was typed from the prefix to the end of its word with the prefix and the
skill's name, as text, followed by a space unless whitespace follows already, with the caret after it. A message that
is then a lone `/name` with optional arguments still goes as a slash command for Claude Code (see "Sending a message"
in `docs/product/message-composer.md`).
