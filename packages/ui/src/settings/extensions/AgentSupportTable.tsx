import React, { useEffect, useId, useRef, useState } from "react";

import { listedAgents, servedAgents } from "../../agents/agents";
import { overridesAccountServers, providerLabel } from "../../agents/providers";
import { AgentIcon } from "../../components/icons/AgentIcon";
import { dialogAround } from "../../components/dialog/dialogElement";
import { StatusBadge } from "../../components/status/StatusBadge";
import { useT } from "../../i18n/react";
import type { ExtensionDelivery } from "../../protocol";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "../../primitives";
import { useDaemonStore, useProviders } from "../../store";
import { deliveryKey } from "./extensionWords";

/** The colour of a delivery's badge: native in success, the fallback as a state worth noticing, unsupported quiet. */
function deliveryColor(delivery: ExtensionDelivery | (string & {})): "success" | "warning" | "default" {
  if (delivery === "native") return "success";
  if (delivery === "fallback") return "warning";
  return "default";
}

/** How each agent Settings lists (the added ones, in their order) takes each kind of the library's content, from the
 * capabilities its provider declares (`capabilities.extensions`): skills, a plugin's MCP servers, connectors (given
 * wherever a plugin's MCP servers are, through the MCP configuration the launch injects) and a whole plugin (its hooks,
 * agents and commands), each native, through the fallback (an index of skills in the role description), or not at all;
 * then whether a server the library gives wins over the account's own of its name (`overrides_account_mcp_servers`),
 * unknown where the daemon does not say. The words of each are explained under the table. */
export function AgentSupportTable(): React.ReactElement {
  const t = useT();
  // The table is named by the title of the dialog it is in, which is what it is: a name of its own would repeat it.
  const marker = useRef<HTMLSpanElement>(null);
  const [labelledBy, setLabelledBy] = useState<string>();
  useEffect(() => setLabelledBy(dialogAround(marker)?.getAttribute("aria-labelledby") ?? undefined), []);
  const overridesId = useId();
  const providers = useProviders();
  const added = useDaemonStore((s) => s.settings.added_agents);
  const agents = listedAgents(added, servedAgents(providers)).flatMap((id) => providers.filter((provider) => provider.id === id));
  const cell = (delivery: ExtensionDelivery | (string & {})) => (
    <TableCell className="whitespace-nowrap">
      <StatusBadge variant="soft" color={deliveryColor(delivery)}>{t(deliveryKey(delivery))}</StatusBadge>
    </TableCell>
  );
  return (
    <div className="flex flex-col gap-2">
      <span ref={marker} hidden />
      <Table labelledBy={labelledBy ?? ""} minWidth="40rem">
        <TableHeader>
          <TableColumn rowHeader>{t("settings.extensions.support.agent")}</TableColumn>
          <TableColumn>{t("settings.extensions.support.skills")}</TableColumn>
          <TableColumn>{t("settings.extensions.support.mcpServers")}</TableColumn>
          <TableColumn>{t("settings.extensions.support.connectors")}</TableColumn>
          <TableColumn>{t("settings.extensions.support.plugins")}</TableColumn>
          <TableColumn>{t("settings.extensions.support.overrides")}</TableColumn>
        </TableHeader>
        <TableBody>
          {agents.map((provider) => (
            <TableRow key={provider.id} id={provider.id} textValue={providerLabel(t, providers, provider.id)}>
              <TableCell>
                <span className="flex items-center gap-2">
                  <AgentIcon agent={provider.id} />
                  <span dir="auto">{providerLabel(t, providers, provider.id)}</span>
                </span>
              </TableCell>
              {cell(provider.capabilities.extensions.skills)}
              {cell(provider.capabilities.extensions.plugin_mcp_servers)}
              {cell(provider.capabilities.extensions.plugin_mcp_servers)}
              {cell(provider.capabilities.extensions.plugins)}
              <OverridesCell overrides={overridesAccountServers(providers, provider.id)} />
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Legend>
        {(["native", "fallback", "unsupported"] as const).map((delivery) => (
          <LegendItem key={delivery} badge={<StatusBadge variant="soft" color={deliveryColor(delivery)}>{t(deliveryKey(delivery))}</StatusBadge>}>
            {t(`settings.extensions.support.${delivery}.note`)}
          </LegendItem>
        ))}
      </Legend>
      <p id={overridesId} className="mt-1 text-sm text-app-muted">{t("settings.extensions.support.overrides")}</p>
      <Legend labelledBy={overridesId}>
        <LegendItem badge={<StatusBadge variant="soft" color="success">{t("settings.extensions.support.overridesYes")}</StatusBadge>}>{t("settings.extensions.support.overridesYes.note")}</LegendItem>
        <LegendItem badge={<StatusBadge variant="soft" color="default">{t("settings.extensions.support.overridesNo")}</StatusBadge>}>{t("settings.extensions.support.overridesNo.note")}</LegendItem>
      </Legend>
    </div>
  );
}

/** Whether the library's server wins over the account's own of its name: yes, no (the account's is kept), or unknown. */
function OverridesCell({ overrides }: { overrides: boolean | undefined }): React.ReactElement {
  const t = useT();
  return (
    <TableCell className="whitespace-nowrap">
      {overrides === undefined
        ? <span className="text-sm text-app-muted">{t("settings.extensions.support.overridesUnknown")}</span>
        : <StatusBadge variant="soft" color={overrides ? "success" : "default"}>{t(overrides ? "settings.extensions.support.overridesYes" : "settings.extensions.support.overridesNo")}</StatusBadge>}
    </TableCell>
  );
}

/** The notes under the table: a list with a line for each state, led by the badge the table draws for it. */
function Legend({ children, labelledBy }: { children: React.ReactNode; labelledBy?: string }): React.ReactElement {
  return <ul aria-labelledby={labelledBy} className="flex flex-col gap-1.5 text-sm text-app-muted">{children}</ul>;
}

function LegendItem({ badge, children }: { badge: React.ReactNode; children: React.ReactNode }): React.ReactElement {
  return (
    <li className="flex items-start gap-2">
      <span className="flex min-h-[1lh] shrink-0 items-center">{badge}</span>
      <span className="min-w-0">{children}</span>
    </li>
  );
}
