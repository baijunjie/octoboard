import React, { useState } from "react";

import { CopyCommand } from "../components/controls/CopyBox";
import { ROW_ICON_BUTTON_CLASS } from "../components/controls/RowControls";
import { useExternalLinkAction } from "../components/text/ExternalLink";
import { ExternalLinkIcon } from "../components/text/ExternalLinkIcon";
import { Message, useT } from "../i18n/react";
import { Button } from "../primitives";
import { useDaemon } from "../store";
import { AccessFailureAlert } from "./AccessFailureAlert";
import { AccessSwitchRow } from "./AccessSwitchRow";
import { servedBrowserAddress, type BrowserPortAccess } from "./accessState";
import { PortDialog } from "./PortDialog";
import { SettingRow } from "./SettingRow";
import { SettingsGroup } from "./SettingsGroup";

/**
 * The Access section's Browser group, only where the daemon has a browser port (`hasBrowserPort`): the
 * Allow browser access switch (its confirmation adds that another user of the computer can take the browser port while
 * the app is not running), why the port could not be opened, while it could not, the browser port with the action that
 * changes it (taking effect at once and disconnecting the pages open at the old port, which says so when the port is
 * already in use), and, where the daemon serves the browser at its port (`servedBrowserAddress`), the local address with
 * Copy and an action that opens it in the default browser. `announce` is for a failure that appears after the section
 * has painted.
 */
export function BrowserAccessGroup({ remoteAccess, announce, remote, children }: { remoteAccess: BrowserPortAccess; remote: boolean; announce: boolean; children?: React.ReactNode }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const [changingPort, setChangingPort] = useState(false);
  const { browser_allowed: browserAllowed, browser_failure: browserFailure, browser_port: browserPort } = remoteAccess;
  const localAddress = servedBrowserAddress(remoteAccess);

  return (
    <SettingsGroup title="settings.remoteAccess.group.browsers">
      <AccessSwitchRow
        searchId="remote-access.browser-allow"
        label={t("settings.remoteAccess.browserAccess.label")}
        description={browserFailure ? undefined : remote
          ? t(browserAllowed ? "settings.remoteAccess.readOnly.browser.on" : "settings.remoteAccess.browser.there")
          : t(browserAllowed ? "settings.remoteAccess.browserScopeOn" : "settings.remoteAccess.browserScope")}
        allowed={browserAllowed}
        setting="set_browser_access"
        failedTitle={t("settings.remoteAccess.browserAccess.failedTitle")}
        confirmTitle={t("settings.remoteAccess.browserAccess.confirmTitle")}
        confirmMessage={
          <>
            <p>{t(remote ? "settings.remoteAccess.confirm.there" : "settings.remoteAccess.confirm.access")}</p>
            <p>{t("settings.remoteAccess.confirm.key")}</p>
            <p>{t("settings.remoteAccess.confirm.port")}</p>
            <p>{t("settings.remoteAccess.confirm.portKey")}</p>
          </>
        }
      />
      {browserFailure && <AccessFailureAlert id="remote-access.browser-failed" title={t("settings.remoteAccess.failed.titleBrowser")} failure={browserFailure} way="browser" announce={announce} remote={remote} />}
      <SettingRow
        compact
        searchId="remote-access.browser-port"
        label={t("settings.remoteAccess.port.label")}
        description={
          <>
            {t("settings.remoteAccess.portChange")}
            <span className="block"><Message id="settings.remoteAccess.port.current" params={{ port: String(browserPort) }} /></span>
          </>
        }
      >
        <Button size="sm" variant="secondary" focusOnPress={false} onPress={() => setChangingPort(true)}>
          {t("settings.remoteAccess.port.change")}
        </Button>
      </SettingRow>
      {!remote && localAddress !== null && (
        <SettingRow
          searchId="remote-access.browser-local"
          label={t("settings.remoteAccess.openHere")}
          description={t("settings.remoteAccess.local.description")}
          below={
            <CopyCommand
              text={localAddress}
              copyText={t("settings.remoteAccess.local.copy")}
              failedText={t("settings.remoteAccess.local.copyFailed")}
              action={<OpenLocalAddress address={localAddress} />}
            />
          }
        />
      )}
      {children}
      {changingPort && <PortDialog initialPort={browserPort}
        title={t("settings.remoteAccess.port.dialogTitle")} description={t("settings.remoteAccess.port.fieldDescription")}
        failure={t("settings.remoteAccess.port.failedTitle")} save={async (port) => { await request({ type: "set_remote_access_port", port }); }} onClose={() => setChangingPort(false)} />}
    </SettingsGroup>
  );
}

/** The icon button that opens the local address in the default browser, through the external link's own open: a second
 * press while one is out is ignored, and a failure to open is the link's alert, naming the address to open by hand. */
function OpenLocalAddress({ address }: { address: string }): React.ReactElement {
  const t = useT();
  const action = useExternalLinkAction({ href: address });
  return (
    <Button size="xs" variant="ghost" iconOnly className={ROW_ICON_BUTTON_CLASS} label={t("settings.remoteAccess.local.open")} tooltip={t("settings.remoteAccess.local.open")} pending={action.busy} focusOnPress={false} onPress={action.activate}>
      <ExternalLinkIcon className="size-4" />
    </Button>
  );
}
