import React from "react";

import { Dialog } from "../../components/dialog/Dialog";
import { useT } from "../../i18n/react";
import { AgentSupportTable } from "./AgentSupportTable";

/** How each listed agent takes skills, MCP servers, connectors and whole plugins, the section's help. */
export function AgentSupportDialog({ onClose }: { onClose: () => void }): React.ReactElement {
  const t = useT();
  return (
    <Dialog title={t("settings.extensions.group.support")} onClose={onClose} footer={null} size="wide">
      <AgentSupportTable />
    </Dialog>
  );
}
