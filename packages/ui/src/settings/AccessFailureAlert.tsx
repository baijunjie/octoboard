import React from "react";

import { DiagnosticBlock } from "../components/alerts/DiagnosticBlock";
import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { Message } from "../i18n/react";
import type { PlainMessageKey } from "../i18n/catalog";
import type { RemoteAccessFailure } from "../protocol";
import { failureReasonKey } from "./remoteAccessFailure";
import { SettingsSearchBlock } from "./settingsSearchFilter";
import type { SettingsSearchId } from "./settingsSearch";

/** The alert between the Access section's rows that says why a way in is on but not served: `title`, the client's
 * sentence for the failure's reason on that `way` (none for a reason this build does not word there), and the
 * daemon's own words behind Details. Name the remote host and only suggest changing the port when the
 * current connection can do that. */
export function AccessFailureAlert({ id, title, failure, way, announce, readOnly = false, remote = readOnly }: {
  id: SettingsSearchId;
  title: string;
  failure: RemoteAccessFailure;
  way: "remote" | "browser";
  announce: boolean;
  readOnly?: boolean;
  remote?: boolean;
}): React.ReactElement {
  const reasonKey: PlainMessageKey | undefined = failureReasonKey(way, failure.reason, remote);
  const suggestPort = remote && !readOnly && way === "browser" && (failure.reason === "port_in_use" || failure.reason === "port_is_daemons");
  return (
    <SettingsSearchBlock id={id}>
      <div className="hairline-b py-4">
        <ErrorAlert announce={announce} title={title} details={<DiagnosticBlock>{failure.detail}</DiagnosticBlock>}>
          {reasonKey && <Message id={reasonKey} />}
          {suggestPort && <span className="block"><Message id="settings.remoteAccess.failed.changePort" /></span>}
        </ErrorAlert>
      </div>
    </SettingsSearchBlock>
  );
}
