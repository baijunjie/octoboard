import { workspaceAccount } from "../accounts/accountInheritance";
import { defaultAccountName, listedAgents, servedAgents } from "../agents/agents";
import { hasPlanQuota, providerShortName } from "../agents/providers";
import type { Translate } from "../i18n/catalog";
import { ellipsize } from "../i18n/displayColumns";
import { isolate } from "../i18n/isolate";
import type { Language } from "../i18n/languages";
import type { HostFacts, StatusItemMeterLayer, StatusItemSubmenuDraft, StatusItemSubmenuDraftItem } from "../platform";
import { joinPhrases } from "../i18n/joinPhrases";
import type { Account, AccountQuota, Agent, AgentAvailability, Workspace, ProviderInfo, QuotaWindow, Settings } from "../protocol";
import { exhaustedQuotaWindow, isNotLoggedIn, knownQuotaWindows, orderedQuotaWindows, planLabel, quotaNaming, quotaResetsIn, quotaWindowLabel, remainingPercentAt, remainingTimePercentAt, twoLayerWindows, usageBarWindows, type QuotaNaming } from "../accounts/quotaFormat";
import { formatRelativeTime, isJustNow } from "../format/relativeTime";
import { listedQuotaAccounts, type QuotaRow } from "../quota/quotaListing";
import { accountQuotaLabel } from "../quota/sessionQuota";
import { accountQuotaOf } from "../accounts/accountQuotaOf";
import { menuKey, menuKeyOf } from "./macosMenuKeys";
import { agentIconKey } from "./statusItemIconKeys";

const MINUTE = 60_000;
// Leave room for the plan, status and age beside the name in the native menu.
const MAX_ACCOUNT_NAME_COLUMNS = 40;
const MAX_ACCOUNT_TITLE_COLUMNS = 60;

/** When the submenus next read differently for the clock alone, at or after `now`: the earliest reset time still
 * ahead among `quotas`' windows (the window is then drawn full) or the next whole minute of a reading's age, which
 * is the finest the ages and countdowns are worded in and the ticks across the bars are redrawn at. `undefined` for no
 * reading. */
export function nextQuotaTick(quotas: readonly AccountQuota[], now: number): number | undefined {
  const ahead = quotas.flatMap((quota) => [
    ...quota.windows.map((window) => window.resets_at).filter((reset): reset is number => reset != null && reset > now),
    ...(quota.windows.length > 0 ? [quota.fetched_at + (Math.max(0, Math.floor((now - quota.fetched_at) / MINUTE)) + 1) * MINUTE] : []),
  ]);
  return ahead.length > 0 ? Math.min(...ahead) : undefined;
}

/** What the quota submenus are built from. */
export interface StatusItemQuotaSource {
  language: Language;
  /** The moment the countdowns, the age of a reading (in its header, or in the note of an out-of-date one) and
   * whether a window's reset has passed (so that it is drawn full) are decided at. */
  now: number;
  accounts: Account[];
  accountOrder?: Settings["account_order"];
  /** The agents the user added, `null` while the daemon has not decided them. */
  addedAgents: Agent[] | null;
  /** The operating system the menu is for; macOS when not given, whose menu takes Title Case for its submenu titles. */
  os?: HostFacts["os"];
  /** The names the user gave the default accounts, by agent. */
  defaultAccountNames?: Settings["default_account_names"];
  /** The agents whose default account is turned off, which the submenus leave out like an owned account that is off
   * (bar the account the selected running session is on, see `buildQuotaSubmenus`). */
  disabledDefaultAccounts?: Settings["disabled_default_accounts"];
  agentAvailability: Map<Agent, AgentAvailability>;
  accountQuotas: AccountQuota[];
  /** The providers the daemon serves, which name the quota windows. */
  providers: readonly ProviderInfo[];
}

/** Whether the menu is the macOS one, which takes Title Case (the Windows flyout and the Linux popup take sentence case). */
function isMacos(source: StatusItemQuotaSource): boolean {
  return (source.os ?? "macos") === "macos";
}

/** A window as the shell shows it: its name, its detail ("82% remaining · resets in 1h 57m"), how full its
 * bar is, and the whole as one phrase. */
function windowParts(t: Translate, source: StatusItemQuotaSource, naming: QuotaNaming, window: QuotaWindow) {
  const macos = isMacos(source);
  const percent = remainingPercentAt(window, source.now);
  const resets = quotaResetsIn(t, window, source.now, menuKeyOf(macos));
  const name = quotaWindowLabel(t, naming, window, menuKeyOf(macos));
  // The row's name and detail are shown on the menu and take its capitalization; the label is the accessible name, in
  // sentence case.
  const plain = macos ? { resets: quotaResetsIn(t, window, source.now), name: quotaWindowLabel(t, naming, window) } : { resets, name };
  return {
    name,
    detail: resets ? t(menuKey(macos, "statusItem.quota.detail"), { percent, resets }) : t(menuKey(macos, "statusItem.quota.detailNoReset"), { percent }),
    label: plain.resets ? t("statusItem.quota.window", { window: plain.name, percent, resets: plain.resets }) : t("statusItem.quota.windowNoReset", { window: plain.name, percent }),
    fraction: percent / 100,
    ...timeLeft(window, source.now),
  };
}

/** The tick across a window's bar: how much of its time is left until it resets, 0 to 1, as the app's own meters
 * mark it (`remainingTimePercentAt`); nothing when that is unknown. */
function timeLeft(window: QuotaWindow, now: number): { time_left?: number } {
  const percent = remainingTimePercentAt(window, now);
  return percent === undefined ? {} : { time_left: percent / 100 };
}

/** A window's parts as one layer of a two-layer meter, its label left to the meter's own. */
function layer({ label: _label, ...parts }: ReturnType<typeof windowParts>): StatusItemMeterLayer {
  return parts;
}

/** One account's lines: its header with the plan (and, with windows to show, how long ago they were read, at its right),
 * then per window a row (the shell draws its bar), or a single note when there is nothing current to show.
 * The 5-hour window and the account-wide weekly one are one two-layer item, as in Settings. */
function accountLines(t: Translate, source: StatusItemQuotaSource, agent: Agent, { account, disabled }: QuotaRow): StatusItemSubmenuDraftItem[] {
  const macos = isMacos(source);
  const name = account?.name ?? defaultAccountName(t, source.defaultAccountNames, agent);
  const quota = accountQuotaOf(source.accountQuotas, agent, account?.id ?? null);
  const withPlan = (name: string) => {
    const label = account ? isolate(name) : name;
    return quota?.plan ? t("statusItem.quota.account", { account: label, plan: planLabel(agent, quota.plan) }) : label;
  };
  const planned = withPlan(name);
  const title = ellipsize(withPlan(ellipsize(name, MAX_ACCOUNT_NAME_COLUMNS)), MAX_ACCOUNT_TITLE_COLUMNS);
  // A turned-off account is listed only while the selected session runs on it, and says so last, after its quota
  // state, as the rail's row puts its badge after the rest.
  const marked = (header: string) => disabled ? t("statusItem.quota.accountDisabled", { account: header, disabled: t(menuKey(macos, "accountChoice.disabled.reason")) }) : header;
  const visibleTitle = ellipsize(marked(title), MAX_ACCOUNT_TITLE_COLUMNS);
  const fullLabel = marked(planned);
  const header = { kind: "header" as const, title: visibleTitle, ...(visibleTitle === fullLabel ? {} : { label: fullLabel }) };
  if (!quota) return [header, { kind: "note", text: t(menuKey(macos, "quota.loading")) }];
  // An entry with no windows is unavailable whether or not it says why, which the menu does not, except for an
  // account that is not logged in: a state to be told in a word, not a failure.
  if (knownQuotaWindows(quota.windows).length === 0) return [header, { kind: "note", text: t(isNotLoggedIn(quota.unavailable) ? menuKey(macos, "statusItem.quota.notLoggedIn") : menuKey(macos, "quota.unavailable")) }];
  const naming = quotaNaming(quota, source.providers);
  const exhausted = exhaustedQuotaWindow(quota, source.now) !== undefined;
  const statusTitle = marked(exhausted ? t("statusItem.quota.accountUsedUp", { account: planned }) : planned);
  const age = formatRelativeTime(source.language, quota.fetched_at, source.now);
  // The header says when the windows were read, at its right, even when the latest read failed; a native menu has
  // no popover for the reason, so the out-of-date note only says that the last read failed.
  const justNow = isJustNow(quota.fetched_at, source.now);
  const lines: StatusItemSubmenuDraftItem[] = [{
    kind: "header",
    title,
    ...(disabled ? { suffix: t(menuKey(macos, "accountChoice.disabled.reason")) } : {}),
    ...(exhausted ? { status: { label: t(menuKey(macos, "quota.usedUp")) } } : {}),
    detail: justNow ? t(menuKey(macos, "quota.updatedNow")) : t("quota.updated", { age }),
    label: justNow ? t("statusItem.quota.updatedNow", { header: statusTitle }) : t("statusItem.quota.updated", { header: statusTitle, age }),
  }];
  if (quota.unavailable) lines.push({ kind: "note", text: t(menuKey(macos, "statusItem.quota.stale")) });
  // The shell draws a used-up account's bars in grey, so that it recedes beside the accounts that can still be used.
  const usedUp = exhausted ? { used_up: true } : {};
  const layers = twoLayerWindows(quota.windows);
  for (const window of orderedQuotaWindows(quota.windows)) {
    if (layers?.weekly && window === layers.weekly) continue;
    if (layers?.weekly && window === layers.session) {
      const session = windowParts(t, source, naming, window);
      const weekly = windowParts(t, source, naming, layers.weekly);
      lines.push({
        kind: "meter",
        session: layer(session),
        weekly: layer(weekly),
        label: joinPhrases(source.language, [session.label, weekly.label]),
        agent,
        ...usedUp,
      });
      continue;
    }
    lines.push({ kind: "window", ...windowParts(t, source, naming, window), agent, ...usedUp });
  }
  return lines;
}

/** One submenu per added agent that is available, in the order they were added — "Claude quota ▸" —
 * listing its accounts in the saved account order, each set off by a separator, leaving out an
 * account that is turned off, except the one `inUse` names (the account the selected running session is on), which
 * is listed and marked "Disabled". Nothing for an agent that is not added, not available or not yet determined, or
 * whose accounts are all turned off: unlike the rail's panel, which lists an undetermined agent, a submenu
 * without readings to fill it would be empty. Nor for an agent whose provider declares no plan quota
 * (`hasPlanQuota`). */
export function buildQuotaSubmenus(t: Translate, source: StatusItemQuotaSource, currentWorkspace?: Workspace, inUse?: { agent: Agent; account: string | null }): StatusItemSubmenuDraft[] {
  const available = listedAgents(source.addedAgents, servedAgents(source.providers)).filter((agent) => source.agentAvailability.get(agent)?.availability === "available" && hasPlanQuota(source.providers, agent));
  return listedQuotaAccounts(available, source, inUse).flatMap(({ agent, rows }): StatusItemSubmenuDraft[] => {
    const items = rows.flatMap((row, index): StatusItemSubmenuDraftItem[] => [
      ...(index > 0 ? [{ kind: "separator" as const }] : []),
      ...accountLines(t, source, agent, row),
    ]);
    const accountId = currentWorkspace ? workspaceAccount(currentWorkspace, agent, source.accounts) : undefined;
    // A turned-off account has no lines in the submenu unless it is the one in use, so otherwise its bar and name would
    // head a list that does not hold it.
    const listed = accountId !== undefined && rows.some(({ account }) => (account?.id ?? null) === accountId);
    const reading = listed ? accountQuotaOf(source.accountQuotas, agent, accountId) : undefined;
    const bar = reading && !reading.unavailable ? usageBarWindows(quotaNaming(reading, source.providers)) : undefined;
    const accountName = source.accounts.find((account) => account.id === accountId)?.name;
    return [{
      title: t(menuKey(isMacos(source), "statusItem.quota"), { agent: isolate(providerShortName(t, source.providers, agent)) }),
      icon: agentIconKey(agent),
      ...(bar ? {
        quota_remaining: remainingPercentAt(bar.main, source.now),
        ...(bar.thin ? { quota_weekly_remaining: remainingPercentAt(bar.thin, source.now) } : {}),
        quota_label: accountQuotaLabel(t, source.providers, agent, accountName, bar, source.defaultAccountNames, source.now),
      } : {}),
      items,
    }];
  });
}
