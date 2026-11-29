import type { MessageKey, Translate } from "../i18n/catalog";
import type { HostFacts, StatusItemAppLabels, StatusItemEntry, StatusItemMenu, StatusItemSection, StatusItemSubmenuDraft } from "../platform";
import type { Console, Project, Session } from "../protocol";
import { joinPhrases } from "../i18n/joinPhrases";
import { remainingPercentAt } from "../accounts/quotaFormat";
import { accountInUse, accountQuotaLabel, sessionQuotaBarOf } from "../quota/sessionQuota";
import { sessionWithLocation, statusLabel } from "../sessions/sessionLabel";
import { sessionShownStatusKind, SUMMARY_STATUSES, type ShownStatusKind } from "../sessions/sessionStatus";
import { type SessionOrder, sessionsInTreeOrder } from "../sessions/order";
import { agentIconKey, statusIconKey } from "./statusItemIconKeys";
import { buildQuotaSubmenus, type StatusItemQuotaSource } from "./statusItemQuota";

/** How many sessions a section names before the rest are summed up in one line, which keeps the
 * menu on screen however many sessions run: at most this many lines, and one for the rest, in each
 * section. */
export const MAX_PER_SECTION = 10;

/** How wide a session's line may be, in display columns (East Asian wide characters count as two): the
 * system cuts a menu line that is wider than the screen in its middle, and a menu that wide is beyond what the
 * quota bars' placement can follow. */
export const MAX_SESSION_LABEL_COLUMNS = 60;

/** The menu before its pictures are drawn: lines name them by key (`statusItemIconKeys.ts`), and
 * `withIcons` (`statusItemIcons.ts`) draws the keys in use. */
export type StatusItemMenuDraft = Omit<StatusItemMenu, "icons" | "submenus"> & { submenus: StatusItemSubmenuDraft[] };

export interface StatusItemMenuSource {
  consoles: Console[];
  projects: Project[];
  sessions: Session[];
  consoleMap: Map<string, Console>;
  projectMap: Map<string, Project>;
  /** The ids of the sessions with delegated work in progress (`delegatingSessionIds`). */
  delegating: ReadonlySet<string>;
  /** The sessions an account-switch batch of this window has not finished with (`State.queuedAccountSwitches`). */
  queuedSwitches: ReadonlySet<string>;
  /** How sessions and projects are ordered, which this menu's order follows. */
  order: SessionOrder;
  quota: StatusItemQuotaSource;
  selectedSessionId?: string;
  currentConsoleId?: string;
  /** The operating system the window runs on, whose words name this computer; macOS when not given. */
  os?: HostFacts["os"];
}

/** The summary statuses' headings in the macOS menu, which takes Title Case (the shared status words are sentence case). */
const MACOS_STATUS_KEY = {
  waiting_user: "statusItem.macos.status.waitingUser",
  paused: "statusItem.macos.status.paused",
  done: "statusItem.macos.status.done",
  idle: "statusItem.macos.status.idle",
} as const satisfies Record<(typeof SUMMARY_STATUSES)[number], MessageKey>;

/** The labels the menu takes from the application, in the words of the system the window runs on. */
export function statusItemAppLabels(t: Translate, os: StatusItemMenuSource["os"] = "macos"): StatusItemAppLabels {
  return {
    this_computer: t(os === "macos" ? "statusItem.thisMac" : "statusItem.thisPc"),
    open_in_browser: t(os === "macos" ? "statusItem.macos.openInBrowser" : "remoteDaemons.browser.open"),
  };
}

/** The sessions in summary statuses, in the sidebar's order,
 * each shown status under its own heading, then a quota submenu per available agent. The icon shows its
 * attention dot (`attention`) while any session waits for the user or is dormant, and carries the icon's
 * accessible name for while the daemon holds the computer awake (`keep_awake_label`). */
export function buildStatusItemMenu(t: Translate, source: StatusItemMenuSource): StatusItemMenuDraft {
  const { consoles, projects, sessions, consoleMap, projectMap, quota } = source;
  const macos = (source.os ?? "macos") === "macos";
  const statuses = new Map(sessions.map((session) => [session, sessionShownStatusKind(session, source.delegating, source.queuedSwitches)]));
  const inOrder = (listed: (status: ShownStatusKind) => boolean) =>
    sessionsInTreeOrder(consoles, projects, sessions, (session) => listed(statuses.get(session)!), source.delegating, source.queuedSwitches, source.order);
  // Each section is ordered with only its own status present, as the sidebar orders a list of them alone.
  const perStatus = SUMMARY_STATUSES.map((status) => ({ status, listed: inOrder((shown) => shown === status) }));
  const sections = perStatus.flatMap(({ status, listed }): StatusItemSection[] => {
    if (listed.length === 0) return [];
    const items: StatusItemEntry[] = listed
      .slice(0, MAX_PER_SECTION)
      .map((session) => ({
        label: sessionWithLocation(t, session, consoleMap, projectMap, MAX_SESSION_LABEL_COLUMNS),
        icon: agentIconKey(session.agent),
        session: session.id,
      }));
    if (listed.length > MAX_PER_SECTION) items.push({ label: t("statusItem.more", { count: listed.length - MAX_PER_SECTION }) });
    return [{ heading: t("statusItem.section", { status: macos ? t(MACOS_STATUS_KEY[status]) : statusLabel(t, status), count: listed.length }), icon: statusIconKey(status), items }];
  });
  const selected = sessions.find((session) => session.id === source.selectedSessionId);
  const bar = sessionQuotaBarOf(selected, quota);
  const accountName = quota.accounts.find((account) => account.id === selected?.account_id)?.name;
  const quotaLabel = selected && bar ? accountQuotaLabel(t, quota.providers, selected.agent, accountName, bar, quota.defaultAccountNames, quota.now) : undefined;
  const keepAwake = t("statusItem.keepAwake");
  return {
    ...(selected && bar ? {
      quota_remaining: remainingPercentAt(bar.main, quota.now),
      ...(bar.thin ? { quota_weekly_remaining: remainingPercentAt(bar.thin, quota.now) } : {}),
      quota_label: quotaLabel,
    } : {}),
    keep_awake_label: quotaLabel === undefined ? keepAwake : joinPhrases(quota.language, [quotaLabel, keepAwake]),
    sections: sections.length > 0 ? sections : [{ heading: t("statusItem.noListedSessions"), items: [] }],
    submenus: buildQuotaSubmenus(t, { ...quota, os: source.os }, consoleMap.get(source.currentConsoleId ?? ""), accountInUse(selected)),
    // The macOS menu takes Apple's Title Case, the Windows flyout and the Linux popup the UI's sentence case.
    open: t(macos ? "statusItem.macos.open" : "statusItem.open"),
    restart: t(macos ? "menu.restart" : "statusItem.restart"),
    quit: t(macos ? "statusItem.macos.quit" : "statusItem.quit"),
    disconnect: t(macos ? "statusItem.macos.disconnect" : "statusItem.disconnect"),
    app: statusItemAppLabels(t, source.os),
    attention: inOrder((status) => status === "waiting_user" || status === "dormant").length > 0,
  };
}
