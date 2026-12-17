import type { Project, Session } from "../protocol";

/**
 * Who the aside belongs to: a console session, whose report panel it shows, a project, whose
 * browser it shows, or a console, whose terminals it shows. The first two are set by what the user
 * does — selecting a session, opening a project's files — and never derived from whatever else is
 * on screen, so a project's browser can be open with no session at all and a terminal of another
 * project beside it. A project's panels are the project's whichever of its sessions is selected,
 * except the Report panel, which is the selected project session's own
 * (`panels/usePanelStacks.ts`), so the selected session is not part of the owner.
 *
 * A console owns the aside only as the fallback `fallbackOwner` gives, when nothing else does, so
 * the Terminal panel is there with no session or project to belong to. It is never set, and so
 * never kept by the rules that keep the others.
 */
export type AsideOwner = { kind: "report"; consoleSession: string } | { kind: "project"; project: string } | { kind: "console"; console: string };

/** The owner of the aside while the user has set none, or what they set is gone: the current
 * console, which shows its Terminal panel. None with no console. */
export function fallbackOwner(consoleId: string | undefined): AsideOwner | undefined {
  return consoleId === undefined ? undefined : { kind: "console", console: consoleId };
}

/** The owner selecting `session` gives the aside: a console session's report, a project
 * session's project. */
export function ownerForSession(session: Session | undefined): AsideOwner | undefined {
  if (!session) return undefined;
  if (session.kind === "console") return { kind: "report", consoleSession: session.id };
  return session.project_id ? { kind: "project", project: session.project_id } : undefined;
}

/** `owner` while what it names still exists, otherwise nothing: an owner is never replaced by
 * another project or session on its own. A console owner is never kept (`fallbackOwner`). */
export function liveOwner(
  owner: AsideOwner | undefined,
  projects: ReadonlyMap<string, Project>,
  sessions: ReadonlyMap<string, Session>,
): AsideOwner | undefined {
  if (!owner) return undefined;
  if (owner.kind === "project") return projects.has(owner.project) ? owner : undefined;
  if (owner.kind === "console") return undefined;
  return sessions.get(owner.consoleSession)?.kind === "console" ? owner : undefined;
}

/** What is left of `owner` once `consoleId` is the current console: a browser of a project of
 * another console is closed; a report is left as it is. */
export function ownerAfterConsoleSwitch(
  owner: AsideOwner | undefined,
  consoleId: string | undefined,
  projects: ReadonlyMap<string, Project>,
): AsideOwner | undefined {
  if (owner?.kind !== "project") return owner;
  return projects.get(owner.project)?.console_id === consoleId ? owner : undefined;
}

/**
 * What owns the aside once `consoleId` is the current console with `selected` selected, after
 * anything that may have moved either (another console made current, Back and Forward):
 * `owner` with a browser of another console's project closed, and when that leaves nothing, the
 * selected session's own owner: a console session's report whichever console is current, as making
 * another console current never closes one, and a project session's browser while its console is
 * current. So a browser closed by making another console current comes back with the console,
 * whichever way the window got back there.
 */
export function ownerAfterMove(
  owner: AsideOwner | undefined,
  selected: Session | undefined,
  consoleId: string | undefined,
  projects: ReadonlyMap<string, Project>,
): AsideOwner | undefined {
  const kept = ownerAfterConsoleSwitch(owner, consoleId, projects);
  if (kept) return kept;
  const own = ownerForSession(selected);
  // A report is never closed by making another console current, so it comes back from anywhere.
  return own?.kind === "report" || selected?.console_id === consoleId ? own : undefined;
}

/** An owner's identity, as text: two owners are the same owner when their keys are equal. */
export function ownerKey(owner: AsideOwner | undefined): string | undefined {
  if (!owner) return undefined;
  switch (owner.kind) {
    case "report":
      return `report:${owner.consoleSession}`;
    case "project":
      return `project:${owner.project}`;
    case "console":
      return `console:${owner.console}`;
  }
}

export function sameOwner(a: AsideOwner | undefined, b: AsideOwner | undefined): boolean {
  return ownerKey(a) === ownerKey(b);
}
