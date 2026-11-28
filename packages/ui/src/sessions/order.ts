import { type Console, type Project, type Session } from "../protocol";
import { isSessionKind, listedAmongConsoleSessions } from "./sessionKind";
import { holdsPendingLink, isKnownSessionStatus, isLive, hasBackgroundTasks, sessionShownStatusKind, sessionStatusKind, showsSwitching, type ShownStatusKind } from "./sessionStatus";

/** How soon a session wants a person: the ones that need someone to act or look come first (a raised
 * hand, a session that cannot take messages while its background agents are on view, a turn that ended
 * abnormally, a finished turn, a prompt waiting for a first instruction), then work going on elsewhere
 * (delegated or left in the background), then the sessions busy working, then loading sessions, then a status this
 * client does not know (`unknown`), and last the ones with no process. Archived sessions are listed separately.
 * Starting up and switching account share the loading rank. A session whose process cannot be reached (`reconnecting`)
 * ranks by its stored status. */
export const STATUS_RANK: Record<Exclude<ShownStatusKind, "starting" | "switching" | "reconnecting"> | "loading", number> = {
  waiting_user: 0,
  dormant: 1,
  paused: 2,
  done: 3,
  idle: 4,
  delegated: 5,
  background: 6,
  working: 7,
  loading: 8,
  unknown: 9,
  interrupted: 10,
  archived: 11,
};

/** A session's place in the status order, including account switches queued in this window. */
function rankOf(session: Session, delegating: ReadonlySet<string>, queuedSwitches: ReadonlySet<string>): number {
  const kind = sessionStatusKind(session, delegating);
  if (kind === "starting" || (showsSwitching(session, queuedSwitches) && !holdsPendingLink(session))) return STATUS_RANK.loading;
  return STATUS_RANK[kind];
}

/** How a list of sessions is ordered, as the user chose: by status (`STATUS_RANK`), or by when they
 * started alone. Pinned sessions come first either way. */
export const SESSION_SORTS = ["status", "started"] as const;
export type SessionSort = (typeof SESSION_SORTS)[number];

/** How the projects with an unarchived session are ordered, as the user chose: by status (the rank of the
 * most urgent session, then name), by name, or by the most recently started session (`projectRecency`,
 * then name). */
export const ACTIVE_PROJECT_SORTS = ["status", "name", "used"] as const;
export type ActiveProjectSort = (typeof ACTIVE_PROJECT_SORTS)[number];

/** How the projects with no unarchived session are ordered, as the user chose: by name, or by the most
 * recently used of their archived sessions (`projectRecency`, then name). */
export const INACTIVE_PROJECT_SORTS = ["name", "used"] as const;
export type InactiveProjectSort = (typeof INACTIVE_PROJECT_SORTS)[number];

/** The order the user chose for sessions and projects, shared by every console and every view. Projects
 * split into two segments: those with an unarchived session first, then the rest; pinned projects come
 * first within each, then the segment's own choice. */
export interface SessionOrder {
  sessions: SessionSort;
  activeProjects: ActiveProjectSort;
  inactiveProjects: InactiveProjectSort;
}

export const DEFAULT_SESSION_ORDER: SessionOrder = { sessions: "status", activeProjects: "status", inactiveProjects: "name" };

/** When this window saw a session's rank (`rankOf`) change last, by session id, and the rank it held then. Client
 * state, which the daemon knows nothing of: the rank includes what the client derives (delegated work, a queued account
 * switch), so only the client can tell when a session entered it. `since` is 0 for a session first seen with this rank,
 * which has no observed change. */
export type RankEntries = ReadonlyMap<string, { rank: number; since: number }>;

export const NO_RANK_ENTRIES: RankEntries = new Map();

/** `previous` brought up to date with `sessions` as of `now`: a session whose rank differs from the one held enters
 * the new rank at `now`, one seen for the first time is held with no observed change, and one gone is dropped.
 * An observed entry is also placed after every entry time known for any session, the daemon's included: `now` is this
 * window's clock and `status_changed_at` the daemon's, which may be a remote machine's and ahead, and a session that
 * has just arrived must still sort after its peers whatever the skew. Where several sessions change rank in one step
 * (a snapshot after a reconnect), they are placed in the order of the daemon's stamps, then by id, rather than the
 * order the sessions happen to be listed in.
 * `previous` itself when nothing changed, so what reads it renders again only when a rank did change. */
export function trackRankEntries(
  previous: RankEntries,
  sessions: Iterable<Session>,
  delegating: ReadonlySet<string>,
  queuedSwitches: ReadonlySet<string>,
  now: number,
): RankEntries {
  const all = Array.from(sessions);
  const next = new Map<string, { rank: number; since: number }>();
  const moved: { session: Session; rank: number }[] = [];
  for (const session of all) {
    const rank = rankOf(session, delegating, queuedSwitches);
    const held = previous.get(session.id);
    if (held?.rank === rank) next.set(session.id, held);
    else if (held) moved.push({ session, rank });
    else next.set(session.id, { rank, since: 0 });
  }
  let latest = all.reduce((latest, session) => Math.max(latest, enteredRankAt(session, previous)), 0);
  moved.sort((a, b) => (a.session.status_changed_at ?? 0) - (b.session.status_changed_at ?? 0) || (a.session.id < b.session.id ? -1 : 1));
  for (const { session, rank } of moved) {
    const since = Math.max(now, latest + 1);
    latest = since;
    next.set(session.id, { rank, since });
  }
  const changed = moved.length > 0 || all.some((session) => !previous.has(session.id));
  return changed || next.size !== previous.size ? next : previous;
}

/** When `session` entered the rank it is in: the later of the daemon's `status_changed_at` and the change of rank this
 * window observed, which also covers a rank only the client derives. */
function enteredRankAt(session: Session, entries: RankEntries): number {
  // A daemon that predates the field (same protocol generation, older build) does not send it; 0 leaves the order to
  // what this window observed and to the start.
  return Math.max(session.status_changed_at ?? 0, entries.get(session.id)?.since ?? 0);
}

/** What ranks sessions in this window besides their own records: the ids with delegated work in progress, the
 * sessions held by an account switch of this window, and when each session last changed rank here. They always travel
 * together, built from the store by `sessionRankingOf`. */
export interface SessionRanking {
  delegating: ReadonlySet<string>;
  queuedSwitches: ReadonlySet<string>;
  entries: RankEntries;
}

/** Pinned first; then, unless `sort` is `started`, by status (`STATUS_RANK`) and, within a rank, by when each session
 * entered it, earliest first, so a session that has just reached a status goes to the end of its group and the group
 * keeps its order otherwise; then newest started first, then by id. */
export function compareSessions(a: Session, b: Session, ranking: SessionRanking, sort: SessionSort = "status"): number {
  return Number(b.pinned) - Number(a.pinned) || (sort === "status" ? compareByStatus(a, b, ranking) : compareByStart(a, b));
}

/** The order of sessions by status alone, pins aside: `STATUS_RANK`, then earliest entry into the rank, then
 * `compareByStart`. */
function compareByStatus(a: Session, b: Session, ranking: SessionRanking): number {
  const { delegating, queuedSwitches, entries } = ranking;
  return rankOf(a, delegating, queuedSwitches) - rankOf(b, delegating, queuedSwitches) || enteredRankAt(a, entries) - enteredRankAt(b, entries) || compareByStart(a, b);
}

/** Newest started first, then by id. */
function compareByStart(a: Session, b: Session): number {
  return b.started_at - a.started_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** `compareSessions` with `sort` bound, for `Array.prototype.sort`. */
function sessionComparator(ranking: SessionRanking, sort: SessionSort): (a: Session, b: Session) => number {
  return (a, b) => compareSessions(a, b, ranking, sort);
}

/** The rank of a project with no unarchived session, which ends the list. */
export const INACTIVE_PROJECT_RANK = STATUS_RANK.archived;

/** A project's most urgent unarchived session sets its position, using the same status priority
 * as the sessions within it. Projects with no unarchived session end the list. */
export function projectRank(sessions: Session[], delegating: ReadonlySet<string>, queuedSwitches: ReadonlySet<string>): number {
  return sessions.reduce((rank, session) => Math.min(rank, rankOf(session, delegating, queuedSwitches)), INACTIVE_PROJECT_RANK);
}

/** How recently a project was used: when its newest unarchived session started, or, for a project with
 * none, when its newest archived session ended (started, if it never recorded an end), and -1 when it
 * has no session at all, so it comes after every project that was used. */
export function projectRecency(sessions: Session[]): number {
  const live = sessions.filter((session) => session.status !== "archived");
  if (live.length > 0) return live.reduce((latest, session) => Math.max(latest, session.started_at), 0);
  return sessions.reduce((latest, session) => Math.max(latest, session.ended_at ?? session.started_at), -1);
}

/** What orders a project among its siblings besides its pin and name: its `projectRank` and its
 * `projectRecency`. */
export interface ProjectStanding {
  rank: number;
  recency: number;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Two projects by name as the project lists order them: numbers by value, case and accents alike. */
export function compareProjectNames(a: Pick<Project, "name">, b: Pick<Project, "name">): number {
  return collator.compare(a.name, b.name);
}

/** Projects with unarchived sessions first; within each segment, pinned, then by the segment's choice in
 * `order`: rank, nothing (name alone) or recency, then name. `sessionsOf` returns every session of a
 * project, archived ones included, as the inactive segment's recency reads them. */
export function sortProjects(projects: Project[], sessionsOf: (project: Project) => Session[], delegating: ReadonlySet<string>, queuedSwitches: ReadonlySet<string>, order: SessionOrder = DEFAULT_SESSION_ORDER): Project[] {
  const standing = new Map(
    projects.map((p) => {
      const sessions = sessionsOf(p);
      return [p.id, { rank: projectRank(sessions, delegating, queuedSwitches), recency: projectRecency(sessions) }];
    }),
  );
  return sortProjectsByStanding(projects, standing, order);
}

/** `sortProjects` for a caller that already holds each project's `ProjectStanding`, by project id.
 * The rank splits the segments whichever choice `order` makes for each. */
export function sortProjectsByStanding(projects: Project[], standing: ReadonlyMap<string, ProjectStanding>, order: Pick<SessionOrder, "activeProjects" | "inactiveProjects"> = DEFAULT_SESSION_ORDER): Project[] {
  const of = (project: Project) => standing.get(project.id)!;
  const inactive = (project: Project) => of(project).rank === INACTIVE_PROJECT_RANK;
  const byKey = (a: Project, b: Project) => {
    // Both are in the same segment here, the rank having split them.
    const sort = inactive(a) ? order.inactiveProjects : order.activeProjects;
    if (sort === "status") return of(a).rank - of(b).rank;
    if (sort === "used") return of(b).recency - of(a).recency;
    return 0;
  };
  return [...projects].sort(
    (a, b) => Number(inactive(a)) - Number(inactive(b)) || Number(b.pinned) - Number(a.pinned) || byKey(a, b) || compareProjectNames(a, b),
  );
}

/** A project's sessions in sidebar order: the ones not archived, ordered by `compareSessions`. */
export function liveSessions(sessions: Session[], ranking: SessionRanking, sort: SessionSort = "status"): Session[] {
  return sessions.filter((s) => s.status !== "archived").sort(sessionComparator(ranking, sort));
}

/** Archived sessions, most recently ended first. */
export function archivedSessions(sessions: Session[]): Session[] {
  return sessions
    .filter((s) => s.status === "archived")
    .sort((a, b) => (b.ended_at ?? b.started_at) - (a.ended_at ?? a.started_at));
}

/** The newest `limit` sessions an archive preview lists: those the archive lists as rows of their
 * own (`archivedSessionRows`), so a child shows while its owner is not archived and is left to the
 * full archive once it sits under its archived owner. */
export function archivePreviewSessions(archived: Session[], limit = 10): Session[] {
  const ids = new Set(archived.map((session) => session.id));
  return archivedSessions(archived)
    .filter((session) => !session.bound_to || !ids.has(session.bound_to))
    .slice(0, limit);
}

/** A session as a list nests it. The lists are flat and in display order — an owner immediately
 * followed by the sessions bound to it — so a renderer indents the ones that carry `under` and a
 * list shown a page at a time still slices rows without separating a team from its owner. */
export interface NestedSession {
  session: Session;
  /** The project session this one is bound to, when that owner is listed right above it. */
  under?: Session;
}

/** `ordered` nested, keeping the order it already has: every session that is not bound to another
 * of them stays where it is, with the sessions bound to it after it. A session whose owner is not
 * in the list (a bound coordinator's console session, or an owner the list filtered out) is one of the
 * list's own, not nested. Orchestration is two levels deep, so nothing is nested under a nested
 * session; one that somehow is — a third level, or a binding leading back on itself — ends the
 * list on its own rather than being dropped from it, since a list that quietly loses a session
 * would hide a running agent from the sidebar, the waiting list and the menu bar alike. */
function nest(ordered: Session[]): NestedSession[] {
  const listed = new Map(ordered.map((session) => [session.id, session]));
  const ownerOf = (session: Session) => (session.bound_to ? listed.get(session.bound_to) : undefined);
  const rows = ordered
    .filter((session) => ownerOf(session) === undefined)
    .flatMap((session) => [
      { session },
      ...ordered.filter((member) => ownerOf(member)?.id === session.id).map((member) => ({ session: member, under: session })),
    ]);
  const placed = new Set(rows.map((row) => row.session.id));
  return [...rows, ...ordered.filter((session) => !placed.has(session.id)).map((session) => ({ session }))];
}

/** The sessions that are not archived, in the sidebar's order (`liveSessions`), with the sessions
 * bound to a project session nested under it. */
export function liveSessionRows(sessions: Session[], ranking: SessionRanking, sort: SessionSort = "status"): NestedSession[] {
  return nest(liveSessions(sessions, ranking, sort));
}

/** The archived sessions, most recently ended first (`archivedSessions`), with the ones bound to an
 * archived project session nested under it. One whose owner is not archived is listed on its own:
 * its owner has no row here to go under. */
export function archivedSessionRows(sessions: Session[]): NestedSession[] {
  return nest(archivedSessions(sessions));
}

/** A console's live console sessions (not archived, and not one still starting), newest first.
 * Several may exist at once; this is the new-session dialog's list of owners to choose from, not
 * the sidebar's order (see "Order of projects and sessions" in
 * `docs/product/order-of-projects-and-sessions.md` for that one, `compareSessions` via `liveSessions`). */
export function liveConsoleSessions(sessions: Session[], consoleId: string): Session[] {
  return sessions
    .filter((s) => s.console_id === consoleId && s.kind === "console" && s.status !== "archived" && s.status !== "starting")
    .sort((a, b) => b.started_at - a.started_at);
}

/** What an independent project session can be bound to, grouped by the owner's kind. */
export interface BindOwners {
  console: Session[];
  project: Session[];
}

/** What `session` can be bound to, by the rules the daemon keeps (`owner_refusal` in
 * `apps/daemon/src/coordinator/bindings.rs`), or `undefined` when it cannot be bound at all: a console session, or a
 * bound or archived one. The owners are the running console sessions of its console, and the running coordinators of
 * its project other than itself, which only a session with no sessions of its own (archived ones included) may have;
 * each newest first. Running is having a process, not still starting: an interrupted or archived session cannot own
 * one. */
export function bindableOwners(sessions: Iterable<Session>, session: Session): BindOwners | undefined {
  if (session.kind !== "project" || session.bound_to || session.status === "archived") return undefined;
  const all = Array.from(sessions);
  const running = all.filter((s) => isLive(s.status) && s.status !== "starting").sort((a, b) => b.started_at - a.started_at);
  return {
    console: running.filter((s) => s.kind === "console" && s.console_id === session.console_id),
    project: hasBoundSessions(all, session.id) ? [] : running.filter((s) => s.kind === "project" && s.id !== session.id && s.project_id === session.project_id && s.role !== "worker"),
  };
}

/** Whether a queued message of `from` may be transferred to `to` by level, by the rule the daemon keeps
 * (`in_transfer_scope` in `apps/daemon/src/coordinator/composer.rs`; `apps/daemon/testdata/transfer_scope_cases.json`
 * is run by both and by the iOS app's `QueueTransfer`): a known kind, the same kind and console, and for a project session the same non-null project. The
 * session being its own target and a target's status are outside it. */
export function transferableBetween(from: Pick<Session, "kind" | "console_id" | "project_id">, to: Pick<Session, "kind" | "console_id" | "project_id">): boolean {
  return isSessionKind(from.kind) && from.kind === to.kind && from.console_id === to.console_id
    && (from.kind === "console" || (!!from.project_id && from.project_id === to.project_id));
}

/** The sessions a queued message of `session` can be transferred to: those `transferableBetween` allows other than
 * itself, whose status is known and not archived (a queue takes one still starting or interrupted too), newest first. */
export function transferTargets(sessions: Iterable<Session>, session: Session): Session[] {
  return Array.from(sessions)
    .filter((s) => s.id !== session.id && isKnownSessionStatus(s.status) && s.status !== "archived" && transferableBetween(session, s))
    .sort((a, b) => b.started_at - a.started_at);
}

/** The sessions bound to the session `ownerId` (a console session, or a project session that started
 * some), in any status: pinned first, then most pressing (`compareSessions`, by status). */
export function boundSessions(sessions: Session[], ownerId: string, ranking: SessionRanking): Session[] {
  return sessions.filter((s) => s.bound_to === ownerId).sort((a, b) => compareSessions(a, b, ranking));
}

/** `root` and every session under it, however deep: the sessions bound to it, those bound to them, and so
 * on, whatever their status. A binding that leads back on itself ends the walk. */
export function sessionWithDescendants(sessions: Iterable<Session>, root: Session): Session[] {
  const all = Array.from(sessions);
  const found = [root];
  const seen = new Set([root.id]);
  for (let next = 0; next < found.length; next += 1) {
    for (const session of all) {
      if (session.bound_to === found[next].id && !seen.has(session.id)) {
        seen.add(session.id);
        found.push(session);
      }
    }
  }
  return found;
}

/** Whether any session is bound to the session `ownerId`, in any status. */
export function hasBoundSessions(sessions: Iterable<Session>, ownerId: string): boolean {
  for (const s of sessions) if (s.bound_to === ownerId) return true;
  return false;
}

/** The archived sessions bound to `ownerId`, and those bound to an archived one of them (a bound
 * coordinator's own sessions, two levels under a console session) — exactly what deleting an archived
 * owner takes with it. These are a third filter over the same session records the archive view
 * already serves for a project (`project_id`) and for a console's console sessions (`kind`);
 * `ArchiveScope`'s `consoleSession` selects it. */
export function boundArchivedSessions(sessions: Session[], ownerId: string): Session[] {
  const direct = archivedSessions(sessions.filter((s) => s.bound_to === ownerId));
  const ids = new Set(direct.map((s) => s.id));
  return archivedSessions(sessions.filter((s) => s.bound_to === ownerId || (s.bound_to && ids.has(s.bound_to))));
}

/** Whether `session` has never been used, so that it is deleted outright: no conversation on the
 * agent's side (no turn taken, none resumed at open), no session bound to it, and either bound to
 * no owner or opened by the user. One an agent started was dispatched by its owner, which handed it
 * work and expects it to exist, so deleting it would silently cancel that task: it keeps Archive,
 * and so does one still starting, which the daemon refuses to delete. */
export function isUnusedSession(session: Session, hasBoundSessions: boolean): boolean {
  return session.status !== "starting" && !session.has_conversation && !hasBoundSessions
    && (!session.bound_to || session.origin === "user");
}

/** Whether archiving `session` asks the user first, as far as the sessions say. One sitting at its
 * prompt (`idle`) or with no process (`interrupted`) is archived at once, since nothing is cut
 * short; one at work, raising a hand or with a task left running in the background (a standing one included) asks, and so
 * does one with an unarchived session bound to it or to one bound to it, since the archive
 * reaches both levels and ends their processes too. A bound branch or worktree git refuses to
 * remove makes it ask as well, which only the daemon can say. */
export function archiveNeedsConfirmation(sessions: Iterable<Session>, session: Session): boolean {
  if (session.status !== "idle" && session.status !== "interrupted") return true;
  // Its background tasks end with it, a standing one too.
  if (hasBackgroundTasks(session)) return true;
  // One pass, so that a one-shot iterator such as a Map's `values()` serves too.
  const archivedChildren = new Set<string>();
  const unarchivedElsewhere: string[] = [];
  for (const s of sessions) {
    if (!s.bound_to || s.status === "archived") {
      if (s.bound_to === session.id) archivedChildren.add(s.id);
      continue;
    }
    if (s.bound_to === session.id) return true;
    unarchivedElsewhere.push(s.bound_to);
  }
  return unarchivedElsewhere.some((owner) => archivedChildren.has(owner));
}

/** The unarchived sessions bound to `ownerId` or to one bound to it. Every process in
 * this group ends on confirmation, regardless of how the session was opened or bound. An
 * archived coordinator still links its descendants to the owner. */
export function boundSessionsArchivedWith(sessions: Session[], ownerId: string, ranking: SessionRanking): Session[] {
  const direct = boundSessions(sessions, ownerId, ranking);
  const ids = new Set(direct.map((s) => s.id));
  const nested = sessions.filter((s) => s.bound_to && ids.has(s.bound_to));
  return [...direct, ...nested.sort((a, b) => compareSessions(a, b, ranking))].filter((s) => s.status !== "archived");
}

/** The console session above `session`, which it reports to directly or through the bound coordinator
 * that owns it. `lookup` resolves an owner's id as far as the caller knows the console's sessions;
 * `undefined` from it, as from this function, means none was found — an unbound session, one under
 * an unbound project session, or one whose owner the caller does not hold. The walk up carries a
 * seen set rather than trusting that orchestration is two levels deep, so a binding that somehow
 * leads back on itself ends the walk instead of hanging the render. */
export function consoleSessionAbove(session: Session, lookup: (id: string) => Session | undefined): Session | undefined {
  const seen = new Set<string>();
  let at: Session | undefined = session;
  while (at?.bound_to && !seen.has(at.id)) {
    seen.add(at.id);
    const owner = lookup(at.bound_to);
    if (owner?.kind === "console") return owner;
    at = owner;
  }
  return undefined;
}

/** The sessions of a project that no console session is above: unbound ones, and the sessions bound
 * to one of those, which are listed under their owner rather than hidden behind a console session's
 * focus mode. A bound coordinator (bound to a console session of `owners`) and the sessions bound to it
 * are left out together: a team goes where its owner goes, which is its console session's focus
 * mode. A project's focus mode lists only these among its live sessions; its archive is not
 * filtered this way. */
export function notUnderConsoleSession(sessions: Session[], owners: Map<string, Session>): Session[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return sessions.filter((s) => consoleSessionAbove(s, (id) => byId.get(id) ?? owners.get(id)) === undefined);
}

/** The sessions a project's focus mode leaves out of its list: those of `sessions` (the project's)
 * that are not archived and have a console session above them — bound to it, or bound to a coordinator
 * session that is, since a team is listed with its owner and so is counted with it — grouped by
 * that console session. `owners` holds the console's console sessions by id; each owner comes out
 * once, with its count, in the sidebar's order, and a session whose console session is not in it,
 * or is archived, cannot be named and is not counted. An archived owner with a live bound session
 * should not exist (archiving a console session archives its bound sessions, and reopening
 * a bound one reopens its owner first), so this only keeps a link that could not be followed from
 * being offered. `undefined` when there are none, which is when the focus view shows nothing for
 * them. */
export function boundElsewhere(
  sessions: Session[],
  owners: Map<string, Session>,
  ranking: SessionRanking,
  sort: SessionSort = "status",
): { count: number; owners: { owner: Session; count: number }[] } | undefined {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const counts = new Map<string, { owner: Session; count: number }>();
  let count = 0;
  for (const session of sessions) {
    if (session.status === "archived") continue;
    const owner = consoleSessionAbove(session, (id) => byId.get(id) ?? owners.get(id));
    if (!owner || owner.status === "archived") continue;
    count++;
    const entry = counts.get(owner.id);
    if (entry) entry.count++;
    else counts.set(owner.id, { owner, count: 1 });
  }
  if (count === 0) return undefined;
  return { count, owners: [...counts.values()].sort((a, b) => compareSessions(a.owner, b.owner, ranking, sort)) };
}

/** The sessions a console session's focus mode lists, in whatever project and status: those bound
 * to `consoleSessionId`, and those bound to them. */
function focusListed(sessions: Session[], consoleSessionId: string): Session[] {
  const bound = new Set(sessions.filter((s) => s.bound_to === consoleSessionId).map((s) => s.id));
  return sessions.filter((s) => bound.has(s.id) || (!!s.bound_to && bound.has(s.bound_to)));
}

const liveInProject = (listed: Session[], project: Project) =>
  listed.filter((s) => s.project_id === project.id && s.status !== "archived");

/** What a console session's focus mode lists: the console's projects that have a live session bound
 * to `consoleSessionId`, in the order of `sortProjects`, each with only those sessions — a coordinator
 * session among them carrying the sessions bound to it, nested under it, since the console session
 * sees the team but deals with the bound coordinator alone. A team is in the bound coordinator's own project,
 * so it falls under the same project heading. */
export function focusGroups(
  projects: Project[],
  sessions: Session[],
  consoleSessionId: string,
  ranking: SessionRanking,
  order: SessionOrder = DEFAULT_SESSION_ORDER,
): { project: Project; sessions: NestedSession[] }[] {
  const listed = focusListed(sessions, consoleSessionId);
  const sessionsOf = (project: Project) => liveInProject(listed, project);
  return sortProjects(
    projects.filter((p) => sessionsOf(p).length > 0),
    sessionsOf,
    ranking.delegating,
    ranking.queuedSwitches,
    order,
  ).map((project) => ({ project, sessions: liveSessionRows(sessionsOf(project), ranking, order.sessions) }));
}

/** One group of `focusGroups`: the rows of `project` alone, out of every session of the console. */
export function focusGroupRows(sessions: Session[], project: Project, consoleSessionId: string, ranking: SessionRanking, sort: SessionSort = "status"): NestedSession[] {
  return liveSessionRows(liveInProject(focusListed(sessions, consoleSessionId), project), ranking, sort);
}

/** The status of the most urgent session of `sessions` by the sidebar's status rank, independent of
 * pins or the user's choice to sort rows by date: what the console's avatar on the rail, a collapsed
 * project's row and a focus-mode switch chip each mark their sessions with. Archived sessions are
 * left out, so `undefined` when none is left. Ties go to the session rows list first: the one that
 * entered the rank earliest. */
export function topStatus(sessions: Iterable<Session>, ranking: SessionRanking): ShownStatusKind | undefined {
  let selected: Session | undefined;
  for (const session of sessions) {
    if (session.status === "archived") continue;
    if (!selected || compareByStatus(session, selected, ranking) < 0) selected = session;
  }
  return selected ? sessionShownStatusKind(selected, ranking.delegating, ranking.queuedSwitches) : undefined;
}

/** One chip of a console session's focus mode's switch strip: a console session and the top status
 * (`topStatus`) among itself and the sessions bound to it. */
export interface SwitchStripEntry {
  consoleSession: Session;
  status: ShownStatusKind;
}

/** The chips of the switch strip: the console's console sessions that are not archived, each with the
 * top status among itself and its bound sessions. The order is fixed, pinned first and
 * then by when they started (ties by id), not ranked by status like the sidebar's list: a chip stays
 * where it is while statuses change, so cycling through them never skips or repeats one. */
export function switchStrip(sessions: Session[], consoleId: string, ranking: SessionRanking): SwitchStripEntry[] {
  const consoleSessions = sessions
    .filter((s) => s.console_id === consoleId && s.kind === "console" && s.status !== "archived")
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.started_at - b.started_at || (a.id < b.id ? -1 : 1));
  return consoleSessions.map((consoleSession) => ({
    consoleSession,
    // The fallback is never taken: the chip's own console session is not archived.
    status: topStatus([consoleSession, ...sessions.filter((s) => s.bound_to === consoleSession.id)], ranking) ?? sessionShownStatusKind(consoleSession, ranking.delegating, ranking.queuedSwitches),
  }));
}

/** The sessions `include` picks, in the order the sidebar tree lists them: console by console, its
 * console sessions first (in the console sessions section's own order), then its projects'
 * sessions in the sidebar's own order, as `order` orders them. */
export function sessionsInTreeOrder(
  consoles: Console[],
  projects: Project[],
  sessions: Session[],
  include: (session: Session) => boolean,
  ranking: SessionRanking,
  order: SessionOrder = DEFAULT_SESSION_ORDER,
): Session[] {
  const compare = sessionComparator(ranking, order.sessions);
  const picked = sessions.filter(include);
  return consoles.flatMap((console) => {
    const mine = picked.filter((s) => s.console_id === console.id);
    return [
      ...mine.filter(listedAmongConsoleSessions).sort(compare),
      ...sortProjects(
        projects.filter((p) => p.console_id === console.id),
        (project) => sessions.filter((s) => s.project_id === project.id),
        ranking.delegating,
        ranking.queuedSwitches,
        order,
      ).flatMap((project) =>
        // Nested as the project's list nests them, so a session bound to a project session follows
        // its owner rather than being ranked against it.
        nest(mine.filter((s) => !listedAmongConsoleSessions(s) && s.project_id === project.id).sort(compare)).map((row) => row.session),
      ),
    ];
  });
}

/** The archive a deletion empties: a console's own archive, or the archive of one of its projects or
 * console sessions. */
export type ArchivedDeletionRequest = {
  console: Pick<Console, "id">;
  project?: Pick<Project, "id">;
  consoleSession?: Pick<Session, "id">;
};

/** What deleting the archived sessions of `request`'s scope takes, from `sessions`: `count` is how many
 * the archive view lists for that scope, `withThem` how many archived sessions go along with those, and
 * `targetIds` every session the deletion removes. All of a console's archived console sessions take
 * their archived bound sessions with them; a project's archive, and a console session's own, do not
 * reach any console session. */
export function archivedDeletionScope(sessions: Session[], request: ArchivedDeletionRequest): { count: number; withThem: number; targetIds: string[] } {
  const consoleSessions = request.project || request.consoleSession
    ? []
    : sessions.filter((s) => s.console_id === request.console.id && s.kind === "console" && s.status === "archived");
  const withThem = consoleSessions.flatMap((owner) => boundArchivedSessions(sessions, owner.id)).length;
  const roots = request.project
    ? sessions.filter((s) => s.project_id === request.project!.id && s.status === "archived")
    : request.consoleSession
      ? boundArchivedSessions(sessions, request.consoleSession.id)
      : consoleSessions;
  const targets = new Map(roots.flatMap((s) => [s, ...boundArchivedSessions(sessions, s.id)]).map((s) => [s.id, s]));
  return { count: roots.length, withThem, targetIds: Array.from(targets.keys()) };
}
