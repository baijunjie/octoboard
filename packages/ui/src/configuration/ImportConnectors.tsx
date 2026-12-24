import { CircleCheck, CircleDot } from "lucide-react";
import React from "react";

import { useFailureNode } from "../components/alerts/failureNode";
import { FlatCard } from "../components/card/FlatCard";
import { MarkLineBox } from "../components/status/MarkLineBox";
import { BadgeRow } from "../components/status/BadgeRow";
import { StatusBadge, type StatusBadgeColor } from "../components/status/StatusBadge";
import { StatusMark } from "../components/status/StatusMark";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import type { InspectedConnector } from "../protocol";
import { knownValues } from "../values/knownValue";
import { ItemName, ReviewRow, type StatusEntry } from "./importParts";

/** What a connector of the document would come to here when it can be created or is kept, as the badge after its name.
 * One that cannot be created is a warning mark after the name instead (`InvalidMark`); a status this build does not
 * know has neither, so the connector shows its name alone. */
const STATUS: Record<"new" | "existing", Pick<StatusEntry, "label" | "icon"> & { badge: StatusBadgeColor }> = {
  new: { label: "configuration.import.connectors.status.new", icon: CircleCheck, badge: "success" },
  existing: { label: "configuration.import.connectors.status.existing", icon: CircleDot, badge: "default" },
};
const isSettled = knownValues<keyof typeof STATUS>({ new: true, existing: true });

/** The warning mark after the name of a connector that cannot be created as it is in the file: its popover says that it
 * is left out, why where the daemon says, and any raw text behind it. */
function InvalidMark({ connector }: { connector: InspectedConnector }): React.ReactElement {
  const t = useT();
  const failureNode = useFailureNode();
  const failure = connector.error;
  const remedy = failure && failureNode(failure, "remedy");
  return (
    <StatusMark tone="warning" label={t("configuration.import.connectors.status.invalidMark", { connector: isolate(connector.name) })}>
      <p dir="auto">
        {failure ? (
          <Message id="configuration.import.connectors.status.invalidReason" params={{ reason: failureNode(failure, "summary") }} />
        ) : (
          t("configuration.import.connectors.status.invalid")
        )}
      </p>
      {remedy && <p dir="auto">{remedy}</p>}
      {failure && failureNode(failure, "details")}
    </StatusMark>
  );
}

/** One connector's row: its name, a warning mark where it cannot be created, its status here, whether it is turned off,
 * and, for one that would be created, how many secrets are left to set and whether it is to be signed in to. One that is
 * kept as it is says nothing of the file's secrets or sign-in, which it does not take. */
function ConnectorRow({ connector }: { connector: InspectedConnector }): React.ReactElement {
  const t = useT();
  const settled = isSettled(connector.status) ? STATUS[connector.status] : undefined;
  const created = connector.status === "new";
  return (
    <ReviewRow
      lead={
        <>
          <BadgeRow below={2}>
            <span className="flex items-start gap-1">
              <ItemName>{connector.name}</ItemName>
              {connector.status === "invalid" && (
                <MarkLineBox size="text-sm">
                  <InvalidMark connector={connector} />
                </MarkLineBox>
              )}
            </span>
            {settled && (
              <StatusBadge variant="soft" color={settled.badge} className="inline-flex items-center gap-1" overflow="wrap">
                <settled.icon className="size-3 shrink-0" />
                {t(settled.label)}
              </StatusBadge>
            )}
            {created && !connector.enabled && <StatusBadge variant="soft">{t("configuration.import.connectors.badge.off")}</StatusBadge>}
            {created && connector.secrets_to_set > 0 && (
              <StatusBadge variant="soft" color="warning" overflow="wrap">
                {t("configuration.import.connectors.secrets", { count: connector.secrets_to_set })}
              </StatusBadge>
            )}
            {created && connector.signs_in && (
              <StatusBadge variant="soft" color="warning" overflow="wrap">
                {t("configuration.import.connectors.signIn")}
              </StatusBadge>
            )}
          </BadgeRow>
          {connector.description && <p className="text-sm text-app-muted [overflow-wrap:anywhere]" dir="auto">{connector.description}</p>}
        </>
      }
    />
  );
}

/**
 * The connectors of the document, the panel of the review's Connectors tab, which is there only while the connectors
 * are being imported: one card with a row for each connector, in the file's order (see `ConnectorRow`). There is no
 * choice per connector: the tab's part is imported or not as a whole. A connector whose name the library has already is
 * kept as it is, never changed; one that cannot be created is left out.
 */
export function ImportConnectors({ connectors }: { connectors: InspectedConnector[] }): React.ReactElement {
  return (
    <FlatCard>
      <FlatCard.Rows>
        {connectors.map((connector, index) => (
          <ConnectorRow key={index} connector={connector} />
        ))}
      </FlatCard.Rows>
    </FlatCard>
  );
}
