import React from "react";
import { CopyCommand } from "../components/controls/CopyBox";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import { usePlatform } from "../platform/react";
import type { RemoteAccess } from "../protocol";
import { AccessFailureAlert } from "./AccessFailureAlert";
import { AccessSwitchRow } from "./AccessSwitchRow";
import { anyServing, hasBrowserPort, servedBrowserAddress, servedConnection, servedForwardCommand } from "./accessState";
import { BrowserAccessGroup } from "./BrowserAccessGroup";
import { ConnectionDetailsRow } from "./ConnectionDetailsRow";
import { ForwardCommand } from "./ForwardCommand";
import { connectionHosts, targetPort, useConnectionTarget } from "./connectionTarget";
import { ReadOnlyAppRows, ReadOnlyBrowserRows } from "./ReadOnlyAccessRows";
import { SettingRow } from "./SettingRow";
import { SettingsGroup } from "./SettingsGroup";
import { RotateKeyRow } from "./RotateKeyRow";
import { SshLoginGroup } from "./SshLoginGroup";

export function BrowserAndSshPanel({ remoteAccess, loginOn, announce, readOnly }: { remoteAccess: RemoteAccess; loginOn: boolean | undefined; announce: boolean; readOnly: boolean }): React.ReactElement {
  const t = useT();
  const { remoteConnection } = usePlatform();
  const { allowed, failure } = remoteAccess;
  const browserPort = hasBrowserPort(remoteAccess);
  // The host this window's SSH connection goes to, in a remote window: what the connection details and the forward
  // command name the computer by first. A daemon that predates the list of addresses sends none.
  const target = useConnectionTarget(remoteConnection);
  const forwardHosts = connectionHosts(target ?? null, remoteAccess.server_addresses ?? []);
  const connection = servedConnection(remoteAccess);
  const forwardCommand = servedForwardCommand(remoteAccess);
  const servedAddress = servedBrowserAddress(remoteAccess);
  const portServed = servedAddress !== null;

  const appRows = (
    <>
      {readOnly ? (
        <ReadOnlyAppRows remoteAccess={remoteAccess} announce={announce} />
      ) : (
        <>
          <AccessSwitchRow
            searchId="remote-access.allow"
            label={t("settings.remoteAccess.allow.label")}
            description={t(allowed ? "settings.remoteAccess.allow.ways.on" : "settings.remoteAccess.allow.ways.off")}
            allowed={allowed}
            setting="set_remote_access"
            failedTitle={t("settings.remoteAccess.allow.failedTitle")}
            confirmTitle={t("settings.remoteAccess.confirm.title")}
            confirmMessage={
              <>
                <p>{t("settings.remoteAccess.confirm.access")}</p>
                <p>{t("settings.remoteAccess.confirm.keyApp")}</p>
                <p>{t("settings.remoteAccess.confirm.ssh")}</p>
                <p>{t("settings.remoteAccess.confirm.password")}</p>
              </>
            }
          />
          {failure && <AccessFailureAlert id="remote-access.failed" title={t("settings.remoteAccess.failed.titleWays")} failure={failure} way="remote" announce={announce} />}
        </>
      )}
      {connection && <ConnectionDetailsRow remoteAccess={remoteAccess} connection={connection} target={target} />}
    </>
  );
  const forwardDescription = target !== undefined && forwardHosts.length === 0
    ? <Message id="settings.remoteAccess.forward.descriptionNone" params={{ server: <InlineReference monospace>&lt;server&gt;</InlineReference> }} />
    : t("settings.remoteAccess.forwardStep");
  const copyAddress = readOnly && portServed && <CopyCommand text={servedAddress} copyText={t("settings.remoteAccess.address.copy")} failedText={t("settings.remoteAccess.address.copyFailed")} />;
  const browserRows = (
    <>
      {readOnly && <ReadOnlyBrowserRows remoteAccess={remoteAccess} announce={announce} />}
      {forwardCommand !== null && (
        <SettingRow
          searchId="remote-access.browser-forward"
          label={t("settings.remoteAccess.openOther")}
          description={<Message id="settings.remoteAccess.stepOne" params={{ action: forwardDescription }} />}
          below={
            // Not drawn until the shell has said which host this window connects to, so that the address in it does not change.
            target !== undefined && (
              <>
                <ForwardCommand
                  command={forwardCommand}
                  addresses={forwardHosts}
                  port={targetPort(target)}
                  copyText={t("settings.remoteAccess.forward.copy")}
                  failedText={t("settings.remoteAccess.forward.copyFailed")}
                />
                {portServed && <>
                  <p className="text-sm text-app-muted">{t(readOnly ? "settings.remoteAccess.stepTwoRemote" : "settings.remoteAccess.stepTwo")}</p>
                  {copyAddress}
                </>}
              </>
            )
          }
        />
      )}
      {portServed && forwardCommand === null && (
        <SettingRow
          searchId="remote-access.browser-address"
          label={t("settings.remoteAccess.address.labelAbove")}
          description={readOnly ? t("settings.remoteAccess.address.descriptionHere") : <Message id="settings.remoteAccess.address.descriptionAbove" params={{ localAddress: <InlineReference>{t("settings.remoteAccess.openHere")}</InlineReference> }} />}
          below={copyAddress}
        />
      )}
    </>
  );
  return (
    <>
      <SshLoginGroup readOnly={readOnly} loginOn={loginOn} details={!!connection} browserPort={browserPort} />
      <SettingsGroup title="settings.remoteAccess.group.app">{appRows}</SettingsGroup>
      {browserPort && (readOnly
        ? <SettingsGroup title="settings.remoteAccess.group.browsers">{browserRows}</SettingsGroup>
        : <BrowserAccessGroup remoteAccess={remoteAccess} announce={announce}>{browserRows}</BrowserAccessGroup>)}
      {!readOnly && anyServing(remoteAccess) && (
        <SettingsGroup title={browserPort ? "settings.remoteAccess.group.key" : "settings.remoteAccess.group.sshKey"}>
          <RotateKeyRow browser={browserPort} />
        </SettingsGroup>
      )}
    </>
  );
}
