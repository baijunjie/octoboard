import type { MessageParams } from "./codedError";
import { unusableAccountCause, type UnusableAccountCause } from "./causes";

/** What a `no_usable_account` passed over: an account, by its agent's label, its name and why, or a whole agent whose
 * CLI is not installed, which names no account. */
export type UnusableAccount =
  | { agent: string; account: string; cause: Exclude<UnusableAccountCause, "agent_not_installed"> }
  | { agent: string; account?: undefined; cause: "agent_not_installed" };

/** What says each cause, of `{account}` and `{agent}`: one phrase of the list the refusal ends in. */
export const UNUSABLE_ACCOUNT_PHRASES = {
  disabled: "error.unusableAccount.disabled",
  not_signed_in: "error.unusableAccount.notSignedIn",
  quota_exhausted: "error.unusableAccount.quotaExhausted",
  sharing_in_progress: "error.unusableAccount.sharingInProgress",
  agent_not_installed: "error.unusableAccount.notInstalled",
  other: "error.unusableAccount.other",
} as const satisfies Record<UnusableAccountCause, string>;

/** What a `no_usable_account` names, in the order the daemon tried them; undefined where its `accounts` is not a list
 * that names each, which leaves the refusal to the daemon's own text. */
export function unusableAccounts(params: MessageParams): UnusableAccount[] | undefined {
  let listed: unknown;
  try {
    listed = JSON.parse(params.accounts ?? "");
  } catch {
    return undefined;
  }
  if (!Array.isArray(listed) || listed.length === 0) return undefined;
  const accounts: UnusableAccount[] = [];
  for (const entry of listed as unknown[]) {
    const { agent, account, cause } = (entry ?? {}) as Record<string, unknown>;
    if (typeof agent !== "string" || !agent) return undefined;
    const why = unusableAccountCause(cause);
    if (why === "agent_not_installed") accounts.push({ agent, cause: why });
    else if (typeof account === "string" && account) accounts.push({ agent, account, cause: why });
    else return undefined;
  }
  return accounts;
}
