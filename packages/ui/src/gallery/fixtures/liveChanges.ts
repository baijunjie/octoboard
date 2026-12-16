import { type Account, type AccountQuota, type Agent, type AgentAvailability, type Event as DaemonEvent, type Page, type Session, type Settings, type ShellTerminal, type DaemonUpdateStatus } from "../../protocol";
import { FIXTURE_AGENTS } from "../../fixtures/fixtureProviders";
import { accountQuotaOf } from "../../accounts/accountQuotaOf";
import { sameValue } from "../../values/sameValue";
import type { Step } from "../../fixtures/interact";
import type { LiveChange } from "../scenario";

// The changes a scenario's "Live changes" buttons make, written as the daemon's own events so the app takes them
// the way it takes another window's or the machine's. Each is meant to be paired with a change that undoes it (the
// data, not necessarily what was selected meanwhile), and does nothing when it is already in effect. Scenarios use
// these builders, not raw `daemonEvents` steps, so the events are written once.

/** The readings without the one for the account `account` of `agent` (`null` for its default account). */
const withoutQuota = (quotas: AccountQuota[], agent: Agent, account: string | null) => quotas.filter((held) => held !== accountQuotaOf(quotas, agent, account));

/** A fresh reading of one account, leaving the other accounts' readings intact. */
export function accountQuotaUpdated(id: string, label: string, quota: AccountQuota): LiveChange {
  return {
    id,
    label,
    steps: [(ui) => ui.daemonEvents((state) => ({ type: "account_quotas_updated", account_quotas: [...withoutQuota(state.accountQuotas, quota.agent, quota.account), quota] }))],
  };
}

/** A running login completed by its agent; the separate quota update can arrive on either side of it. */
export function accountLoginSucceeded(id: string, label: string, agent: Agent, account: string | null): LiveChange {
  return {
    id,
    label,
    steps: [(ui) => ui.daemonEvents((state): DaemonEvent | null => {
      const login = state.accountLogins.find((held) => held.agent === agent && held.account === account && (held.status === "starting" || held.status === "waiting"));
      return login ? { type: "account_login_updated", login: { ...login, status: "succeeded", failure: null } } : null;
    })],
  };
}

/** `account`, with its `quota` reading, appearing in the settings just before the account `before`. */
export function accountAdded(id: string, label: string, account: Account, quota: AccountQuota, before: string): LiveChange {
  const step: Step = (ui) =>
    ui.daemonEvents(
      // The reading lands first, so the new row is whole as it slides in.
      (state) => ({ type: "account_quotas_updated", account_quotas: [...withoutQuota(state.accountQuotas, quota.agent, quota.account), quota] }),
      (state) => {
        const without = state.settings.accounts.filter(({ id: held }) => held !== account.id);
        const index = without.findIndex(({ id: held }) => held === before);
        if (index < 0) throw new Error(`The settings hold no account ${before} to add ${account.id} before`);
        return { type: "settings_updated", settings: { ...state.settings, accounts: [...without.slice(0, index), account, ...without.slice(index)] } };
      },
    );
  return { id, label, steps: [step] };
}

/** The account `account` removed from the settings, its reading dropped with it. */
export function accountRemoved(id: string, label: string, account: Account): LiveChange {
  const step: Step = (ui) =>
    ui.daemonEvents(
      (state) => ({ type: "settings_updated", settings: { ...state.settings, accounts: state.settings.accounts.filter(({ id: held }) => held !== account.id) } }),
      (state) => ({ type: "account_quotas_updated", account_quotas: withoutQuota(state.accountQuotas, account.agent, account.id) }),
    );
  return { id, label, steps: [step] };
}

/** The agent `agent` found installed (`available`) or missing (`unavailable`), the other two as they were (undetermined
 * when the scenario held no entry for them). */
export function agentAvailability(id: string, label: string, agent: Agent, availability: AgentAvailability["availability"]): LiveChange {
  const step: Step = (ui) =>
    ui.daemonEvents((state) => ({
      type: "agent_availability_updated",
      agent_availability: FIXTURE_AGENTS.map((each): AgentAvailability => {
        const held = state.agentAvailability.get(each) ?? { agent: each, availability: "not_determined", default_account_dir: null };
        return each === agent ? { ...held, availability } : held;
      }),
    }));
  return { id, label, steps: [step] };
}

/** A shell terminal started by another window: it joins the project's tabs without being selected. */
export function terminalOpened(id: string, label: string, terminal: ShellTerminal): LiveChange {
  return { id, label, steps: [(ui) => ui.daemonEvents({ type: "shell_terminal_upserted", shell_terminal: terminal })] };
}

/** The shell terminal `terminal` closed by another window. */
export function terminalClosed(id: string, label: string, terminal: string): LiveChange {
  return { id, label, steps: [(ui) => ui.daemonEvents({ type: "shell_terminal_deleted", shell_terminal: terminal })] };
}

/** The daemon losing its way to the process of `session` (`holder_link: "pending"`) or finding it again (the field
 * gone): the record as it was, with only that field changed. Does nothing (no event) when the record is already so,
 * or is not there. */
export function sessionHolderLink(id: string, label: string, session: string, link: "pending" | "reachable"): LiveChange {
  const step: Step = (ui) =>
    ui.daemonEvents((state): DaemonEvent | null => {
      const held = state.sessions.get(session);
      if (!held || (held.holder_link === "pending") === (link === "pending")) return null;
      const changed: Session = { ...held };
      if (link === "pending") changed.holder_link = "pending";
      else delete changed.holder_link;
      return { type: "session_upserted", session: changed };
    });
  return { id, label, steps: [step] };
}

/** As `sessionHolderLink`, for a shell terminal. */
export function terminalHolderLink(id: string, label: string, terminal: string, link: "pending" | "reachable"): LiveChange {
  const step: Step = (ui) =>
    ui.daemonEvents((state): DaemonEvent | null => {
      const held = state.shellTerminals.get(terminal);
      if (!held || (held.holder_link === "pending") === (link === "pending")) return null;
      const changed: ShellTerminal = { ...held };
      if (link === "pending") changed.holder_link = "pending";
      else delete changed.holder_link;
      return { type: "shell_terminal_upserted", shell_terminal: changed };
    });
  return { id, label, steps: [step] };
}

// A session's report pages are not in the snapshot, so these act on the pages the store holds for it. The protocol
// names the session `session_id` in both events, whichever kind of session pushed them.

/** `page` pushed to its session, appended as the daemon's `page_created` does; does nothing (no event) while a page of
 * that id is there. The next push after the page is deleted brings it back. */
export function pagePushed(id: string, label: string, page: Page): LiveChange {
  const step: Step = (ui) =>
    ui.daemonEvents((state): DaemonEvent | null =>
      state.pages.get(page.session_id)?.some(({ id: held }) => held === page.id) ? null : { type: "page_created", page });
  return { id, label, steps: [step] };
}

/** Replace an unsubmitted page in place, retaining its identity and the revision of any earlier failed submission. */
export function pageUpdated(id: string, label: string, page: Page, content: Page["content"]): LiveChange {
  const step: Step = (ui) =>
    ui.daemonEvents((state): DaemonEvent | null => {
      const held = state.pages.get(page.session_id)?.find((item) => item.id === page.id);
      if (!held || held.submission !== null || sameValue(held.content, content)) return null;
      return { type: "page_updated", page: { ...held, content, content_revision: (held.content_revision ?? 0) + 1 } };
    });
  return { id, label, steps: [step] };
}

/** The pages of `session` withdrawn with `delete_pages`, chosen from what it holds by then; none held sends nothing,
 * as the daemon's `pages_deleted` never names no page. */
const pagesDeleted = (session: string, chosen: (held: Page[]) => Page[]): Step => (ui) =>
  ui.daemonEvents((state): DaemonEvent | null => {
    const pages = chosen(state.pages.get(session) ?? []).map((page) => page.id);
    return pages.length > 0 ? { type: "pages_deleted", session_id: session, pages } : null;
  });

/** The newest page of `session` withdrawn with `delete_pages`, whichever it is by then. */
export function latestPageDeleted(id: string, label: string, session: string): LiveChange {
  return { id, label, steps: [pagesDeleted(session, (held) => held.slice(-1))] };
}

/** Every page `session` holds withdrawn at once. */
export function allPagesDeleted(id: string, label: string, session: string): LiveChange {
  return { id, label, steps: [pagesDeleted(session, (held) => held)] };
}

/** Replaces the reading of one account, leaving the other readings in their original order. */
export const updateAccountQuota = (agent: Agent, account: string | null, update: (reading: AccountQuota | undefined) => AccountQuota | undefined): Step => (ui) =>
  ui.daemonEvents((state) => {
    const held = accountQuotaOf(state.accountQuotas, agent, account);
    const quota = update(held);
    if (!quota) return null;
    return { type: "account_quotas_updated", account_quotas: held ? state.accountQuotas.map((reading) => reading === held ? quota : reading) : [...state.accountQuotas, quota] };
  });

/** Applies a record change as another daemon client would see it. */
export const sessionUpdated = (session: Session): Step => (ui) =>
  ui.daemonEvents({ type: "session_upserted", session });

/** Publishes the settings after a change made in another window. */
export const settingsUpdated = (update: (settings: Settings) => Settings): Step => (ui) =>
  ui.daemonEvents((state) => ({ type: "settings_updated", settings: update(state.settings) }));

/** Greets the window as a replacement daemon. */
export const daemonGreeted = (generation: number, daemonVersion: string): Step => (ui) =>
  ui.daemonEvents({ type: "hello", generation, daemon_version: daemonVersion });

/** Publishes an update status after the daemon's installer advances. */
export const daemonUpdateStatusUpdated = (status: () => DaemonUpdateStatus): Step => (ui) =>
  ui.daemonEvents({ type: "daemon_update_status_updated", status: status() });
