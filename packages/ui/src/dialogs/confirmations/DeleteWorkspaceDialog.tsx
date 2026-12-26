import React from "react";
import { useShallow } from "zustand/react/shallow";

import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import { useProjectProcesses } from "../../process/useProjectProcesses";
import type { Workspace as WorkspaceRecord } from "../../protocol";
import { useDaemon, useDaemonStore } from "../../store";
import { ProjectProcessesSection } from "./ProjectProcessesSection";

/** Confirms deleting a workspace, which the daemon refuses while a session of it runs, so the one thing it lists is
 * what the deletion stops besides: the project processes of every project under the workspace. */
export function DeleteWorkspaceDialog({ workspace: target, onClose }: { workspace: WorkspaceRecord; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const projectIds = useDaemonStore(useShallow((s) => Array.from(s.projects.values()).filter((project) => project.workspace_id === target.id).map((project) => project.id)));
  const projectProcesses = useProjectProcesses(projectIds);
  return (
    <ConfirmDialog
      title={t("dialog.deleteWorkspace.title")}
      errorTitle={t("dialog.deleteWorkspace.failedTitle")}
      subject={<Message id="dialog.deleteWorkspace.subject" params={{ name: <InlineReference dir="auto" wrap>{target.name}</InlineReference> }} />}
      message={t("dialog.deleteWorkspace.message")}
      extraControl={<ProjectProcessesSection processes={projectProcesses} divided={false} />}
      confirmLabel={t("common.delete")}
      waiting={projectProcesses.pending}
      typeToConfirm={t("dialog.typeToConfirm.delete")}
      destructive
      onCancel={onClose}
      onConfirm={async () => {
        await request({ type: "delete_workspace", workspace: target.id });
        onClose();
      }}
    />
  );
}
