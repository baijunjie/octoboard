import { GripVertical } from "lucide-react";
import React, { useRef } from "react";

import { hasPlanQuota, providerLabel } from "../../agents/providers";
import { ACTIONS_CELL, CELL, HEADER, SettingsTable } from "../SettingsTable";
import { ActionMenu } from "../../components/menus/ActionMenu";
import type { ActionMenuEntry } from "../../components/menus/menuEntries";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { HelpTip } from "../../components/hint/HelpTip";
import { DotStatusBadge } from "../../components/status/DotStatusBadge";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import type { Account, Agent } from "../../protocol";
import { AccountEmail } from "./AccountEmail";
import { AccountUsageCell } from "../../quota/AccountUsageCell";
import { AccountNameLine, LoginStateBadge } from "../../quota/AccountQuotaSummary";
import { exhaustedQuotaWindow } from "../../accounts/quotaFormat";
import { useAccountQuota } from "../../quota/useAccountQuota";
import { useNow } from "../../format/useNow";
import { AccountDisableSwitch } from "./AccountDisableSwitch";
import { AccountLoginAnnouncer, useClearSucceededLogin, useSucceededAccountLogin } from "./AccountLogin";
import { AccountLoginButton, type ReturnLoginFocus } from "./AccountLoginButton";
import { AccountSignInHelp } from "./AccountSignInHelp";
import { useAccountDisabled } from "./useAccountDisabled";
import { useProviders } from "../../store";

/** One agent's accounts as a table, a row for each account (`AccountTableRow`, as `children`) under column headers said
 * once: the account (name, plan and email), its usage (left out for a provider that declares no plan quota), its status
 * (login state, with the Log in icon while it is signed out, or "Disabled" while it is turned off), whether it is turned off (the Disable switch), and an actions column that
 * holds the actions menu, whose first entries open the account's details and settings. Narrower than its columns need,
 * the table scrolls sideways (a focusable region while it does) and the actions column stays pinned at the end edge.
 * The scroller draws no fade, which would dim that column, and keeps clear of it when focus scrolls a control into
 * view: its end scroll padding takes the column's measured width. */
export function AccountsTable({ agent, children }: { agent: Agent; children: React.ReactNode }): React.ReactElement {
  const t = useT();
  const providers = useProviders();
  // A provider that declares no plan quota has no usage to show, so no Usage column.
  const usage = hasPlanQuota(providers, agent);
  const agentName = isolate(providerLabel(t, providers, agent));
  return (
    <SettingsTable label={t("settings.accounts.table.label", { agent: agentName })}
      scrollLabel={t("settings.accounts.table.scrollLabel", { agent: agentName })}
      minWidth={usage ? "min-w-[38rem]" : "min-w-[30rem]"}
      head={<>
        <th aria-hidden="true" className={`${HEADER} w-px`} />
        <th scope="col" className={HEADER}>{t("settings.accounts.table.account")}</th>
        {usage && <th scope="col" className={HEADER}>{t("settings.accounts.table.usage")}</th>}
        <th scope="col" className={HEADER}>{t("settings.accounts.table.status")}</th>
        <th scope="col" className={HEADER}>
          <span className="flex w-max items-center gap-1">
            {t("settings.accounts.disable")}
            <HelpTip label={t("settings.accounts.disableHelp")}>{t("settings.accounts.disableHiddenExplanationInUse")}</HelpTip>
          </span>
        </th>
      </>}>
      {children}
    </SettingsTable>
  );
}

/** The actions menu button of the row of `row` (an account id, or `default:<agent>`), found by the row's own marks and
 * not by the button's name, which is in the interface language. */
export function rowActionsTrigger(row: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-account-row="${CSS.escape(row)}"] [data-row-actions] button`);
}

/** One account's row (`account` null for the agent's default account): its `name` with the plan and, under them, the
 * email it is signed in with (the row's header cell, with the name muted while its quota is used up), a compact usage
 * indicator (grey and followed by the "Limit reached" badge while used up; the table has no such column for a provider
 * that declares no plan quota), its login state with the Log in icon while it is signed out, or for a provider with no login flow a help tip
 * that says how to log in instead (the Status cell), the Disable switch, and the actions `menu`, whose first entries open the details
 * and the settings. A turned-off account's Status cell says "Disabled" in a neutral badge instead, with no Log in icon
 * (the menu still offers Log in); the rest of its row looks like any other. The hidden status region that says a login
 * succeeded is the row's, which also clears that login once it has been shown. */
export function AccountTableRow({ agent, account, name, menu, onLogin, onDragStart, dragDisabled }: {
  agent: Agent;
  account: Account | null;
  name: string;
  menu: ActionMenuEntry[];
  onLogin: (returnFocus: ReturnLoginFocus) => void;
  onDragStart?: (event: React.PointerEvent<HTMLSpanElement>) => void;
  dragDisabled?: boolean;
}): React.ReactElement {
  const t = useT();
  const providers = useProviders();
  const id = account?.id ?? null;
  const quota = useAccountQuota(agent, id);
  const exhausted = exhaustedQuotaWindow(quota, useNow());
  const succeeded = useSucceededAccountLogin(agent, id);
  useClearSucceededLogin(succeeded);
  const disabled = useAccountDisabled(agent, id);
  const actions = useRef<HTMLDivElement>(null);
  return (
    <tr data-account-row={id ?? `default:${agent}`} data-list-motion={id ?? `default:${agent}`} className="group/row bg-overlay">
      <td className={`${CELL} w-px`}>
        {onDragStart && (
          <span aria-hidden="true" data-account-grip="" className={`flex row-icon-control items-center justify-center ${dragDisabled ? "text-app-muted/50" : "cursor-grab text-app-muted active:cursor-grabbing"}`} onPointerDown={onDragStart}>
            <GripVertical className="size-4" />
          </span>
        )}
      </td>
      <th scope="row" className={`${CELL} text-start font-normal`}>
        <div className="max-w-56 min-w-28">
          <AccountNameLine name={<FadeOverflow dir="auto" titleWhenClipped={name}>{name}</FadeOverflow>} quota={quota} usedUp={exhausted !== undefined} showUpdated={false} showFailure={false} showUsedUp={false} />
          <AccountEmail quota={quota} clip />
          <AccountLoginAnnouncer login={succeeded} name={name} />
        </div>
      </th>
      {hasPlanQuota(providers, agent) && <td className={CELL}><AccountUsageCell quota={quota} exhausted={exhausted} /></td>}
      <td className={`${CELL} whitespace-nowrap`}>
        <div className="flex items-center gap-1">
          {disabled
            ? <DotStatusBadge separated={false}>{t("settings.accounts.disabledState")}</DotStatusBadge>
            : <LoginStateBadge quota={quota} separated={false} />}
          <AccountLoginButton agent={agent} account={id} name={name} quota={quota} turnedOff={disabled} onLogin={onLogin} fallback={() => actions.current?.querySelector<HTMLElement>("button")} />
          <AccountSignInHelp agent={agent} account={id} name={name} quota={quota} turnedOff={disabled} />
        </div>
      </td>
      <td className={CELL}><AccountDisableSwitch agent={agent} account={id} name={name} /></td>
      <td className={ACTIONS_CELL}>
        <div ref={actions} data-row-actions="" className="flex items-center justify-end gap-1">
          <ActionMenu label={t("settings.accounts.actionsLabel", { name: isolate(name), agent: isolate(providerLabel(t, providers, agent)) })} items={menu} />
        </div>
      </td>
    </tr>
  );
}
