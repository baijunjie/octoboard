import { CircleCheck, CircleDashed, CircleMinus, type LucideIcon } from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";

import { listedAgents, servedAgents } from "../../agents/agents";
import { overridesAccountServers, pluginPartDelivery, providerLabel } from "../../agents/providers";
import { AgentIcon } from "../../components/icons/AgentIcon";
import { dialogAround } from "../../components/dialog/dialogElement";
import { StatusBadge, type StatusBadgeColor } from "../../components/status/StatusBadge";
import type { PlainMessageKey } from "../../i18n/catalog";
import { useT } from "../../i18n/react";
import type { ExtensionDelivery } from "../../protocol";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow, Tooltip } from "../../primitives";
import { useDaemonStore, useProviders } from "../../store";
import { deliveryKey } from "./extensionWords";

/** What a cell says, drawn as a glyph: its shape and its words' message, and the colour of the badge the legend words it
 * in. */
interface SupportState {
  icon: LucideIcon;
  colour: string;
  badge: StatusBadgeColor;
  words: PlainMessageKey;
}

const DELIVERIES = ["native", "fallback", "unsupported"] as const;

const YES = { icon: CircleCheck, colour: "text-success-soft-foreground", badge: "success" } as const;
const NO = { icon: CircleMinus, colour: "text-app-muted", badge: "default" } as const;

/** A delivery's state: native in success, the fallback as a state worth noticing, unsupported quiet, as is a delivery
 * this build does not know. */
function deliveryState(delivery: ExtensionDelivery | (string & {})): SupportState {
  const words = deliveryKey(delivery);
  if (delivery === "native") return { ...YES, words };
  if (delivery === "fallback") return { icon: CircleDashed, colour: "text-warning-soft-foreground", badge: "warning", words };
  return { ...NO, words };
}

const OVERRIDES: SupportState = { ...YES, words: "settings.extensions.support.overridesYes" };
const KEEPS: SupportState = { ...NO, words: "settings.extensions.support.overridesNo" };

/** How each agent Settings lists (the added ones, in their order) takes each kind of the library's content, from the
 * capabilities its provider declares (`capabilities.extensions`): skills, MCP servers (a plugin's, and connectors, which
 * go the same way, through the MCP configuration the launch injects), a plugin's agents, its commands and a whole plugin
 * (its hooks, agents and commands), each native, through the fallback (an index of skills in the role description), or
 * not at all; then whether a server the library gives wins over the account's own of its name
 * (`overrides_account_mcp_servers`). What the daemon does not say reads as unknown. A cell is a glyph named by its words,
 * so that the columns fit the dialog in every language; the legend under the table says the words of each, with the
 * deliveries that some row has. */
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
  const rows = agents.map(({ id, capabilities: { extensions } }) => ({
    id,
    deliveries: [
      extensions.skills,
      extensions.plugin_mcp_servers,
      pluginPartDelivery(providers, id, "plugin_agents"),
      pluginPartDelivery(providers, id, "plugin_commands"),
      extensions.plugins,
    ],
    overrides: overridesAccountServers(providers, id),
  }));
  const shown = new Set(rows.flatMap(({ deliveries }) => deliveries.flatMap((delivery) => (delivery === undefined ? [] : [deliveryKey(delivery)]))));
  return (
    <div className="flex flex-col gap-2">
      <span ref={marker} hidden />
      <Table labelledBy={labelledBy ?? ""}>
        <TableHeader>
          <TableColumn rowHeader>{t("settings.extensions.support.agent")}</TableColumn>
          <TableColumn><Heading>{t("settings.extensions.support.skills")}</Heading></TableColumn>
          <TableColumn><Heading>{t("settings.extensions.support.mcpServers")}</Heading></TableColumn>
          <TableColumn><Heading>{t("settings.extensions.support.pluginAgents")}</Heading></TableColumn>
          <TableColumn><Heading>{t("settings.extensions.support.pluginCommands")}</Heading></TableColumn>
          <TableColumn><Heading>{t("settings.extensions.support.plugins")}</Heading></TableColumn>
          <TableColumn><Heading>{t("settings.extensions.support.overrides")}</Heading></TableColumn>
        </TableHeader>
        <TableBody>
          {rows.map(({ id, deliveries, overrides }) => (
            <TableRow key={id} id={id} textValue={providerLabel(t, providers, id)}>
              <TableCell>
                <span className="flex items-center gap-2">
                  <AgentIcon agent={id} />
                  <span dir="auto">{providerLabel(t, providers, id)}</span>
                </span>
              </TableCell>
              {deliveries.map((delivery, index) => (
                <TableCell key={index}><StateMark state={delivery === undefined ? undefined : deliveryState(delivery)} /></TableCell>
              ))}
              <TableCell><StateMark state={overrides === undefined ? undefined : overrides ? OVERRIDES : KEEPS} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Legend>
        {DELIVERIES.filter((delivery) => shown.has(deliveryKey(delivery))).map((delivery) => (
          <LegendItem key={delivery} state={deliveryState(delivery)}>{t(`settings.extensions.support.${delivery}.note`)}</LegendItem>
        ))}
      </Legend>
      <p id={overridesId} className="mt-1 text-sm text-app-muted">{t("settings.extensions.support.overrides")}</p>
      <Legend labelledBy={overridesId}>
        <LegendItem state={OVERRIDES}>{t("settings.extensions.support.overridesYes.note")}</LegendItem>
        <LegendItem state={KEEPS}>{t("settings.extensions.support.overridesNo.note")}</LegendItem>
      </Legend>
    </div>
  );
}

/** A column's heading, which wraps to let the table fit: into even lines, and never so narrow that a language written
 * without spaces breaks a short word. */
function Heading({ children }: { children: string }): React.ReactElement {
  return <span className="block min-w-[4em] text-balance">{children}</span>;
}

/** A cell's state: its glyph, named by its words, which its tooltip shows; or the word for unknown, which has no glyph. */
function StateMark({ state }: { state: SupportState | undefined }): React.ReactElement {
  const t = useT();
  if (!state) return <span className="text-sm text-app-muted">{t("settings.extensions.support.overridesUnknown")}</span>;
  const { icon: Icon, colour, words } = state;
  return (
    <Tooltip trigger="mark" content={t(words)} label={t(words)} className="inline-flex align-middle">
      <Icon aria-hidden="true" className={`size-4 ${colour}`} />
    </Tooltip>
  );
}

/** The notes under the table: a list with a line for each state, led by the glyph the table draws for it and its words
 * in a badge. */
function Legend({ children, labelledBy }: { children: React.ReactNode; labelledBy?: string }): React.ReactElement {
  return <ul aria-labelledby={labelledBy} className="flex flex-col gap-1.5 text-sm text-app-muted">{children}</ul>;
}

function LegendItem({ state: { icon: Icon, colour, badge, words }, children }: { state: SupportState; children: React.ReactNode }): React.ReactElement {
  const t = useT();
  return (
    <li className="flex items-start gap-2">
      <span className="flex min-h-[1lh] shrink-0 items-center gap-2">
        <Icon aria-hidden="true" className={`size-4 ${colour}`} />
        <StatusBadge variant="soft" color={badge} separated={false}>{t(words)}</StatusBadge>
      </span>
      <span className="min-w-0 text-app-muted">{children}</span>
    </li>
  );
}
