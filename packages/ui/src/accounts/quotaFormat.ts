import type { Reason } from "../format/reason";
import { isolate } from "../i18n/isolate";
import { sameKey, type KeyOf, type Translate } from "../i18n/catalog";
import type { AccountQuota, ProviderInfo, QuotaUnavailable, QuotaWindow, QuotaWindowKind, QuotaWindowNaming, ResetCredit, ResetCredits } from "../protocol";
import { providerPlanName, servedProvider } from "../agents/providers";
import { knownValues } from "../values/knownValue";

const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;

/** A model's own windows share one rank, so they keep the daemon's order: each model's 5-hour window, then its weekly one. */
const WINDOW_ORDER: Record<QuotaWindowKind, number> = {
  session: 0,
  weekly: 1,
  credit_period: 2,
  weekly_model: 3,
  session_model: 3,
  monthly_model: 3,
};

const isQuotaWindowKind = knownValues<QuotaWindowKind>({ session: true, weekly: true, credit_period: true, weekly_model: true, session_model: true, monthly_model: true });

/** The windows of a kind this client knows, in the order given. A window of a newer daemon's kind is not shown and
 * never counts as exhausting the account, so every reader that lists or draws windows goes through this. */
export function knownQuotaWindows(windows: readonly QuotaWindow[]): (QuotaWindow & { kind: QuotaWindowKind })[] {
  return windows.filter((window): window is QuotaWindow & { kind: QuotaWindowKind } => isQuotaWindowKind(window.kind));
}

/** How long a credit pool's current period is, by the minutes the agent reports for it: a week (6 to 8 days), a month
 * (28 to 31 days), or neither, as with a period of unknown length. */
export function creditPeriodLength(window: QuotaWindow): "weekly" | "monthly" | undefined {
  const days = (window.window_minutes ?? 0) / DAY_MINUTES;
  if (days >= 6 && days <= 8) return "weekly";
  if (days >= 28 && days <= 31) return "monthly";
  return undefined;
}

/** Account-wide limits precede model-specific limits regardless of the agent's response order.
 * Filtering copies before the stable sort, so store readings and the order among model limits stay intact. */
export function orderedQuotaWindows(windows: readonly QuotaWindow[]): QuotaWindow[] {
  return knownQuotaWindows(windows).sort((a, b) => WINDOW_ORDER[a.kind] - WINDOW_ORDER[b.kind]);
}

/** The quota codes that say the account is not logged in yet, rather than that reading it failed. */
const ACCOUNT_STATE_CODES = new Set(["quota_not_signed_in", "quota_config_dir_missing"]);

/** Whether the reading is unavailable because the account is not logged in yet: a state, not a failure. */
export function isNotLoggedIn(unavailable: QuotaUnavailable | null): unavailable is QuotaUnavailable {
  return unavailable !== null && ACCOUNT_STATE_CODES.has(unavailable.code);
}

/** Whether the account is logged in as far as its reading says: `"out"` when the reading says it is not, `"in"` when
 * it holds a window of a known kind (the last good windows of a failed one count) or carries an email with no
 * failure, and `undefined` otherwise: a reading still to come, a failed one with nothing read before, or one with no
 * known window and no email, which is how the daemon serves a reading that cannot tell whether the account is signed
 * in. */
export function loginStateOf(quota: AccountQuota | "loading" | undefined): "in" | "out" | undefined {
  if (typeof quota !== "object") return undefined;
  if (isNotLoggedIn(quota.unavailable)) return "out";
  if (knownQuotaWindows(quota.windows).length > 0) return "in";
  return quota.unavailable === null && quota.email ? "in" : undefined;
}

/** How much of `window` is left, as a whole percent from 0 to 100. The daemon passes a used
 * percentage above 100 on as the agent gives it, and one below 0 is as unlikely, so both are
 * clamped rather than shown as a negative or an excess. */
function remainingPercent(window: QuotaWindow): number {
  return Math.min(100, Math.max(0, Math.round(100 - window.used_percent)));
}

/** `remainingPercent` as of `now`: a window whose reset time has passed is drawn full (100) until the next
 * reading lands, treating the passed reset as `exhaustedQuotaWindow` does. */
export function remainingPercentAt(window: QuotaWindow, now: number): number {
  return window.resets_at != null && window.resets_at <= now ? 100 : remainingPercent(window);
}

/** How much of `window`'s time is left until it resets, as a percent from 0 to 100 on the same scale as
 * `remainingPercentAt`, so a bar of the remaining quota can mark where the remaining time stands: a fill that ends
 * past the mark has quota to spare for the time left. Undefined when the window's length or reset time is unknown,
 * or the reset has passed (the bar is then drawn full and the mark would say nothing). */
export function remainingTimePercentAt(window: QuotaWindow, now: number): number | undefined {
  if (window.resets_at == null || window.window_minutes == null || window.window_minutes <= 0 || window.resets_at <= now) return undefined;
  return Math.min(100, Math.max(0, ((window.resets_at - now) / (window.window_minutes * MINUTE)) * 100));
}

/** What names a window besides its own kind: how the provider's own interface names its windows (`windowNaming`, as the
 * daemon serves it; `undefined` while it has not, or for a provider it does not serve), and the account's other windows. */
export interface QuotaNaming {
  windowNaming: QuotaWindowNaming | undefined;
  windows: readonly QuotaWindow[];
}

/** What names the windows of `quota`, from the `providers` the daemon serves. Any `AccountQuota` serves. */
export function quotaNaming(quota: Pick<AccountQuota, "agent" | "windows">, providers: readonly ProviderInfo[]): QuotaNaming {
  return { windowNaming: servedProvider(providers, quota.agent)?.quota_windows, windows: quota.windows };
}

/** Whether `window` is an account-wide weekly window shown beside a model's own weekly one, which the provider's
 * interface then names "Weekly · all models" if it says so (`weekly_all_models`). Alone, it is just "Weekly". */
function isWeeklyAllModels(naming: QuotaNaming, window: QuotaWindow): boolean {
  return window.kind === "weekly" && naming.windowNaming?.weekly_all_models === true && naming.windows.some((other) => other.kind === "weekly_model");
}

/** Whether the provider calls its short window "Session" rather than "5h". */
function isSessionNamed(naming: QuotaNaming): boolean {
  return naming.windowNaming?.session_window === "session";
}

/** The phrase of a model's own 5-hour window, by what the provider calls its short window. */
function modelFiveHourPhraseKey(naming: QuotaNaming): "quota.windowPhrase.sessionModel" | "quota.windowPhrase.fiveHourModel" {
  return isSessionNamed(naming) ? "quota.windowPhrase.sessionModel" : "quota.windowPhrase.fiveHourModel";
}

/** The label of a model's own 5-hour window, by what the provider calls its short window. */
export function modelFiveHourLabelKey(naming: QuotaNaming): "quota.window.sessionModel" | "quota.window.fiveHourModel" {
  return isSessionNamed(naming) ? "quota.window.sessionModel" : "quota.window.fiveHourModel";
}

/** The window's name: "Session" or "5h" (as the agent's own interface calls its short window), "Weekly",
 * "Weekly · all models" (an account-wide one beside a model's own), "<Model> weekly", "<Model> monthly",
 * "<Model> 5h" or "<Model> session". A credit pool uses the provider's native name if declared, then the length of its current
 * period. `keyOf` lets a surface that words the phrases of several words differently choose their messages. */
export function quotaWindowLabel(t: Translate, naming: QuotaNaming, window: QuotaWindow, keyOf: KeyOf = sameKey): string {
  const weeklyAll = keyOf("quota.window.weeklyAll");
  const weeklyModel = keyOf("quota.window.weeklyModel");
  switch (window.kind) {
    case "session":
      return t(isSessionNamed(naming) ? "quota.window.session" : "quota.window.fiveHour");
    case "weekly":
      return t(isWeeklyAllModels(naming, window) ? weeklyAll : "quota.window.weekly");
    case "weekly_model":
      return window.label ? t(weeklyModel, { model: isolate(window.label) }) : t("quota.window.weekly");
    case "session_model":
      return window.label
        ? t(keyOf(modelFiveHourLabelKey(naming)), { model: isolate(window.label) })
        : t(isSessionNamed(naming) ? "quota.window.session" : "quota.window.fiveHour");
    case "monthly_model":
      return window.label ? t(keyOf("quota.window.monthlyModel"), { model: isolate(window.label) }) : t("quota.window.monthly");
    case "credit_period": {
      if (naming.windowNaming?.credit_period === "plan") return t("quota.window.plan");
      const length = creditPeriodLength(window);
      return t(length === "weekly" ? "quota.window.weekly" : length === "monthly" ? "quota.window.monthly" : "quota.window.credits");
    }
    default:
      // Not drawn: `knownQuotaWindows` leaves a window of an unknown kind out.
      return "";
  }
}

/** The window's headline: "5h 82% remaining". */
export function quotaHeadline(t: Translate, naming: QuotaNaming, window: QuotaWindow, now: number): string {
  return t("quota.remaining", { window: quotaWindowLabel(t, naming, window), percent: remainingPercentAt(window, now) });
}

/** The time left until `resetsAt` as "2d 3h", "1h 57m" or "12m", rounded up to the minute so a
 * countdown never reads zero before the reset. */
export function countdown(t: Translate, resetsAt: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((resetsAt - now) / MINUTE));
  if (minutes >= DAY_MINUTES) {
    return t("quota.duration.days", { days: Math.floor(minutes / DAY_MINUTES), hours: Math.floor((minutes % DAY_MINUTES) / 60) });
  }
  if (minutes >= 60) return t("quota.duration.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  return t("quota.duration.minutes", { minutes });
}

/** "resets in 1h 57m" for a window with a reset time; "resets now" once that time has passed
 * (the next reading has not landed yet); null when the agent gives none. `now` comes from the
 * caller, as `formatRelativeTime`'s does, so that a component passes the value it renders on. `keyOf`
 * lets a surface that words them differently choose their messages. */
export function quotaResetsIn(t: Translate, window: QuotaWindow, now: number, keyOf: KeyOf = sameKey): string | null {
  if (window.resets_at === null) return null;
  if (window.resets_at <= now) return t(keyOf("quota.resetsNow"));
  return t(keyOf("quota.resetsIn"), { time: countdown(t, window.resets_at, now) });
}

/** "expires in 6d 3h" for a time the credit expires at, "expires now" once it has passed (the next reading has not
 * landed yet), to follow the count in a line. */
export function expiresIn(t: Translate, expiresAt: number, now: number): string {
  return expiresAt <= now ? t("quota.resetCredits.expiresNow") : t("quota.resetCredits.expiresIn", { time: countdown(t, expiresAt, now) });
}

/** `expiresIn` as a sentence of its own: "Expires in 6d 3h", "Expires now". */
export function expiryLine(t: Translate, expiresAt: number, now: number): string {
  return expiresAt <= now ? t("quota.resetCredits.expiresNowLine") : t("quota.resetCredits.expiresInLine", { time: countdown(t, expiresAt, now) });
}

/** The credit a redeem names: the first listed (soonest expiry first) that has not expired, as the daemon picks it.
 * When all have expired, or the reading is out of date, the daemon names none and Codex picks, most likely the same
 * one; the first listed is shown when all have expired, expiring now. None when only the count is known. */
export function nextResetCredit(resetCredits: ResetCredits, now: number): ResetCredit | undefined {
  const credits = resetCredits.credits;
  return credits?.find((credit) => credit.expires_at === null || credit.expires_at > now) ?? credits?.[0];
}

/** An account's reset credits in one line: "1 usage limit reset available · expires in 6d 3h". The expiry is the
 * next credit's (`nextResetCredit`), left out when it has none or the list is not known. */
export function resetCreditsSummary(t: Translate, resetCredits: ResetCredits, now: number): string {
  const available = t("quota.resetCredits.available", { count: resetCredits.available_count });
  const expiresAt = nextResetCredit(resetCredits, now)?.expires_at;
  return expiresAt == null ? available : t("quota.resetCredits.summary", { available, expiry: expiresIn(t, expiresAt, now) });
}

/** The plan of an account of provider `agent` in display case, or by the name the provider's module gives it: a name
 * that already has a capital after its first letter keeps its own casing, any other has each word capitalised. */
export function planLabel(agent: string, plan: string): string {
  const named = providerPlanName(agent, plan);
  if (named) return named;
  if (/.[A-Z]/.test(plan)) return plan;
  return plan
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** The account-wide short window first, then the weekly limit or the agent's credit pool.
 * Model-specific weekly limits do not represent the whole account. */
export function primaryQuotaWindow(windows: QuotaWindow[]): QuotaWindow | undefined {
  return windows.find((window) => window.kind === "session")
    ?? windows.find((window) => window.kind === "weekly")
    ?? windows.find((window) => window.kind === "credit_period");
}

/** Whether a window of `kind` can keep an account from being used: a session, weekly or credit window. A model's own
 * limit never does, and neither does a kind this client does not know. */
function isExhaustingKind(kind: string): boolean {
  return kind === "session" || kind === "weekly" || kind === "credit_period";
}

/** The window that marks a quota as exhausted, using the same criteria as the daemon: a session, weekly or credit window used to 100% or more whose reset time is
 * not in the past (or is not given). A model-specific weekly limit never counts. A reading that has not
 * landed, or has no windows, blocks nothing, and a failed re-read still applies the windows it kept. Of
 * several used-up windows, the one that resets last is returned, since that is when the account is usable
 * again; one with no reset time comes after every other. */
export function exhaustedQuotaWindow(quota: AccountQuota | "loading" | undefined, now: number): QuotaWindow | undefined {
  if (typeof quota !== "object") return undefined;
  let blocking: QuotaWindow | undefined;
  for (const window of quota.windows) {
    if (!isExhaustingKind(window.kind) || window.used_percent < 100) continue;
    if (window.resets_at != null && window.resets_at <= now) continue;
    if (!blocking || (blocking.resets_at != null && (window.resets_at == null || window.resets_at > blocking.resets_at))) blocking = window;
  }
  return blocking;
}

/** The window as a noun phrase inside a sentence, in lower case: "session limit", "5h limit", "weekly limit",
 * "<Model> 5h limit", "credit limit". Unlike `quotaWindowLabel` it follows "its", so a credit pool is "credit limit"
 * rather than "Credits limit". */
export function quotaWindowPhrase(t: Translate, naming: QuotaNaming, window: QuotaWindow): string {
  switch (window.kind) {
    case "session":
      return t(isSessionNamed(naming) ? "quota.windowPhrase.session" : "quota.windowPhrase.fiveHour");
    case "weekly":
      return t(isWeeklyAllModels(naming, window) ? "quota.windowPhrase.weeklyAll" : "quota.windowPhrase.weekly");
    case "weekly_model":
      return window.label ? t("quota.windowPhrase.weeklyModel", { model: isolate(window.label) }) : t("quota.windowPhrase.weekly");
    case "session_model":
      return window.label
        ? t(modelFiveHourPhraseKey(naming), { model: isolate(window.label) })
        : t(isSessionNamed(naming) ? "quota.windowPhrase.session" : "quota.windowPhrase.fiveHour");
    case "monthly_model":
      return window.label ? t("quota.windowPhrase.monthlyModel", { model: isolate(window.label) }) : t("quota.windowPhrase.monthly");
    case "credit_period": {
      if (naming.windowNaming?.credit_period === "plan") return t("quota.windowPhrase.plan");
      const length = creditPeriodLength(window);
      return t(length === "weekly" ? "quota.windowPhrase.weekly" : length === "monthly" ? "quota.windowPhrase.monthly" : "quota.windowPhrase.credits");
    }
    default:
      return "";
  }
}

/** What a picker shows beside an account that cannot be chosen: "Limit reached" over "resets in 2h", without the
 * countdown when the agent gives no reset time. */
export function quotaUsedUpShort(t: Translate, window: QuotaWindow, now: number): Reason {
  const detail = quotaResetsIn(t, window, now);
  return detail ? { state: t("quota.usedUp"), detail } : { state: t("quota.usedUp") };
}

/** The same in full, for assistive technology: "Reached 5h limit · resets in 2h". */
export function quotaUsedUpDetail(t: Translate, naming: QuotaNaming, window: QuotaWindow, now: number): string {
  const resets = quotaResetsIn(t, window, now);
  const quota = quotaWindowPhrase(t, naming, window);
  return resets ? t("quota.usedUpDetailResets", { quota, resets }) : t("quota.usedUpDetail", { quota });
}

/** The two layers of a combined meter: the 5-hour window and the account-wide weekly one beneath it. The weekly
 * layer is absent when the agent reports none. `undefined` for an account with no 5-hour window (a single
 * credit pool, say), which keeps one bar. */
export function twoLayerWindows(windows: readonly QuotaWindow[]): { session: QuotaWindow; weekly: QuotaWindow | undefined } | undefined {
  const session = windows.find((window) => window.kind === "session");
  return session && { session, weekly: windows.find((window) => window.kind === "weekly") };
}

/** The windows a compact usage bar draws: the main one, and the thin one beneath it if any. `naming` is the
 * reading they come from, which names them. */
export interface QuotaBar {
  main: QuotaWindow;
  thin?: QuotaWindow;
  naming: QuotaNaming;
}

/** The windows a compact usage bar draws, without what names them: the 5-hour window with the weekly one beneath it,
 * else the account's one primary window (a credit pool, or a weekly window with no 5-hour one). `undefined`
 * for a reading with nothing to draw. */
export function usageBarLayers(windows: readonly QuotaWindow[]): Omit<QuotaBar, "naming"> | undefined {
  const layers = twoLayerWindows(windows);
  if (layers) return { main: layers.session, thin: layers.weekly };
  const main = primaryQuotaWindow([...windows]);
  return main && { main };
}

/** `usageBarLayers` of a reading, with what names its windows. */
export function usageBarWindows(quota: QuotaNaming): QuotaBar | undefined {
  const layers = usageBarLayers(quota.windows);
  return layers && { ...layers, naming: quota };
}

/** What a compact usage bar shows, in words: "5h 82% remaining, Weekly 40% remaining". */
export function usageBarSummary(t: Translate, bar: QuotaBar, now: number): string {
  const main = quotaHeadline(t, bar.naming, bar.main, now);
  return bar.thin ? t("quota.usageSummary", { main, thin: quotaHeadline(t, bar.naming, bar.thin, now) }) : main;
}
