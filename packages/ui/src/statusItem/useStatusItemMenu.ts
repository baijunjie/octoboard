import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useLatest } from "../components/hooks/useLatest";
import type { Appearance } from "../preferences/cssColour";
import { localTranslator, useLocalLanguage } from "../i18n/language";
import type { StatusItemCapability } from "../platform";
import { usePlatform } from "../platform/react";
import type { Session } from "../protocol";
import { indexSessions } from "../sessions/sessionIndex";
import { sessionOrderPreference, useDaemon } from "../store";
import { menuKey } from "./macosMenuKeys";
import { withIcons } from "./statusItemIcons";
import { buildStatusItemMenu } from "./statusItemMenu";
import { nextQuotaTick } from "./statusItemQuota";
import { useSerialPush } from "../components/hooks/useSerialPush";

/** The longest a timer may wait: `setTimeout` runs a longer delay at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribePageAppearance(notify: () => void): () => void {
  const query = window.matchMedia?.(DARK_QUERY);
  query?.addEventListener("change", notify);
  return () => query?.removeEventListener("change", notify);
}

/** The page's own `prefers-color-scheme`, which follows this window's appearance, and is the system's only while the
 * window follows it. */
const pageAppearance = (): Appearance => (window.matchMedia?.(DARK_QUERY).matches ? "dark" : "light");

/** The appearance the native menu is drawn in, whatever each window is pinned to: the shell's, where it gives one
 * (`onMenuAppearance`), else the page's. `undefined` until the shell has answered, which the menu waits for so it is
 * not drawn twice. */
function useMenuAppearance(statusItem: StatusItemCapability | undefined): Appearance | undefined {
  const page = useSyncExternalStore(subscribePageAppearance, pageAppearance);
  const [shell, setShell] = useState<{ appearance: Appearance | undefined } | undefined>(undefined);
  useEffect(() => {
    if (!statusItem?.onMenuAppearance) {
      setShell({ appearance: undefined });
      return;
    }
    return statusItem.onMenuAppearance((appearance) => setShell({ appearance }));
  }, [statusItem]);
  return shell && (shell.appearance ?? page);
}

interface UseStatusItemMenuOptions {
  /** Pass `hosts !== undefined`, as for `useWaitingNotifications`: nothing is sent before the first
   * snapshot, whose sessions would otherwise be missing from the menu. */
  ready: boolean;
  selectedSessionId?: string;
  currentConsoleId?: string;
  updatesLabel?: string;
  onSessionChosen: (session: Session) => void;
}

/**
 * Keeps the shell's menu bar icon menu listing the unarchived sessions and each available agent's quota
 * (`buildStatusItemMenu`) and update status, and selects a session chosen there. Best-effort, like the Dock badge: a
 * menu left a moment behind is not worth surfacing.
 *
 * A window's bar is drawn full once its reset time has passed and the readings' ages are worded to the
 * minute, so the menu is also pushed again when the next of those moments comes (`nextQuotaTick`).
 *
 * Opening the menu asks the daemon to refresh the quotas that are due. The menu is never replaced
 * while open, so what that brings lands in the menu's next update.
 *
 * It follows the store through a subscription of its own rather than through props, so the menu is
 * rebuilt on each change of the consoles, projects, sessions, accounts, added agents, the sidebar's
 * ordering setting, availability or quotas without rendering anything.
 *
 * The pictures beside the lines are drawn in the appearance the native menu is drawn in (the system's on macOS,
 * elsewhere the local window's), so the menu is pushed again when it changes.
 */
export function useStatusItemMenu({ ready, selectedSessionId, currentConsoleId, updatesLabel, onSessionChosen }: UseStatusItemMenuOptions): void {
  const { statusItem, host } = usePlatform();
  const { store, request } = useDaemon();
  // The menu is worded in the local windows' language, whichever daemon this window shows.
  const language = useLocalLanguage();
  const t = useMemo(() => localTranslator(language), [language]);
  const appearance = useMenuAppearance(statusItem);
  // Status flips are frequent and most change nothing the menu shows.
  const lastSentRef = useRef<string | undefined>(undefined);
  const pushSerially = useSerialPush();

  useEffect(() => {
    if (!statusItem || !ready || !appearance) return;
    let tickTimer: ReturnType<typeof setTimeout> | undefined;
    const push = () => {
      const { consoles, projects, sessions, settings, agentAvailability, accountQuotas, providers, queuedAccountSwitches } = store.getState();
      const now = Date.now();
      const draft = buildStatusItemMenu(t, {
        os: host.os,
        selectedSessionId,
        currentConsoleId,
        consoles: Array.from(consoles.values()),
        projects: Array.from(projects.values()),
        sessions: Array.from(sessions.values()),
        consoleMap: consoles,
        projectMap: projects,
        delegating: indexSessions(sessions).delegatingIds,
        queuedSwitches: queuedAccountSwitches,
        order: sessionOrderPreference.get(),
        // Countdowns and ages are as of this push, which the clock alone also causes (`nextQuotaTick`).
        quota: { language, now, accounts: settings.accounts, accountOrder: settings.account_order, addedAgents: settings.added_agents, defaultAccountNames: settings.default_account_names, disabledDefaultAccounts: settings.disabled_default_accounts, agentAvailability, accountQuotas, providers },
      });
      draft.updates = updatesLabel ?? t(menuKey(host.os === "macos", "settings.updates.check"));
      // Re-armed on every push, so it follows the quotas held now; the one pending is replaced.
      clearTimeout(tickTimer);
      const tick = nextQuotaTick(accountQuotas, now);
      if (tick !== undefined) tickTimer = setTimeout(push, Math.min(MAX_TIMER_MS, Math.max(0, tick - now)));
      // The appearance is part of what is sent, though not of the draft: the pictures are drawn in it.
      const serialized = `${appearance}|${JSON.stringify(draft)}`;
      if (serialized === lastSentRef.current) return;
      lastSentRef.current = serialized;
      // Serial, so two pushes cannot settle out of order and leave the older menu up. The pictures are
      // drawn once per key and appearance, so a menu that differs only in its text costs nothing more.
      pushSerially(() => withIcons(draft, appearance).then((menu) => statusItem.setMenu(menu)));
    };
    push();
    const unsubscribe = store.subscribe((state, previous) => {
      if (
        state.consoles !== previous.consoles ||
        state.projects !== previous.projects ||
        state.sessions !== previous.sessions ||
        state.queuedAccountSwitches !== previous.queuedAccountSwitches ||
        state.settings.accounts !== previous.settings.accounts ||
        state.settings.account_order !== previous.settings.account_order ||
        state.settings.added_agents !== previous.settings.added_agents ||
        state.settings.default_account_names !== previous.settings.default_account_names ||
        state.settings.disabled_default_accounts !== previous.settings.disabled_default_accounts ||
        state.agentAvailability !== previous.agentAvailability ||
        state.accountQuotas !== previous.accountQuotas
      ) {
        push();
      }
    });
    const unsubscribeOrder = sessionOrderPreference.subscribe(push);
    return () => {
      clearTimeout(tickTimer);
      unsubscribe();
      unsubscribeOrder();
    };
  }, [statusItem, ready, selectedSessionId, currentConsoleId, t, language, appearance, store, pushSerially, updatesLabel, host.os]);

  // Read at call time: the subscription is made once.
  const chooseRef = useLatest(onSessionChosen);
  useEffect(
    () =>
      statusItem?.onSessionChosen((id) => {
        const session = store.getState().sessions.get(id);
        if (session) chooseRef.current(session);
      }),
    [statusItem, store],
  );

  // As the rail's panel and Settings ask; the daemon refreshes only the readings that are due.
  useEffect(
    () => (ready ? statusItem?.onOpened(() => void request({ type: "refresh_account_quotas" }).catch(() => {})) : undefined),
    [statusItem, ready, request],
  );
}
