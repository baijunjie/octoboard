# Migrating a project directory

In the desktop application or a browser, choose **Migrate directory** from the project's menu. Use it to
move the project or to point Octoboard at a directory already moved outside the app. The project keeps its
ID, name, launch settings, sessions and history, including archived sessions. New project sessions and shell
terminals start in the new directory.

## Choosing the target directory

The dialog shows the current directory. Enter or browse to the **Target directory** on the daemon's machine.
Give the exact final path, including the project's directory name. For example, to move `~/work/site` to
`~/code/site`, enter `~/code/site`. Path expansion and normalization follow "Associating a project" in
`docs/product/projects.md`. Checking a path creates nothing. The dialog waits for the current path's check
before allowing confirmation. Changing the field clears any confirmation of the directory's identity.

| What Octoboard finds | Check returned to a hub session | What confirming does |
|---|---|---|
| Another spelling of the same directory, such as the real path of a symbolic link | `same` | Update the stored path. Leave files and the link in place. |
| A different, nonempty directory whose Git remote URL matches the project's recorded URL | `matched` | Update the path. Leave both directories in place. |
| A different, nonempty directory with a different URL or with either URL unavailable | `different` or `unknown` | Update the path only. The dialog first requires a check mark confirming this is the migrated project. |
| An empty directory | `empty` or, across volumes, `copy_empty` | Move the contents directly into that directory. |
| A missing directory | `missing` or, across volumes, `copy` | Create any missing parents and move the project to the exact path. |
| Another project already uses the target in this workspace, or in any workspace for an empty or missing target | `occupied` | Choose another directory. |
| A move cannot use the source or target, for example a missing source and an empty target | `unavailable` | Check the original directory or select the existing project in its new location. |

An existing nonempty project can be selected even when the original is gone. Matching URLs do not compare
file contents. Octoboard never merges files into a populated target. A move across volumes shows both the
condition of the target and how the copy and cleanup work. A path that cannot be checked, such as a file,
a relative path or an unreadable directory, blocks confirmation.

## Moving files and handling failures

On the same volume Octoboard moves the whole directory. Across volumes it copies the directory, including
hidden files, Git data and symbolic links, and checks directory entries, file contents and link targets
before switching the project to the copy. It copies links as links. A special file such as a socket can
prevent copying. After the switch, Octoboard checks the copy and the safety of removing the original again,
then moves the original to the system Trash. If that last check or the move to the Trash fails,
`project_source_kept` means **the project already uses the new directory**. Compare both copies before
cleaning up the original.

- Wait for sessions to finish starting and stop all running project sessions before changing the path
  (`project_has_running_sessions`).
  Close running project shell terminals and wait for Git operations, cleanup or another migration to finish
  (`project_location_busy`). A file move also requires the project's background processes to be stopped.
  Migration does not stop them for you.
- Moving files requires a readable source directory. The source itself cannot be a symbolic link, a
  protected folder or a folder overlapping another project in any workspace. The folder protections are
  described in "Moving the project folder to the Trash" in `docs/product/removing-projects.md`.
  The target cannot be inside the source. An empty target reached through a final symbolic link is refused.
- A linked Git worktree or a repository with linked worktrees cannot be moved this way. Move it with Git
  and select the relocated directory to update the path.
- Octoboard checks the project path version and the destination again. A stale version can give
  `write_conflict`. A changed destination, an unsafe move or a failed copy can give `project_move_failed`.
  Check both locations before retrying. A newly occupied target is never overwritten.

## After a path change

The project's own trust permission is cleared even for a change of spelling. Existing trusted folders
continue to apply by physical location (see "The trust permission" in `docs/product/folder-trust.md`).
Project memory can follow the change under "Project memory" in `docs/product/memory.md`.

Octoboard drops the old Git status and reads the repository's remote URL as described in "The project's
remote URL" in `docs/product/projects.md`. It does not change Git configuration. The desktop, browser and
iOS clients dismiss open confirmations to remove the project or restore file changes at the previous
path. Desktop and browser windows also close the migration, project memory and pull-merge dialogs
for that path.

When Octoboard moves a repository with its own `.git` directory, the branch responsibility records for
this project's sessions follow it if the destination has no branch records. Updating the path alone leaves
those records with their original repository.

## Requesting a migration from a hub session

Only a hub session can call `migrate_project`. Give `project` as an ID or an unambiguous name in its own
workspace and `path` as the final directory. With `inspect: true` the tool returns the project ID in
`project`, the current directory in `source`, the normalized destination in `path` and the check above in
`migration`. Inspection neither asks for approval nor guarantees the move can proceed.

Without inspection the tool refuses an unchanged path, `occupied` or `unavailable`. Otherwise it waits
for explicit approval, regardless of automatic approval settings. The confirmation names the requesting
session and project, shows both paths and explains what will happen. The paths cannot be edited there.
The iOS app does not offer this approval because its sheet cannot show the migration details. Use the
desktop application, a browser or an external app to answer.
An approval applies the checked change. Success returns `project`, `path` and a `note` naming the new
directory. A refusal, withdrawal or timeout leaves the project and files alone. See "How a request ends"
in `docs/product/session-requests.md`.

An external app can answer the pending request as the user, but cannot start a migration (see "Answering an action"
in `docs/product/external-mcp-pending-actions.md`). `list_pending_actions` lists it as a `session_request` whose
`details` have `action` `migrate_project` and `migration` with `source`, `destination` and `check`. Its `effect`
says whether approving moves the files, copies them or changes only the stored path. Confirm the intended project
with the user if the URLs differ or its identity is unknown. Answer with `answer_pending_action` and the `choice`
`approve` or `decline`. The first answer consumes the request. An answer to a request already answered, withdrawn or
expired does nothing and says it is no longer pending. Neither the external nor the session MCP tool `update_project`
can change a project's directory.
