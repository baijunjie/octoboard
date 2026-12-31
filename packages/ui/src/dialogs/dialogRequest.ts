import type { Workspace, Project, Session } from "../protocol";
import type { SessionInspection } from "./branchInspection";

/** How a new session is bound to a hub session, by where the dialog was opened from: the user
 * `choose`s one of the workspace's hub sessions or none (the full project list); the session is
 * `unbound` and nothing is offered (a project's focus mode); or it is `bound` to one hub
 * session, shown as fixed rather than asked (that hub session's focus mode). */
export type NewSessionBinding = { kind: "choose" } | { kind: "unbound" } | { kind: "bound"; to: Session };

/** A dialog the sidebar's menus and the archive view ask the app to open. */
export type DialogRequest =
  | { kind: "new-workspace" }
  /** Imports configuration from a file the user picks. */
  | { kind: "import-configuration" }
  | { kind: "edit-workspace"; workspace: Workspace }
  | { kind: "delete-workspace"; workspace: Workspace }
  /** Shows and edits the memory the workspace's hub sessions share. */
  | { kind: "workspace-memory"; workspace: Workspace }
  /** Shows and edits the memory of the place the project is at, which every agent working there shares. */
  | { kind: "project-memory"; project: Project }
  | { kind: "new-project"; workspace: Workspace }
  | { kind: "migrate-project"; project: Project }
  | { kind: "edit-project"; project: Project }
  | { kind: "delete-project"; project: Project }
  | { kind: "restore-project-changes"; project: Project }
  /** Confirms pulling the current branch of `project` with a merge commit: it has `ahead` commits of its own and
   * `behind` new ones upstream. */
  | { kind: "pull-merge-project-branch"; project: Project; ahead: number; behind: number }
  | { kind: "new-hub-session"; workspace: Workspace }
  | { kind: "new-session"; workspace: Workspace; project: Project; binding: NewSessionBinding }
  | { kind: "rename-project"; project: Project }
  | { kind: "rename-session"; session: Session }
  /** `inspection` is the bound branches and worktrees, and the process trees, already found for this archive. */
  | { kind: "archive-session"; session: Session; inspection?: SessionInspection }
  /** Confirms opening `session`, which is not archived, in its agent's desktop application, which archives it with the
   * sessions bound to it first: `label` is the provider's wording of the action. */
  | { kind: "open-session-in-app"; session: Session; label: string }
  /** Moves `session` to `account` (`null`, the default account), named `accountName` in the
   * dialog. */
  | { kind: "switch-account"; session: Session; account: string | null; accountName: string }
  /** Changes the model and reasoning effort `session` runs with. */
  | { kind: "session-model"; session: Session }
  /** Hands `session` off to a new session of another agent. */
  | { kind: "handoff"; session: Session }
  | { kind: "bind-session"; session: Session }
  /** Releases the session from its owner. */
  | { kind: "unbind-session"; session: Session }
  | { kind: "delete-session"; session: Session }
  /** Every archived session of `project`, or every archived session bound to `hubSession`, or
   * with neither every archived hub session of `workspace`. How many there are is read from the
   * store while the confirmation is open, since the archive can change under it. */
  | { kind: "delete-archived"; workspace: Workspace; project?: Project; hubSession?: Session };

/** The dialog requests that open a session, which a quick create answers without the dialog. */
export type NewSessionRequest = Extract<DialogRequest, { kind: "new-hub-session" | "new-session" }>;
