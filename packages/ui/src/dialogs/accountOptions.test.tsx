import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ChoiceEntry } from "../accounts/choiceEntries";
import { format } from "../i18n/catalog";
import type { Translate } from "../i18n/catalog";
import { TEST_PROVIDERS } from "../test/testProviders";
import { accountOption } from "./accountOptions";

const t: Translate = ((key: string, ...args: unknown[]) => format("en", key as never, args[0] as never)) as Translate;
const entry = (extra: Partial<ChoiceEntry> = {}): ChoiceEntry => ({
  key: "claude:w", agent: "claude", account: "w", name: "Work", quota: undefined, exhaustedBy: undefined, changingSharing: false, signedOut: false, disabled: false, ...extra,
});

const exhaustedBy = { kind: "session", label: null, used_percent: 100, resets_at: null, window_minutes: 300 } as const;
const usedUp = (extra: Partial<ChoiceEntry> = {}): ChoiceEntry => entry({
  exhaustedBy, quota: { agent: "claude", account: "w", fetched_at: 0, plan: null, unavailable: null, windows: [{ ...exhaustedBy }], email: null }, ...extra,
});

describe("accountOption", () => {
  it("offers an account that is free", () => {
    const option = accountOption(t, TEST_PROVIDERS, entry(), 0, false);
    expect(option.isDisabled).toBe(false);
    expect(option.reason).toBeUndefined();
  });

  it("draws no usage bar for an account of a provider that declares no plan quota, and still says it is not logged in", () => {
    const own = (extra: Partial<ChoiceEntry> = {}) => entry({ agent: "test_agent", key: "test_agent:w", ...extra });
    const free = accountOption(t, TEST_PROVIDERS, own(), 0, false);
    expect(free.icon).toBeUndefined();
    expect(free.detail).toBeUndefined();
    expect(free.isDisabled).toBe(false);
    const signedOut = accountOption(t, TEST_PROVIDERS, own({ signedOut: true }), 0, false);
    expect(signedOut.icon).toBeUndefined();
    expect(signedOut.reason).toEqual({ state: "Not logged in" });
    expect(signedOut.isDisabled).toBe(true);
    expect(accountOption(t, TEST_PROVIDERS, entry(), 0, false).icon).toBeDefined();
  });

  it("lists an account whose sharing change runs as unavailable, without a reason", () => {
    const option = accountOption(t, TEST_PROVIDERS, entry({ changingSharing: true }), 0, false);
    expect(option.isDisabled).toBe(true);
    expect(option.reason).toBeUndefined();
    expect(option.detail).toBeUndefined();
  });

  it("lists a disabled account as unavailable, with why in short and in full, ahead of a running sharing change", () => {
    const option = accountOption(t, TEST_PROVIDERS, entry({ disabled: true, changingSharing: true }), 0, false);
    expect(option.isDisabled).toBe(true);
    expect(option.reason).toEqual({ state: "Disabled" });
    expect(option.detail).toBe(format("en", "accountChoice.disabled.detail"));
  });

  it("lists an account that is not logged in as unavailable, with why in short and in full, ahead of a running sharing change", () => {
    const option = accountOption(t, TEST_PROVIDERS, entry({ signedOut: true, changingSharing: true }), 0, false);
    expect(option.isDisabled).toBe(true);
    expect(option.reason).toEqual({ state: "Not logged in" });
    expect(option.detail).toBe(format("en", "accountChoice.signedOut.detail"));
  });

  it("offers an account that is not logged in where it may be chosen all the same, still saying so, and keeps a disabled one or one changing its sharing unavailable", () => {
    const option = accountOption(t, TEST_PROVIDERS, entry({ signedOut: true }), 0, false, true);
    expect(option.isDisabled).toBe(false);
    expect(option.reason).toEqual({ state: "Not logged in" });
    expect(option.detail).toBe(format("en", "accountChoice.signedOut.pickableDetail"));
    expect(accountOption(t, TEST_PROVIDERS, entry({ signedOut: true, changingSharing: true }), 0, false, true).isDisabled).toBe(true);
    expect(accountOption(t, TEST_PROVIDERS, entry({ signedOut: true, disabled: true }), 0, false, true).isDisabled).toBe(true);
  });

  it("gives the used-up quota as the reason when a sharing change runs as well", () => {
    const option = accountOption(t, TEST_PROVIDERS, usedUp({ changingSharing: true }), 0, false);
    expect(option.isDisabled).toBe(true);
    expect(option.reason).toEqual({ state: "Limit reached" });
  });

  it("offers an account whose quota is used up and shows its limit", () => {
    const option = accountOption(t, TEST_PROVIDERS, usedUp(), 0, false);
    expect(option.isDisabled).toBe(false);
    expect(option.reason).toEqual({ state: "Limit reached" });
  });

  it("keeps other account restrictions in effect when the quota is used up", () => {
    for (const extra of [{ disabled: true }, { signedOut: true }, { changingSharing: true }]) {
      expect(accountOption(t, TEST_PROVIDERS, usedUp(extra), 0, false).isDisabled).toBe(true);
    }
  });

  it("draws a used-up option's bar grey and a free one's in the provider's fill", () => {
    const iconOf = (option: ReturnType<typeof accountOption>) => renderToStaticMarkup(option.icon as React.ReactElement);
    expect(iconOf(accountOption(t, TEST_PROVIDERS, usedUp(), 0, false))).toContain("quota-meter--used-up");
    expect(iconOf(accountOption(t, TEST_PROVIDERS, entry(), 0, false))).toContain("quota-meter--provider");
  });

  it("disables every account when the picker as a whole is, used up or not", () => {
    for (const account of [entry(), usedUp()]) {
      expect(accountOption(t, TEST_PROVIDERS, account, 0, true).isDisabled).toBe(true);
    }
  });
});
