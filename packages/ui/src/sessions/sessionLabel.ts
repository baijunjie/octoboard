import { defaultAccountName } from "../agents/agents";
import { providerLabel } from "../agents/providers";
import { sameKey, type KeyOf, type MessageKey, type Translate } from "../i18n/catalog";
import { displayColumns, ellipsize } from "../i18n/displayColumns";
import { isolate } from "../i18n/isolate";
import { joinPhrases } from "../i18n/joinPhrases";
import type { Language } from "../i18n/languages";
import type { Account, Workspace, Project, ProviderInfo, Session, Settings } from "../protocol";
import type { ShownStatusKind } from "./sessionStatus";

/** Keeps the current task between the custom name and the fixed default. Each name is
 * isolated separately so mixed reading directions cannot reorder them across the separator.
 * The result is for display only: a field edits only the prefix. */
export function sessionDisplayTitle(t: Translate, session: Session): string {
  return titleText(t, session, isolate);
}

/** A whole session choice label for matching and native options, without sentence isolation. */
export function sessionChoiceTitle(t: Translate, session: Session): string {
  return titleText(t, session, (value) => value);
}

export function sessionNamePrefix(session: Session): string {
  return session.default_title && session.title !== session.default_title ? session.title : "";
}

/** The wire title stays nonempty even when the user removes the prefix. */
export function sessionTitleForPrefix(session: Session, prefix: string): string {
  return prefix.trim() || (session.default_title ?? session.title);
}

/** Older sessions have only one stored name. Keep it as the suffix until a rename records it.
 * Shares apps/daemon/testdata/session_title_cases.json with `AppState::display_title` in
 * apps/daemon/src/state/titles.rs. */
export function sessionTitleParts(session: Session): string[] {
  const suffix = session.default_title ?? session.title;
  const task = session.terminal_title?.trim();
  const parts = [];
  const prefix = sessionNamePrefix(session);
  if (prefix) parts.push(prefix);
  if (task && task !== session.title.trim() && task !== suffix.trim()) parts.push(task);
  parts.push(suffix);
  return parts;
}

function titleText(t: Translate, session: Session, mark: (value: string) => string): string {
  const parts = sessionTitleParts(session);
  if (parts.length === 1) return session.title;
  return parts.map(mark).reduce((title, name) => t("session.displayTitle", { title, name }));
}

/** Where a session is, as `sessionLocation` and `sessionLocationContent` word it: the name of its project, which is
 * the whole answer, or a message of its own (a project that is gone, a hub session, one whose workspace is gone),
 * with the workspace's name for the one that takes it. A hub session has no project, so it is named for its
 * workspace instead. */
export type SessionLocationPhrase =
  | { name: string }
  | { key: "session.location.project" | "session.location.ownHubSession" }
  | { key: "session.location.hubSession"; workspace: string };

/** Chooses how to tell the user where a session is, since the daemon's `Session` record itself only carries ids. */
export function sessionLocationPhrase(session: Session, workspaces: Map<string, Workspace>, projects: Map<string, Project>): SessionLocationPhrase {
  if (session.project_id) {
    const project = projects.get(session.project_id);
    return project ? { name: project.name } : { key: "session.location.project" };
  }
  const owner = workspaces.get(session.workspace_id);
  return owner ? { key: "session.location.hubSession", workspace: owner.name } : { key: "session.location.ownHubSession" };
}

/** Where to tell the user a session is, as plain text. The name comes back isolated even where it is the whole
 * answer rather than part of a sentence: a caller cannot tell that case from the hub session's wording, so
 * isolating there instead would isolate the sentence too. */
export function sessionLocation(
  t: Translate,
  session: Session,
  workspaces: Map<string, Workspace>,
  projects: Map<string, Project>,
): string {
  const phrase = sessionLocationPhrase(session, workspaces, projects);
  if ("name" in phrase) return isolate(phrase.name);
  return "workspace" in phrase ? t(phrase.key, { workspace: isolate(phrase.workspace) }) : t(phrase.key);
}

/** The longest the location may be, in columns, within a line capped by `sessionWithLocation`'s `maxColumns`. */
const MAX_LOCATION_COLUMNS = 24;
/** The least the title keeps, in columns, whatever the location and the separator take. */
const MIN_TITLE_COLUMNS = 8;

/** A session's title with where it is, for a line naming it outside the sidebar. A session titled
 * after its project would name it twice, so it reads as the title alone. With `maxColumns` the line is
 * kept to about that many display columns (`displayColumns`), the title giving way before the location
 * does, for a menu that the system would otherwise cut in the middle. */
export function sessionWithLocation(
  t: Translate,
  session: Session,
  workspaces: Map<string, Workspace>,
  projects: Map<string, Project>,
  maxColumns?: number,
): string {
  // Compared before either is isolated: the marks would only get in the way of the comparison.
  const project = session.project_id ? projects.get(session.project_id) : undefined;
  const title = sessionDisplayTitle(t, session);
  if (project && (project.name === session.title || project.name === session.default_title)) return maxColumns === undefined ? title : ellipsize(title, maxColumns);
  const location = sessionLocation(t, session, workspaces, projects);
  if (maxColumns === undefined) return t("session.withLocation", { session: isolate(title), location });
  const shortLocation = ellipsize(location, MAX_LOCATION_COLUMNS);
  // What the language puts between the two (" — ", "，"), measured by leaving both out.
  const separator = displayColumns(t("session.withLocation", { session: "", location: "" }));
  const room = Math.max(MIN_TITLE_COLUMNS, maxColumns - displayColumns(shortLocation) - separator);
  return t("session.withLocation", { session: isolate(ellipsize(title, room)), location: shortLocation });
}

/** The catalog message naming each status, for the status table in docs/product/session-statuses.md. A row's own
 * `aria-label` wins over one on an element nested inside it, so the wire enum must never be the only place a status is
 * put into words. */
const STATUS_KEY = {
  background: "session.status.background",
  delegated: "session.status.delegated",
  paused: "session.status.paused",
  done: "session.status.done",
  switching: "session.status.switching",
  reconnecting: "session.status.reconnecting",
  starting: "session.status.starting",
  working: "session.status.working",
  waiting_user: "session.status.waitingUser",
  dormant: "session.status.dormant",
  idle: "session.status.idle",
  interrupted: "session.status.interrupted",
  archived: "session.status.archived",
  unknown: "session.status.unknown",
} as const satisfies Record<ShownStatusKind, MessageKey>;

export function statusLabel(t: Translate, status: ShownStatusKind, keyOf: KeyOf = sameKey): string {
  return t(keyOf(STATUS_KEY[status]));
}

/** The account a session is shown under: the default account's own name for a session on it, the
 * account's name while it is stored, else the directory the session recorded (`isPath`, text of its
 * own direction) — or nothing when it recorded none. The daemon names a session's account the same way for a client
 * that holds no records of its own (`ImpactSession::of`, `apps/daemon/src/coordinator/handover_check.rs`): a test of
 * each runs the cases in `apps/daemon/testdata/session_account_cases.json`. */
export function sessionAccount(t: Translate, session: Session, accounts: Account[], defaultNames: Settings["default_account_names"]): { name: string; isPath: boolean } | undefined {
  if (!session.account_id) return { name: defaultAccountName(t, defaultNames, session.agent), isPath: false };
  const stored = accounts.find((account) => account.id === session.account_id)?.name;
  if (stored !== undefined) return { name: stored, isPath: false };
  return session.config_dir != null ? { name: session.config_dir, isPath: true } : undefined;
}

/** The name a session's account is shown under: see `sessionAccount`. */
export function sessionAccountName(t: Translate, session: Session, accounts: Account[], defaultNames: Settings["default_account_names"]): string | undefined {
  return sessionAccount(t, session, accounts, defaultNames)?.name;
}

/** The agent and the account a session runs under, as one phrase: the agent part of the session's
 * accessible name, and what a dialog listing sessions reads out beside the agent's mark. */
export function sessionAgentLabel(t: Translate, providers: readonly ProviderInfo[], session: Session, accounts: Account[], defaultNames: Settings["default_account_names"]): string {
  return agentAccountLabel(t, providers, session.agent, sessionAccountName(t, session, accounts, defaultNames));
}

/** The agent `agent` and the account `account` it runs under (none named where `undefined`), as one phrase: see
 * `sessionAgentLabel`, for a session whose account is named already (a remote daemon's). */
export function agentAccountLabel(t: Translate, providers: readonly ProviderInfo[], agent: string, account: string | undefined): string {
  const label = providerLabel(t, providers, agent);
  return account === undefined ? label : t("session.agentAccount", { agent: isolate(label), account: isolate(account) });
}

/** The line beside a session's agent mark: the account it runs under, then `modelLabel` (see
 * `sessionModelLabel`). The agent is left to the mark. */
export function sessionAccountModelLine(t: Translate, session: Session, accounts: Account[], defaultNames: Settings["default_account_names"], modelLabel: string): string {
  const account = sessionAccountName(t, session, accounts, defaultNames);
  return account === undefined ? modelLabel : t("session.accountModelEffort", { account: isolate(account), modelEffort: modelLabel });
}

/** A session row's accessible name: the row is one button, so its icons are not announced, and the
 * title, agent and its account, status and pin all have to be in this. `owner` is the session this
 * (project) session is bound to, and naming it here is what tells assistive technology who it
 * reports to. For a hub session that is the fact the binding badge shows visually — the badge
 * carries no information its tooltip does not, so it carries none the row's own label does not
 * either. For a project session there is no badge at all: the row is listed under its owner, and
 * this name is the only place that nesting is put into words. */
export function sessionAriaLabel(
  t: Translate,
  language: Language,
  providers: readonly ProviderInfo[],
  session: Session,
  accounts: Account[],
  owner: Session | undefined,
  defaultNames: Settings["default_account_names"],
  status: ShownStatusKind,
): string {
  const base = t(session.pinned ? "sidebar.session.ariaLabelPinned" : "sidebar.session.ariaLabel", {
    title: isolate(sessionDisplayTitle(t, session)),
    agent: isolate(sessionAgentLabel(t, providers, session, accounts, defaultNames)),
    status: statusLabel(t, status),
  });
  return owner ? joinPhrases(language, [base, t("sidebar.session.boundTo", { name: isolate(sessionDisplayTitle(t, owner)) })]) : base;
}

/** A session row's whole accessible name: `sessionAriaLabel` for the first of `owners`, a `bound to` phrase for each
 * further one, and `modelLabel` last. The row is one button, so the model line beside the agent's mark reaches assistive
 * technology only through this name. Which owners a row names is the row's own call (what it is listed under, the hub
 * session above it); an absent one is skipped. */
export function sessionRowName(
  t: Translate,
  language: Language,
  session: Session,
  { accounts, defaultNames, owners, modelLabel, status, providers }: { providers: readonly ProviderInfo[]; accounts: Account[]; defaultNames: Settings["default_account_names"]; owners: readonly (Session | undefined)[]; modelLabel: string; status: ShownStatusKind },
): string {
  const [first, ...further] = owners.filter((owner) => owner !== undefined);
  return joinPhrases(language, [
    sessionAriaLabel(t, language, providers, session, accounts, first, defaultNames, status),
    ...further.map((owner) => t("sidebar.session.boundTo", { name: isolate(sessionDisplayTitle(t, owner)) })),
    modelLabel,
  ]);
}
