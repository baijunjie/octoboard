import type { Project, Session } from "../protocol";

/**
 * Who the aside belongs to: a hub session, whose report panel it shows, a project, whose
 * browser it shows, or a workspace, whose terminals it shows. The first two are set by what the user
 * does — selecting a session, opening a project's files — and never derived from whatever else is
 * on screen, so a project's browser can be open with no session at all and a terminal of another
 * project beside it. A project's panels are the project's whichever of its sessions is selected,
 * except the Report panel, which is the selected project session's own
 * (`panels/usePanelStacks.ts`), so the selected session is not part of the owner.
 *
 * A workspace owns the aside only as the fallback `fallbackOwner` gives, when nothing else does, so
 * the Terminal panel is there with no session or project to belong to. It is never set, and so
 * never kept by the rules that keep the others.
 */
export type AsideOwner = { kind: "report"; hubSession: string } | { kind: "project"; project: string } | { kind: "workspace"; workspace: string };

/** The owner of the aside while the user has set none, or what they set is gone: the current
 * workspace, which shows its Terminal panel. None with no workspace. */
export function fallbackOwner(workspaceId: string | undefined): AsideOwner | undefined {
  return workspaceId === undefined ? undefined : { kind: "workspace", workspace: workspaceId };
}

/** The owner selecting `session` gives the aside: a hub session's report, a project
 * session's project. */
export function ownerForSession(session: Session | undefined): AsideOwner | undefined {
  if (!session) return undefined;
  if (session.kind === "hub") return { kind: "report", hubSession: session.id };
  return session.project_id ? { kind: "project", project: session.project_id } : undefined;
}

/** `owner` while what it names still exists, otherwise nothing: an owner is never replaced by
 * another project or session on its own. A workspace owner is never kept (`fallbackOwner`). */
export function liveOwner(
  owner: AsideOwner | undefined,
  projects: ReadonlyMap<string, Project>,
  sessions: ReadonlyMap<string, Session>,
): AsideOwner | undefined {
  if (!owner) return undefined;
  if (owner.kind === "project") return projects.has(owner.project) ? owner : undefined;
  if (owner.kind === "workspace") return undefined;
  return sessions.get(owner.hubSession)?.kind === "hub" ? owner : undefined;
}

/** What is left of `owner` once `workspaceId` is the current workspace: a browser of a project of
 * another workspace is closed; a report is left as it is. */
export function ownerAfterWorkspaceSwitch(
  owner: AsideOwner | undefined,
  workspaceId: string | undefined,
  projects: ReadonlyMap<string, Project>,
): AsideOwner | undefined {
  if (owner?.kind !== "project") return owner;
  return projects.get(owner.project)?.workspace_id === workspaceId ? owner : undefined;
}

/**
 * What owns the aside once `workspaceId` is the current workspace with `selected` selected, after
 * anything that may have moved either (another workspace made current, Back and Forward):
 * `owner` with a browser of another workspace's project closed, and when that leaves nothing, the
 * selected session's own owner: a hub session's report whichever workspace is current, as making
 * another workspace current never closes one, and a project session's browser while its workspace is
 * current. So a browser closed by making another workspace current comes back with the workspace,
 * whichever way the window got back there.
 */
export function ownerAfterMove(
  owner: AsideOwner | undefined,
  selected: Session | undefined,
  workspaceId: string | undefined,
  projects: ReadonlyMap<string, Project>,
): AsideOwner | undefined {
  const kept = ownerAfterWorkspaceSwitch(owner, workspaceId, projects);
  if (kept) return kept;
  const own = ownerForSession(selected);
  // A report is never closed by making another workspace current, so it comes back from anywhere.
  return own?.kind === "report" || selected?.workspace_id === workspaceId ? own : undefined;
}

/** An owner's identity, as text: two owners are the same owner when their keys are equal. */
export function ownerKey(owner: AsideOwner | undefined): string | undefined {
  if (!owner) return undefined;
  switch (owner.kind) {
    case "report":
      return `report:${owner.hubSession}`;
    case "project":
      return `project:${owner.project}`;
    case "workspace":
      return `workspace:${owner.workspace}`;
  }
}

export function sameOwner(a: AsideOwner | undefined, b: AsideOwner | undefined): boolean {
  return ownerKey(a) === ownerKey(b);
}
