import React, { useEffect, useRef, useState } from "react";

import { listedAgents, servedAgents } from "../../agents/agents";
import { providerLabel } from "../../agents/providers";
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

/** How each agent Settings lists (the added ones, in their order) takes each kind of a package's content, from the
 * capabilities its provider declares (`capabilities.extensions`): skills, a plugin's MCP servers and a whole plugin
 * (its hooks, agents and commands), each native, through the fallback (an index of skills in the role description), or
 * not at all. The words of each are explained under the table. */
export function AgentSupportTable(): React.ReactElement {
  const t = useT();
  // The table is named by the title of the dialog it is in, which is what it is: a name of its own would repeat it.
  const marker = useRef<HTMLSpanElement>(null);
  const [labelledBy, setLabelledBy] = useState<string>();
  useEffect(() => setLabelledBy(dialogAround(marker)?.getAttribute("aria-labelledby") ?? undefined), []);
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
      <Table labelledBy={labelledBy ?? ""} minWidth="34rem">
        <TableHeader>
          <TableColumn rowHeader>{t("settings.extensions.support.agent")}</TableColumn>
          <TableColumn>{t("settings.extensions.support.skills")}</TableColumn>
          <TableColumn>{t("settings.extensions.support.mcpServers")}</TableColumn>
          <TableColumn>{t("settings.extensions.support.plugins")}</TableColumn>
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
              {cell(provider.capabilities.extensions.plugins)}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-sm text-app-muted">{t("settings.extensions.support.note")}</p>
    </div>
  );
}
