# Comment conventions

The project-specific rules for code comments and for what committed text may refer to, beyond the `agent-docs` skill's
"Comment conventions".

## General principles

- None beyond [P1](principles.md): comment density follows the surrounding code, and a change updates the comments it
  made stale.

## Content

- **Nothing that holds only on one machine goes into a committed file** (a comment, a doc, a test capture or fixture):
  local paths, a home directory or user name, environment values, install locations. Write paths relative to the
  repository root and an environment variable's name, not its value.

## What a comment may refer to

- **A comment never refers to `docs/memory/`**, whose entries are loose: anything needed from one is written into the
  comment.
- **A development plan or a bug ticket is referred to only while it exists, marked `TODO`**; code and tests never
  depend on one, a lasting explanation goes into the comment or a long-lived doc, and commit messages and PR
  descriptions never refer to a plan or a ticket, since they outlive it and cannot be updated.

## TODO

- **Every `TODO` names in its parentheses what it waits for**, so a search finds it when that comes: an upstream issue
  `TODO(org/repo#n, <url>)` (`apps/daemon/src/adapter/codex/mod.rs`), an upstream release `TODO(<project> <release>)`,
  or an outside condition the project cannot bring about `TODO(<condition>)` (`TODO(a paid Copilot account)`), which
  also says what is to be confirmed once it is met so the code is not taken as measured (P7). A plan or ticket (above),
  a suspended test case's restore condition (`docs/standards/tests.md`, "What a test asserts") and a transitional
  layer's milestone doc (the `agent-plan-exec` skill, "Boundaries"; the milestone that closes deletes the `TODO` with
  the layer) are the other things a `TODO` may wait for; a `TODO` that names nothing is not allowed.
