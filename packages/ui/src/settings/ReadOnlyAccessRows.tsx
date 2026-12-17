import React from "react";

import { Message, useT } from "../i18n/react";
import type { RemoteAccess } from "../protocol";
import { AccessFailureAlert } from "./AccessFailureAlert";
import { remoteIsAlwaysOn } from "./accessState";
import { ReadOnlyAccessRow } from "./ReadOnlyAccessRow";

/** The first rows of the application's tab in a remote window, where the section is read-only: the state of remote access
 * of the computer the window is connected to as a badge (or, where remote access is no setting there and it is always on,
 * no badge), what it allows, and the alert that says why it is on but not served while it is not. `announce` is for a
 * failure that appears after the section has painted. */
export function ReadOnlyAppRows({ remoteAccess, announce }: { remoteAccess: RemoteAccess; announce: boolean }): React.ReactElement {
  const t = useT();
  const { allowed, failure } = remoteAccess;
  const alwaysOn = remoteIsAlwaysOn(remoteAccess);
  return (
    <>
      <ReadOnlyAccessRow
        searchId="remote-access.remote-state"
        label={t("settings.remoteAccess.readOnly.remote.label")}
        description={failure ? undefined : t(alwaysOn ? "settings.remoteAccess.readOnly.remote.always" : allowed ? "settings.remoteAccess.readOnly.remote.on" : "settings.remoteAccess.readOnly.remote.off")}
        state={alwaysOn ? undefined : remoteAccess.state}
      />
      {failure && <AccessFailureAlert id="remote-access.failed" title={t("settings.remoteAccess.failed.titleWaysThere")} failure={failure} way="remote" announce={announce} readOnly />}
    </>
  );
}

/** The first rows of the Browser tab in a remote window: the state of browser access of the computer the window is
 * connected to as a badge, what it allows with the port it is at, and the alert that says why the port is not open while
 * it is not. */
export function ReadOnlyBrowserRows({ remoteAccess, announce }: { remoteAccess: RemoteAccess; announce: boolean }): React.ReactElement {
  const t = useT();
  const { browser_allowed: browserAllowed, browser_failure: failure } = remoteAccess;
  return (
    <>
      <ReadOnlyAccessRow
        searchId="remote-access.browser-state"
        label={t("settings.remoteAccess.readOnly.browser.label")}
        description={
          failure
            ? undefined
            : (
              <>
                {t(browserAllowed ? "settings.remoteAccess.readOnly.browser.on" : "settings.remoteAccess.readOnly.browser.off")}
                {browserAllowed && <span className="block"><Message id="settings.remoteAccess.port.current" params={{ port: String(remoteAccess.browser_port) }} /></span>}
              </>
            )
        }
        state={remoteAccess.browser_state}
      />
      {failure && <AccessFailureAlert id="remote-access.browser-failed" title={t("settings.remoteAccess.failed.titleBrowser")} failure={failure} way="browser" announce={announce} readOnly />}
    </>
  );
}
