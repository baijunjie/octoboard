import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import { workspaceOf } from "../fixtures/builders";
import { BASELINE_PROVIDERS } from "../test/testProviders";
import type { AccountQuota, QuotaWindow } from "../protocol";
import { account, availability, NOW, reading, signedOut, windowOf } from "./accountChoicesTestSupport";
import { choiceGroups } from "./choiceEntries";
import { agentOpeningChoice } from "./openingChoice";

interface Case {
  name: string;
  auto_select: boolean;
  inherited: string | null;
  accounts: { id: string | null; windows: { kind: QuotaWindow["kind"]; used_percent: number; resets_in_minutes: number }[]; disabled?: boolean; signed_out?: boolean; changing_sharing?: boolean }[];
  expected: string | null;
}

/** The cases the daemon's own choice (`account_choice_tests.rs`) and the iOS app's (`OpeningAccountCasesTests.swift`) run
 * too. */
const { cases } = JSON.parse(readFileSync(fileURLToPath(new URL("../../../../apps/daemon/testdata/opening_account_cases.json", import.meta.url)), "utf8")) as { cases: Case[] };

it("has cases", () => expect(cases.length).toBeGreaterThan(0));

it.each(cases)("opens on the account the daemon would: $name", ({ auto_select, inherited, accounts: held, expected }) => {
  const stored = held.flatMap(({ id, disabled }) => (id === null ? [] : [{ ...account(id, "claude", id), disabled: disabled ?? false }]));
  const quotas: AccountQuota[] = held.map(({ id, windows, signed_out }) =>
    signed_out ? signedOut("claude", id) : reading(id, windows.map((one) => windowOf({ kind: one.kind, used_percent: one.used_percent, resets_at: NOW + one.resets_in_minutes * 60_000, window_minutes: null }))));
  const disabledDefaults = held.some(({ id, disabled }) => id === null && disabled) ? ["claude"] : [];
  const sharing = new Map(held.flatMap(({ id, changing_sharing }) => (id !== null && changing_sharing ? [[id, { account: id, progress: { share: true, phase: "changing" as const, done: 0, total: 1 } }] as const] : [])));
  const groups = choiceGroups(stored, availability({}), ["claude"], BASELINE_PROVIDERS, () => "Default", { quotas, now: NOW }, sharing, disabledDefaults, { claude: held.map(({ id }) => id) });
  const owner = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: inherited } });
  expect(agentOpeningChoice(owner, undefined, "claude", stored, groups, auto_select ? { now: NOW } : undefined)).toEqual({ agent: "claude", account: expected });
});
