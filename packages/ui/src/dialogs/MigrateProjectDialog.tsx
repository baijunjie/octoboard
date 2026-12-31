import React, { useId, useState } from "react";

import { DaemonErrorMessage } from "../components/alerts/DaemonErrorMessage";
import { AFTER_FOCUS_MOVE_DELAY_MS, StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { FailureAlert } from "../components/alerts/FailureAlert";
import { Dialog } from "../components/dialog/Dialog";
import { useDialogAction } from "../components/dialog/dialogHooks";
import { useDirectoryBrowse } from "../components/dialog/DirectoryPicker";
import { TextInput } from "../components/form/TextInput";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { display } from "../format/hostPath";
import { MarkedPath } from "../components/text/MarkedPath";
import { Checkbox } from "../primitives";
import { migrationAction } from "../values/projectMigration";
import { useT } from "../i18n/react";
import type { Project } from "../protocol";
import { useDaemon, useProjectSessions } from "../store";
import { isLive } from "../sessions/sessionStatus";
import { DETECT_DELAY_MS } from "./ProjectDialog";
import { useDetectedAgent } from "./useDetectedAgent";

export function MigrateProjectDialog({ project, onClose }: { project: Project; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const paths = useHostPaths();
  const [path, changePath] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const setPath = (next: string) => {
    setConfirmed(false);
    changePath(next);
  };
  const browse = useDirectoryBrowse(path, setPath);
  const { busy, run } = useDialogAction(undefined, t("sidebar.project.migrate"));
  const destination = path;
  const { detection } = useDetectedAgent(request,
    destination && destination !== project.path && destination !== display(project.path, paths) ? { type: "detect_directory_agent", path: destination, migration_project: project.id } : undefined,
    DETECT_DELAY_MS.local, () => {});
  const check = detection.status === "ready" ? detection.migration : undefined;
  const action = migrationAction(check);
  const running = useProjectSessions(project.id).some((session) => isLive(session.status));
  const ready = !running && action?.allowed && (!action.verify || confirmed);
  const hintId = useId();
  const errorId = useId();
  const hint = detection.status === "checking" ? t("dialog.project.pathChecking")
    : t(action?.hint ?? "dialog.project.destinationHint");
  const invalid = detection.status === "failed" && typeof detection.error !== "string"
    && ["path_not_found", "path_not_a_directory", "path_not_absolute"].includes(detection.error.code) ? detection.error : undefined;
  const fieldError = invalid ? <DaemonErrorMessage error={invalid} part="summary" /> : action && !action.allowed ? hint : undefined;
  const busyReason = running ? t("daemon.project_has_running_sessions") : undefined;
  const submit = () => {
    if (!ready) return;
    void run(async () => {
      await request({ type: "update_project", project: project.id, path: destination,
        migration_check: check, ...(action.move && { move_from: project.path }), base_versions: { path: project.versions.path } });
      onClose();
    });
  };
  return (
    <>
      <Dialog title={t("sidebar.project.migrate")} onClose={onClose} busy={busy} onSubmit={submit}
        submitLabel={t(action?.allowed ? action.confirm : "sidebar.project.migrate")} submitDisabled={!ready}>
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          {t("dialog.project.currentDirectory")}
          <MarkedPath path={project.path} size="md" />
        </div>
        <TextInput label={t("dialog.project.targetDirectory")} value={path} onChange={setPath} autoFocus ltrValue
          placeholder={t("dialog.project.directoryExample")} trailing={browse.browseButton()}
          errorMessage={fieldError}
          description={!fieldError && <span id={hintId}>
            {hint}
            {action?.copy && <span className="mt-1 block">{t("dialog.project.copyHint")}</span>}
          </span>}
          describedBy={fieldError ? undefined : detection.status === "failed" ? `${hintId} ${errorId}` : hintId} />
        {busyReason && <p className="text-sm text-app-muted">{busyReason}</p>}
        <StatusAnnouncer clearAfterRead firstWriteDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} text={busyReason} />
        <StatusAnnouncer clearAfterRead text={action?.allowed ? hint : undefined} />
        <StatusAnnouncer clearAfterRead text={action?.copy ? t("dialog.project.copyHint") : undefined} />
        {detection.status === "failed" && !invalid && <FailureAlert textId={errorId} announce title={t("dialog.project.detectFailedTitle")}
          message={detection.error} attempt={detection.attempt} />}
        {action?.verify && (
          <Checkbox variant="secondary" selected={confirmed} onSelectedChange={setConfirmed}>
            {t("dialog.project.confirmDirectory")}
          </Checkbox>
        )}
        <p className="text-sm text-app-muted">{t("dialog.project.relocateHint")}</p>
      </Dialog>
      {browse.picker}
    </>
  );
}
